import { useEffect, useState } from "react";
import "./index.css";

const API_BASE = "http://127.0.0.1:8000";
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const FOLDER_MIME = "application/vnd.google-apps.folder";
const SHORTCUT_MIME = "application/vnd.google-apps.shortcut";

const TEXT_MIME_PREFIXES = [
  "text/",
  "application/json",
  "application/xml",
  "application/javascript",
];

function isTextEditable(mimeType = "", name = "") {
  const lowerMime = mimeType.toLowerCase();
  const lowerName = name.toLowerCase();
  if (TEXT_MIME_PREFIXES.some((p) => lowerMime.startsWith(p))) return true;
  return /\.(txt|md|py|js|jsx|ts|tsx|css|html|json|csv|yaml|yml|env|log|sql|c|cpp|h|cs)$/i.test(
    lowerName
  );
}

function getBinaryCategory(mimeType = "", name = "") {
  const lowerMime = mimeType.toLowerCase();
  const lowerName = name.toLowerCase();
  if (lowerMime === SHORTCUT_MIME) {
    return "Google Drive Shortcut";
  }
  if (
    /\.(zip|rar|7z|tar|gz|bz2|xz)$/i.test(lowerName) ||
    lowerMime.includes("zip") ||
    lowerMime.includes("compressed")
  ) {
    return "Compressed / Archive File";
  }
  if (
    /\.(ms12|ms11|sch|pcb|dwg|dxf|step|stp|stl|bin|dat|iso)$/i.test(lowerName)
  ) {
    return "Custom / Engineering / Binary File";
  }
  if (lowerMime === "application/octet-stream" || !lowerMime) {
    return "Generic Binary Stream";
  }
  return "Binary / Specialized File";
}

function formatBytes(size) {
  if (size === undefined || size === null || size === "") return "—";
  const num = Number(size);
  if (Number.isNaN(num)) return "—";
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  return `${(num / (1024 * 1024)).toFixed(2)} MB`;
}

function getDriveLink(item) {
  if (!item) return "";
  if (item.webViewLink) return item.webViewLink;
  if (item.mimeType === FOLDER_MIME) {
    return `https://drive.google.com/drive/folders/${encodeURIComponent(item.id)}`;
  }
  return `https://drive.google.com/file/d/${encodeURIComponent(item.id)}/view`;
}

