import { addSyncAttachments, deleteAttachments, missingAttachments, readAttachments } from "../chat/attachment-store";
import { CHAT_KEY } from "../chat/storage";
import { STORAGE_KEY } from "../state";
import { fileIndex, makeSnapshot, mergeSnapshot, validateSnapshot } from "./merge";
import type { AppState } from "../types";
import type { ChatState } from "../chat/types";
import type { SyncPort } from "./transfer";

type Local = { app: AppState; chat: ChatState };
export function localPort(read: () => Local, adopt: (next: Local) => void): SyncPort {
  return {
    snapshot() { const s=read(); return makeSnapshot(s.app,s.chat); },
    validate(raw) {
      const s=read(), incoming=validateSnapshot(raw,s.app);
      fileIndex([...s.chat.sessions,...incoming.sessions]);
      return incoming;
    },
    read: async f => (await readAttachments([f]))[0],
    missing: async remote => {
      const s=read(), next=mergeSnapshot(s.app,s.chat,remote); // Check conflicts before either side commits.
      const refs=fileIndex(next.chat.sessions);
      return missingAttachments([...fileIndex(remote.sessions).values()].filter(f=>refs.has(f.id)));
    },
    async commit(snapshot, files) {
      const added = await addSyncAttachments(files);
      try {
        const now = read(), next = mergeSnapshot(now.app,now.chat,snapshot);
        const old = localStorage.getItem(STORAGE_KEY);
        const appRaw = JSON.stringify(next.app), chatRaw = JSON.stringify(next.chat);
        localStorage.setItem(STORAGE_KEY,appRaw);
        try { localStorage.setItem(CHAT_KEY,chatRaw); }
        catch (e) {
          if (old === null) localStorage.removeItem(STORAGE_KEY); else localStorage.setItem(STORAGE_KEY,old);
          throw e;
        }
        adopt(next);
      } catch (e) {
        const saved = localStorage.getItem(CHAT_KEY);
        const refs = fileIndex(saved ? (JSON.parse(saved) as ChatState).sessions : []);
        await deleteAttachments(added.filter(id => !refs.has(id)));
        if (e instanceof DOMException && e.name === "QuotaExceededError")
          throw new Error("本机存储空间不足，原有记录已保留。请备份并腾出空间后重试。");
        throw e;
      }
    },
  };
}
