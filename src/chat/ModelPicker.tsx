import { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  Eye,
  RefreshCw,
  Search,
  Settings2,
} from "lucide-react";
import { activeModel, providerModels } from "./model-library";
import { listModels } from "./providers";
import type { Provider } from "./types";

export function ModelPicker({
  providers,
  active,
  busy,
  onSelect,
  onLoad,
  onManage,
}: {
  providers: Provider[];
  active?: Provider;
  busy: boolean;
  onSelect: (provider: string, model: string) => void;
  onLoad: (provider: string, ids: string[]) => void;
  onManage: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [feedback, setFeedback] = useState("");
  const request = useRef<AbortController | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const target = matchMedia("(pointer: coarse)").matches
      ? root.current?.querySelector<HTMLElement>(
          ".chat-model-option[aria-pressed=true], .chat-manage-models",
        )
      : root.current?.querySelector<HTMLInputElement>(".chat-find input");
    target?.focus({ preventScroll: true });
    const outside = (e: PointerEvent) => {
      if (e.target instanceof Node && !root.current?.contains(e.target))
        setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      request.current?.abort();
    };
  }, [open]);
  async function refresh() {
    if (!active || refreshing) return;
    const controller = new AbortController();
    request.current = controller;
    setRefreshing(true);
    setFeedback("");
    try {
      const ids = await listModels(active, controller.signal);
      if (!controller.signal.aborted) {
        onLoad(active.id, ids);
        setFeedback(active.name + " · 已载入 " + ids.length + " 个模型");
      }
    } catch (e) {
      if (!controller.signal.aborted) setFeedback((e as Error).message);
    } finally {
      if (request.current === controller) {
        request.current = null;
        setRefreshing(false);
      }
    }
  }
  const filter = query.trim().toLowerCase();
  const groups = open
    ? providers
        .map((p) => ({
          provider: p,
          models: providerModels(p).filter((m) =>
            (p.name + " " + m.id).toLowerCase().includes(filter),
          ),
        }))
        .filter((g) => g.models.length)
    : [];
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  return (
    <div
      className="chat-model-picker"
      ref={root}
      onBlur={(e) => {
        if (e.relatedTarget && !root.current?.contains(e.relatedTarget))
          setOpen(false);
      }}
    >
      <button
        ref={trigger}
        type="button"
        className="chat-model-trigger"
        aria-label="切换聊天模型"
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={busy}
        title={
          active?.model ? active.name + " / " + active.model : "选择聊天模型"
        }
        onClick={() => {
          setQuery("");
          setFeedback("");
          setOpen(!open);
        }}
      >
        <span>{active?.model || "选择模型"}</span>
        {active && activeModel(active)?.vision && (
          <Eye className="chat-active-vision" size={14} aria-label="支持视觉" />
        )}
        <ChevronDown size={14} aria-hidden />
      </button>
      {open && !busy && (
        <div
          className="chat-model-menu"
          role="dialog"
          aria-label="选择聊天模型"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              close();
              return;
            }
            const options = Array.from(
              e.currentTarget.querySelectorAll<HTMLButtonElement>(
                ".chat-model-option",
              ),
            );
            const index = options.indexOf(
              document.activeElement as HTMLButtonElement,
            );
            if (
              e.key === "Enter" &&
              e.target instanceof HTMLInputElement &&
              options.length
            ) {
              e.preventDefault();
              options[0].click();
            } else if (
              (e.key === "ArrowDown" || e.key === "ArrowUp") &&
              options.length
            ) {
              e.preventDefault();
              const next =
                e.key === "ArrowDown"
                  ? index + 1
                  : index < 1
                    ? options.length - 1
                    : index - 1;
              options[next % options.length].focus();
            }
          }}
        >
          <div className="chat-find">
            <Search size={15} />
            <input
              aria-label="搜索模型"
              placeholder="搜索模型或供应商"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div className="chat-model-options">
            {groups.map(({ provider, models }) => (
              <section key={provider.id} aria-label={provider.name}>
                <h3>{provider.name || "未命名供应商"}</h3>
                {models.map((m) => {
                  const current =
                    provider.id === active?.id && m.id === active.model.trim();
                  return (
                    <button
                      key={m.id}
                      type="button"
                      className="chat-model-option"
                      aria-pressed={current}
                      title={m.id}
                      onClick={() => {
                        onSelect(provider.id, m.id);
                        close();
                      }}
                    >
                      <span>{m.id}</span>
                      {m.vision && (
                        <span className="chat-vision-tag">
                          <Eye size={13} />
                          视觉
                        </span>
                      )}
                      {current && <Check size={15} aria-label="已选择" />}
                    </button>
                  );
                })}
              </section>
            ))}
            {!groups.length && (
              <p>{filter ? "没有匹配的模型" : "还没有添加模型"}</p>
            )}
          </div>
          {feedback && (
            <div className="chat-picker-feedback" role="status">
              {feedback}
            </div>
          )}
          <div className="chat-picker-actions">
            {active && (
              <button
                type="button"
                disabled={refreshing}
                onClick={() => void refresh()}
                title={"从「" + active.name + "」读取模型列表"}
              >
                <RefreshCw size={14} className={refreshing ? "spin" : ""} />
                {refreshing ? "拉取中…" : "拉取模型"}
              </button>
            )}
            <button
              type="button"
              className="chat-manage-models"
              onClick={() => {
                setOpen(false);
                onManage();
              }}
            >
              <Settings2 size={15} />
              管理模型
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
