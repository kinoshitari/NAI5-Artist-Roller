import type { PlannedTurn } from "./context-policy";
import type { Provider, SendMode } from "./types";
import { uid } from "./types";

export interface ReplyScope {
  provider: Provider;
  sessionId: string;
  branchId: string;
  system: string;
  sendMode?: SendMode;
  turns: PlannedTurn[];
}

export interface ResponseCheckpoint extends ReplyScope {
  cacheKey: string;
  responseId?: string;
  assistantId: string;
}

// A cache hint may survive a moving history window. A server-side reply reference must not.
function sameResponseScope(saved: ReplyScope, next: ReplyScope) {
  const a = saved.provider, b = next.provider;
  return a.id === b.id && a.protocol === b.protocol && a.model === b.model &&
    a.baseUrl === b.baseUrl && a.apiKey === b.apiKey && a.headers === b.headers &&
    saved.sessionId === next.sessionId && saved.branchId === next.branchId && saved.system === next.system;
}

export function responseCacheKey(scope: ReplyScope, saved?: ResponseCheckpoint): string {
  // A routing hint, never a response ID. Use only app-generated opaque IDs, not labels, URLs or keys.
  if (saved && sameResponseScope(saved, scope)) return saved.cacheKey;
  const ids = [scope.provider.id, scope.sessionId, scope.branchId].map((id) => id.replaceAll("-", "").toLowerCase());
  return ids.every((id) => /^[0-9a-f]{32}$/.test(id))
    ? ids[0].slice(-16) + ids[1].slice(-24) + ids[2].slice(-24)
    : uid();
}

export function matchingResponse(
  saved: ResponseCheckpoint | undefined,
  next: ReplyScope,
  parentId: string | null,
) {
  if (!saved?.responseId || saved.assistantId !== parentId || !sameResponseScope(saved, next) ||
      (saved.sendMode ?? "standard") !== (next.sendMode ?? "standard") ||
      saved.turns.length + 1 !== next.turns.length)
    return;
  const sameHistory = saved.turns.every((old, index) => {
    const current = next.turns[index];
    return old.role === current.role && old.content === current.content &&
      old.files.length === current.files.length &&
      old.files.every((file, position) => file.id === current.files[position].id);
  });
  return sameHistory ? saved : undefined;
}
