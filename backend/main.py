import io
import os
import threading
from typing import Dict, Optional, Tuple

from dotenv import load_dotenv
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import RedirectResponse, StreamingResponse
from google.auth.transport.requests import Request as GoogleAuthRequest
from google.oauth2.credentials import Credentials
from google_auth_oauthlib.flow import Flow
from googleapiclient.discovery import build
from googleapiclient.errors import HttpError
from googleapiclient.http import MediaIoBaseDownload, MediaIoBaseUpload
from pydantic import BaseModel
from starlette.middleware.sessions import SessionMiddleware

load_dotenv()

GOOGLE_CLIENT_ID = os.getenv("GOOGLE_CLIENT_ID", "").strip()
GOOGLE_CLIENT_SECRET = os.getenv("GOOGLE_CLIENT_SECRET", "").strip()
GOOGLE_REDIRECT_URI = os.getenv(
    "GOOGLE_REDIRECT_URI", "http://127.0.0.1:8000/auth/callback"
).strip()
FRONTEND_URL = os.getenv("FRONTEND_URL", "http://127.0.0.1:5173").strip()
SESSION_SECRET = os.getenv("SESSION_SECRET", "change-this-local-dev-secret").strip()

IS_HTTPS = GOOGLE_REDIRECT_URI.startswith("https://") or FRONTEND_URL.startswith("https://")

# Relax OAuth scope ordering/addition from Google
os.environ.setdefault("OAUTHLIB_RELAX_TOKEN_SCOPE", "1")
# Allow http://127.0.0.1 only for local OAuth callback testing
if not IS_HTTPS:
    os.environ.setdefault("OAUTHLIB_INSECURE_TRANSPORT", "1")

MAX_UPLOAD_BYTES = 10 * 1024 * 1024  # 10 MB
FOLDER_MIME = "application/vnd.google-apps.folder"
SHORTCUT_MIME = "application/vnd.google-apps.shortcut"
SCOPES = ["https://www.googleapis.com/auth/drive"]

# Lightweight per-token Drive service cache to avoid rebuilding discovery client on every request
_SERVICE_CACHE: Dict[str, Tuple[str, object]] = {}
_CACHE_LOCK = threading.Lock()

app = FastAPI(title="Custom Google Drive API")

app.add_middleware(
    SessionMiddleware,
    secret_key=SESSION_SECRET,
    same_site="none" if IS_HTTPS else "lax",
    https_only=IS_HTTPS,
)

