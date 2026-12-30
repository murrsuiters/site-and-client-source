// Content types of the public site's static assets: Cloudflare serves each
// with the type it was uploaded as (website/tools/upload.mjs).
export const MIME = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json", ".txt": "text/plain; charset=utf-8", ".xml": "application/xml", ".csv": "text/csv",
  ".png": "image/png", ".gif": "image/gif", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".svg": "image/svg+xml", ".ico": "image/x-icon",
  ".wasm": "application/wasm", ".ttf": "font/ttf", ".otf": "font/otf", ".woff": "font/woff", ".woff2": "font/woff2",
  ".ogg": "audio/ogg", ".mp3": "audio/mpeg", ".wav": "audio/wav"
};
export const mimeOf = (path) => MIME[path.slice(path.lastIndexOf(".")).toLowerCase()] ?? "application/octet-stream";
