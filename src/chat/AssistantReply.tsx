import { Children, isValidElement, memo, useEffect, useState } from "react";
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
  WrapText,
} from "lucide-react";
import { copyTextToClipboard } from "../browser-io";

function CodeBlock({ body, language }: { body: string; language: string }) {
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
          {language}
        </span>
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

const components: Components = {
  pre({ children }) {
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
    return <CodeBlock body={body} language={language.toUpperCase()} />;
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
}: {
  text: string;
}) {
  return (
    <div className="chat-message-text chat-markdown">
      <Markdown remarkPlugins={plugins} components={components} skipHtml>
        {text}
      </Markdown>
    </div>
  );
});
