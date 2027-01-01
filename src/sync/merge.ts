import { mergeArtists, validateArtists, validateBackup } from "../imports";
import { builtin, builtinExtras, catalog } from "../state";
import type { AppState, Artist, HistoryEntry } from "../types";
import { sessionFiles } from "../chat/attachments";
import { validateSessions } from "../chat/storage";
import type { Branch, ChatAttachment, ChatState, Session } from "../chat/types";

export interface Snapshot {
  kind: "nai5-device-sync"; version: 1; artists: Artist[]; results: HistoryEntry[]; sessions: Session[];
}
export function makeSnapshot(app: AppState, chat: ChatState): Snapshot {
  const favorites = new Set(app.favorites);
  return { kind: "nai5-device-sync", version: 1,
    artists: catalog(app).filter(a => favorites.has(a.id)), results: app.history.filter(h => h.favorite),
    // Deliberately exclude the provider registry, API keys, prompts library and all machine settings.
    sessions: chat.sessions.filter(s => Object.keys(s.nodes).length > 0).map(s => ({
      id: s.id, name: s.name, system: s.system, sendMode: s.sendMode, branches: s.branches,
      nodes: s.nodes, activeBranchId: s.activeBranchId, activeLeafId: s.activeLeafId,
    })) };
}
export function counts(s: Snapshot) {
  return { artists: s.artists.length, results: s.results.length, sessions: s.sessions.length,
    messages: s.sessions.reduce((n, x) => n + Object.keys(x.nodes).length, 0),
    files: sessionFiles(s.sessions).length };
}
export function fileIndex(sessions: Session[]) {
  const files = new Map<string, ChatAttachment>();
  for (const s of sessions) for (const node of Object.values(s.nodes)) for (const f of node.attachments ?? []) {
    const prev = files.get(f.id);
    if (prev && (prev.name !== f.name || prev.size !== f.size || prev.mime !== f.mime || prev.kind !== f.kind))
      throw new Error("同一附件编号指向不同文件，未覆盖原文件");
    files.set(f.id, f);
  }
  return files;
}
export function validateSnapshot(value: unknown, app: AppState): Snapshot {
  const s = value as Snapshot;
  if (!s || s.kind !== "nai5-device-sync" || s.version !== 1 ||
      !Array.isArray(s.artists) || !Array.isArray(s.results) || s.results.some(h => !h?.favorite))
    throw new Error("同步数据格式无效");
  validateSessions(s.sessions);
  fileIndex(s.sessions);
  const artists = s.artists.length ? validateArtists(s.artists) : [];
  const results = validateBackup({ ...app, catalogSnapshot: undefined, history: s.results }, builtin, builtinExtras).history;
  return { kind: s.kind, version: 1, artists, results, sessions: s.sessions };
}

// Nodes are immutable turns. Merge their child lists; locally selected models and views are not remote data.
function mergeSession(local: Session, other: Session): Session {
  const nodes = { ...local.nodes };
  for (const [id, node] of Object.entries(other.nodes)) {
    const prev = nodes[id];
    if (!prev) { nodes[id] = node; continue; }
    if (prev.parentId !== node.parentId || prev.role !== node.role || prev.text !== node.text || prev.created !== node.created)
      throw new Error("同一消息编号的正文不同，已停止同步，未覆盖聊天");
    // A search can finish after one device has already exported this user turn.
    const sources = prev.sources ?? node.sources;
    nodes[id] = { ...prev, ...(sources !== undefined ? {sources} : {}), childrenIds: [...new Set([...prev.childrenIds, ...node.childrenIds])] };
  }
  const ancestor = (a: string | null, b: string | null) => {
    while (b !== null && b !== a) b = nodes[b].parentId;
    return b === a;
  };
  const branches = new Map(local.branches.map(b => [b.id, b]));
  let activeId = local.activeBranchId;
  for (const b of other.branches) {
    const own = branches.get(b.id);
    if (!own || ancestor(own.leafId, b.leafId)) {
      branches.set(b.id, own ? { ...own, leafId: b.leafId, digest: b.digest ?? own.digest } : b);
    } else if (!ancestor(b.leafId, own.leafId)) {
      // Both devices continued the same branch while apart. Use the same stable fork ID on both.
      const [first, second] = [own.leafId!, b.leafId!].sort();
      const id = "fork-sync:" + second;
      const left = own.leafId === first ? own : b, right = own.leafId === second ? own : b;
      branches.set(b.id, { ...left, name:own.name });
      if (!branches.has(id)) branches.set(id, { ...right, id, name: own.name + " · 同步分支" });
      if (activeId === b.id && own.leafId === second) activeId = id;
    }
  }
  const active = branches.get(activeId) as Branch;
  const merged = { ...local, nodes, branches: [...branches.values()], activeBranchId: active.id, activeLeafId: active.leafId };
  validateSessions([merged]);
  return merged;
}

export function mergeSnapshot(app: AppState, chat: ChatState, incoming: Snapshot) {
  const artists = mergeArtists(incoming.artists, catalog(app));
  const favs = new Set([...app.favorites, ...artists.members]);
  const byId = new Map(app.history.map(h => [h.id, h]));
  for (const h of incoming.results) {
    const old = byId.get(h.id);
    if (old && (h.createdAt !== old.createdAt || h.combinedText !== old.combinedText))
      throw new Error("两条不同的收藏结果使用了同一编号，未覆盖收藏");
    // An edit timestamp trumps an older annotation, including intentionally clearing a note.
    const rank = (x: HistoryEntry) => JSON.stringify([x.note ?? "", x.referenceImage ?? ""]);
    const pick = !old || (h.favoriteEditedAt ?? 0) > (old.favoriteEditedAt ?? 0) ||
      ((h.favoriteEditedAt ?? 0) === (old.favoriteEditedAt ?? 0) && rank(h) > rank(old)) ? h : old;
    byId.set(h.id, { ...pick, favorite: true });
  }
  const records = [...byId.values()].sort((a,b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.id.localeCompare(b.id));
  const starred = records.filter(h => h.favorite);
  if (starred.length > 50) throw new Error("合并后超过 50 条收藏结果。请先备份并整理收藏，再重新同步。");
  const keep = new Set([...starred, ...records.filter(h => !h.favorite).slice(0, 50 - starred.length)].map(h => h.id));
  const sessions = new Map(chat.sessions.map(s => [s.id, s]));
  for (const s of incoming.sessions) {
    const old = sessions.get(s.id);
    sessions.set(s.id, old ? mergeSession(old, s) : s);
  }
  const firstIncoming = incoming.sessions.find(s=>Object.keys(s.nodes).length);
  const nextChat = { ...chat, sessions: [...sessions.values()], sessionId:
    firstIncoming && chat.sessions.every(s=>!Object.keys(s.nodes).length) ? firstIncoming.id : chat.sessionId };
  fileIndex(nextChat.sessions);
  return { app: { ...app, importedArtists: [...app.importedArtists, ...artists.added], favorites: [...favs], history: records.filter(h => keep.has(h.id)) },
    chat: nextChat };
}
