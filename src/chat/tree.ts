import { uid } from "./types";
import type { Session, Role, ChatNode, ChatAttachment, Branch } from "./types";

export function newSession(name = "新会话", system = "", promptTemplateId?: string): Session {
  const id = uid();
  return {
    id: uid(),
    name,
    system,
    sendMode: "scaled",
    nodes: {},
    branches: [{ id, name: "主线", leafId: null }],
    activeBranchId: id,
    activeLeafId: null,
    ...(promptTemplateId ? { promptTemplateId } : {}),
  };
}
export function pathTo(s: Session, id = s.activeLeafId): ChatNode[] {
  const path = [];
  while (id !== null) {
    const n: ChatNode = s.nodes[id];
    path.push(n);
    id = n.parentId;
  }
  return path.reverse();
}
function point(s: Session, id: string | null): Session {
  return {
    ...s,
    activeLeafId: id,
    branches: s.branches.map((b) =>
      b.id === s.activeBranchId ? { ...b, leafId: id } : b,
    ),
  };
}
export function append(
  s: Session,
  role: Role,
  text: string,
  extra: Partial<
    Pick<
      ChatNode,
      | "model"
      | "sources"
      | "interrupted"
      | "keepPreviousCast"
      | "attachments"
      | "stats"
      | "reasoningSummary"
    >
  > = {},
) {
  const id = uid(),
    parentId = s.activeLeafId;
  const node: ChatNode = {
    id,
    parentId,
    role,
    text,
    created: Date.now(),
    childrenIds: [],
    ...extra,
  };
  return point(
    {
      ...s,
      nodes: {
        ...s.nodes,
        ...(parentId
          ? {
              [parentId]: {
                ...s.nodes[parentId],
                childrenIds: [...s.nodes[parentId].childrenIds, id],
              },
            }
          : {}),
        [id]: node,
      },
    },
    id,
  );
}
export function digestAt(s: Session, at: string | null) {
  const digest = s.branches.find(b => b.id === s.activeBranchId)?.digest;
  return digest && pathTo(s, at).some(n => n.id === digest.throughId) ? digest : undefined;
}
export function fork(s: Session, at: string | null, name: string): Session {
  const branch: Branch = { id: uid(), name: name.trim() || "新分支", leafId: at };
  const digest = digestAt(s, at);
  if (digest) branch.digest = digest;
  return {
    ...s,
    branches: [...s.branches, branch],
    activeBranchId: branch.id,
    activeLeafId: at,
  };
}
export function switchBranch(s: Session, id: string): Session {
  const branch = s.branches.find((b) => b.id === id);
  return branch ? { ...s, activeBranchId: id, activeLeafId: branch.leafId } : s;
}
export function renameBranch(s: Session, name: string): Session {
  return {
    ...s,
    branches: s.branches.map((b) =>
      b.id === s.activeBranchId ? { ...b, name } : b,
    ),
  };
}
// Keep precisely the ancestors still referenced by at least one named branch.
function prune(s: Session): Session {
  const keep = new Set<string>();
  for (const b of s.branches) {
    let id = b.leafId;
    while (id && !keep.has(id)) {
      keep.add(id);
      id = s.nodes[id].parentId;
    }
  }
  const nodes = Object.fromEntries(
    [...keep].map((id) => [
      id,
      {
        ...s.nodes[id],
        childrenIds: s.nodes[id].childrenIds.filter((c) => keep.has(c)),
      },
    ]),
  );
  return { ...s, nodes };
}
export function rollback(s: Session, at: string | null): Session {
  if (at !== null && !pathTo(s).some((n) => n.id === at))
    throw new Error("目标不在当前分支");
  const next = point(s, at);
  if (!digestAt(s, at)) delete next.branches.find(b => b.id === next.activeBranchId)!.digest;
  return prune(next);
}
export function deleteBranch(s: Session): Session {
  if (s.branches.length < 2) return s;
  const branches = s.branches.filter((b) => b.id !== s.activeBranchId);
  return prune(switchBranch({ ...s, branches }, branches[0].id));
}
export function switchChild(s: Session, childId: string): Session {
  const b = s.branches.find((b) =>
    pathTo(s, b.leafId).some((n) => n.id === childId),
  );
  return b ? switchBranch(s, b.id) : s;
}
export function editAndResend(
  s: Session,
  id: string,
  text: string,
  mode: "fork" | "rollback",
  attachments: ChatAttachment[] | undefined = s.nodes[id].attachments,
) {
  const n = s.nodes[id];
  if (n.role !== "user") throw new Error("仅可编辑用户消息");
  return append(
    mode === "fork"
      ? fork(s, n.parentId, "重发 · " + (s.branches.length + 1))
      : rollback(s, n.parentId),
    "user",
    text,
    attachments?.length ? { attachments } : {},
  );
}
