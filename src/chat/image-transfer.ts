import { dataUrl } from "./attachments";
import type { Turn } from "./providers";
import type { AttachmentData, ChatAttachment } from "./types";

// Transmission copies only. Keep original bytes, names and IDs in IndexedDB and backups.
const minimum = 256 * 1024;
const recent = new Map<ChatAttachment, AttachmentData | null>();

async function screenCopy(source: AttachmentData): Promise<AttachmentData | null> {
  const image = new Image();
  image.src = dataUrl(source);
  try {
    await image.decode();
    const w = image.naturalWidth, h = image.naturalHeight;
    const scale = Math.min(1, 1536 / Math.max(w, h), 768 / Math.min(w, h));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error();
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.9));
    if (!blob) throw new Error();
    if (blob.size >= source.file.size) return null;
    const url = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
    return { file: { ...source.file, size: blob.size, mime: blob.type }, data: url.slice(url.indexOf(",") + 1) };
  } catch {
    throw new Error("无法生成「" + source.file.name + "」的适屏图；可切换到「标准发送」使用原图");
  }
}

export async function withScreenImages(turns: Turn[], signal: AbortSignal) {
  let count = 0, originalBytes = 0, sentBytes = 0;
  const out: Turn[] = [];
  // Decode one picture at a time: several high-resolution originals can exhaust a mobile WebView.
  for (const turn of turns) {
    const attachments: AttachmentData[] = [];
    for (const source of turn.attachments ?? []) {
      if (signal.aborted) throw new DOMException("已停止", "AbortError");
      if (source.file.kind !== "image" || source.file.size < minimum) {
        attachments.push(source);
        continue;
      }
      let copy = recent.get(source.file);
      if (copy === undefined) {
        copy = await screenCopy(source);
        if (signal.aborted) throw new DOMException("已停止", "AbortError");
        if (recent.size >= 6) recent.delete(recent.keys().next().value!);
        recent.set(source.file, copy);
      }
      if (copy) {
        count++;
        originalBytes += source.file.size;
        sentBytes += copy.file.size;
      }
      attachments.push(copy ?? source);
    }
    out.push({ ...turn, attachments });
  }
  return { turns: out, count, originalBytes, sentBytes };
}
