const DOWNLOAD_PATH = /^\/_beam\/download\/([A-Za-z0-9_-]{16,64})$/;
const downloads = new Map();

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("message", (event) => {
  const data = event.data;
  if (data?.type !== "download" || !(data.stream instanceof ReadableStream)) return;
  downloads.set(data.id, {
    stream: data.stream,
    name: String(data.name),
    size: Number(data.size),
  });
  event.ports[0]?.postMessage({ type: "ready" });
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  const id = url.pathname.match(DOWNLOAD_PATH)?.[1];
  const download = id && downloads.get(id);
  if (!download) return;
  downloads.delete(id);

  const headers = new Headers({
    "Content-Type": "application/octet-stream",
    "Content-Disposition": contentDisposition(download.name),
    "X-Content-Type-Options": "nosniff",
  });
  if (Number.isSafeInteger(download.size)) headers.set("Content-Length", String(download.size));

  event.respondWith(new Response(download.stream, { headers }));
});

function contentDisposition(name) {
  const cleaned = name.replace(/[\u0000-\u001f\u007f/\\]/g, "_").trim() || "download";
  const fallback = cleaned.replace(/[^\x20-\x7e]/g, "_").replace(/["%]/g, "_");
  const encoded = encodeURIComponent(cleaned).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
