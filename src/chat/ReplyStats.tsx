import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, Timer } from "lucide-react";
import { AssistantReply } from "./AssistantReply";
import type { ReplyStats } from "./types";

function duration(ms: number) {
  if (ms > 0 && ms < 100) return "<0.1 秒";
  if (ms < 60_000) return (ms / 1000).toFixed(1) + " 秒";
  const seconds = Math.floor(ms / 1000);
  return Math.floor(seconds / 60) + " 分 " + (seconds % 60) + " 秒";
}
const format = (n: number) => n.toLocaleString("zh-CN");
const firstTextLabel = "从模型请求发出到首段正文到达，包含网络和服务端等待";

export function LiveReplyStatus({
  started,
  phase,
}: {
  started: number | null;
  phase: string;
}) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (started === null) return;
    const timer = setInterval(() => tick((n) => n + 1), 250);
    return () => clearInterval(timer);
  }, [started]);
  const title =
    phase === "正在思考" ? firstTextLabel : "从模型请求发出至今的耗时";
  return (
    <span
      className="chat-live-time"
      title={started !== null ? title : undefined}
    >
      {started !== null && <Timer size={13} aria-hidden />}
      {phase}
      {started !== null ? " · " + duration(performance.now() - started) : "…"}
    </span>
  );
}

export function ReasoningSummary({
  text,
  firstMs,
  live = false,
}: {
  text: string;
  firstMs?: number;
  live?: boolean;
}) {
  return (
    <details className="chat-reasoning" open={live || undefined}>
      <summary>
        <ChevronRight size={15} aria-hidden />
        推理摘要
        {firstMs !== undefined && (
          <small title="从模型请求发出到首段摘要到达">
            首段 {duration(firstMs)}
          </small>
        )}
      </summary>
      <AssistantReply text={text} />
    </details>
  );
}

export function ReplyReceipt({
  stats,
  model,
  interrupted,
}: {
  stats: ReplyStats;
  model?: string;
  interrupted?: boolean;
}) {
  const usage = stats.usage;
  const breakdown = [
    ["输入", usage?.input],
    ["输出", usage?.output],
    ["其中推理", usage?.reasoning],
    ["写入缓存", usage?.cacheWrite],
  ] as const;
  const counts = breakdown.filter(([, n]) => n !== undefined);
  const summary = usage
    ? [
        usage.total !== undefined
          ? format(usage.total) + " tokens"
          : "总量未返回",
        usage.cached !== undefined
          ? "缓存命中 " + format(usage.cached)
          : "缓存未返回",
      ].join(" · ")
    : "用量未返回";
  return (
    <footer className="chat-receipt" aria-label="本次回复统计">
      <div className="chat-receipt-model">
        {stats.provider}
        {model && " (" + model + ")"}
      </div>
      {stats.fastRequested && (
        <div className="chat-receipt-speed">
          已请求 Fast · {stats.reportedTier ? "服务返回 " + stats.reportedTier : "服务未报告档位"}
        </div>
      )}
      {stats.contextNote && <div>{stats.contextNote}</div>}
      <div className="chat-receipt-values">
        {stats.firstTextMs !== undefined && (
          <span title={firstTextLabel}>
            首字等待 {duration(stats.firstTextMs)}
          </span>
        )}
        <span>总耗时 {duration(stats.elapsedMs)}</span>
        {counts.length ? (
          <details className="chat-usage-detail">
            <summary>
              {interrupted && "已上报 "}
              {summary}
              <ChevronDown size={12} />
            </summary>
            <div>
              {counts.map(([label, value]) => (
                <span key={label}>
                  {label} {format(value!)}
                </span>
              ))}
            </div>
          </details>
        ) : (
          <span>{summary}</span>
        )}
      </div>
    </footer>
  );
}
