import { apiUrl } from "@/lib/apiOrigin";
import { authHeaders } from "./authBridge";
import { chatDocumentRejection, pdfFileRejection } from "@/lib/pdfLimits";

function fileToBase64(file, onProgress) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onprogress = (event) => {
      if (onProgress && event.lengthComputable && event.total > 0) {
        onProgress(event.loaded / event.total);
      }
    };
    reader.onload = () => {
      const raw = String(reader.result || "");
      const comma = raw.indexOf(",");
      resolve(comma >= 0 ? raw.slice(comma + 1) : raw);
    };
    reader.onerror = () => reject(new Error("Could not read that file on this device."));
    reader.readAsDataURL(file);
  });
}

function postJson(url, headers, body, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.withCredentials = true;
    for (const [key, value] of Object.entries(headers || {})) {
      if (value != null) xhr.setRequestHeader(key, String(value));
    }
    xhr.upload.onprogress = (event) => {
      if (onProgress && event.lengthComputable && event.total > 0) {
        onProgress({ phase: "uploading", ratio: event.loaded / event.total });
      }
    };
    xhr.upload.onload = () => {
      onProgress?.({ phase: "extracting", ratio: 1 });
    };
    xhr.onload = () => {
      let data = {};
      try {
        data = xhr.responseText ? JSON.parse(xhr.responseText) : {};
      } catch {
        data = {};
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(data);
        return;
      }
      const error = new Error(data.error || "Could not upload that file.");
      error.code = data.code;
      error.status = xhr.status;
      reject(error);
    };
    xhr.onerror = () => reject(new Error("Could not upload that file. Check your connection and try again."));
    xhr.send(body);
  });
}

async function request(path, options = {}) {
  const headers = await authHeaders(options.headers);
  const res = await fetch(apiUrl(path), {
    ...options,
    headers,
    credentials: "same-origin",
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = new Error(data.error || "Could not update that file.");
    error.code = data.code;
    error.status = res.status;
    throw error;
  }
  return data;
}

export async function uploadPdfDocument({
  file,
  scope,
  sessionId,
  characterId,
  onProgress,
}) {
  const rejection =
    scope === "chat" ? chatDocumentRejection(file) : pdfFileRejection(file);
  if (rejection) throw new Error(rejection);
  onProgress?.({ phase: "reading_file", ratio: 0 });
  const dataBase64 = await fileToBase64(file, (ratio) => {
    onProgress?.({ phase: "reading_file", ratio });
  });
  const headers = await authHeaders();
  const payload = await postJson(
    apiUrl("/pdfs"),
    headers,
    JSON.stringify({
      filename: file.name,
      dataBase64,
      scope,
      session_id: sessionId || undefined,
      character_id: characterId || undefined,
    }),
    onProgress,
  );
  onProgress?.({ phase: "ready", ratio: 1 });
  return payload.file;
}

export async function listPdfDocuments({ scope, sessionId, characterId }) {
  const params = new URLSearchParams({ scope });
  if (sessionId) params.set("session_id", sessionId);
  if (characterId) params.set("character_id", characterId);
  const data = await request(`/pdfs?${params.toString()}`);
  return data?.files || [];
}

export async function renamePdfDocument(id, filename) {
  const data = await request(`/pdfs/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify({ filename }),
  });
  return data?.file;
}

export async function deletePdfDocument(id) {
  await request(`/pdfs/${encodeURIComponent(id)}`, { method: "DELETE" });
}

/** Open the stored PDF in a new tab. The request carries the signed-in session. */
export function openPdfDocument(id) {
  const popup = typeof window !== "undefined" ? window.open("", "_blank") : null;
  if (!popup) {
    return Promise.reject(new Error("Allow pop-ups to open this file."));
  }
  return (async () => {
    try {
      const headers = await authHeaders();
      const res = await fetch(apiUrl(`/pdfs/${encodeURIComponent(id)}/file`), {
        headers,
        credentials: "same-origin",
      });
      if (!res.ok) {
        let message = "Could not open that file.";
        try {
          const data = await res.json();
          if (data?.error) message = String(data.error);
        } catch {
          // Non-JSON error page.
        }
        throw new Error(message);
      }
      const blob = await res.blob();
      // Text documents come back as text/plain; anything else is shown as a PDF.
      const shown = /^text\/plain\b/i.test(blob.type)
        ? blob
        : blob.type === "application/pdf"
          ? blob
          : new Blob([blob], { type: "application/pdf" });
      const url = URL.createObjectURL(shown);
      popup.location.href = url;
      try {
        popup.opener = null;
      } catch {
        // The new tab can already be detached from this page.
      }
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (error) {
      popup?.close();
      throw error;
    }
  })();
}

export function pdfProgressLabel(progress) {
  if (!progress) return "Reading PDF…";
  if (progress.phase === "reading_file") return "Reading file…";
  if (progress.phase === "uploading") {
    const pct = Math.round((progress.ratio || 0) * 100);
    return `Uploading ${pct}%`;
  }
  if (progress.phase === "extracting") return "Reading the document…";
  return "Reading PDF…";
}
