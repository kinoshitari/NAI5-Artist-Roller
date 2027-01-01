import { useEffect, useRef, useState } from "react";
import { ArrowDownToLine, Check, Copy, FileImage, Plus, Sparkles, X } from "lucide-react";
import { copyTextToClipboard } from "../browser-io";
import {
  inspectImageFile,
  splitLeadingArtists,
  type ImageTagMetadata,
} from "./metadata";
import { ImageViewer } from "./ImageViewer";

interface InspectedImage {
  name: string;
  size: number;
  url: string;
  meta: ImageTagMetadata;
}

export function ImageTagInspector({
  onImportSubject,
  onAppendSubject,
  onImportArtists,
}: {
  onImportSubject?: (text: string) => void;
  onAppendSubject?: (text: string) => void;
  onImportArtists?: (text: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [item, setItem] = useState<InspectedImage | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [zoom, setZoom] = useState(false);
  const [copied, setCopied] = useState(false);
  const [feedback, setFeedback] = useState("");

  useEffect(() => {
    if (!item) return;
    const currentUrl = item.url;
    return () => URL.revokeObjectURL(currentUrl);
  }, [item]);

  async function handleFile(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setFeedback("");
    setCopied(false);
    try {
      const meta = await inspectImageFile(file);
      const url = URL.createObjectURL(file);
      setItem({ name: file.name, size: file.size, url, meta });
      if (meta.format === "none") {
        setFeedback("未检测到原始生成 Tag（图片可能已清除元数据）。");
      }
    } catch {
      setFeedback("无法读取此图片，请选择有效的 PNG / WebP / JPEG 图片。");
    } finally {
      setBusy(false);
    }
  }

  function flash(msg: string) {
    setFeedback(msg);
    setTimeout(() => {
      setFeedback((cur) => (cur === msg ? "" : cur));
    }, 2600);
  }

  const split = item?.meta.prompt ? splitLeadingArtists(item.meta.prompt) : { artists: "", subject: "" };
  const hasArtistPrefix = !!split.artists && !!split.subject;

  return (
    <section
      className={`tag-inspector${dragOver ? " drag-over" : ""}`}
      aria-label="导入图片查看原始 Tag"
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) {
          setDragOver(false);
        }
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setDragOver(false);
        const imgFile = Array.from(e.dataTransfer.files).find((f) => f.type.startsWith("image/") || /\.(png|webp|jpe?g)$/i.test(f.name));
        void handleFile(imgFile ?? e.dataTransfer.files[0]);
      }}
    >
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/webp,image/jpeg,.png,.webp,.jpg,.jpeg"
        hidden
        aria-label="导入图片查看原始 Tag"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          void handleFile(f);
        }}
      />
      <div className="tag-inspector-bar">
        <button
          type="button"
          className="tag-inspector-pick"
          disabled={busy}
          onClick={() => inputRef.current?.click()}
        >
          <FileImage size={15} />
          {busy ? "正在读取元数据…" : item ? "换一张图查 Tag" : "导入图片查原始 Tag"}
        </button>
        {item && (
          <button
            type="button"
            className="icon-button"
            aria-label="关闭读图面板"
            title="关闭读图面板"
            onClick={() => {
              setItem(null);
              setZoom(false);
              setFeedback("");
            }}
          >
            <X size={16} />
          </button>
        )}
      </div>
      {item && (
        <div className="tag-inspector-card">
          <div className="tag-inspector-head">
            <button
              type="button"
              className="tag-inspector-thumb"
              aria-label="放大导入的图片"
              onClick={() => setZoom(true)}
            >
              <img src={item.url} alt={item.name} />
            </button>
            <div className="tag-inspector-meta">
              <strong title={item.name}>{item.name}</strong>
              <span className="tag-inspector-badge">
                {item.meta.sourceLabel || "无生成元数据"}
                {item.meta.fromStealthAlpha ? " · 隐写通道" : ""}
              </span>
              {Object.keys(item.meta.params).length > 0 && (
                <small>
                  {Object.entries(item.meta.params)
                    .slice(0, 6)
                    .map(([k, v]) => `${k} ${v}`)
                    .join(" · ")}
                </small>
              )}
            </div>
          </div>
          {item.meta.prompt ? (
            <>
              <div className="tag-inspector-section">
                <div className="tag-inspector-label">原始正向提示词</div>
                <pre className="tag-inspector-prompt">{item.meta.prompt}</pre>
              </div>
              <div className="tag-inspector-actions">
                {onImportSubject && (
                  <button
                    type="button"
                    className="image-primary"
                    onClick={() => {
                      onImportSubject(item.meta.prompt);
                      flash("已导入到主体提示词框");
                    }}
                  >
                    <ArrowDownToLine size={14} />
                    导入到主体提示词
                  </button>
                )}
                {onImportSubject && hasArtistPrefix && (
                  <button
                    type="button"
                    title="自动去掉开头的 artist: 画师串，只把主体词导入到主体提示词框"
                    onClick={() => {
                      onImportSubject(split.subject);
                      flash("已去画师串并导入主体提示词");
                    }}
                  >
                    <Sparkles size={14} />
                    去画师串导入主体
                  </button>
                )}
                {onAppendSubject && (
                  <button
                    type="button"
                    onClick={() => {
                      onAppendSubject(hasArtistPrefix ? split.subject : item.meta.prompt);
                      flash("已追加到主体提示词框");
                    }}
                  >
                    <Plus size={14} />
                    追加到主体
                  </button>
                )}
                {onImportArtists && hasArtistPrefix && (
                  <button
                    type="button"
                    onClick={() => {
                      onImportArtists(split.artists);
                      flash("已导入开头画师串到画师框");
                    }}
                  >
                    导入画师串
                  </button>
                )}
                <button
                  type="button"
                  onClick={async () => {
                    if (await copyTextToClipboard(item.meta.prompt)) {
                      setCopied(true);
                      setTimeout(() => setCopied(false), 2000);
                    }
                  }}
                >
                  {copied ? <Check size={14} /> : <Copy size={14} />}
                  {copied ? "已复制" : "复制原始 Tag"}
                </button>
              </div>
            </>
          ) : (
            <p className="tag-inspector-empty">
              未检测到 NovelAI / SD WebUI / ComfyUI 原始提示词。社交软件转发或二次压缩通常会抹除图片元数据。
            </p>
          )}
          {item.meta.characters.length > 0 && (
            <div className="tag-inspector-section">
              <div className="tag-inspector-label">多角色提示词（{item.meta.characters.length}）</div>
              {item.meta.characters.map((c, idx) => (
                <div key={idx} className="tag-inspector-char">
                  <span>角色 {idx + 1}：{c.prompt}</span>
                  {c.negative && <small>排除：{c.negative}</small>}
                </div>
              ))}
            </div>
          )}
          {item.meta.negative && (
            <details className="tag-inspector-details">
              <summary>负面提示词</summary>
              <pre className="tag-inspector-prompt">{item.meta.negative}</pre>
            </details>
          )}
          {Object.keys(item.meta.rawFields).length > 0 && (
            <details className="tag-inspector-details">
              <summary>原始元数据字段（{Object.keys(item.meta.rawFields).length}）</summary>
              <div className="tag-inspector-raw">
                {Object.entries(item.meta.rawFields).map(([k, v]) => (
                  <div key={k} className="tag-inspector-raw-row">
                    <strong>{k}</strong>
                    <span>{v.length > 600 ? v.slice(0, 600) + "…" : v}</span>
                  </div>
                ))}
              </div>
            </details>
          )}
        </div>
      )}
      {feedback && (
        <p className="tag-inspector-status" role="status">
          {feedback}
        </p>
      )}
      {zoom && item && (
        <ImageViewer
          url={item.url}
          download={
            <a className="image-download" href={item.url} download={item.name}>
              下载原图
            </a>
          }
          close={() => setZoom(false)}
        />
      )}
    </section>
  );
}
