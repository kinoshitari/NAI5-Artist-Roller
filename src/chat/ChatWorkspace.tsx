import { useEffect, useRef, useState } from "react";
import {
  Archive,
  ArrowUp,
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  CirclePlus,
  Clipboard,
  Copy,
  FilePenLine,
  GitBranch,
  Globe,
  List,
  MessageSquare,
  MessagesSquare,
  MoreHorizontal,
  Paperclip,
  Pencil,
  Plus,
  Search,
  Settings2,
  SlidersHorizontal,
  Square,
  Trash2,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { copyTextToClipboard } from "../browser-io";
import { ChatSettingsModal } from "./ChatSettingsModal";
import type { SettingsTab } from "./ChatSettingsModal";
import { ChatDialog } from "./ChatDialog";
import { generate, reasoningEfforts, renderSystem } from "./providers";
import { searchWithProviders } from "./search";
import { AttachmentList } from "./AttachmentList";
import { AssistantReply } from "./AssistantReply";
import { LiveReplyStatus, ReplyReceipt } from "./ReplyStats";
import { ModelPicker } from "./ModelPicker";
import {
  MAX_FILES,
  MAX_FILE_BYTES,
  fileAccept,
  needsVision,
  prepareAttachment,
  sessionFiles,
  visionHint,
} from "./attachments";
import { deleteAttachments, storeAttachments } from "./attachment-store";
import {
  activeModel,
  addModels,
  configureModel,
  selectModel,
} from "./model-library";
import { chatContext } from "./chat-context";
import { CHAT_KEY, loadChat } from "./storage";
import {
  append,
  deleteBranch,
  editAndResend,
  fork,
  newSession,
  pathTo,
  renameBranch,
  rollback,
  switchBranch,
  switchChild,
} from "./tree";
import type {
  AttachmentData,
  ChatNode,
  ChatState,
  ReasoningEffort,
  RollerOutput,
  Session,
  TokenUsage,
} from "./types";
import { uid } from "./types";

const COMPOSE_HEIGHT_KEY = "nai5-chat-compose-height-v1";
function loadComposeHeight(): number | null {
  try {
    const raw = localStorage.getItem(COMPOSE_HEIGHT_KEY);
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 124 ? Math.round(n) : null;
  } catch {
    return null;
  }
}

type Action = {
  title: string;
  initial?: string;
  description?: string;
  label: string;
  run: (v: string) => void;
};
interface Draft {
  text: string;
  files: AttachmentData[];
  reading?: boolean;
  error?: string;
}
const emptyDraft: Draft = { text: "", files: [] };
function IconBtn({
  icon: Icon,
  label,
  onClick,
  disabled,
}: {
  icon: LucideIcon;
  label: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className="icon-button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon size={17} />
    </button>
  );
}
export function ChatWorkspace({
  output,
  visible,
}: {
  output: RollerOutput;
  visible: boolean;
}) {
  const [loaded] = useState(loadChat);
  const [s, setState] = useState(loaded.state),
    current = useRef(s);
  const [storageError, setStorageError] = useState(loaded.error || ""),
    [savable, setSavable] = useState(!loaded.error);
  const [settings, setSettings] = useState<SettingsTab | null>(null),
    [drawer, setDrawer] = useState(false),
    [filter, setFilter] = useState("");
  const [action, setAction] = useState<Action | null>(null),
    [actionText, setActionText] = useState(""),
    [edit, setEdit] = useState<ChatNode | null>(null),
    [editText, setEditText] = useState("");
  const [drafts, setDrafts] = useState<Record<string, Draft>>({}),
    [notice, setNotice] = useState(""),
    [undo, setUndo] = useState<Session | null>(null);
  const [phase, setPhase] = useState(""),
    [modelStarted, setModelStarted] = useState<number | null>(null),
    [live, setLive] = useState(""),
    [err, setErr] = useState(""),
    [searchFailed, setSearchFailed] = useState(false);
  const [composeHeight, setComposeHeight] = useState<number | null>(
    loadComposeHeight,
  );
  const ctrl = useRef<AbortController | null>(null),
    upload = useRef<HTMLInputElement>(null),
    pendingReads = useRef(new Map<string, symbol>()),
    saving = useRef(false),
    [dropActive, setDropActive] = useState(false),
    mainRef = useRef<HTMLElement>(null),
    composeRef = useRef<HTMLDivElement>(null),
    log = useRef<HTMLDivElement>(null),
    stick = useRef(true),
    composer = useRef<HTMLTextAreaElement>(null);
  const active = s.sessions.find((x) => x.id === s.sessionId)!,
    branch = active.branches.find((b) => b.id === active.activeBranchId)!;
  const provider = s.providers.find((p) => p.id === s.providerId);
  const nodes = pathTo(active),
    draftKey = active.id + ":" + branch.id,
    entry = drafts[draftKey] ?? emptyDraft,
    draft = entry.text,
    busy = !!phase;
  const draftFiles = entry.files.map((a) => a.file);
  const supportsVision = !!provider && !!activeModel(provider)?.vision;
  const visionBlocked = !supportsVision && needsVision(draftFiles);
  const editVisionBlocked =
    !supportsVision && needsVision(edit?.attachments ?? []);
  const canResend =
    !editVisionBlocked && (!!editText.trim() || !!edit?.attachments?.length);
  const updateDraft = (edit: (old: Draft) => Draft) =>
    setDrafts((d) => ({ ...d, [draftKey]: edit(d[draftKey] ?? emptyDraft) }));
  const setDraft = (text: string) => updateDraft((d) => ({ ...d, text }));
  const canSend =
    !entry.reading && !visionBlocked && (!!draft.trim() || !!draftFiles.length);
  async function addFiles(inputs: File[]) {
    if (!inputs.length || saving.current || pendingReads.current.has(draftKey))
      return;
    const job = Symbol();
    pendingReads.current.set(draftKey, job);
    updateDraft((d) => ({ ...d, reading: true, error: "" }));
    try {
      if (draftFiles.length + inputs.length > MAX_FILES)
        throw new Error("每条消息最多添加 4 个附件");
      const additions: AttachmentData[] = [];
      let total = draftFiles.reduce((sum, f) => sum + f.size, 0);
      for (const input of inputs) {
        let item: AttachmentData;
        try {
          item = await prepareAttachment(input);
        } catch (e) {
          throw new Error(input.name + " · " + (e as Error).message);
        }
        total += item.file.size;
        if (total > MAX_FILE_BYTES)
          throw new Error("每条消息的附件合计上限为 5 MB，可分条发送");
        additions.push(item);
      }
      if (pendingReads.current.get(draftKey) === job)
        updateDraft((d) => ({
          ...d,
          reading: false,
          files: [...d.files, ...additions],
        }));
    } catch (e) {
      if (pendingReads.current.get(draftKey) === job)
        updateDraft((d) => ({
          ...d,
          reading: false,
          error: (e as Error).message,
        }));
    } finally {
      if (pendingReads.current.get(draftKey) === job)
        pendingReads.current.delete(draftKey);
    }
  }
  const update = (f: (s: ChatState) => ChatState) => {
    const next = f(current.current);
    current.current = next;
    setState(next);
  };
  const put = (next: Session) =>
    update((s) => ({
      ...s,
      sessions: s.sessions.map((x) => (x.id === next.id ? next : x)),
    }));
  const retainedFiles = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!savable) return;
    try {
      localStorage.setItem(CHAT_KEY, JSON.stringify(s));
      setStorageError("");
      // A rollback can still be undone. Its attachments stay alive along with that snapshot.
      const keep = new Set(
        sessionFiles(undo ? [...s.sessions, undo] : s.sessions).map(
          (f) => f.id,
        ),
      );
      const removed = [...retainedFiles.current].filter((id) => !keep.has(id));
      retainedFiles.current = keep;
      if (removed.length)
        void deleteAttachments(removed).catch(() =>
          setStorageError("未能清理已删除消息的附件"),
        );
    } catch {
      setStorageError("聊天数据未能保存到本机，请在「备份」中导出。");
    }
  }, [s, savable, undo]);
  useEffect(() => () => ctrl.current?.abort(), []);
  useEffect(() => {
    if (notice) {
      const t = setTimeout(() => setNotice(""), 3500);
      return () => clearTimeout(t);
    }
  }, [notice]);
  useEffect(() => {
    if (visible && stick.current && log.current)
      log.current.scrollTop = log.current.scrollHeight;
  }, [live, active.activeLeafId, active.id, phase, visible]);
  useEffect(() => {
    try {
      if (composeHeight === null) localStorage.removeItem(COMPOSE_HEIGHT_KEY);
      else localStorage.setItem(COMPOSE_HEIGHT_KEY, String(composeHeight));
    } catch {
      /* ignore quota errors for layout preference */
    }
  }, [composeHeight]);
  function clampComposeHeight(raw: number) {
    const maxH = Math.max(
      220,
      Math.floor((mainRef.current?.clientHeight || 680) * 0.68),
    );
    return Math.round(Math.max(124, Math.min(maxH, raw)));
  }
  function startComposeResize(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    e.preventDefault();
    const startY = e.clientY;
    const startH =
      composeRef.current?.getBoundingClientRect().height ||
      composeHeight ||
      156;
    document.body.classList.add("resizing-row");
    const onMove = (ev: PointerEvent) => {
      setComposeHeight(clampComposeHeight(startH + (startY - ev.clientY)));
    };
    const onUp = () => {
      document.body.classList.remove("resizing-row");
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }
  const clear = () => {
    setErr("");
    setSearchFailed(false);
    setUndo(null);
    setNotice("");
    stick.current = true;
  };
  const ask = (v: Action) => {
    setActionText(v.initial || "");
    setAction(v);
  };
  const change = (next: Session, canUndo = false) => {
    clear();
    if (canUndo) setUndo(active);
    put(next);
  };
  const openSettings = (tab: SettingsTab) => {
    setDrawer(false);
    setSettings(tab);
  };
  function addSession() {
    const n = newSession("新会话", s.templates[0]?.text || "");
    clear();
    update((s) => ({ ...s, sessions: [n, ...s.sessions], sessionId: n.id }));
    setDrawer(false);
  }
  function addFork(at: string | null) {
    ask({
      title: "从此建新分支",
      initial: "分支 " + (active.branches.length + 1),
      label: "建立分支",
      run: (name) => {
        change(fork(active, at, name));
        setDrawer(false);
        setNotice("已切换到新分支");
      },
    });
  }
  async function answer(
    base: Session,
    useSearch: boolean,
    fetchAgain: boolean,
  ) {
    if (ctrl.current) return;
    const user = base.activeLeafId && base.nodes[base.activeLeafId];
    if (!user || user.role !== "user") return;
    if (!provider || !provider.model.trim()) {
      setErr("请先选择供应商并填写模型 ID");
      openSettings("model");
      return;
    }
    const c = new AbortController();
    ctrl.current = c;
    setErr("");
    setSearchFailed(false);
    setLive("");
    stick.current = true;
    let work = base,
      partial = "",
      stage = "model";
    let started: number | null = null,
      firstTextMs: number | undefined,
      usage: TokenUsage | undefined;
    let streaming = false;
    const saveReply = (interrupted: boolean) => {
      if (!partial || started === null) return;
      const model = provider.reasoningEffort
        ? provider.model + " · " + provider.reasoningEffort
        : provider.model;
      put(
        append(work, "assistant", partial, {
          model,
          ...(interrupted ? { interrupted: true } : {}),
          stats: {
            provider: provider.name,
            elapsedMs: Math.round(performance.now() - started),
            firstTextMs,
            usage,
          },
        }),
      );
    };
    try {
      if (needsVision(user.attachments ?? []) && !supportsVision)
        throw new Error(visionHint);
      if (
        useSearch &&
        (s.customQuery || user.text.trim()) &&
        (fetchAgain || user.sources === undefined)
      ) {
        stage = "search";
        setPhase("正在检索");
        const sources = await searchWithProviders(
          s.searchProviders,
          s.searchId,
          s.searchMode || "fallback",
          s.customQuery ? s.query : user.text,
          s.searchLimit,
          c.signal,
        );
        if (c.signal.aborted) throw new DOMException("已停止", "AbortError");
        work = {
          ...work,
          nodes: { ...work.nodes, [user.id]: { ...user, sources } },
        };
        put(work);
      }
      stage = "model";
      setPhase("正在准备请求");
      const history = await chatContext(provider, pathTo(work));
      if (c.signal.aborted) throw new DOMException("已停止", "AbortError");
      started = performance.now();
      setModelStarted(started);
      setPhase(provider.stream ? "正在思考" : "等待回复");
      await generate(
        provider,
        renderSystem(work.system, output),
        history,
        (part) => {
          if (!c.signal.aborted) {
            if (!partial && streaming && started !== null) {
              firstTextMs = Math.round(performance.now() - started);
              setPhase("正在输出");
            }
            partial += part;
            setLive(partial);
          }
        },
        c.signal,
        {
          onUsage: (next) => {
            usage = next;
          },
          onStream: () => {
            streaming = true;
          },
        },
      );
      if (c.signal.aborted) throw new DOMException("已停止", "AbortError");
      saveReply(false);
    } catch (e) {
      saveReply(true);
      if (c.signal.aborted)
        setNotice(partial ? "已停止，已保留收到的内容" : "已停止");
      else {
        setErr(
          (stage === "search" ? "检索失败 · " : "生成失败 · ") +
            (e as Error).message,
        );
        setSearchFailed(stage === "search");
      }
    } finally {
      ctrl.current = null;
      setModelStarted(null);
      setPhase("");
      setLive("");
    }
  }
  async function submit() {
    if (
      !canSend ||
      ctrl.current ||
      saving.current ||
      pendingReads.current.has(draftKey)
    )
      return;
    if (!provider?.model.trim()) {
      setErr("请先配置模型");
      openSettings("model");
      return;
    }
    clear();
    if (draftFiles.length) {
      saving.current = true;
      setPhase("正在保存附件");
      try {
        await storeAttachments(entry.files);
      } catch (e) {
        updateDraft((d) => ({ ...d, error: (e as Error).message }));
        return;
      } finally {
        saving.current = false;
        setPhase("");
      }
    }
    const text = draft.trim();
    let next = append(
      active,
      "user",
      text,
      draftFiles.length ? { attachments: draftFiles } : {},
    );
    if (!Object.keys(active.nodes).length && active.name === "新会话")
      next = {
        ...next,
        name: (text || draftFiles[0].name).split("\n")[0].slice(0, 24),
      };
    put(next);
    updateDraft(() => emptyDraft);
    void answer(next, s.searchOn, true);
  }
  function resend(mode: "fork" | "rollback") {
    if (!edit || !canResend) return;
    const next = editAndResend(
      active,
      edit.id,
      editText.trim(),
      mode,
      edit.attachments,
    );
    change(next, mode === "rollback");
    setEdit(null);
    void answer(next, s.searchOn, true);
  }
  const renameSession = () =>
    ask({
      title: "重命名会话",
      initial: active.name,
      label: "保存名称",
      run: (name) => change({ ...active, name }),
    });
  function copySession() {
    const n = { ...active, id: uid(), name: active.name + " 副本" };
    clear();
    update((s) => ({ ...s, sessions: [n, ...s.sessions], sessionId: n.id }));
    setDrawer(false);
  }
  function removeSession() {
    ask({
      title: "删除会话",
      description: "「" + active.name + "」的所有消息和分支将被删除。",
      label: "删除会话",
      run: () => {
        clear();
        update((s) => {
          let sessions = s.sessions.filter((x) => x.id !== active.id);
          if (!sessions.length)
            sessions = [newSession("新会话", s.templates[0]?.text || "")];
          return { ...s, sessions, sessionId: sessions[0].id };
        });
        setDrawer(false);
      },
    });
  }
  const matches = s.sessions.filter(
    (x) =>
      x.name.toLowerCase().includes(filter.toLowerCase()) ||
      Object.values(x.nodes).some(
        (n) =>
          n.text.toLowerCase().includes(filter.toLowerCase()) ||
          n.attachments?.some((f) =>
            f.name.toLowerCase().includes(filter.toLowerCase()),
          ),
      ),
  );
  const firstSetup =
    !provider ||
    !provider.model ||
    (!provider.apiKey &&
      !provider.headers &&
      provider.baseUrl === "https://api.openai.com/v1");
  const rail = () => (
    <div className="chat-rail-body">
      <div className="chat-section-line">
        <h2>
          <MessagesSquare size={18} />
          会话
        </h2>
        <span className="chat-count">{s.sessions.length}</span>
      </div>
      <button className="chat-new" disabled={busy} onClick={addSession}>
        <Plus size={16} />
        新建会话
      </button>
      <div className="chat-find">
        <Search size={15} />
        <input
          placeholder="搜索会话或消息"
          aria-label="搜索会话或消息"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      </div>
      <div className="chat-session-list">
        {matches.map((x) => (
          <button
            key={x.id}
            className={"chat-session" + (x.id === active.id ? " current" : "")}
            disabled={busy}
            aria-current={x.id === active.id ? "page" : undefined}
            onClick={() => {
              clear();
              update((s) => ({ ...s, sessionId: x.id }));
              setDrawer(false);
            }}
          >
            <MessageSquare size={16} />
            <span>
              <b>{x.name}</b>
              <small>
                {Object.keys(x.nodes).length} 条消息 · {x.branches.length}{" "}
                条分支
              </small>
            </span>
          </button>
        ))}
        {filter && !matches.length && <p>没有匹配的会话</p>}
      </div>
      <div className="chat-tools rail-tools">
        <IconBtn
          label="重命名会话"
          icon={Pencil}
          onClick={renameSession}
          disabled={busy}
        />
        <IconBtn
          label="复制会话"
          icon={Copy}
          onClick={copySession}
          disabled={busy}
        />
        <IconBtn
          label="删除会话"
          icon={Trash2}
          onClick={removeSession}
          disabled={busy}
        />
      </div>
      <div className="chat-section-line chat-divider">
        <h3>
          <GitBranch size={16} />
          当前会话的分支
        </h3>
        <IconBtn
          label="新建分支"
          icon={Plus}
          onClick={() => addFork(active.activeLeafId)}
          disabled={busy}
        />
      </div>
      <div className="chat-branches">
        {active.branches.map((b) => (
          <button
            key={b.id}
            aria-current={b.id === branch.id ? "true" : undefined}
            disabled={busy}
            onClick={() => {
              change(switchBranch(active, b.id));
              setDrawer(false);
            }}
          >
            <GitBranch size={14} />
            <span>{b.name}</span>
            {b.id === branch.id && <Check size={14} />}
          </button>
        ))}
      </div>
      <div className="chat-tools rail-tools">
        <IconBtn
          label="重命名分支"
          icon={Pencil}
          onClick={() =>
            ask({
              title: "重命名分支",
              initial: branch.name,
              label: "保存名称",
              run: (name) => change(renameBranch(active, name)),
            })
          }
          disabled={busy}
        />
        <IconBtn
          label="删除分支"
          icon={Trash2}
          disabled={busy || active.branches.length < 2}
          onClick={() =>
            ask({
              title: "删除分支",
              description:
                "仅删除「" + branch.name + "」独有的历史，其他分支不受影响。",
              label: "删除分支",
              run: () => change(deleteBranch(active), true),
            })
          }
        />
      </div>
      <button
        className="chat-rail-backup"
        disabled={busy}
        onClick={() => openSettings("backup")}
      >
        <Archive size={16} />
        聊天备份
      </button>
    </div>
  );
  function message(n: ChatNode, i: number) {
    const siblings = n.parentId
      ? active.nodes[n.parentId].childrenIds
      : Object.values(active.nodes)
          .filter((x) => x.parentId === null)
          .map((x) => x.id);
    const idx = siblings.indexOf(n.id);
    return (
      <article className={"chat-message " + n.role} key={n.id}>
        <div className="chat-message-head">
          <span className="chat-role">{n.role === "user" ? "你" : "助手"}</span>
          {!n.stats && <span className="chat-model">{n.model}</span>}
          {n.interrupted && <small>未完成</small>}
          <span className="chat-turn">#{String(i + 1).padStart(2, "0")}</span>
          {siblings.length > 1 && (
            <span className="chat-switch">
              <IconBtn
                icon={ChevronLeft}
                label="上一个分叉"
                disabled={busy}
                onClick={() =>
                  change(
                    switchChild(
                      active,
                      siblings[(idx + siblings.length - 1) % siblings.length],
                    ),
                  )
                }
              />
              {idx + 1} / {siblings.length}
              <IconBtn
                icon={ChevronRight}
                label="下一个分叉"
                disabled={busy}
                onClick={() =>
                  change(
                    switchChild(active, siblings[(idx + 1) % siblings.length]),
                  )
                }
              />
            </span>
          )}
        </div>
        {n.attachments?.length ? (
          <AttachmentList files={n.attachments} />
        ) : null}
        {n.text &&
          (n.role === "assistant" ? (
            <AssistantReply text={n.text} />
          ) : (
            <div className="chat-message-text">{n.text}</div>
          ))}
        {n.stats && (
          <ReplyReceipt
            model={n.model}
            stats={n.stats}
            interrupted={n.interrupted}
          />
        )}
        {n.sources && (
          <details className="chat-source-list">
            <summary>检索来源 · {n.sources.length}</summary>
            {n.sources.length ? (
              n.sources.map((r, j) => (
                <div key={r.url}>
                  <a href={r.url} target="_blank" rel="noopener noreferrer">
                    [{j + 1}] {r.title}
                  </a>
                  <p>{r.snippet}</p>
                </div>
              ))
            ) : (
              <p>无符合条件的结果</p>
            )}
          </details>
        )}
        <details className="chat-msg-actions">
          <summary aria-label={"第 " + (i + 1) + " 条消息操作"}>
            <MoreHorizontal size={17} />
            操作
          </summary>
          <div
            onClick={(e) => {
              if (e.target instanceof Element && e.target.closest("button"))
                e.currentTarget.closest("details")?.removeAttribute("open");
            }}
          >
            <button disabled={busy} onClick={() => addFork(n.id)}>
              从此建新分支
            </button>
            <button
              disabled={busy || active.activeLeafId === n.id}
              onClick={() => {
                change(rollback(active, n.id), true);
                setNotice("已回滚到此消息");
              }}
            >
              回滚到此
            </button>
            {n.role === "user" ? (
              <button
                disabled={busy}
                onClick={() => {
                  setEdit(n);
                  setEditText(n.text);
                }}
              >
                编辑并重发
              </button>
            ) : (
              <button
                disabled={busy || !n.parentId}
                onClick={() => {
                  const next = fork(
                    active,
                    n.parentId,
                    "重新生成 · " + (active.branches.length + 1),
                  );
                  change(next);
                  void answer(next, false, false);
                }}
              >
                重新生成
              </button>
            )}
            <button
              onClick={async () =>
                setNotice(
                  (await copyTextToClipboard(
                    n.text ||
                      (n.attachments ?? []).map((f) => f.name).join("\n"),
                  ))
                    ? "已复制消息"
                    : "复制失败，可手动选中正文",
                )
              }
            >
              {n.text ? "复制消息" : "复制文件名"}
            </button>
            <button
              disabled={busy}
              onClick={() =>
                ask({
                  title: "删除消息",
                  description: "删除当前分支中此消息及后续消息，保留其他分支。",
                  label: "删除消息",
                  run: () => change(rollback(active, n.parentId), true),
                })
              }
            >
              删除消息
            </button>
          </div>
        </details>
      </article>
    );
  }
  const last = nodes.at(-1);
  return (
    <main className="chat-shell" hidden={!visible} aria-label="AI 聊天工作台">
      <aside className="chat-rail">{rail()}</aside>
      <section className="chat-main" ref={mainRef}>
        <header className="chat-header">
          <div className="chat-mobile">
            <IconBtn
              label="会话与分支"
              icon={List}
              onClick={() => setDrawer(true)}
              disabled={busy}
            />
          </div>
          <div className="chat-head-label">
            <h2>{active.name}</h2>
            <span>
              <GitBranch size={13} />
              {branch.name}
            </span>
          </div>
          <div className="chat-tools">
            <button
              className="chat-quick"
              disabled={busy}
              onClick={() => openSettings("prompt")}
            >
              <BookOpen size={16} />
              <span>提示词</span>
            </button>
            <button
              className="chat-quick"
              aria-label="聊天设置"
              title="聊天设置"
              disabled={busy}
              onClick={() => openSettings("model")}
            >
              <Settings2 size={17} />
              <span>设置</span>
            </button>
          </div>
        </header>
        <div
          className="chat-log"
          ref={log}
          onScroll={(e) => {
            const el = e.currentTarget;
            stick.current =
              el.scrollHeight - el.clientHeight - el.scrollTop < 80;
          }}
        >
          {!nodes.length ? (
            <div className="chat-empty">
              <div className="chat-emblem">
                <MessagesSquare size={31} strokeWidth={1.5} />
              </div>
              <h2>开始一段对话</h2>
              <p>从画师搭配、提示词，或一个新问题开始。</p>
              <button
                className="chat-starter"
                onClick={() => {
                  setDraft(
                    "请分析当前画师搭配，给出一组可以对照的调整建议。" +
                      (output.artists ? "\n" + output.artists : ""),
                  );
                  composer.current?.focus();
                }}
              >
                <GitBranch size={16} />
                讨论画师搭配 <ChevronRight size={14} />
              </button>
              {firstSetup ? (
                <button
                  className="chat-starter chat-first-setup"
                  onClick={() => openSettings("model")}
                >
                  <Settings2 size={16} />
                  配置模型连接 <ChevronRight size={14} />
                </button>
              ) : (
                <button
                  className="chat-starter"
                  onClick={() => openSettings("prompt")}
                >
                  <FilePenLine size={16} />
                  选择提示词模板 <ChevronRight size={14} />
                </button>
              )}
            </div>
          ) : (
            <div className="chat-transcript">
              {nodes.map(message)}
              {busy && (
                <article className="chat-message assistant">
                  <div className="chat-message-head">
                    <span className="chat-role">助手</span>
                    <LiveReplyStatus phase={phase} started={modelStarted} />
                  </div>
                  {live && <AssistantReply text={live} />}
                </article>
              )}
            </div>
          )}
        </div>
        <div
          className={
            "chat-compose" +
            (composeHeight !== null ? " custom-height" : "") +
            (dropActive ? " chat-drop-active" : "")
          }
          ref={composeRef}
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes("Files")) return;
            e.preventDefault();
            setDropActive(true);
          }}
          onDragLeave={(e) => {
            if (
              !(e.relatedTarget instanceof Node) ||
              !e.currentTarget.contains(e.relatedTarget)
            )
              setDropActive(false);
          }}
          onDrop={(e) => {
            if (!e.dataTransfer.types.includes("Files")) return;
            e.preventDefault();
            setDropActive(false);
            void addFiles(Array.from(e.dataTransfer.files));
          }}
          style={
            composeHeight !== null
              ? { height: composeHeight + "px" }
              : undefined
          }
        >
          <div
            className="chat-compose-handle"
            role="separator"
            aria-orientation="horizontal"
            aria-label="调整输入区高度"
            title="上下拖拽调整输入区高度，双击恢复默认"
            tabIndex={0}
            onPointerDown={startComposeResize}
            onDoubleClick={() => setComposeHeight(null)}
            onKeyDown={(e) => {
              const baseH =
                composeRef.current?.getBoundingClientRect().height ||
                composeHeight ||
                156;
              if (e.key === "ArrowUp") {
                e.preventDefault();
                setComposeHeight(clampComposeHeight(baseH + 24));
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                setComposeHeight(clampComposeHeight(baseH - 24));
              } else if (e.key === "Home") {
                e.preventDefault();
                setComposeHeight(null);
              }
            }}
          >
            <span className="grip-dots" />
          </div>
          <div className="chat-compose-body">
            {storageError && (
              <div className="chat-error" role="alert">
                {storageError}
                <button disabled={busy} onClick={() => openSettings("backup")}>
                  备份
                </button>
              </div>
            )}
            {(err || undo || notice || (!busy && last?.role === "user")) && (
              <div className="chat-events">
                <span role="status" className={err ? "chat-error" : ""}>
                  {err || notice || (undo ? "已更新当前分支" : "等待助手回应")}
                </span>
                {undo && !busy && (
                  <button
                    onClick={() => {
                      put(undo);
                      clear();
                      setNotice("已撤销");
                    }}
                  >
                    撤销
                  </button>
                )}
                {!busy &&
                  last?.role === "user" &&
                  (searchFailed ? (
                    <button
                      onClick={() => {
                        update((s) => ({ ...s, searchOn: false }));
                        void answer(active, false, false);
                      }}
                    >
                      关闭检索并重试
                    </button>
                  ) : (
                    <button
                      onClick={() => void answer(active, s.searchOn, false)}
                    >
                      {err ? "重试" : "生成回复"}
                    </button>
                  ))}
              </div>
            )}
            <div className="chat-compose-tools">
              <button
                className="chat-chip"
                onClick={() => {
                  setDraft([draft, output.artists].filter(Boolean).join("\n"));
                  composer.current?.focus();
                }}
                disabled={saving.current || !output.artists}
                title="插入当前画师串"
              >
                <CirclePlus size={14} />
                画师串
              </button>
              <button
                className="chat-chip"
                onClick={() => {
                  setDraft([draft, output.combined].filter(Boolean).join("\n"));
                  composer.current?.focus();
                }}
                disabled={saving.current || !output.combined}
                title="插入画师＋预设"
              >
                <Clipboard size={14} />
                画师＋预设
              </button>
              <button
                className="chat-chip search-chip"
                aria-pressed={s.searchOn}
                disabled={busy}
                onClick={() => {
                  const hasSearch = s.searchProviders.some(
                    (q) =>
                      (q.enabled !== false && q.url.trim()) ||
                      (q.id === s.searchId && q.url.trim()),
                  );
                  if (!hasSearch) {
                    openSettings("search");
                    return;
                  }
                  update((s) => ({ ...s, searchOn: !s.searchOn }));
                }}
              >
                <Globe size={14} />
                联网检索
              </button>
              {s.searchOn && (
                <IconBtn
                  label="检索设置"
                  icon={SlidersHorizontal}
                  disabled={busy}
                  onClick={() => openSettings("search")}
                />
              )}
            </div>
            {s.searchOn && s.customQuery && (
              <input
                className="chat-query"
                aria-label="本次检索词"
                placeholder="自定义检索词"
                value={s.query}
                onChange={(e) =>
                  update((s) => ({ ...s, query: e.target.value }))
                }
              />
            )}
            <div className="chat-entry">
              <AttachmentList
                files={draftFiles}
                bodies={entry.files}
                onRemove={
                  saving.current
                    ? undefined
                    : (id) =>
                        updateDraft((d) => ({
                          ...d,
                          files: d.files.filter((item) => item.file.id !== id),
                          error: "",
                        }))
                }
              />
              {(entry.error || visionBlocked || entry.reading) && (
                <div className="chat-file-status" role="status">
                  {entry.error ||
                    (entry.reading ? "正在读取附件…" : visionHint)}
                </div>
              )}
              <div className="chat-writing-row">
                <input
                  ref={upload}
                  type="file"
                  multiple
                  hidden
                  accept={fileAccept}
                  aria-label="选择聊天附件"
                  onChange={(e) => {
                    const selected = Array.from(e.target.files ?? []);
                    e.target.value = "";
                    void addFiles(selected);
                  }}
                />
                <button
                  type="button"
                  className="chat-attach-button"
                  aria-label="添加文件或图片"
                  title="添加文件或图片，也可拖入文件或粘贴截图"
                  disabled={!!entry.reading || saving.current}
                  onClick={() => upload.current?.click()}
                >
                  <Paperclip size={17} />
                  <span>附件</span>
                </button>
                <textarea
                  aria-label="聊天消息"
                  ref={composer}
                  placeholder="输入消息…"
                  rows={2}
                  disabled={saving.current}
                  value={draft}
                  onPaste={(e) => {
                    const files = Array.from(e.clipboardData.files);
                    if (files.length) {
                      e.preventDefault();
                      void addFiles(files);
                    }
                  }}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (
                      e.key === "Enter" &&
                      !e.shiftKey &&
                      !e.nativeEvent.isComposing &&
                      e.nativeEvent.keyCode !== 229 &&
                      !matchMedia("(pointer: coarse)").matches
                    ) {
                      e.preventDefault();
                      submit();
                    }
                  }}
                />
              </div>
            </div>
          </div>
          <div className="chat-send-row">
            <div className="chat-model-controls">
              <ModelPicker
                providers={s.providers}
                active={provider}
                busy={busy}
                onManage={() => openSettings("model")}
                onLoad={(id, ids) =>
                  update((s) => ({
                    ...s,
                    providers: s.providers.map((p) =>
                      p.id === id ? addModels(p, ids) : p,
                    ),
                  }))
                }
                onSelect={(providerId, model) => {
                  setErr("");
                  update((s) => ({
                    ...s,
                    providerId,
                    providers: s.providers.map((p) =>
                      p.id === providerId ? selectModel(p, model) : p,
                    ),
                  }));
                }}
              />
              <select
                className="chat-effort-select"
                aria-label="快捷切换思考深度"
                title="思考深度"
                value={provider?.reasoningEffort || ""}
                disabled={busy || !provider?.model}
                onChange={(e) => {
                  if (!provider) return;
                  const reasoningEffort = e.target.value as ReasoningEffort;
                  update((s) => ({
                    ...s,
                    providers: s.providers.map((x) =>
                      x.id === provider.id
                        ? configureModel(x, { reasoningEffort })
                        : x,
                    ),
                  }));
                }}
              >
                {reasoningEfforts.map(([val, label]) => (
                  <option key={val || "default"} value={val}>
                    {val ? label : "思考默认"}
                  </option>
                ))}
              </select>
            </div>
            {phase === "正在保存附件" ? (
              <button className="chat-send" disabled>
                保存中…
              </button>
            ) : busy ? (
              <button
                className="chat-send"
                onClick={() => ctrl.current?.abort()}
              >
                <Square size={14} />
                停止生成
              </button>
            ) : (
              <button
                className="chat-send"
                disabled={!canSend}
                onClick={submit}
              >
                <ArrowUp size={16} />
                发送
              </button>
            )}
          </div>
        </div>
      </section>
      {drawer && (
        <ChatDialog title="会话与分支" drawer onClose={() => setDrawer(false)}>
          {rail()}
        </ChatDialog>
      )}
      {settings && (
        <ChatSettingsModal
          s={s}
          tab={settings}
          raw={loaded.raw}
          update={(f) => {
            clear();
            update(f);
          }}
          onRestore={(next) => {
            clear();
            pendingReads.current.clear();
            setDrafts({});
            update(() => next);
            setSavable(true);
            setStorageError("");
            setNotice("已恢复聊天备份");
          }}
          onClose={() => setSettings(null)}
        />
      )}
      {action && (
        <ChatDialog title={action.title} small onClose={() => setAction(null)}>
          <form
            className="chat-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (action.initial !== undefined && !actionText.trim()) return;
              action.run(actionText.trim());
              setAction(null);
            }}
          >
            {action.initial !== undefined ? (
              <label className="chat-field">
                <span>名称</span>
                <input
                  autoFocus
                  value={actionText}
                  onChange={(e) => setActionText(e.target.value)}
                />
              </label>
            ) : (
              <p>{action.description}</p>
            )}
            <div className="chat-tools">
              <button type="submit">{action.label}</button>
              <button type="button" onClick={() => setAction(null)}>
                取消
              </button>
            </div>
          </form>
        </ChatDialog>
      )}
      {edit && (
        <ChatDialog title="编辑并重发" small onClose={() => setEdit(null)}>
          <div className="chat-form">
            <AttachmentList
              files={edit.attachments ?? []}
              onRemove={(id) =>
                setEdit({
                  ...edit,
                  attachments: edit.attachments?.filter((f) => f.id !== id),
                })
              }
            />
            {editVisionBlocked && (
              <p className="chat-file-status" role="status">
                请移除图片或 PDF，或关闭此窗口切换到视觉模型。
              </p>
            )}
            <textarea
              aria-label="编辑消息正文"
              rows={6}
              value={editText}
              onChange={(e) => setEditText(e.target.value)}
            />
            <div className="chat-tools">
              <button disabled={!canResend} onClick={() => resend("fork")}>
                新建分支发送
              </button>
              <button disabled={!canResend} onClick={() => resend("rollback")}>
                回滚并重发
              </button>
            </div>
          </div>
        </ChatDialog>
      )}
    </main>
  );
}