allowed_origins = list(
    {
        "http://127.0.0.1:5173",
        "http://localhost:5173",
        "https://gnssreelaya1509.github.io",
        FRONTEND_URL.rstrip("/"),
    }
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class CreateFolderRequest(BaseModel):
    name: str
    parent_id: str = "root"


class UpdateMetadataRequest(BaseModel):
    name: Optional[str] = None
    add_parent_id: Optional[str] = None
    remove_parent_id: Optional[str] = None


class UpdateContentRequest(BaseModel):
    content: str
    mime_type: str = "text/plain"


class SharePermissionRequest(BaseModel):
    email: Optional[str] = None
    role: str = "reader"  # "reader", "writer", "commenter"
    type: str = "user"  # "user", "group", "domain", "anyone"
    send_notification: bool = True


def raise_google_http_error(exc: HttpError, fallback_detail: str = "Google Drive API error"):
    status_code = exc.resp.status if getattr(exc, "resp", None) else 502
    detail = fallback_detail
    try:
        if exc.error_details:
            messages = [
                d.get("message") if isinstance(d, dict) else str(d)
                for d in exc.error_details
            ]
            joined = "; ".join(m for m in messages if m)
            if joined:
                detail = joined
        elif getattr(exc, "_get_reason", None):
            detail = exc._get_reason() or fallback_detail
    except Exception:
        detail = fallback_detail
    raise HTTPException(status_code=status_code, detail=detail)


def get_default_export_mime(google_mime: str) -> Tuple[str, str]:
    mapping = {
        "application/vnd.google-apps.document": ("text/plain", ".txt"),
        "application/vnd.google-apps.spreadsheet": ("text/csv", ".csv"),
        "application/vnd.google-apps.presentation": ("application/pdf", ".pdf"),
        "application/vnd.google-apps.drawing": ("image/png", ".png"),
    }
    return mapping.get(google_mime, ("application/pdf", ".pdf"))


def build_oauth_flow(state: Optional[str] = None) -> Flow:
    if not GOOGLE_CLIENT_ID or not GOOGLE_CLIENT_SECRET:
        raise HTTPException(
            status_code=500,
            detail="Missing GOOGLE_CLIENT_ID or GOOGLE_CLIENT_SECRET in environment",
        )
    client_config = {
        "web": {
            "client_id": GOOGLE_CLIENT_ID,
            "client_secret": GOOGLE_CLIENT_SECRET,
            "auth_uri": "https://accounts.google.com/o/oauth2/auth",
            "token_uri": "https://oauth2.googleapis.com/token",
            "redirect_uris": [GOOGLE_REDIRECT_URI],
        }
    }
    return Flow.from_client_config(
        client_config=client_config,
        scopes=SCOPES,
        state=state,
        redirect_uri=GOOGLE_REDIRECT_URI,
    )


def get_drive_service(request: Request):
    creds_data = request.session.get("credentials")
    if not creds_data:
        raise HTTPException(status_code=401, detail="Not authenticated with Google Drive")

    creds = Credentials(
        token=creds_data.get("token"),
        refresh_token=creds_data.get("refresh_token"),
        token_uri=creds_data.get("token_uri", "https://oauth2.googleapis.com/token"),
        client_id=creds_data.get("client_id", GOOGLE_CLIENT_ID),
        client_secret=creds_data.get("client_secret", GOOGLE_CLIENT_SECRET),
        scopes=creds_data.get("scopes", SCOPES),
    )

    if creds.expired and creds.refresh_token:
        creds.refresh(GoogleAuthRequest())
        request.session["credentials"] = {
            "token": creds.token,
            "refresh_token": creds.refresh_token,
            "token_uri": creds.token_uri,
            "client_id": creds.client_id,
            "client_secret": creds.client_secret,
            "scopes": list(creds.scopes or SCOPES),
        }

    cache_key = creds.refresh_token or creds.token or "default"
    with _CACHE_LOCK:
        cached = _SERVICE_CACHE.get(cache_key)
        if cached and cached[0] == (creds.token or ""):
            return cached[1]
        service = build("drive", "v3", credentials=creds, cache_discovery=False)
        _SERVICE_CACHE[cache_key] = (creds.token or "", service)
        return service


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/auth/login")
def auth_login(request: Request):
    flow = build_oauth_flow()
    authorization_url, state = flow.authorization_url(
        access_type="offline",
        include_granted_scopes="true",
        prompt="consent",
    )
    request.session["oauth_state"] = state
    request.session["code_verifier"] = flow.code_verifier
    return RedirectResponse(url=authorization_url)


@app.get("/auth/callback")
def auth_callback(request: Request):
    try:
        state = request.session.get("oauth_state")
        code_verifier = request.session.get("code_verifier")
        flow = build_oauth_flow(state=state)
        flow.code_verifier = code_verifier
        flow.fetch_token(authorization_response=str(request.url))
        creds = flow.credentials

        request.session["credentials"] = {
            "token": creds.token,
            "refresh_token": creds.refresh_token,
            "token_uri": creds.token_uri,
            "client_id": creds.client_id,
            "client_secret": creds.client_secret,
            "scopes": list(creds.scopes or SCOPES),
        }
        return RedirectResponse(url=FRONTEND_URL)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"OAuth callback error: {exc}")


@app.get("/auth/status")
def auth_status(request: Request):
    return {"authenticated": bool(request.session.get("credentials"))}


@app.post("/auth/logout")
def auth_logout(request: Request):
    request.session.clear()
    return {"message": "Logged out"}


@app.get("/drive/items")
def list_drive_items(
    request: Request,
    folder_id: str = "root",
    page_size: int = 100,
    trashed_only: bool = False,
):
    service = get_drive_service(request)

    if trashed_only:
        query = "trashed = true"
    else:
        query = f"'{folder_id}' in parents and trashed = false"

    try:
        results = (
            service.files()
            .list(
                q=query,
                pageSize=page_size,
                orderBy="folder,name",
                fields="files(id, name, mimeType, size, modifiedTime, trashed, parents, webViewLink, shortcutDetails)",
            )
            .execute()
        )
        items = results.get("files", [])
        return {"folder_id": folder_id, "count": len(items), "items": items}
    except HttpError as exc:
        raise_google_http_error(exc, "Failed to list Drive items")


