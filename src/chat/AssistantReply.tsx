import { Children, createContext, isValidElement, memo, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import Markdown from "react-markdown";
import type { Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  ImageIcon,
  WrapText,
} from "lucide-react";
import { ChatImageCard, type ChatImages } from "../imagegen/ChatImage";
import { closedImageBlock, manualCharacterRequest } from "../imagegen/protocol";
import { copyTextToClipboard } from "../browser-io";

function CodeBlock({ body, language, onImage }: { body: string; language: string; onImage?: () => void }) {
  const [wrap, setWrap] = useState(false);
  const [folded, setFolded] = useState(false);
  const [copied, setCopied] = useState<"idle" | "done" | "failed">("idle");
  useEffect(() => {
    if (copied === "idle") return;
    const timer = setTimeout(() => setCopied("idle"), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  const lines = body.split(/\r\n?|\n/);
  return (
    <section
      className={"chat-code" + (wrap ? " wrapped" : "")}
      aria-label={language + " 代码块"}
    >
      <div className="chat-code-bar">
        <span className="chat-code-language">
          <Code2 size={15} aria-hidden />
          <span title={language}>{language}</span>
        </span>
        {onImage && <button type="button" className="code-tool code-image-action" aria-label="用此提示词生图"
          title="用此提示词生图" onClick={onImage}><ImageIcon size={15}/><span>用此提示词生图</span></button>}
        <button
          type="button"
          className="code-tool"
          aria-label="代码自动换行"
          title="自动换行"
          aria-pressed={wrap}
          onClick={() => setWrap(!wrap)}
        >
          <WrapText size={15} />
        </button>
        <button
          type="button"
          className="code-tool"
          aria-label="复制代码"
          title="只复制这段内容"
          onClick={async () =>
            setCopied((await copyTextToClipboard(body)) ? "done" : "failed")
          }
        >
          {copied === "done" ? <Check size={14} /> : <Copy size={14} />}
          <span aria-live="polite">
            {copied === "done"
              ? "已复制"
              : copied === "failed"
                ? "请选中复制"
                : "复制"}
          </span>
        </button>
        <button
          type="button"
          className="code-tool"
          aria-label={folded ? "展开代码" : "收起代码"}
          aria-expanded={!folded}
          title={folded ? "展开" : "收起"}
          onClick={() => setFolded(!folded)}
        >
          {folded ? <ChevronRight size={15} /> : <ChevronDown size={15} />}
        </button>
      </div>
      {!folded && (
        <pre tabIndex={0} aria-label="代码内容">
          <code>
            {lines.map((line, i) => (
              <span className="chat-code-line" key={i}>
                <span
                  className="chat-code-number"
                  style={{ minWidth: String(lines.length).length + 1 + "ch" }}
                  aria-hidden
                >
                  {i + 1}
                </span>
                <span className="chat-code-source">{line}</span>
              </span>
            ))}
          </code>
        </pre>
      )}
    </section>
  );
}

const imagesContext = createContext<(ChatImages & { source: string }) | undefined>(undefined);
const components: Components = {
  pre({ children, node }) {
    const images = useContext(imagesContext);
    const code = Children.toArray(children)[0];
    if (
      !isValidElement<{ className?: string; children?: ReactNode }>(code) ||
      code.type !== "code"
    )
      return <pre>{children}</pre>;
    // mdast adds one final LF when rendering a code node. Keep intentional whitespace in the body.
    const body =
      typeof code.props.children === "string"
        ? code.props.children.replace(/\n$/, "")
        : "";
    const language =
      /(?:^|\s)language-(\S+)/.exec(code.props.className ?? "")?.[1] || "text";
    const scope = images?.scope + ":code:" + (node?.position?.start.offset ?? 0);
    if (images && language.toLowerCase() === "image-gen") {
      const pos = node?.position;
      const complete = !!pos && pos.start.column <= 4 && closedImageBlock(
        images.source.slice((pos.start.offset ?? 0) - pos.start.column + 1, pos.end.offset));
      return <ChatImageCard key={scope} scope={scope} text={body} controls={images} complete={complete}/>;
    }
    return <CodeBlock body={body} language={language.toUpperCase()}
      onImage={images && body.trim() ? () => images.usePrompt(body, scope) : undefined}/>;
  },
  table({ children }) {
    return (
      <div className="chat-table-scroll">
        <table>{children}</table>
      </div>
    );
  },
  a({ href, children }) {
    return href && /^(https?:\/\/|mailto:)/i.test(href) ? (
      <a href={href} rel="noopener noreferrer" target="_blank">
        {children}
      </a>
    ) : (
      <>{children}</>
    );
  },
  img({ alt }) {
    return <span>{alt || "图片"}</span>;
  },
};
const plugins = [remarkGfm];
export const AssistantReply = memo(function AssistantReply({
  text,
  images,
}: {
  text: string;
  images?: ChatImages;
}) {
  const manual = useMemo(() => images?.enabled ? manualCharacterRequest(text, images.question) : undefined,
    [text, images?.enabled, images?.question]);
  return (
    <div className="chat-message-text chat-markdown">
      <imagesContext.Provider value={images && { ...images, source: text }}>
        <Markdown remarkPlugins={plugins} components={components} skipHtml>{text}</Markdown>
      </imagesContext.Provider>
      {images && manual && <ChatImageCard scope={images.scope + ":characters"} controls={images}
        text={manual.text} complete={false} note={manual.note}/>}
    </div>
  );
});
