// Deciding what to do with files that are pasted or dropped on the message box.

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const OK_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"];

// files: array-like of File. Returns { file } for the first usable picture or
// { error } in plain words. HEIC photos pass here and are converted on upload.
export function pickAttachment(files) {
  const list = Array.from(files || []);
  if (!list.length) return { error: "" };
  const f = list.find(x => OK_TYPES.includes(x.type) || /^image\/hei[cf]$/.test(x.type) || /\.(hei[cf])$/i.test(x.name || ""));
  if (!f) return { error: "Only pictures can be sent for now (JPEG, PNG, GIF, WebP or HEIC)." };
  if (f.size > MAX_UPLOAD_BYTES) return { error: `That picture is ${(f.size / 1048576).toFixed(1)} MB. The limit is ${MAX_UPLOAD_BYTES / 1048576} MB.` };
  return { file: f, extra: list.length - 1 };
}

// True when a drag carries files, so ordinary text drags do not light up the drop area.
export const dragHasFiles = e => Array.from(e.dataTransfer?.types || []).includes("Files");

export function sizeText(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
}