@app.get("/drive/folders")
def list_folders(request: Request, page_size: int = 100):
    service = get_drive_service(request)
    try:
        results = (
            service.files()
            .list(
                q=f"mimeType = '{FOLDER_MIME}' and trashed = false",
                pageSize=page_size,
                orderBy="name",
                fields="files(id, name, parents)",
            )
            .execute()
        )
        return {"folders": results.get("files", [])}
    except HttpError as exc:
        raise_google_http_error(exc, "Failed to list Drive folders")


@app.post("/drive/folders")
def create_folder(payload: CreateFolderRequest, request: Request):
    service = get_drive_service(request)
    clean_name = payload.name.strip()
    if not clean_name:
        raise HTTPException(status_code=400, detail="Folder name cannot be empty")

    metadata = {
        "name": clean_name,
        "mimeType": FOLDER_MIME,
        "parents": [payload.parent_id or "root"],
    }
    try:
        folder = (
            service.files()
            .create(body=metadata, fields="id, name, mimeType, parents, modifiedTime")
            .execute()
        )
        return {"message": "Folder created", "folder": folder}
    except HttpError as exc:
        raise_google_http_error(exc, "Could not create folder")


@app.post("/drive/upload")
async def upload_file(
    request: Request,
    file: UploadFile = File(...),
    folder_id: str = Form("root"),
):
    content = await file.read()
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"File exceeds the {MAX_UPLOAD_BYTES // (1024 * 1024)} MB limit",
        )

    service = get_drive_service(request)
    metadata = {
        "name": file.filename or "uploaded_file",
        "parents": [folder_id],
    }
    media = MediaIoBaseUpload(
        io.BytesIO(content),
        mimetype=file.content_type or "application/octet-stream",
        resumable=False,
    )
    try:
        created = (
            service.files()
            .create(
                body=metadata,
                media_body=media,
                fields="id, name, mimeType, size, modifiedTime, parents, webViewLink",
            )
            .execute()
        )
        return {"message": "File uploaded", "file": created}
    except HttpError as exc:
        raise_google_http_error(exc, "Upload failed")


@app.get("/drive/files/{file_id}/content")
def get_file_content(file_id: str, request: Request):
    service = get_drive_service(request)
    try:
        meta = (
            service.files()
            .get(fileId=file_id, fields="id, name, mimeType, shortcutDetails")
            .execute()
        )
        mime_type = meta.get("mimeType") or "application/octet-stream"
        file_name = meta.get("name") or file_id

        if mime_type == SHORTCUT_MIME:
            raise HTTPException(
                status_code=400,
                detail="Drive shortcuts do not have direct file bytes. Open the target item in Google Drive.",
            )

        buffer = io.BytesIO()
        if mime_type.startswith("application/vnd.google-apps."):
            export_mime, ext = get_default_export_mime(mime_type)
            req = service.files().export_media(fileId=file_id, mimeType=export_mime)
            downloader = MediaIoBaseDownload(buffer, req)
            done = False
            while not done:
                _, done = downloader.next_chunk()
            buffer.seek(0)
            out_name = file_name if file_name.lower().endswith(ext) else f"{file_name}{ext}"
            return StreamingResponse(
                buffer,
                media_type=export_mime,
                headers={"Content-Disposition": f'inline; filename="{out_name}"'},
            )

        req = service.files().get_media(fileId=file_id)
        downloader = MediaIoBaseDownload(buffer, req)
        done = False
        while not done:
            _, done = downloader.next_chunk()
        buffer.seek(0)
        return StreamingResponse(
            buffer,
            media_type=mime_type,
            headers={"Content-Disposition": f'inline; filename="{file_name}"'},
        )
    except HTTPException:
        raise
    except HttpError as exc:
        raise_google_http_error(exc, "Could not retrieve file content")


@app.get("/drive/files/{file_id}/export")
def export_google_file(
    file_id: str,
    request: Request,
    export_mime: str = "text/plain",
):
    service = get_drive_service(request)
    try:
        meta = service.files().get(fileId=file_id, fields="id, name, mimeType").execute()
        buffer = io.BytesIO()
        req = service.files().export_media(fileId=file_id, mimeType=export_mime)
        downloader = MediaIoBaseDownload(buffer, req)
        done = False
        while not done:
            _, done = downloader.next_chunk()
        buffer.seek(0)
        return StreamingResponse(
            buffer,
            media_type=export_mime,
            headers={"Content-Disposition": f'inline; filename="{meta.get("name", file_id)}"'},
        )
    except HttpError as exc:
        raise_google_http_error(exc, "Could not export Google file")


