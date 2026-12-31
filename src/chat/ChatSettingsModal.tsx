import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  Plus,
  Copy,
  Trash2,
  Eye,
  EyeOff,
  Plug,
  Radar,
  Layers,
  ScrollText,
  Archive,
  ArrowUp,
  ArrowDown,
  Sparkles,
  ListRestart,
} from "lucide-react";
import { ChatDialog } from "./ChatDialog";
import { ContextSettings, NumberField } from "./ContextSettings";
import type { ContextMessage } from "./context-policy";
import type {
  ChatState,
  Provider,
  SearchProvider,
  Protocol,
  ReasoningEffort,
  SearchKeyPick,
  SearchMode,
  Template,
} from "./types";
import { uid } from "./types";
import {
  activeModel,
  usesFastTier,
  usesResponseContinuation,
  addModels,
  configureModel,
  providerModels,
  removeActiveModel,
  selectModel,
} from "./model-library";
import { deleteAttachments, storeAttachments } from "./attachment-store";
import {
  generate,
  newProvider,
  protocols,
  reasoningEfforts,
  listModels,
} from "./providers";
import {
  parseApiKeys,
  searchNeedsApiKey,
  searchPresets,
  searchWeb,
  searchWithProviders,
} from "./search";
import { newSession } from "./tree";
import { builtinTemplates, exportChatBackup, readChatBackup } from "./storage";
import type { ChatBackup } from "./storage";
import {
  requestTextDownload,
  shareTextFile,
  canShareTextFile,
  copyTextToClipboard,
} from "../browser-io";

import { ImageIcon } from "lucide-react";
import { ImageSettingsPanel } from "../imagegen/ImageSettings";
import { UpdateSettingsSection } from "../UpdateDialog";
import type { ReleaseInfo } from "../update-check";
import {
  getNativeKeepAliveStatus,
  hasNativeStreamHttp,
  openNativeBatterySettings,
  requestNativeNotifications,
  type NativeKeepAliveStatus,
} from "./native-stream";

