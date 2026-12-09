import { Capacitor, registerPlugin } from "@capacitor/core";
import type { ImageParams, ImagePrompt } from "./protocol";

export type SavedImage = {
  id: string; scope: string; created: number; blob: Blob; input: ImagePrompt; params: ImageParams;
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

const NativeImageSave = registerPlugin<{ save(options: { name: string; mime: string; data: string }): Promise<{ cancelled?: boolean }> }>("NativeImageSave");
export const hasNativeImageSave = () => Capacitor.isNativePlatform();

export async function saveNativeImage(image: SavedImage) {
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = reject;
    reader.readAsDataURL(image.blob);
  });
  return NativeImageSave.save({ name: imageName(image), mime: image.blob.type, data });
}
