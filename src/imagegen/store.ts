import { Capacitor, registerPlugin } from "@capacitor/core";
import type { ImageParams, ImagePrompt } from "./protocol";

export type SavedImage = {
  id: string; scope: string; created: number; blob: Blob; input: ImagePrompt; params: ImageParams;
  iteration?: { round:number; total:number; note?:string; goal?:string };
};

function db() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open("nai5-generated-images", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("images", { keyPath: "id" })
      .createIndex("scope-created", ["scope", "created"]);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function transaction<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore, collect: (v: T) => void) => void) {
  const opened = await db();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = opened.transaction("images", mode);
      let result: T;
      tx.onabort = () => reject(tx.error ?? new Error("无法读写本机图片库。"));
      tx.oncomplete = () => resolve(result);
      run(tx.objectStore("images"), v => { result = v; });
    });
  } finally { opened.close(); }
}
export function recentImages(scope: string, limit: number) {
  return transaction<SavedImage[]>("readonly", (store, collect) => {
    const results: SavedImage[] = [];
    collect(results);
    const range = IDBKeyRange.bound([scope, 0], [scope, Number.MAX_SAFE_INTEGER]);
    const cursor = store.index("scope-created").openCursor(range, "prev");
    cursor.onsuccess = () => {
      if (!cursor.result) return;
      results.push(cursor.result.value);
      if (results.length < limit) cursor.result.continue();
    };
  });
}
export const saveImage = (image: SavedImage) =>
  transaction<void>("readwrite", store => { store.add(image); });
export const removeImage = (id: string) =>
  transaction<void>("readwrite", store => { store.delete(id); });

export const imageName = (image: SavedImage) =>
  "nai5-" + image.id.slice(0, 8) + "." + (image.blob.type === "image/jpeg" ? "jpg" : image.blob.type.split("/")[1]);

// Preserve the generated original. Only an attachment copy is resized for chat's 5 MiB limit.
export async function chatImageFile(image: SavedImage) {
  let copy = image.blob;
  if (copy.size > 5 * 1024 * 1024) {
    const bitmap = await createImageBitmap(copy);
    try {
      const ratio = Math.min(1, 1536 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
      canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
      canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      copy = await new Promise<Blob>((resolve, reject) => canvas.toBlob(
        result => result ? resolve(result) : reject(new Error("无法缩小图片附件。")), "image/webp", 0.9));
    } finally { bitmap.close(); }
  }
  return new File([copy], imageName({ ...image, blob: copy }), { type: copy.type });
}

type ExportResult = { cancelled?: boolean; bytes?: number; gallery?: boolean };
const NativeImageSave = registerPlugin<{
  append(options: { id: string; offset: number; data: string }): Promise<void>;
  save(options: { id: string; name: string; mime: string; size: number; document: boolean }): Promise<ExportResult>;
  discard(options: { id: string }): Promise<void>;
}>("NativeImageSave");
export const hasNativeImageSave = () => Capacitor.isNativePlatform();

function base64Part(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1]);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

export async function saveNativeImage(image: SavedImage, document = false) {
  const id = crypto.randomUUID().replaceAll("-", "");
  const { blob } = image;
  const chunk = 192 * 1024;
  try {
    if (!blob.size || blob.size > 32 * 1024 * 1024) throw Object.assign(new Error("Invalid image size"), { code: "INVALID" });
    for (let offset = 0; offset < blob.size; offset += chunk) {
      const data = await base64Part(blob.slice(offset, offset + chunk));
      await NativeImageSave.append({ id, offset, data });
    }
    const result = await NativeImageSave.save({ id, name: imageName(image), mime: blob.type, size: blob.size, document });
    if (!result.cancelled && result.bytes !== blob.size) throw Object.assign(new Error("Incorrect byte count"), { code: "VERIFY" });
    return result;
  } catch (error) {
    await NativeImageSave.discard({ id }).catch(() => {});
    const code = (error as { code?: string })?.code;
    throw new Error(code === "INVALID" ? "图片数据不完整或格式不受支持，未保存。"
      : code === "BUSY" ? "请先完成上一次保存。"
      : code === "GALLERY" ? "未能保存到相册。请检查剩余空间，或选择「另存为」。"
      : code === "DOCUMENT" || code === "VERIFY" ? "未能验证保存的文件，请换一个本机目录重试。"
      : "暂存图片失败，请检查剩余空间后重试。");
  }
}