export default function App() {
  const [authenticated, setAuthenticated] = useState(false);
  const [checkingAuth, setCheckingAuth] = useState(true);

  const [viewMode, setViewMode] = useState("drive"); // "drive" | "trash"
  const [breadcrumbs, setBreadcrumbs] = useState([{ id: "root", name: "My Drive" }]);
  const currentFolder = breadcrumbs[breadcrumbs.length - 1];

  const [items, setItems] = useState([]);
  const [loadingItems, setLoadingItems] = useState(false);
  const [selectedId, setSelectedId] = useState(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusBanner, setStatusBanner] = useState(null);

  const [newFolderName, setNewFolderName] = useState("");
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [busyItemId, setBusyItemId] = useState(null);

  // Viewer / editor modal state
  const [activeFile, setActiveFile] = useState(null);
  const [previewMode, setPreviewMode] = useState("text"); // "text" | "pdf" | "image" | "video" | "audio" | "embed" | "binary_summary"
  const [fileContent, setFileContent] = useState("");
  const [mediaBlobUrl, setMediaBlobUrl] = useState(null);
  const [embedUrl, setEmbedUrl] = useState(null);
  const [isEditable, setIsEditable] = useState(false);
  const [savingContent, setSavingContent] = useState(false);
  const [modalLoading, setModalLoading] = useState(false);

  // Rename modal state
  const [renameTarget, setRenameTarget] = useState(null);
  const [renameValue, setRenameValue] = useState("");
  const [savingRename, setSavingRename] = useState(false);

  // Move modal state
  const [moveTarget, setMoveTarget] = useState(null);
  const [availableFolders, setAvailableFolders] = useState([]);
  const [selectedDestFolder, setSelectedDestFolder] = useState("root");
  const [loadingFolders, setLoadingFolders] = useState(false);
  const [movingItem, setMovingItem] = useState(false);

  // Share modal state
  const [shareTarget, setShareTarget] = useState(null);
  const [shareLink, setShareLink] = useState("");
  const [permissions, setPermissions] = useState([]);
  const [loadingShare, setLoadingShare] = useState(false);
  const [shareError, setShareError] = useState("");
  const [shareType, setShareType] = useState("user");
  const [shareEmail, setShareEmail] = useState("");
  const [shareRole, setShareRole] = useState("reader");
  const [submittingShare, setSubmittingShare] = useState(false);
  const [removingPermId, setRemovingPermId] = useState(null);
  const [enablingAnyoneLink, setEnablingAnyoneLink] = useState(false);
  const [quickWhatsAppNumber, setQuickWhatsAppNumber] = useState("");
  const [quickMailTo, setQuickMailTo] = useState("");

  // Version history modal state
  const [versionsTarget, setVersionsTarget] = useState(null);
  const [revisions, setRevisions] = useState([]);
  const [loadingVersions, setLoadingVersions] = useState(false);
  const [versionsError, setVersionsError] = useState("");

  const notify = (type, text) => setStatusBanner({ type, text });

  const loadItems = async (folderId = "root", mode = viewMode) => {
    setLoadingItems(true);
    setSelectedId(null);
    try {
      const queryParams =
        mode === "trash"
          ? `trashed_only=true&page_size=100`
          : `folder_id=${encodeURIComponent(folderId)}&page_size=100`;

      const res = await fetch(`${API_BASE}/drive/items?${queryParams}`, {
        credentials: "include",
      });
      if (res.status === 401) {
        setAuthenticated(false);
        setItems([]);
        return;
      }
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || "Failed to load Drive items");
      }
      const data = await res.json();
      setItems(data.items || []);
    } catch (err) {
      notify("error", err.message);
    } finally {
      setLoadingItems(false);
    }
  };

  useEffect(() => {
    const checkSession = async () => {
      try {
        const res = await fetch(`${API_BASE}/auth/status`, { credentials: "include" });
        const data = await res.json();
        setAuthenticated(Boolean(data.authenticated));
        if (data.authenticated) {
          await loadItems("root", "drive");
        }
      } catch {
        notify(
          "error",
          "Cannot reach backend at http://127.0.0.1:8000. Make sure Uvicorn is running."
        );
      } finally {
        setCheckingAuth(false);
      }
    };
    checkSession();
  }, []);

  useEffect(() => {
    return () => {
      if (mediaBlobUrl) URL.revokeObjectURL(mediaBlobUrl);
    };
  }, [mediaBlobUrl]);

  const switchViewMode = async (nextMode) => {
    setViewMode(nextMode);
    if (nextMode === "drive") {
      await loadItems(currentFolder.id, "drive");
    } else {
      await loadItems(currentFolder.id, "trash");
    }
  };

  const handleLogin = () => {
    window.location.href = `${API_BASE}/auth/login`;
  };

  const handleLogout = async () => {
    await fetch(`${API_BASE}/auth/logout`, { method: "POST", credentials: "include" });
    setAuthenticated(false);
    setItems([]);
    setViewMode("drive");
    setBreadcrumbs([{ id: "root", name: "My Drive" }]);
    notify("info", "Logged out of Google Drive session.");
  };

  const openFolder = async (folder) => {
    if (viewMode === "trash") return;
    const nextCrumbs = [...breadcrumbs, { id: folder.id, name: folder.name }];
    setBreadcrumbs(nextCrumbs);
    await loadItems(folder.id, "drive");
  };

  const jumpToBreadcrumb = async (index) => {
    setViewMode("drive");
    const nextCrumbs = breadcrumbs.slice(0, index + 1);
    setBreadcrumbs(nextCrumbs);
    await loadItems(nextCrumbs[nextCrumbs.length - 1].id, "drive");
  };

  const closeModal = () => {
    if (mediaBlobUrl) URL.revokeObjectURL(mediaBlobUrl);
    setMediaBlobUrl(null);
    setEmbedUrl(null);
    setActiveFile(null);
    setFileContent("");
    setIsEditable(false);
    setPreviewMode("text");
  };

  const openFileViewer = async (file) => {
    if (file.mimeType === FOLDER_MIME && viewMode === "drive") {
      await openFolder(file);
      return;
    }

    if (mediaBlobUrl) URL.revokeObjectURL(mediaBlobUrl);
    setMediaBlobUrl(null);
    setEmbedUrl(`https://drive.google.com/file/d/${encodeURIComponent(file.id)}/preview`);
    setActiveFile(file);
    setFileContent("");
    setIsEditable(false);
    setModalLoading(true);

    const mime = file.mimeType || "";
    const lowerName = file.name.toLowerCase();

    try {
      if (mime === SHORTCUT_MIME) {
        setPreviewMode("binary_summary");
        return;
      }

      if (
        mime === "application/pdf" ||
        lowerName.endsWith(".pdf") ||
        mime === "application/vnd.google-apps.presentation"
      ) {
        const endpoint =
          mime === "application/vnd.google-apps.presentation"
            ? `${API_BASE}/drive/files/${encodeURIComponent(file.id)}/export?export_mime=application/pdf`
            : `${API_BASE}/drive/files/${encodeURIComponent(file.id)}/content`;
        const res = await fetch(endpoint, { credentials: "include" });
        if (!res.ok) throw new Error("Could not load PDF preview");
        const rawBlob = await res.blob();
        const pdfBlob = new Blob([rawBlob], { type: "application/pdf" });
        setMediaBlobUrl(URL.createObjectURL(pdfBlob));
        setPreviewMode("pdf");
        return;
      }

      if (mime === "application/vnd.google-apps.document") {
        const res = await fetch(
          `${API_BASE}/drive/files/${encodeURIComponent(file.id)}/export?export_mime=text/plain`,
          { credentials: "include" }
        );
        if (!res.ok) throw new Error("Could not export Google Doc preview");
        setFileContent(await res.text());
        setPreviewMode("text");
        return;
      }

      if (mime === "application/vnd.google-apps.spreadsheet") {
        const res = await fetch(
          `${API_BASE}/drive/files/${encodeURIComponent(file.id)}/export?export_mime=text/csv`,
          { credentials: "include" }
        );
        if (!res.ok) throw new Error("Could not export Google Sheet preview");
        setFileContent(await res.text());
        setPreviewMode("text");
        return;
      }

      if (mime.startsWith("image/")) {
        const res = await fetch(
          `${API_BASE}/drive/files/${encodeURIComponent(file.id)}/content`,
          { credentials: "include" }
        );
        if (!res.ok) throw new Error("Could not load image preview");
        const blob = await res.blob();
        setMediaBlobUrl(URL.createObjectURL(blob));
        setPreviewMode("image");
        return;
      }

      if (mime.startsWith("video/") || /\.(mp4|webm|ogg|mov)$/i.test(lowerName)) {
        const res = await fetch(
          `${API_BASE}/drive/files/${encodeURIComponent(file.id)}/content`,
          { credentials: "include" }
        );
        if (!res.ok) throw new Error("Could not load video preview");
        const blob = await res.blob();
        setMediaBlobUrl(URL.createObjectURL(blob));
        setPreviewMode("video");
        return;
      }

      if (mime.startsWith("audio/") || /\.(mp3|wav|m4a|aac|flac)$/i.test(lowerName)) {
        const res = await fetch(
          `${API_BASE}/drive/files/${encodeURIComponent(file.id)}/content`,
          { credentials: "include" }
        );
        if (!res.ok) throw new Error("Could not load audio preview");
        const blob = await res.blob();
        setMediaBlobUrl(URL.createObjectURL(blob));
        setPreviewMode("audio");
        return;
      }

      if (isTextEditable(mime, file.name)) {
        const res = await fetch(
          `${API_BASE}/drive/files/${encodeURIComponent(file.id)}/content`,
          { credentials: "include" }
        );
        if (!res.ok) throw new Error("Could not load file content");
        setFileContent(await res.text());
        setIsEditable(true);
        setPreviewMode("text");
        return;
      }

      const previewRes = await fetch(
        `${API_BASE}/drive/files/${encodeURIComponent(file.id)}/preview`,
        { credentials: "include" }
      );
      if (previewRes.ok) {
        const data = await previewRes.json();
        if (data.embed_url) setEmbedUrl(data.embed_url);
        if (data.mode === "text") {
          setFileContent(data.content);
          setPreviewMode("text");
          return;
        }
      }

      setPreviewMode("binary_summary");
    } catch (err) {
      setFileContent(`Error: ${err.message}`);
      setPreviewMode("text");
    } finally {
      setModalLoading(false);
    }
  };

  const handleViewAsText = async (file) => {
    if (!file) return;
    if (file.mimeType === SHORTCUT_MIME) {
      setFileContent(
        "This item is a Google Drive shortcut and does not have direct text content. Click 'Open in Google Drive' to open its target."
      );
      setIsEditable(false);
      setPreviewMode("text");
      return;
    }

    setModalLoading(true);
    try {
      const isGoogleDoc = file.mimeType === "application/vnd.google-apps.document";
      const isGoogleSheet = file.mimeType === "application/vnd.google-apps.spreadsheet";
      const isGoogleSlides = file.mimeType === "application/vnd.google-apps.presentation";
      const endpoint = isGoogleDoc
        ? `${API_BASE}/drive/files/${encodeURIComponent(file.id)}/export?export_mime=text/plain`
        : isGoogleSheet
          ? `${API_BASE}/drive/files/${encodeURIComponent(file.id)}/export?export_mime=text/csv`
          : isGoogleSlides
            ? `${API_BASE}/drive/files/${encodeURIComponent(file.id)}/export?export_mime=text/plain`
            : `${API_BASE}/drive/files/${encodeURIComponent(file.id)}/content`;

      const res = await fetch(endpoint, { credentials: "include" });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || "Could not read file as text");
      }
      const text = await res.text();
      setFileContent(text || "(Empty file)");
      setIsEditable(false);
      setPreviewMode("text");
    } catch (err) {
      setFileContent(`Error reading as text: ${err.message}`);
      setIsEditable(false);
      setPreviewMode("text");
    } finally {
      setModalLoading(false);
    }
  };

  const handleDownloadFile = async (file) => {
    try {
      if (file.mimeType === SHORTCUT_MIME) {
        const linkUrl = getDriveLink(file);
        if (linkUrl) {
          window.open(linkUrl, "_blank", "noopener,noreferrer");
          notify("info", `Opened shortcut "${file.name}" in Google Drive.`);
          return;
        }
        throw new Error("Shortcuts cannot be downloaded directly.");
      }

      const isGoogleDoc = file.mimeType === "application/vnd.google-apps.document";
      const isGoogleSheet = file.mimeType === "application/vnd.google-apps.spreadsheet";
      const isGoogleSlides = file.mimeType === "application/vnd.google-apps.presentation";

      let url = `${API_BASE}/drive/files/${encodeURIComponent(file.id)}/content`;
      let suggestedName = file.name;

      if (isGoogleDoc) {
        url = `${API_BASE}/drive/files/${encodeURIComponent(file.id)}/export?export_mime=text/plain`;
        if (!suggestedName.toLowerCase().endsWith(".txt")) suggestedName += ".txt";
      } else if (isGoogleSheet) {
        url = `${API_BASE}/drive/files/${encodeURIComponent(file.id)}/export?export_mime=text/csv`;
        if (!suggestedName.toLowerCase().endsWith(".csv")) suggestedName += ".csv";
      } else if (isGoogleSlides) {
        url = `${API_BASE}/drive/files/${encodeURIComponent(file.id)}/export?export_mime=application/pdf`;
        if (!suggestedName.toLowerCase().endsWith(".pdf")) suggestedName += ".pdf";
      }

      const res = await fetch(url, { credentials: "include" });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || "Download failed");
      }

      const blob = await res.blob();
      const downloadUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = downloadUrl;
      link.download = suggestedName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(downloadUrl);
      notify("success", `Downloaded "${suggestedName}".`);
    } catch (err) {
      notify("error", err.message);
    }
  };

  const handleSaveContent = async () => {
    if (!activeFile) return;
    setSavingContent(true);
    try {
      const res = await fetch(
        `${API_BASE}/drive/files/${encodeURIComponent(activeFile.id)}/content`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({
            content: fileContent,
            mime_type: activeFile.mimeType || "text/plain",
          }),
        }
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || "Failed to save file content");
      }
      notify("success", `Saved changes to "${activeFile.name}".`);
      await loadItems(currentFolder.id, viewMode);
    } catch (err) {
      notify("error", err.message);
    } finally {
      setSavingContent(false);
    }
  };

  const handleCreateFolder = async (e) => {
    e.preventDefault();
    const trimmed = newFolderName.trim();
    if (!trimmed) {
      notify("error", "Please enter a folder name first.");
      return;
    }

    setCreatingFolder(true);
    try {
      const res = await fetch(`${API_BASE}/drive/folders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ name: trimmed, parent_id: currentFolder.id }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || "Could not create folder");
      }
      setNewFolderName("");
      notify("success", `Created folder "${trimmed}".`);
      await loadItems(currentFolder.id, "drive");
    } catch (err) {
      notify("error", err.message);
    } finally {
      setCreatingFolder(false);
    }
  };

  const handleUploadChange = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    if (file.size > MAX_UPLOAD_BYTES) {
      notify("error", `"${file.name}" exceeds the 10 MB upload limit.`);
      return;
    }

    setUploading(true);
    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("folder_id", currentFolder.id);

      const res = await fetch(`${API_BASE}/drive/upload`, {
        method: "POST",
        credentials: "include",
        body: formData,
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || "Upload failed");
      }
      notify("success", `Uploaded "${file.name}" to ${currentFolder.name}.`);
      await loadItems(currentFolder.id, "drive");
    } catch (err) {
      notify("error", err.message);
    } finally {
      setUploading(false);
    }
  };

  const handleRenameSubmit = async (e) => {
    e.preventDefault();
    if (!renameTarget || !renameValue.trim()) return;
    setSavingRename(true);
    try {
      const res = await fetch(
        `${API_BASE}/drive/files/${encodeURIComponent(renameTarget.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ name: renameValue.trim() }),
        }
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || "Rename failed");
      }
      notify("success", `Renamed to "${renameValue.trim()}".`);
      setRenameTarget(null);
      setRenameValue("");
      await loadItems(currentFolder.id, viewMode);
    } catch (err) {
      notify("error", err.message);
    } finally {
      setSavingRename(false);
    }
  };

  const openMoveModal = async (item) => {
    setMoveTarget(item);
    setSelectedDestFolder("root");
    setLoadingFolders(true);
    try {
      const res = await fetch(`${API_BASE}/drive/folders?page_size=100`, {
        credentials: "include",
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || "Could not load folders");
      }
      const data = await res.json();
      const filtered = (data.folders || []).filter((f) => f.id !== item.id);
      setAvailableFolders(filtered);
      const currentParent = item.parents?.[0];
      if (
        currentParent &&
        (currentParent === "root" || filtered.some((f) => f.id === currentParent))
      ) {
        setSelectedDestFolder(currentParent);
      }
    } catch (err) {
      notify("error", err.message);
    } finally {
      setLoadingFolders(false);
    }
  };

  const handleMoveSubmit = async (e) => {
    e.preventDefault();
    if (!moveTarget) return;
    setMovingItem(true);
    try {
      const prevParents = (moveTarget.parents || []).filter((p) => p !== selectedDestFolder);
      const res = await fetch(
        `${API_BASE}/drive/files/${encodeURIComponent(moveTarget.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({
            add_parent_id: selectedDestFolder,
            remove_parent_id: prevParents.length > 0 ? prevParents.join(",") : null,
          }),
        }
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || "Could not move item");
      }
      const destLabel =
        selectedDestFolder === "root"
          ? "My Drive"
          : availableFolders.find((f) => f.id === selectedDestFolder)?.name || "selected folder";
      notify("success", `Moved "${moveTarget.name}" to ${destLabel}.`);
      setMoveTarget(null);
      await loadItems(currentFolder.id, viewMode);
    } catch (err) {
      notify("error", err.message);
    } finally {
      setMovingItem(false);
    }
  };

  const handleTrashOrRestore = async (item, trashed) => {
    setBusyItemId(item.id);
    try {
      const res = await fetch(
        `${API_BASE}/drive/files/${encodeURIComponent(item.id)}/trash?trashed=${trashed}`,
        {
          method: "PATCH",
          credentials: "include",
        }
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || "Could not update trash status");
      }
      notify(
        "success",
        trashed ? `Moved "${item.name}" to Trash.` : `Restored "${item.name}" from Trash.`
      );
      await loadItems(currentFolder.id, viewMode);
    } catch (err) {
      notify("error", err.message);
    } finally {
      setBusyItemId(null);
    }
  };

  const handlePermanentDelete = async (item) => {
    const confirmed = window.confirm(
      `Permanently delete "${item.name}"? This cannot be undone.`
    );
    if (!confirmed) return;

    setBusyItemId(item.id);
    try {
      const res = await fetch(
        `${API_BASE}/drive/files/${encodeURIComponent(item.id)}`,
        {
          method: "DELETE",
          credentials: "include",
        }
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || "Permanent delete failed");
      }
      notify("success", `Permanently deleted "${item.name}".`);
      await loadItems(currentFolder.id, viewMode);
    } catch (err) {
      notify("error", err.message);
    } finally {
      setBusyItemId(null);
    }
  };

  const loadPermissions = async (fileId, fallbackItem = null) => {
    setLoadingShare(true);
    setShareError("");
    try {
      const res = await fetch(
        `${API_BASE}/drive/files/${encodeURIComponent(fileId)}/permissions`,
        { credentials: "include" }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.detail || "Could not load permissions");
      }
      setPermissions(data.permissions || []);
      setShareLink(data.webViewLink || getDriveLink(fallbackItem));
    } catch (err) {
      setShareError(err.message);
      setShareLink(getDriveLink(fallbackItem));
    } finally {
      setLoadingShare(false);
    }
  };

  const openShareModal = async (item) => {
    setShareTarget(item);
    setShareLink(getDriveLink(item));
    setShareType("user");
    setShareEmail("");
    setQuickMailTo("");
    setQuickWhatsAppNumber("");
    setShareRole("reader");
    setShareError("");
    setPermissions([]);
    await loadPermissions(item.id, item);
  };

  const handleAddPermission = async (e) => {
    e.preventDefault();
    if (!shareTarget) return;
    const cleanEmail = shareEmail.trim();
    if (shareType === "user" && !cleanEmail) {
      setShareError("Please enter an email address.");
      return;
    }

    setSubmittingShare(true);
    setShareError("");
    try {
      const res = await fetch(
        `${API_BASE}/drive/files/${encodeURIComponent(shareTarget.id)}/permissions`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({
            type: shareType,
            email: shareType === "user" ? cleanEmail : null,
            role: shareRole,
            send_notification: true,
          }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.detail || "Could not add permission");
      }
      if (shareType === "user" && cleanEmail && !quickMailTo.trim()) {
        setQuickMailTo(cleanEmail);
      }
      if (data.webViewLink) setShareLink(data.webViewLink);
      setShareEmail("");
      notify("success", `Updated sharing for "${shareTarget.name}".`);
      await loadPermissions(shareTarget.id, shareTarget);
    } catch (err) {
      setShareError(err.message);
    } finally {
      setSubmittingShare(false);
    }
  };

  const handleEnableAnyoneLink = async () => {
    if (!shareTarget) return;
    setEnablingAnyoneLink(true);
    setShareError("");
    try {
      const res = await fetch(
        `${API_BASE}/drive/files/${encodeURIComponent(shareTarget.id)}/permissions`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({
            type: "anyone",
            role: shareRole || "reader",
            send_notification: false,
          }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.detail || "Could not enable link sharing");
      }
      if (data.webViewLink) setShareLink(data.webViewLink);
      notify("success", `Anyone with the link can now view "${shareTarget.name}".`);
      await loadPermissions(shareTarget.id, shareTarget);
    } catch (err) {
      setShareError(err.message);
    } finally {
      setEnablingAnyoneLink(false);
    }
  };

  const handleRemovePermission = async (permissionId) => {
    if (!shareTarget) return;
    setRemovingPermId(permissionId);
    setShareError("");
    try {
      const res = await fetch(
        `${API_BASE}/drive/files/${encodeURIComponent(
          shareTarget.id
        )}/permissions/${encodeURIComponent(permissionId)}`,
        {
          method: "DELETE",
          credentials: "include",
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.detail || "Could not remove permission");
      }
      notify("success", "Removed access permission.");
      await loadPermissions(shareTarget.id, shareTarget);
    } catch (err) {
      setShareError(err.message);
    } finally {
      setRemovingPermId(null);
    }
  };

  const handleCopyShareLink = async () => {
    const link = shareLink || getDriveLink(shareTarget);
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      notify("success", "Copied Google Drive share link to clipboard.");
    } catch {
      notify("info", `Share link: ${link}`);
    }
  };

  const handleShareViaWhatsApp = () => {
    if (!shareTarget) return;
    const link = shareLink || getDriveLink(shareTarget);
    const message = `Sharing document "${shareTarget.name}" with you via Google Drive:\n${link}`;
    const cleanPhone = quickWhatsAppNumber.replace(/[^\d]/g, "");
    const waUrl = cleanPhone
      ? `https://wa.me/${encodeURIComponent(cleanPhone)}?text=${encodeURIComponent(message)}`
      : `https://wa.me/?text=${encodeURIComponent(message)}`;
    window.open(waUrl, "_blank", "noopener,noreferrer");
  };

  const handleShareViaEmail = () => {
    if (!shareTarget) return;
    const link = shareLink || getDriveLink(shareTarget);
    const subject = `Shared Document: ${shareTarget.name}`;
    const body = `Hi,\n\nI'm sharing "${shareTarget.name}" with you on Google Drive:\n${link}\n`;
    const toPart = encodeURIComponent(quickMailTo.trim());
    const mailtoUrl = `mailto:${toPart}?subject=${encodeURIComponent(
      subject
    )}&body=${encodeURIComponent(body)}`;
    window.location.href = mailtoUrl;
  };

  const openVersionsModal = async (item) => {
    setVersionsTarget(item);
    setRevisions([]);
    setVersionsError("");
    setLoadingVersions(true);
    try {
      const res = await fetch(
        `${API_BASE}/drive/files/${encodeURIComponent(item.id)}/revisions`,
        { credentials: "include" }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.detail || "Could not load version history");
      }
      setRevisions(data.revisions || []);
    } catch (err) {
      setVersionsError(err.message);
    } finally {
      setLoadingVersions(false);
    }
  };

  const handleDownloadRevision = async (file, revisionId) => {
    try {
      const res = await fetch(
        `${API_BASE}/drive/files/${encodeURIComponent(
          file.id
        )}/revisions/${encodeURIComponent(revisionId)}/content`,
        { credentials: "include" }
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || "Could not download revision");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `rev_${revisionId}_${file.name}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      notify("success", `Downloaded revision ${revisionId} of "${file.name}".`);
    } catch (err) {
      notify("error", err.message);
    }
  };

  const filteredItems = items.filter((item) =>
    item.name.toLowerCase().includes(searchQuery.trim().toLowerCase())
  );

  if (checkingAuth) {
    return (
      <div className="shell">
        <div className="auth-card">
          <h2>Checking Google Drive session...</h2>
        </div>
      </div>
    );
  }

  if (!authenticated) {
    return (
      <div className="shell">
        <div className="auth-card">
          <span className="badge">Local Dev · FastAPI + React</span>
          <h1>Custom Google Drive Manager</h1>
          <p>
            Sign in with your test Google account to browse folders, preview and edit files, manage
            permissions and versions, move items, restore from Trash, and upload files up to 10 MB.
          </p>
          {statusBanner && (
            <div className={`banner ${statusBanner.type}`}>{statusBanner.text}</div>
          )}
          <button className="btn primary" onClick={handleLogin}>
            Sign in with Google
          </button>
        </div>
      </div>
    );
  }

  const isNativeGoogleOrShortcut =
    activeFile?.mimeType === SHORTCUT_MIME ||
    activeFile?.mimeType?.startsWith("application/vnd.google-apps.");

  const hasAnyonePermission = permissions.some((p) => p.type === "anyone");

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-dot" />
          <strong>Custom Drive</strong>
          <div className="view-toggle">
            <button
              className={`tab-btn ${viewMode === "drive" ? "active" : ""}`}
              onClick={() => switchViewMode("drive")}
            >
              My Drive
            </button>
            <button
              className={`tab-btn ${viewMode === "trash" ? "active" : ""}`}
              onClick={() => switchViewMode("trash")}
            >
              Trash
            </button>
          </div>
        </div>

        <input
          className="search-input"
          type="search"
          placeholder="Filter files and folders in this view..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
        />

        <div className="topbar-actions">
          <button className="btn ghost" onClick={() => loadItems(currentFolder.id, viewMode)}>
            Refresh
          </button>
          <button className="btn danger-outline" onClick={handleLogout}>
            Logout
          </button>
        </div>
      </header>

      {statusBanner && (
        <div className={`banner ${statusBanner.type}`}>
          <span>{statusBanner.text}</span>
          <button className="banner-close" onClick={() => setStatusBanner(null)}>
            ×
          </button>
        </div>
      )}

      <section className="toolbar">
        {viewMode === "drive" ? (
          <nav className="breadcrumbs" aria-label="Breadcrumb">
            {breadcrumbs.map((crumb, idx) => (
              <span key={crumb.id} className="crumb-group">
                <button
                  className={`crumb-btn ${idx === breadcrumbs.length - 1 ? "active" : ""}`}
                  onClick={() => jumpToBreadcrumb(idx)}
                >
                  {crumb.name}
                </button>
                {idx < breadcrumbs.length - 1 && <span className="crumb-sep">/</span>}
              </span>
            ))}
          </nav>
        ) : (
          <div className="trash-header-note">
            <strong>Trash</strong>
            <span className="muted small">
              Items here stay in Drive Trash until restored or permanently deleted.
            </span>
          </div>
        )}

        {viewMode === "drive" && (
          <div className="toolbar-controls">
            <form className="folder-form" onSubmit={handleCreateFolder}>
              <input
                type="text"
                placeholder="New folder name..."
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                disabled={creatingFolder}
              />
              <button className="btn secondary" type="submit" disabled={creatingFolder}>
                {creatingFolder ? "Creating..." : "+ Folder"}
              </button>
            </form>

            <label className="btn primary upload-label">
              {uploading ? "Uploading..." : "Upload (Max 10 MB)"}
              <input type="file" hidden disabled={uploading} onChange={handleUploadChange} />
            </label>
          </div>
        )}
      </section>

      <main className="table-wrap">
        <p className="hint">
          {viewMode === "drive" ? (
            <>
              Tip: Click a row to select it, or <strong>double-click / double-tap</strong> to open a
              folder or preview/edit a file without downloading.
            </>
          ) : (
            <>
              Tip: Click <strong>Restore</strong> to bring an item back to Drive, or{" "}
              <strong>Delete</strong> to remove it permanently.
            </>
          )}
        </p>

        {loadingItems ? (
          <div className="empty-state">Loading Drive items...</div>
        ) : filteredItems.length === 0 ? (
          <div className="empty-state">
            {viewMode === "trash"
              ? "Trash is empty."
              : `No items found in ${currentFolder.name}.`}
          </div>
        ) : (
          <table className="drive-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Type</th>
                <th>Size</th>
                <th>Modified</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredItems.map((item) => {
                const isFolder = item.mimeType === FOLDER_MIME;
                const isSelected = selectedId === item.id;
                const isBusy = busyItemId === item.id;
                return (
                  <tr
                    key={item.id}
                    className={isSelected ? "selected" : ""}
                    onClick={() => setSelectedId(item.id)}
                    onDoubleClick={() => openFileViewer(item)}
                  >
                    <td className="name-cell">
                      <span className="item-icon">{isFolder ? "📁" : "📄"}</span>
                      <span className="item-name">{item.name}</span>
                    </td>
                    <td className="muted">
                      {isFolder
                        ? "Folder"
                        : item.mimeType?.replace("application/vnd.google-apps.", "") || "File"}
                    </td>
                    <td className="muted">{isFolder ? "—" : formatBytes(item.size)}</td>
                    <td className="muted">
                      {item.modifiedTime ? new Date(item.modifiedTime).toLocaleString() : "—"}
                    </td>
                    <td className="actions-cell" onClick={(e) => e.stopPropagation()}>
                      {viewMode === "drive" ? (
                        <>
                          <button
                            className="mini-btn"
                            type="button"
                            disabled={isBusy}
                            onClick={() => openFileViewer(item)}
                          >
                            {isFolder ? "Open" : "View / Edit"}
                          </button>
                          <button
                            className="mini-btn"
                            type="button"
                            disabled={isBusy}
                            onClick={() => openMoveModal(item)}
                          >
                            Move
                          </button>
                          <button
                            className="mini-btn"
                            type="button"
                            disabled={isBusy}
                            onClick={() => openShareModal(item)}
                          >
                            Share
                          </button>
                          {!isFolder && (
                            <button
                              className="mini-btn"
                              type="button"
                              disabled={isBusy}
                              onClick={() => openVersionsModal(item)}
                            >
                              Versions
                            </button>
                          )}
                          <button
                            className="mini-btn"
                            type="button"
                            disabled={isBusy}
                            onClick={() => {
                              setRenameTarget(item);
                              setRenameValue(item.name);
                            }}
                          >
                            Rename
                          </button>
                          <button
                            className="mini-btn warn"
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleTrashOrRestore(item, true)}
                          >
                            {isBusy ? "..." : "Trash"}
                          </button>
                          <button
                            className="mini-btn danger"
                            type="button"
                            disabled={isBusy}
                            onClick={() => handlePermanentDelete(item)}
                          >
                            Delete
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            className="mini-btn restore"
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleTrashOrRestore(item, false)}
                          >
                            {isBusy ? "..." : "Restore"}
                          </button>
                          <button
                            className="mini-btn danger"
                            type="button"
                            disabled={isBusy}
                            onClick={() => handlePermanentDelete(item)}
                          >
                            Delete
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </main>

      {activeFile && (
        <div className="modal-backdrop" onClick={closeModal}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div>
                <h3>{activeFile.name}</h3>
                <span className="muted small">{activeFile.mimeType}</span>
              </div>
              <div className="topbar-actions">
                {previewMode !== "text" && activeFile.mimeType !== SHORTCUT_MIME && (
                  <button
                    className="btn ghost"
                    type="button"
                    onClick={() => handleViewAsText(activeFile)}
                  >
                    View as Text
                  </button>
                )}
                {embedUrl && previewMode !== "embed" && (
                  <button className="btn ghost" type="button" onClick={() => setPreviewMode("embed")}>
                    Drive Embed View
                  </button>
                )}
                {previewMode === "binary_summary" && (
                  <button
                    className="btn ghost"
                    type="button"
                    onClick={() => setPreviewMode("binary_summary")}
                  >
                    File Summary
                  </button>
                )}
                <button className="btn ghost" type="button" onClick={() => openShareModal(activeFile)}>
                  Share
                </button>
                <button
                  className="btn ghost"
                  type="button"
                  onClick={() => openVersionsModal(activeFile)}
                >
                  Versions
                </button>
                <button className="btn ghost" type="button" onClick={closeModal}>
                  Close
                </button>
              </div>
            </div>

            <div className="modal-body">
              {modalLoading ? (
                <p className="empty-state">Loading preview...</p>
              ) : previewMode === "pdf" && mediaBlobUrl ? (
                <iframe className="doc-frame" src={mediaBlobUrl} title={activeFile.name} />
              ) : previewMode === "image" && mediaBlobUrl ? (
                <div className="image-preview">
                  <img src={mediaBlobUrl} alt={activeFile.name} />
                </div>
              ) : previewMode === "video" && mediaBlobUrl ? (
                <video className="media-player" src={mediaBlobUrl} controls autoPlay />
              ) : previewMode === "audio" && mediaBlobUrl ? (
                <div className="audio-wrap">
                  <audio src={mediaBlobUrl} controls autoPlay />
                </div>
              ) : previewMode === "embed" && embedUrl ? (
                <iframe
                  className="doc-frame"
                  src={embedUrl}
                  title={activeFile.name}
                  allow="autoplay"
                />
              ) : previewMode === "binary_summary" ? (
                <div className="binary-card">
                  <span className="badge">
                    {getBinaryCategory(activeFile.mimeType, activeFile.name)}
                  </span>
                  <h4>{activeFile.name}</h4>
                  <p className="muted">
                    {activeFile.mimeType === SHORTCUT_MIME
                      ? "This item is a Google Drive shortcut rather than a standalone file. Open it in Google Drive to view its linked target."
                      : "This file is a non-text binary or specialized format that cannot be rendered directly in a browser preview. You can download it to open in its native application, inspect raw UTF-8 text for debugging, or open it in Google Drive."}
                  </p>
                  <div className="summary-grid">
                    <div className="summary-box">
                      <span className="muted small">MIME Type</span>
                      <strong>{activeFile.mimeType || "application/octet-stream"}</strong>
                    </div>
                    <div className="summary-box">
                      <span className="muted small">File Size</span>
                      <strong>{formatBytes(activeFile.size)}</strong>
                    </div>
                    <div className="summary-box">
                      <span className="muted small">Last Modified</span>
                      <strong>
                        {activeFile.modifiedTime
                          ? new Date(activeFile.modifiedTime).toLocaleString()
                          : "—"}
                      </strong>
                    </div>
                  </div>
                </div>
              ) : isEditable ? (
                <textarea
                  className="code-editor"
                  value={fileContent}
                  onChange={(e) => setFileContent(e.target.value)}
                />
              ) : (
                <pre className="readonly-preview">{fileContent}</pre>
              )}
            </div>

            <div className="modal-footer">
              {activeFile.webViewLink && (
                <a
                  className="btn ghost"
                  href={activeFile.webViewLink}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open in Google Drive
                </a>
              )}
              {!isNativeGoogleOrShortcut && (
                <a
                  className="btn secondary"
                  href={`${API_BASE}/drive/files/${encodeURIComponent(activeFile.id)}/content`}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open Raw
                </a>
              )}
              <button
                className="btn secondary"
                type="button"
                onClick={() => handleDownloadFile(activeFile)}
              >
                Download
              </button>
              {isEditable && previewMode === "text" && (
                <button
                  className="btn primary"
                  type="button"
                  disabled={savingContent}
                  onClick={handleSaveContent}
                >
                  {savingContent ? "Saving..." : "Save Changes to Drive"}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {moveTarget && (
        <div className="modal-backdrop" onClick={() => setMoveTarget(null)}>
          <div className="modal small-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>Move "{moveTarget.name}"</h3>
              <button className="btn ghost" type="button" onClick={() => setMoveTarget(null)}>
                Close
              </button>
            </div>
            <form onSubmit={handleMoveSubmit} className="rename-form">
              <label className="muted small" htmlFor="dest-folder-select">
                Choose destination folder:
              </label>
              {loadingFolders ? (
                <p className="muted small">Loading folders...</p>
              ) : (
                <select
                  id="dest-folder-select"
                  className="folder-select"
                  value={selectedDestFolder}
                  onChange={(e) => setSelectedDestFolder(e.target.value)}
                >
                  <option value="root">My Drive (Root)</option>
                  {availableFolders.map((folder) => (
                    <option key={folder.id} value={folder.id}>
                      📁 {folder.name}
                    </option>
                  ))}
                </select>
              )}
              <div className="modal-footer">
                <button className="btn primary" type="submit" disabled={movingItem || loadingFolders}>
                  {movingItem ? "Moving..." : "Move Here"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {renameTarget && (
        <div className="modal-backdrop" onClick={() => setRenameTarget(null)}>
          <div className="modal small-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>Rename Item</h3>
              <button className="btn ghost" type="button" onClick={() => setRenameTarget(null)}>
                Close
              </button>
            </div>
            <form onSubmit={handleRenameSubmit} className="rename-form">
              <input
                type="text"
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
                disabled={savingRename}
                autoFocus
              />
              <div className="modal-footer">
                <button className="btn primary" type="submit" disabled={savingRename}>
                  {savingRename ? "Saving..." : "Save Name"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {shareTarget && (
        <div className="modal-backdrop" onClick={() => setShareTarget(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div>
                <h3>Share "{shareTarget.name}"</h3>
                <span className="muted small">
                  Manage Drive access permissions &amp; send via WhatsApp or Email
                </span>
              </div>
              <button className="btn ghost" type="button" onClick={() => setShareTarget(null)}>
                Close
              </button>
            </div>

            <div className="modal-body">
              {shareError && (
                <div className="banner error" style={{ marginBottom: "12px" }}>
                  <span>{shareError}</span>
                </div>
              )}

              <div className="share-channel-card">
                <div className="share-channel-top">
                  <div>
                    <strong>Send Link via WhatsApp or Email</strong>
                    <div className="muted small">
                      {hasAnyonePermission
                        ? "Anyone with the link can open this item."
                        : "Make sure the recipient has access or enable link access below."}
                    </div>
                  </div>
                  {!hasAnyonePermission && (
                    <button
                      className="btn secondary"
                      type="button"
                      disabled={enablingAnyoneLink}
                      onClick={handleEnableAnyoneLink}
                    >
                      {enablingAnyoneLink ? "Enabling..." : "Enable Anyone-with-Link"}
                    </button>
                  )}
                </div>

                <div className="share-link-row">
                  <input
                    className="link-readonly-input"
                    type="text"
                    readOnly
                    value={shareLink || getDriveLink(shareTarget)}
                  />
                  <button className="btn ghost" type="button" onClick={handleCopyShareLink}>
                    Copy Link
                  </button>
                </div>

                <div className="channel-inputs-grid">
                  <div className="channel-box">
                    <label className="muted small" htmlFor="wa-phone-input">
                      WhatsApp Phone (optional, with country code)
                    </label>
                    <input
                      id="wa-phone-input"
                      type="tel"
                      placeholder="e.g. 919876543210"
                      value={quickWhatsAppNumber}
                      onChange={(e) => setQuickWhatsAppNumber(e.target.value)}
                    />
                    <button
                      className="btn whatsapp-btn"
                      type="button"
                      onClick={handleShareViaWhatsApp}
                    >
                      Share on WhatsApp
                    </button>
                  </div>

                  <div className="channel-box">
                    <label className="muted small" htmlFor="mail-to-input">
                      Recipient Email (optional)
                    </label>
                    <input
                      id="mail-to-input"
                      type="email"
                      placeholder="recipient@example.com"
                      value={quickMailTo}
                      onChange={(e) => setQuickMailTo(e.target.value)}
                    />
                    <button
                      className="btn primary"
                      type="button"
                      onClick={handleShareViaEmail}
                    >
                      Share via Mail
                    </button>
                  </div>
                </div>
              </div>

              <h4 className="section-title">Grant Access Permission</h4>
              <form className="share-form" onSubmit={handleAddPermission}>
                <select
                  value={shareType}
                  onChange={(e) => {
                    setShareType(e.target.value);
                    setShareError("");
                  }}
                >
                  <option value="user">Specific User (Email)</option>
                  <option value="anyone">Anyone with link</option>
                </select>

                {shareType === "user" && (
                  <input
                    type="email"
                    placeholder="collaborator@example.com"
                    value={shareEmail}
                    onChange={(e) => setShareEmail(e.target.value)}
                    required
                  />
                )}

                <select
                  value={shareRole}
                  onChange={(e) => setShareRole(e.target.value)}
                >
                  <option value="reader">Viewer (reader)</option>
                  <option value="commenter">Commenter (commenter)</option>
                  <option value="writer">Editor (writer)</option>
                </select>

                <button className="btn primary" type="submit" disabled={submittingShare}>
                  {submittingShare ? "Adding..." : "Add Access"}
                </button>
              </form>

              <h4 className="section-title">Current Permissions</h4>
              {loadingShare ? (
                <p className="empty-state">Loading permissions...</p>
              ) : permissions.length === 0 ? (
                <p className="muted small">No permissions returned.</p>
              ) : (
                <ul className="meta-list">
                  {permissions.map((perm) => (
                    <li key={perm.id} className="meta-row">
                      <div>
                        <strong>
                          {perm.emailAddress ||
                            perm.displayName ||
                            (perm.type === "anyone" ? "Anyone with the link" : perm.type)}
                        </strong>
                        <span className="muted small">
                          {" "}
                          · {perm.type} · <b>{perm.role}</b>
                        </span>
                      </div>
                      {perm.role !== "owner" && (
                        <button
                          className="mini-btn danger"
                          type="button"
                          disabled={removingPermId === perm.id}
                          onClick={() => handleRemovePermission(perm.id)}
                        >
                          {removingPermId === perm.id ? "Removing..." : "Remove"}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}

      {versionsTarget && (
        <div className="modal-backdrop" onClick={() => setVersionsTarget(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div>
                <h3>Version History · {versionsTarget.name}</h3>
                <span className="muted small">Inspect or download file revisions</span>
              </div>
              <button className="btn ghost" type="button" onClick={() => setVersionsTarget(null)}>
                Close
              </button>
            </div>

            <div className="modal-body">
              {loadingVersions ? (
                <p className="empty-state">Loading version history...</p>
              ) : versionsError ? (
                <div className="banner error">{versionsError}</div>
              ) : revisions.length === 0 ? (
                <p className="empty-state">No revisions found for this file.</p>
              ) : (
                <ul className="meta-list">
                  {revisions.map((rev) => {
                    const userLabel =
                      rev.lastModifyingUser?.displayName ||
                      rev.lastModifyingUser?.emailAddress ||
                      "Unknown user";
                    return (
                      <li key={rev.id} className="meta-row">
                        <div>
                          <strong>
                            Revision #{rev.id}
                            {rev.originalFilename ? ` · ${rev.originalFilename}` : ""}
                          </strong>
                          <div className="muted small">
                            {rev.modifiedTime
                              ? new Date(rev.modifiedTime).toLocaleString()
                              : "—"}{" "}
                            · {userLabel} · {formatBytes(rev.size)}
                          </div>
                        </div>
                        <button
                          className="mini-btn"
                          type="button"
                          onClick={() => handleDownloadRevision(versionsTarget, rev.id)}
                        >
                          Download Rev
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}