@app.get("/drive/files/{file_id}/preview")
def preview_any_file(file_id: str, request: Request):
    service = get_drive_service(request)
    try:
        meta = (
            service.files()
            .get(
                fileId=file_id,
                fields="id, name, mimeType, size, modifiedTime, webViewLink, shortcutDetails",
            )
            .execute()
        )
    except HttpError as exc:
        raise_google_http_error(exc, "Could not load file metadata for preview")

    mime_type = meta.get("mimeType", "")
    name = meta.get("name", "")
    embed_url = f"https://drive.google.com/file/d/{file_id}/preview"

    if mime_type == SHORTCUT_MIME:
        return {
            "mode": "binary_summary",
            "embed_url": embed_url,
            "web_view_link": meta.get("webViewLink"),
            "metadata": meta,
        }

    if (
        mime_type
        == "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        or name.lower().endswith(".docx")
    ):
        try:
            import docx

            raw_bytes = service.files().get_media(fileId=file_id).execute()
            document = docx.Document(io.BytesIO(raw_bytes))
            paragraphs = [p.text for p in document.paragraphs if p.text.strip()]
            table_rows = []
            for table in document.tables:
                for row in table.rows:
                    table_rows.append(" | ".join(cell.text.strip() for cell in row.cells))
            combined = "\n\n".join(paragraphs)
            if table_rows:
                combined += "\n\n--- Tables ---\n" + "\n".join(table_rows)
            return {
                "mode": "text",
                "content": combined or "(Empty Word document)",
                "embed_url": embed_url,
            }
        except Exception:
            pass

    if (
        mime_type
        == "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        or name.lower().endswith(".xlsx")
    ):
        try:
            import openpyxl

            raw_bytes = service.files().get_media(fileId=file_id).execute()
            wb = openpyxl.load_workbook(io.BytesIO(raw_bytes), data_only=True)
            output = []
            for sheet_name in wb.sheetnames:
                ws = wb[sheet_name]
                output.append(f"=== Sheet: {sheet_name} ===")
                for row in ws.iter_rows(values_only=True):
                    if any(cell is not None for cell in row):
                        output.append("\t".join("" if c is None else str(c) for c in row))
            return {
                "mode": "text",
                "content": "\n".join(output) or "(Empty spreadsheet)",
                "embed_url": embed_url,
            }
        except Exception:
            pass

    return {
        "mode": "binary_summary",
        "embed_url": embed_url,
        "web_view_link": meta.get("webViewLink"),
        "metadata": meta,
    }


@app.get("/drive/files/{file_id}/revisions")
def list_file_revisions(file_id: str, request: Request):
    service = get_drive_service(request)
    try:
        res = (
            service.revisions()
            .list(
                fileId=file_id,
                fields="revisions(id, mimeType, originalFilename, modifiedTime, size, lastModifyingUser(displayName, emailAddress))",
            )
            .execute()
        )
        return {"revisions": res.get("revisions", [])}
    except HttpError as exc:
        raise_google_http_error(exc, "Revisions not available for this file type")


@app.get("/drive/files/{file_id}/revisions/{revision_id}/content")
def get_revision_content(file_id: str, revision_id: str, request: Request):
    service = get_drive_service(request)
    try:
        meta = service.files().get(fileId=file_id, fields="name, mimeType").execute()
        buffer = io.BytesIO()
        req = service.revisions().get_media(fileId=file_id, revisionId=revision_id)
        downloader = MediaIoBaseDownload(buffer, req)
        done = False
        while not done:
            _, done = downloader.next_chunk()
        buffer.seek(0)
        return StreamingResponse(
            buffer,
            media_type=meta.get("mimeType") or "application/octet-stream",
            headers={
                "Content-Disposition": f'inline; filename="rev_{revision_id}_{meta.get("name", file_id)}"'
            },
        )
    except HttpError as exc:
        raise_google_http_error(exc, "Could not download file revision")


@app.get("/drive/files/{file_id}/permissions")
def list_file_permissions(file_id: str, request: Request):
    service = get_drive_service(request)
    try:
        meta = (
            service.files()
            .get(fileId=file_id, fields="id, name, webViewLink")
            .execute()
        )
        res = (
            service.permissions()
            .list(
                fileId=file_id,
                fields="permissions(id, type, role, emailAddress, displayName)",
            )
            .execute()
        )
        return {
            "permissions": res.get("permissions", []),
            "webViewLink": meta.get("webViewLink"),
        }
    except HttpError as exc:
        raise_google_http_error(exc, "Could not load file permissions")