export type SettingsTab = "image" | "model" | "context" | "search" | "prompt" | "backup";
type Props = {
  s: ChatState;
  update: (f: (s: ChatState) => ChatState) => void;
  tab: SettingsTab;
  contextHistory: ContextMessage[];
  contextSystem: string;
  onClose: () => void;
  onRestore: (s: ChatState) => void;
  onFoundRelease?: (release: ReleaseInfo) => void;
  raw?: string;
};
function Field({
  label,
  children,
  wide = false,
}: {
  label: string;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <label className={"chat-field" + (wide ? " span-two" : "")}>
      <span>{label}</span>
      {children}
    </label>
  );
}
function KeyField({ value, set }: { value: string; set: (v: string) => void }) {
  const [show, reveal] = useState(false);
  return (
    <Field label="API Key" wide>
      <span className="chat-inline">
        <input
          aria-label="API Key"
          type={show ? "text" : "password"}
          autoComplete="off"
          spellCheck={false}
          value={value}
          placeholder="本地免鉴权服务可留空"
          onChange={(e) => set(e.target.value)}
        />
        <button
          type="button"
          aria-label={show ? "隐藏密钥" : "显示密钥"}
          className="icon-button"
          onClick={() => reveal(!show)}
        >
          {show ? <EyeOff size={17} /> : <Eye size={17} />}
        </button>
      </span>
    </Field>
  );
}
function MultiKeyField({
  value,
  set,
}: {
  value: string;
  set: (v: string) => void;
}) {
  const [show, reveal] = useState(false);
  const count = parseApiKeys(value).length;
  return (
    <Field
      label={
        count > 1
          ? `API Key 池（已识别 ${count} 个，失败冷却 60 秒）`
          : "API Key 池（每行或逗号分隔可填多个）"
      }
      wide
    >
      <span className="chat-inline chat-inline-top">
        <textarea
          aria-label="API Key"
          className={show ? "" : "chat-secret-area"}
          rows={3}
          autoComplete="off"
          spellCheck={false}
          value={value}
          placeholder="每行一个 Key（或用逗号分隔）；免鉴权源可留空"
          onChange={(e) => set(e.target.value)}
        />
        <button
          type="button"
          aria-label={show ? "隐藏密钥" : "显示密钥"}
          className="icon-button"
          onClick={() => reveal(!show)}
        >
          {show ? <EyeOff size={17} /> : <Eye size={17} />}
        </button>
      </span>
    </Field>
  );
}
function Tools({
  noun,
  add,
  duplicate,
  del,
}: {
  noun: string;
  add: () => void;
  duplicate?: () => void;
  del?: () => void;
}) {
  return (
    <div className="chat-tools">
      <button title={"新建" + noun} aria-label={"新建" + noun} onClick={add}>
        <Plus size={15} />
        新建
      </button>
      {duplicate && (
        <button
          className="icon-button"
          title={"复制" + noun}
          aria-label={"复制" + noun}
          onClick={duplicate}
        >
          <Copy size={16} />
        </button>
      )}
      {del && (
        <button
          className="icon-button"
          title={"删除" + noun}
          aria-label={"删除" + noun}
          onClick={del}
        >
          <Trash2 size={16} />
        </button>
      )}
    </div>
  );
}
const tabs = [
  ["model", "模型", Plug],
  ["image", "生图", ImageIcon],
  ["context", "上下文", Layers],
  ["search", "检索", Radar],
  ["prompt", "提示词", ScrollText],
  ["backup", "备份", Archive],
] as const;
export function ChatSettingsModal({
  s,
  update,
  tab: initial,
  contextHistory,
  contextSystem,
  onClose,
  onRestore,
  onFoundRelease,
  raw,
}: Props) {
  const [tab, setTab] = useState(initial),
    [templateId, setTemplate] = useState(s.sessions.find((x) => x.id === s.sessionId)?.promptTemplateId || s.defaultTemplateId || s.templates[0]?.id || ""),
    [presetIndex, setPresetIndex] = useState(0);
  const [status, setStatus] = useState(""),
    [newModelId, setNewModelId] = useState(""),
    [testQuery, setTestQuery] = useState("NovelAI"),
    [testing, setTesting] = useState(false);
  const [strip, setStrip] = useState(true),
    [pending, setPending] = useState<ChatBackup | null>(null),
    [exported, setExported] = useState(""),
    [confirm, setConfirm] = useState<{ label: string; run: () => void } | null>(
      null,
    );
  const [deletedSearch, setDeletedSearch] = useState<{
    item: SearchProvider;
    index: number;
  } | null>(null);
  const request = useRef<AbortController | null>(null);
  const confirmRef = useRef<HTMLDivElement | null>(null);
  const [keepAlive, setKeepAlive] = useState<NativeKeepAliveStatus | null>(null);
  const nativeAndroid = hasNativeStreamHttp();
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (!nativeAndroid || tab !== "model") return;
    let cancelled = false;
    const refresh = () => {
      void getNativeKeepAliveStatus().then((st) => {
        if (!cancelled && st) setKeepAlive(st);
      });
    };
    refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [nativeAndroid, tab]);
  useEffect(() => {
    if (confirm) confirmRef.current?.scrollIntoView({ block: "nearest" });
  }, [confirm]);
  const reset = () => {
    request.current?.abort();
    request.current = null;
    setTesting(false);
    setStatus("");
    setNewModelId("");
    setConfirm(null);
    setDeletedSearch(null);
  };
  const test = async (fn: (signal: AbortSignal) => Promise<string>) => {
    const c = new AbortController();
    request.current = c;
    setTesting(true);
    setStatus("请求中…");
    try {
      const msg = await fn(c.signal);
      if (!c.signal.aborted) setStatus(msg);
    } catch (e) {
      if (!c.signal.aborted) setStatus((e as Error).message);
    } finally {
      if (request.current === c) {
        request.current = null;
        setTesting(false);
      }
    }
  };
  const session = s.sessions.find((x) => x.id === s.sessionId)!;
  const p = s.providers.find((x) => x.id === s.providerId),
    q = s.searchProviders.find((x) => x.id === s.searchId),
    t = s.templates.find((x) => x.id === templateId);
  function patchP(v: Partial<Provider> | ((p: Provider) => Provider)) {
    update((s) => ({
      ...s,
      providers: s.providers.map((x) =>
        x.id === p?.id ? (typeof v === "function" ? v(x) : { ...x, ...v }) : x,
      ),
    }));
  }
  function patchQ(v: Partial<SearchProvider>) {
    update((s) => ({
      ...s,
      searchProviders: s.searchProviders.map((x) =>
        x.id === q?.id ? { ...x, ...v } : x,
      ),
    }));
  }
  function patchQById(id: string, v: Partial<SearchProvider>) {
    update((s) => ({
      ...s,
      searchProviders: s.searchProviders.map((x) =>
        x.id === id ? { ...x, ...v } : x,
      ),
    }));
  }
  function moveQ(index: number, delta: -1 | 1) {
    const nextIndex = index + delta;
    if (nextIndex < 0 || nextIndex >= s.searchProviders.length) return;
    update((s) => {
      const list = [...s.searchProviders];
      const [moved] = list.splice(index, 1);
      list.splice(nextIndex, 0, moved);
      return { ...s, searchProviders: list };
    });
  }
  function patchT(v: Partial<Template>) {
    update((s) => ({
      ...s,
      templates: s.templates.map((x) => (x.id === t?.id ? { ...x, ...v } : x)),
    }));
  }
  function chooseTemplate(id: string) {
    setTemplate(id);
    update((state) => ({ ...state, defaultTemplateId: id }));
  }
  const [presets] = useState(searchPresets);
  function addP(item: Provider) {
    reset();
    update((s) => ({
      ...s,
      providers: [...s.providers, item],
      providerId: item.id,
    }));
  }
  function addQ(item: SearchProvider) {
    reset();
    update((s) => ({
      ...s,
      searchProviders: [...s.searchProviders, item],
      searchId: item.id,
    }));
  }
  function deleteQ(item: SearchProvider, index: number) {
    reset();
    update((s) => {
      const searchProviders = s.searchProviders.filter((x) => x.id !== item.id);
      const nextId =
        s.searchId === item.id
          ? searchProviders[Math.min(index, searchProviders.length - 1)]?.id ||
            ""
          : s.searchId;
      return {
        ...s,
        searchProviders,
        searchId: nextId,
        searchOn: !!searchProviders.length && s.searchOn,
      };
    });
    setDeletedSearch({ item, index });
  }
  function undoDeleteQ() {
    if (!deletedSearch) return;
    const { item, index } = deletedSearch;
    update((s) => {
      if (s.searchProviders.some((x) => x.id === item.id)) return s;
      const list = [...s.searchProviders];
      list.splice(Math.min(index, list.length), 0, item);
      return { ...s, searchProviders: list, searchId: item.id };
    });
    setDeletedSearch(null);
  }
  function addT(item: Template) {
    reset();
    update((s) => ({ ...s, templates: [...s.templates, item] }));
    setTemplate(item.id);
  }
  function remove(which: "p" | "q" | "t", id: string, name: string) {
    setConfirm({
      label: "删除「" + name + "」？",
      run: () => {
        if (which === "p")
          update((s) => {
            const providers = s.providers.filter((x) => x.id !== id);
            return { ...s, providers, providerId: providers[0]?.id || "" };
          });
        if (which === "q")
          update((s) => {
            const searchProviders = s.searchProviders.filter(
              (x) => x.id !== id,
            );
            return {
              ...s,
              searchProviders,
              searchId: searchProviders[0]?.id || "",
              searchOn: !!searchProviders.length && s.searchOn,
            };
          });
        if (which === "t") {
          const templates = s.templates.filter((x) => x.id !== id);
          update((s) => ({ ...s, templates }));
          setTemplate(templates[0]?.id || "");
        }
        reset();
      },
    });
  }
  function text(
    label: string,
    value: string,
    set: (v: string) => void,
    wide = false,
    area = false,
    placeholder = "",
    rows = 3,
  ) {
    return (
      <Field key={label} label={label} wide={wide}>
        {area ? (
          <textarea
            aria-label={label}
            value={value}
            onChange={(e) => set(e.target.value)}
            rows={rows}
            spellCheck={false}
            placeholder={placeholder}
          />
        ) : (
          <input
            aria-label={label}
            value={value}
            onChange={(e) => set(e.target.value)}
            spellCheck={false}
            placeholder={placeholder}
          />
        )}
      </Field>
    );
  }
  const exportFile = (value: string) => ({
    name: "NAI5-聊天备份.json",
    type: "application/json",
    content: value,
  });
  return (
    <ChatDialog title="聊天设置" onClose={onClose}>
      <nav className="chat-setting-tabs" aria-label="聊天设置分类">
        {tabs.map(([id, label, Icon]) => (
          <button
            key={id}
            aria-pressed={tab === id}
            onClick={() => {
              reset();
              setTab(id);
            }}
          >
            <Icon size={16} />
            {label}
          </button>
        ))}
      </nav>
      <div className="chat-settings-body" key={tab}>
        {tab === "image" && <ImageSettingsPanel/>}
        {tab === "model" && (
          <>
            <div className="chat-section-line">
              <h3>模型供应商</h3>
              <Tools
                noun="模型供应商"
                add={() => addP(newProvider())}
                duplicate={
                  p && (() => addP({ ...p, id: uid(), name: p.name + " 副本" }))
                }
                del={p && (() => remove("p", p.id, p.name))}
              />
            </div>
            <select
              aria-label="当前模型供应商"
              className="chat-full"
              value={s.providerId}
              onChange={(e) => {
                reset();
                update((s) => ({ ...s, providerId: e.target.value }));
              }}
            >
              {s.providers.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name || "未命名"}
                </option>
              ))}
            </select>
            {p && (
              <div className="chat-grid" key={p.id}>
                {text("供应商名称", p.name, (v) => patchP({ name: v }))}
                <Field label="接口协议">
                  <select
                    aria-label="接口协议"
                    value={p.protocol}
                    onChange={(e) => {
                      reset();
                      const proto = e.target.value as Protocol;
                      const next = newProvider(proto);
                      const unused =
                        !p.apiKey &&
                        !p.headers.trim() &&
                        p.baseUrl === protocols[p.protocol][1];
                      const pristine =
                        unused &&
                        p.models === undefined &&
                        p.model === protocols[p.protocol][2];
                      patchP({
                        protocol: proto,
                        name:
                          p.name === protocols[p.protocol][0]
                            ? next.name
                            : p.name,
                        ...(unused ? { baseUrl: next.baseUrl } : {}),
                        ...(pristine ? { model: next.model } : {}),
                      });
                    }}
                  >
                    {Object.entries(protocols).map(([id, [name]]) => (
                      <option key={id} value={id}>
                        {name}
                      </option>
                    ))}
                  </select>
                </Field>
                {text(
                  "Base URL",
                  p.baseUrl,
                  (v) => {
                    reset();
                    patchP({ baseUrl: v });
                  },
                  true,
                )}
                <KeyField
                  value={p.apiKey}
                  set={(apiKey) => patchP({ apiKey })}
                />
                <section className="chat-model-library span-two">
                  <div className="chat-section-line">
                    <h3>
                      模型列表 <small>{providerModels(p).length}</small>
                    </h3>
                    <button
                      disabled={testing}
                      onClick={() =>
                        void test(async (signal) => {
                          const ids = await listModels(p, signal);
                          if (!signal.aborted)
                            patchP((latest) => addModels(latest, ids));
                          return (
                            "已拉取 " + ids.length + " 个模型，可在输入栏切换"
                          );
                        })
                      }
                    >
                      <ListRestart size={15} />
                      拉取模型
                    </button>
                  </div>
                  <div className="chat-inline">
                    <select
                      aria-label="可用模型"
                      value={p.model.trim()}
                      onChange={(e) => patchP(selectModel(p, e.target.value))}
                    >
                      {!p.model && <option value="">还没有模型</option>}
                      {providerModels(p).map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.id}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label="移除当前模型"
                      title="移除当前模型"
                      disabled={!p.model}
                      onClick={() => patchP(removeActiveModel(p))}
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                  <form
                    className="chat-inline"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const id = newModelId.trim();
                      if (!id) return;
                      patchP(selectModel(addModels(p, [id]), id));
                      setNewModelId("");
                      setStatus("");
                    }}
                  >
                    <input
                      aria-label="模型 ID"
                      placeholder="手动添加模型 ID"
                      spellCheck={false}
                      value={newModelId}
                      onChange={(e) => setNewModelId(e.target.value)}
                    />
                    <button type="submit" disabled={!newModelId.trim()}>
                      <Plus size={15} />
                      添加模型
                    </button>
                  </form>
                  <div className="chat-model-settings">
                    <label
                      className="chat-check"
                      title="所选模型可以接收图片和 PDF"
                    >
                      <input
                        type="checkbox"
                        disabled={!p.model}
                        checked={activeModel(p)?.vision ?? false}
                        onChange={(e) =>
                          patchP(
                            configureModel(p, { vision: e.target.checked }),
                          )
                        }
                      />
                      支持视觉
                    </label>
                    {p.protocol === "openai-responses" && (
                      <label className="chat-check" title="向当前模型请求可显示的推理摘要">
                        <input
                          type="checkbox"
                          disabled={!p.model}
                          checked={!!activeModel(p)?.requestReasoningSummary}
                          onChange={(e) =>
                            patchP(configureModel(p, {
                              requestReasoningSummary: e.target.checked,
                            }))
                          }
                        />
                        推理摘要
                      </label>
                    )}
                    <Field label="思考深度">
                      <select
                        aria-label="思考深度"
                        disabled={!p.model}
                        value={p.reasoningEffort || ""}
                        onChange={(e) =>
                          patchP(
                            configureModel(p, {
                              reasoningEffort: e.target
                                .value as ReasoningEffort,
                            }),
                          )
                        }
                      >
                        {reasoningEfforts.map(([val, label]) => (
                          <option key={val || "default"} value={val}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </Field>
                  </div>
                  {p.protocol === "openai-responses" && (
                    <div className="chat-response-options">
                      <label className="chat-check" title="开启后仅传回复 ID 和新增消息。服务不保留历史时请关闭。">
                        <input type="checkbox" disabled={!p.model}
                          checked={usesResponseContinuation(p)}
                          onChange={(e) => patchP(configureModel(p, { continueResponses: e.target.checked }))}
                        />
                        续接上轮响应
                      </label>
                      <label className="chat-check" title="发送 service_tier=priority。服务商可能按优先档计费。">
                        <input type="checkbox" disabled={!p.model} checked={usesFastTier(p)}
                          onChange={(e) => patchP(configureModel(p, { requestFast: e.target.checked }))}
                        />
                        请求 Fast 优先处理
                      </label>
                    </div>
                  )}
                </section>
                <details className="span-two chat-details">
                  <summary>请求头与生成参数</summary>
                  <div className="chat-grid">
                    {p.protocol === "openai" && p.stream && (
                      <label
                        className="chat-check span-two"
                        title="中转服务拒绝 stream_options 时可关闭"
                      >
                        <input
                          type="checkbox"
                          checked={p.streamUsage !== false}
                          onChange={(e) =>
                            patchP({ streamUsage: e.target.checked })
                          }
                        />
                        请求流式 token 用量
                      </label>
                    )}
                    {text(
                      "自定义请求头（JSON）",
                      p.headers,
                      (v) => patchP({ headers: v }),
                      true,
                      true,
                      '{"X-API-Key":"{{apiKey}}"}',
                    )}
                    {text(
                      "Temperature",
                      p.temperature,
                      (v) => patchP({ temperature: v }),
                      false,
                      false,
                      "协议默认",
                    )}
                    {text(
                      "Top-P",
                      p.topP,
                      (v) => patchP({ topP: v }),
                      false,
                      false,
                      "协议默认",
                    )}
                    {text(
                      "Max Tokens",
                      p.maxTokens,
                      (v) => patchP({ maxTokens: v }),
                      false,
                      false,
                      p.protocol === "anthropic"
                        ? "4096"
                        : p.protocol === "openai-responses"
                          ? "max_output_tokens 默认"
                          : "协议默认",
                    )}
                    <NumberField label="上下文消息上限" value={p.context} set={context => patchP({ context })} />
                  </div>
                </details>
                <label className="chat-check">
                  <input
                    type="checkbox"
                    checked={p.stream}
                    onChange={(e) => patchP({ stream: e.target.checked })}
                  />
                  流式输出
                </label>
                <button
                  disabled={testing}
                  onClick={() =>
                    void test(async (signal) => {
                      await generate(
                        p,
                        "",
                        [{ role: "user", content: "只回复 OK。" }],
                        () => {},
                        signal,
                      );
                      return p.stream ? "流式连接成功，模型已回应" : "连接成功，模型已回应";
                    })
                  }
                >
                  测试连接
                </button>
              </div>
            )}
            {nativeAndroid && keepAlive && (
              <div className="chat-form span-two">
                <div className="chat-section-line chat-divider">
                  <h3>Android 后台保活状态</h3>
                  <button
                    type="button"
                    onClick={() => void getNativeKeepAliveStatus().then((st) => st && setKeepAlive(st))}
                  >
                    刷新状态
                  </button>
                </div>
                <small>
                  通知权限：{keepAlive.notificationsGranted ? "已开启" : "未开启（切后台易被系统断流）"} · 电池优化：
                  {keepAlive.ignoringBatteryOptimizations ? "已无限制" : "受系统优化限制"}
                  {keepAlive.lastServiceError ? ` · 最近保活异常：${keepAlive.lastServiceError}` : ""}
                </small>
                <div className="chat-tools">
                  {!keepAlive.notificationsGranted && (
                    <button
                      type="button"
                      onClick={() =>
                        void requestNativeNotifications().then((st) => {
                          if (st) setKeepAlive(st);
                        })
                      }
                    >
                      开启通知权限
                    </button>
                  )}
                  {!keepAlive.ignoringBatteryOptimizations && (
                    <button
                      type="button"
                      onClick={() => void openNativeBatterySettings()}
                    >
                      设为电池无限制
                    </button>
                  )}
                </div>
              </div>
            )}
          </>
        )}
        {tab === "context" && (p ? (
          <ContextSettings key={p.id} provider={p} messages={contextHistory} system={contextSystem} update={patchP}
            session={session} setDigest={digest => update(state => ({
              ...state, sessions:state.sessions.map(x => x.id!==session.id ? x : {
                ...x, branches:x.branches.map(b=>b.id===session.activeBranchId ? {...b,digest} : b),
              }),
            }))}
            mode={session.sendMode ?? "standard"} changeMode={(sendMode) =>
              update((state) => ({ ...state, sessions: state.sessions.map((x) => x.id === session.id ? { ...x, sendMode } : x) }))} />
        ) : (
          <button onClick={() => setTab("model")}>先添加模型供应商</button>
        ))}
        {tab === "search" && (
          <>
            <div className="chat-section-line">
              <h3>检索调度与多源优先级</h3>
            </div>
            <div className="chat-grid chat-search-global">
              <Field label="多源调度模式">
                <select
                  aria-label="检索调度模式"
                  value={s.searchMode || "fallback"}
                  onChange={(e) =>
                    update((s) => ({
                      ...s,
                      searchMode: e.target.value as SearchMode,
                    }))
                  }
                >
                  <option value="fallback">故障转移（按优先级）</option>
                  <option value="mix">聚合混搜（多源去重合并）</option>
                </select>
              </Field>
              <Field label="返回条数（1–20）">
                <input
                  aria-label="返回条数（1–20）"
                  type="number"
                  min={1}
                  max={20}
                  value={s.searchLimit}
                  onChange={(e) =>
                    update((s) => ({
                      ...s,
                      searchLimit: Math.max(
                        1,
                        Math.min(20, Math.floor(+e.target.value || 1)),
                      ),
                    }))
                  }
                />
              </Field>
              <Field label="检索策略" wide>
                <select
                  aria-label="检索策略"
                  value={s.customQuery ? "custom" : "question"}
                  onChange={(e) =>
                    update((s) => ({
                      ...s,
                      customQuery: e.target.value === "custom",
                    }))
                  }
                >
                  <option value="question">使用当前问题</option>
                  <option value="custom">使用自定义检索词</option>
                </select>
              </Field>
              {s.customQuery &&
                text(
                  "自定义检索词",
                  s.query,
                  (v) => update((s) => ({ ...s, query: v })),
                  true,
                )}
            </div>
            <div className="chat-search-queue" aria-label="检索源优先级队列">
              {s.searchProviders.length === 0 && (
                <small className="chat-search-empty">
                  暂无检索供应商，可在下方从模板新增。
                </small>
              )}
              {s.searchProviders.map((x, idx) => {
                const enabled = x.enabled !== false;
                const keyCount = parseApiKeys(x.apiKey).length;
                const needsKey = searchNeedsApiKey(x);
                const badge = !enabled
                  ? "已停用"
                  : keyCount > 1
                    ? `Key ×${keyCount}`
                    : keyCount === 1
                      ? "已配 Key"
                      : needsKey
                        ? "需填 Key"
                        : "免 Key";
                return (
                  <div
                    key={x.id}
                    className={
                      "chat-search-item" +
                      (x.id === s.searchId ? " current" : "") +
                      (!enabled ? " disabled" : "")
                    }
                  >
                    <input
                      type="checkbox"
                      aria-label={"启用 " + x.name}
                      checked={enabled}
                      onChange={(e) =>
                        patchQById(x.id, { enabled: e.target.checked })
                      }
                    />
                    <span className="chat-search-rank">#{idx + 1}</span>
                    <button
                      type="button"
                      className="chat-search-pick"
                      onClick={() => {
                        reset();
                        update((s) => ({ ...s, searchId: x.id }));
                      }}
                    >
                      <span>{x.name}</span>
                    </button>
                    <button
                      type="button"
                      className="icon-button chat-search-delete"
                      title={"删除 " + x.name}
                      aria-label={"删除 " + x.name}
                      onClick={() => deleteQ(x, idx)}
                    >
                      <Trash2 size={15} />
                    </button>
                    <small className="chat-search-badge">{badge}</small>
                    <button
                      type="button"
                      className="icon-button"
                      title="提高优先级"
                      aria-label={"上移 " + x.name}
                      disabled={idx === 0}
                      onClick={() => moveQ(idx, -1)}
                    >
                      <ArrowUp size={15} />
                    </button>
                    <button
                      type="button"
                      className="icon-button"
                      title="降低优先级"
                      aria-label={"下移 " + x.name}
                      disabled={idx === s.searchProviders.length - 1}
                      onClick={() => moveQ(idx, 1)}
                    >
                      <ArrowDown size={15} />
                    </button>
                  </div>
                );
              })}
            </div>
            {deletedSearch && (
              <div className="chat-search-undo" role="status">
                <span>已删除「{deletedSearch.item.name}」</span>
                <button type="button" onClick={undoDeleteQ}>
                  撤销
                </button>
              </div>
            )}
            {s.searchProviders.length > 0 && (
            <select
              className="chat-full"
              aria-label="当前检索供应商"
              value={s.searchId}
              onChange={(e) => {
                reset();
                update((s) => ({ ...s, searchId: e.target.value }));
              }}
            >
              {s.searchProviders.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
            )}
            <div className="chat-inline chat-add-search">
              <select
                aria-label="新增检索模板"
                value={presetIndex}
                onChange={(e) => setPresetIndex(+e.target.value)}
              >
                {presets.map((x, i) => (
                  <option key={i} value={i}>
                    {x.name}
                  </option>
                ))}
              </select>
              <button
                onClick={() => addQ({ ...presets[presetIndex], id: uid() })}
              >
                <Plus size={15} />
                从模板新增
              </button>
            </div>
            {q && (
              <div className="chat-grid" key={q.id}>
                {text("检索源名称", q.name, (v) => patchQ({ name: v }))}
                <Field label="请求方法">
                  <select
                    aria-label="请求方法"
                    value={q.method}
                    onChange={(e) =>
                      patchQ({
                        method: e.target.value as SearchProvider["method"],
                      })
                    }
                  >
                    <option>GET</option>
                    <option>POST</option>
                  </select>
                </Field>
                {text("URL 模板", q.url, (v) => patchQ({ url: v }), true)}
                <MultiKeyField
                  value={q.apiKey}
                  set={(apiKey) => patchQ({ apiKey })}
                />
                <Field label="多 Key 选择策略" wide>
                  <select
                    aria-label="Key 选择策略"
                    value={q.keyPick || "round-robin"}
                    onChange={(e) =>
                      patchQ({ keyPick: e.target.value as SearchKeyPick })
                    }
                  >
                    <option value="round-robin">轮询均衡（Round-Robin）</option>
                    <option value="order">顺序故障切换（Order）</option>
                  </select>
                </Field>
                <details className="span-two chat-details">
                  <summary>请求模板与响应映射</summary>
                  <div className="chat-grid">
                    {text(
                      "Headers（JSON）",
                      q.headers,
                      (v) => patchQ({ headers: v }),
                      true,
                      true,
                      '{"Authorization":"Bearer {{apiKey}}"}',
                    )}
                    {q.method === "POST" &&
                      text(
                        "POST Body（JSON）",
                        q.body,
                        (v) => patchQ({ body: v }),
                        true,
                        true,
                        '{"query":"{{query}}","count":"{{limit}}"}',
                      )}
                    {(
                      [
                        ["resultsPath", "结果数组路径"],
                        ["titlePath", "标题字段"],
                        ["urlPath", "链接字段"],
                        ["snippetPath", "摘要字段"],
                      ] as const
                    ).map(([k, label]) =>
                      text(label, q[k], (v) => patchQ({ [k]: v })),
                    )}
                    <small className="span-two">
                      URL 支持 {"{{query}}、{{limit}}、{{apiKey}}"}
                      ；字段路径用点号分隔。
                    </small>
                  </div>
                </details>
                <Field label="测试检索词" wide>
                  <span className="chat-inline">
                    <input
                      aria-label="测试检索词"
                      value={testQuery}
                      onChange={(e) => setTestQuery(e.target.value)}
                    />
                    <button
                      disabled={testing}
                      onClick={() =>
                        void test(async (signal) => {
                          const list = await searchWeb(
                            q,
                            testQuery,
                            s.searchLimit,
                            signal,
                          );
                          return (
                            "检索成功 · " +
                            list.length +
                            " 条" +
                            (list[0] ? " · " + list[0].title : "")
                          );
                        })
                      }
                    >
                      测试检索
                    </button>
                    <button
                      disabled={testing}
                      onClick={() =>
                        void test(async (signal) => {
                          const list = await searchWithProviders(
                            s.searchProviders,
                            s.searchId,
                            s.searchMode || "fallback",
                            testQuery,
                            s.searchLimit,
                            signal,
                          );
                          return (
                            "调度检索成功 · " +
                            list.length +
                            " 条" +
                            (list[0] ? " · " + list[0].title : "")
                          );
                        })
                      }
                    >
                      测试调度
                    </button>
                  </span>
                </Field>
              </div>
            )}
          </>
        )}
        {tab === "prompt" && (
          <>
            <h3>当前会话 · {session.name}</h3>
            {text(
              "系统提示词",
              session.system,
              (v) =>
                update((s) => ({
                  ...s,
                  sessions: s.sessions.map((x) =>
                    x.id === session.id ? { ...x, system: v } : x,
                  ),
                })),
              true,
              true,
              "",
              8,
            )}
            <small>
              发送时替换：
              {"{{artists}} 画师串 · {{preset}} 预设 · {{combined}} 完整输出"}
            </small>
            <div className="chat-grid">
              <label className="chat-check" title="先讨论目标和方案，确认后再执行高成本操作">
                <input type="checkbox" checked={!!session.planMode}
                  onChange={(e) => update((state) => ({ ...state,
                    sessions: state.sessions.map((x) => x.id === session.id ? { ...x, planMode: e.target.checked } : x) }))}/>
                Plan / 建议讨论模式
              </label>
              <label className="chat-check" title="要求可直接复制的提示词代码块和逐词中文对照">
                <input type="checkbox" checked={session.promptFormat !== false}
                  onChange={(e) => update((state) => ({ ...state,
                    sessions: state.sessions.map((x) => x.id === session.id ? { ...x, promptFormat: e.target.checked } : x) }))}/>
                强制提示词代码块＋中文对照
              </label>
            </div>
            <div className="chat-section-line chat-divider">
              <h3>提示词模板库</h3>
              <div className="chat-tools">
                <button
                  type="button"
                  onClick={() => {
                    const existing = new Set(
                      s.templates.map((x) => x.name.trim()),
                    );
                    const additions = builtinTemplates().filter(
                      (x) => !existing.has(x.name.trim()),
                    );
                    if (!additions.length) {
                      setStatus("内置详尽预设已全部在模板库中");
                      return;
                    }
                    update((s) => ({
                      ...s,
                      templates: [...s.templates, ...additions],
                      defaultTemplateId: additions[0].id,
                    }));
                    setTemplate(additions[0].id);
                    setStatus(`已补充 ${additions.length} 套内置详尽预设`);
                  }}
                >
                  <Sparkles size={15} />
                  补充内置预设
                </button>
                <Tools
                  noun="提示词模板"
                  add={() => addT({ id: uid(), name: "新模板", text: "" })}
                  duplicate={
                    t &&
                    (() => addT({ ...t, id: uid(), name: t.name + " 副本" }))
                  }
                  del={t && (() => remove("t", t.id, t.name))}
                />
              </div>
            </div>
            <select
              className="chat-full"
              aria-label="提示词模板"
              value={templateId}
              onChange={(e) => chooseTemplate(e.target.value)}
            >
              {s.templates.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
            {t && (
              <div className="chat-grid">
                {text("模板名称", t.name, (v) => patchT({ name: v }), true)}
                {text(
                  "模板正文",
                  t.text,
                  (v) => patchT({ text: v }),
                  true,
                  true,
                  "",
                  9,
                )}
                <button
                  onClick={() => {
                    update((s) => ({
                      ...s,
                      sessions: s.sessions.map((x) =>
                        x.id === session.id ? { ...x, system: t.text, promptTemplateId: t.id } : x,
                      ),
                    }));
                    setStatus("已应用到当前会话");
                  }}
                >
                  应用到当前会话
                </button>
                <button
                  onClick={() => {
                    const n = newSession(t.name, t.text, t.id);
                    update((s) => ({
                      ...s,
                      sessions: [n, ...s.sessions],
                      sessionId: n.id,
                      defaultTemplateId: t.id,
                    }));
                    onClose();
                  }}
                >
                  基于模板新建会话
                </button>
              </div>
            )}
          </>
        )}
        {tab === "backup" && (
          <>
            <h3>聊天数据备份</h3>
            <p>
              包含会话、分支、附件、提示词和供应商配置。画师调配台的备份单独管理。
            </p>
            <label className="chat-check">
              <input
                type="checkbox"
                checked={strip}
                disabled={testing}
                onChange={(e) => {
                  setStrip(e.target.checked);
                  setExported("");
                }}
              />
              导出时剔除 API Key
            </label>
            <small>
              {strip
                ? "自定义请求头的固定值也会清空；认证推荐使用 {{apiKey}} 占位符。"
                : "此备份将包含明文凭据，只应保存在可信设备。"}
            </small>
            <div className="chat-tools">
              <button
                disabled={testing}
                onClick={() =>
                  void test(async (signal) => {
                    const data = await exportChatBackup(s, strip);
                    if (signal.aborted) return "";
                    setExported(data);
                    return requestTextDownload(exportFile(data))
                      ? "已请求下载聊天备份"
                      : "可复制备份文本或保存 / 分享";
                  })
                }
              >
                导出聊天备份
              </button>
              <label className="file-button">
                导入聊天备份
                <input
                  type="file"
                  aria-label="导入聊天备份"
                  disabled={testing}
                  accept=".json,application/json"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (!file) return;
                    try {
                      setPending(readChatBackup(await file.text()));
                      setStatus("");
                    } catch (err) {
                      setPending(null);
                      setStatus((err as Error).message);
                    }
                  }}
                />
              </label>
              {raw && (
                <button
                  onClick={() =>
                    requestTextDownload({
                      name: "原聊天存档.txt",
                      content: raw,
                      type: "text/plain",
                    })
                  }
                >
                  导出原存档
                </button>
              )}
            </div>
            {exported && (
              <div className="chat-tools">
                <button
                  onClick={async () =>
                    setStatus(
                      (await copyTextToClipboard(exported))
                        ? "已复制备份"
                        : "复制失败，请使用下载",
                    )
                  }
                >
                  复制备份文本
                </button>
                {canShareTextFile(exportFile(exported)) && (
                  <button
                    onClick={() => void shareTextFile(exportFile(exported))}
                  >
                    保存 / 分享
                  </button>
                )}
              </div>
            )}
            {pending && (
              <div className="chat-confirm">
                <p>
                  将用备份中的 {pending.state.sessions.length}{" "}
                  个会话及供应商设置替换当前聊天数据。发送前请核对服务地址。
                </p>
                <button
                  disabled={testing}
                  onClick={() =>
                    void test(async (signal) => {
                      await storeAttachments(pending.files);
                      if (signal.aborted) {
                        await deleteAttachments(
                          pending.files.map((f) => f.file.id),
                        );
                        return "";
                      }
                      onRestore(pending.state);
                      setPending(null);
                      onClose();
                      return "";
                    })
                  }
                >
                  确认恢复
                </button>{" "}
                <button
                  onClick={() => {
                    reset();
                    setPending(null);
                  }}
                >
                  取消
                </button>
              </div>
            )}
            <div className="chat-divider">
              <UpdateSettingsSection
                onFoundRelease={(rel) => {
                  onClose();
                  onFoundRelease?.(rel);
                }}
              />
            </div>
          </>
        )}
        {confirm && (
          <div className="chat-confirm" ref={confirmRef}>
            <p>{confirm.label}</p>
            <button onClick={confirm.run}>确认删除</button>{" "}
            <button onClick={() => setConfirm(null)}>取消</button>
          </div>
        )}
        {status && (
          <div role="status" className="chat-feedback">
            {status}
          </div>
        )}
      </div>
    </ChatDialog>
  );
}
