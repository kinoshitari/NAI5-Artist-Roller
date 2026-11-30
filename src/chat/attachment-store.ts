import type { AttachmentData, ChatAttachment } from "./types";

// Only file bodies live here. Ordinary messages still use the original synchronous chat store.
let connection: Promise<IDBDatabase> | undefined;
function database(): Promise<IDBDatabase> {
  if (!connection) {
    connection = new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open("nai5-chat-attachments", 1);
      open.onupgradeneeded = () => open.result.createObjectStore("files");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        db.onversionchange = () => {
          db.close();
          connection = undefined;
        };
        resolve(db);
      };
    }).catch(() => {
      connection = undefined;
      throw new Error("浏览器未能打开本机附件存储");
    });
  }
  return connection;
}

export async function readAttachments(
  files: ChatAttachment[],
): Promise<AttachmentData[]> {
  if (!files.length) return [];
  const store = (await database()).transaction("files").objectStore("files");
  return Promise.all(
    files.map(
      (file) =>
        new Promise<AttachmentData>((resolve, reject) => {
          const read = store.get(file.id);
          read.onerror = () => reject(new Error("读取附件失败：" + file.name));
          read.onsuccess = () =>
            typeof read.result === "string"
              ? resolve({ file, data: read.result })
              : reject(
                  new Error(
                    "本机缺少「" + file.name + "」，请从含附件的聊天备份恢复",
                  ),
                );
        }),
    ),
  );
}

async function write(action: (store: IDBObjectStore) => void) {
  const tx = (await database()).transaction("files", "readwrite");
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(new Error("附件写入失败，请检查本机可用空间"));
    action(tx.objectStore("files"));
  });
}
export async function storeAttachments(files: AttachmentData[]) {
  if (files.length)
    await write((s) => {
      for (const { file, data } of files) s.put(data, file.id);
    });
}
export async function deleteAttachments(ids: string[]) {
  if (ids.length)
    await write((s) => {
      for (const id of ids) s.delete(id);
    });
}