@app.post("/drive/files/{file_id}/permissions")
def add_file_permission(
    file_id: str, payload: SharePermissionRequest, request: Request
):
    service = get_drive_service(request)
    perm_type = (payload.type or "user").strip()
    perm_role = (payload.role or "reader").strip()

    body = {
        "type": perm_type,
        "role": perm_role,
    }
    if perm_type in ("user", "group"):
        clean_email = (payload.email or "").strip()
        if not clean_email:
            raise HTTPException(
                status_code=400, detail="Email is required for user/group sharing"
            )
        body["emailAddress"] = clean_email

    kwargs = {
        "fileId": file_id,
        "body": body,
        "fields": "id, type, role, emailAddress, displayName",
    }
    # Google Drive only accepts sendNotificationEmail for user/group permissions
    if perm_type in ("user", "group"):
        kwargs["sendNotificationEmail"] = bool(payload.send_notification)

    try:
        created = service.permissions().create(**kwargs).execute()
        meta = (
            service.files()
            .get(fileId=file_id, fields="id, name, webViewLink")
            .execute()
        )
        return {
            "message": "Permission added",
            "permission": created,
            "webViewLink": meta.get("webViewLink"),
        }
    except HttpError as exc:
        raise_google_http_error(exc, "Could not add permission")


@app.delete("/drive/files/{file_id}/permissions/{permission_id}")
def remove_file_permission(file_id: str, permission_id: str, request: Request):
    service = get_drive_service(request)
    try:
        service.permissions().delete(fileId=file_id, permissionId=permission_id).execute()
        return {"message": "Permission removed", "permission_id": permission_id}
    except HttpError as exc:
        raise_google_http_error(exc, "Could not remove permission")


@app.patch("/drive/files/{file_id}/content")
def update_file_content(file_id: str, payload: UpdateContentRequest, request: Request):
    encoded = payload.content.encode("utf-8")
    if len(encoded) > MAX_UPLOAD_BYTES:
        raise HTTPException(
            status_code=413, detail="Updated content exceeds 10 MB limit"
        )

    service = get_drive_service(request)
    media = MediaIoBaseUpload(
        io.BytesIO(encoded),
        mimetype=payload.mime_type or "text/plain",
        resumable=False,
    )
    try:
        updated = (
            service.files()
            .update(
                fileId=file_id,
                media_body=media,
                fields="id, name, mimeType, size, modifiedTime",
            )
            .execute()
        )
        return {"message": "Content updated", "file": updated}
    except HttpError as exc:
        raise_google_http_error(exc, "Failed to update file content")


@app.patch("/drive/files/{file_id}")
def update_metadata(file_id: str, payload: UpdateMetadataRequest, request: Request):
    service = get_drive_service(request)
    body = {}
    if payload.name is not None:
        clean_name = payload.name.strip()
        if not clean_name:
            raise HTTPException(status_code=400, detail="Name cannot be empty")
        body["name"] = clean_name

    kwargs = {
        "fileId": file_id,
        "body": body,
        "fields": "id, name, mimeType, size, modifiedTime, parents, trashed",
    }
    if payload.add_parent_id:
        kwargs["addParents"] = payload.add_parent_id
    if payload.remove_parent_id:
        kwargs["removeParents"] = payload.remove_parent_id

    try:
        updated = service.files().update(**kwargs).execute()
        return {"message": "Metadata updated", "file": updated}
    except HttpError as exc:
        raise_google_http_error(exc, "Failed to update metadata")


@app.patch("/drive/files/{file_id}/trash")
def trash_or_restore_file(file_id: str, request: Request, trashed: bool = True):
    service = get_drive_service(request)
    try:
        updated = (
            service.files()
            .update(
                fileId=file_id,
                body={"trashed": trashed},
                fields="id, name, trashed",
            )
            .execute()
        )
        action = "moved to Trash" if trashed else "restored from Trash"
        return {"message": f"Item {action}", "file": updated}
    except HttpError as exc:
        raise_google_http_error(exc, "Could not update trash status")


@app.delete("/drive/files/{file_id}")
def delete_file_permanently(file_id: str, request: Request):
    service = get_drive_service(request)
    try:
        service.files().delete(fileId=file_id).execute()
        return {"message": "Item permanently deleted", "id": file_id}
    except HttpError as exc:
        raise_google_http_error(exc, "Permanent delete failed")