import { useEffect, useState } from "react";
import { compressionNote, defaultCompression, planContext } from "./context-policy";
import type { ContextMessage } from "./context-policy";
import { formatBytes } from "./transport";
import { SendModeSelect, sendModeHint } from "./SendModeSelect";
import type { ContextCompression, Provider, SendMode } from "./types";

function NumberField({ label, value, min = 1, step = 1, set }: {
  label: string; value: number; min?: number; step?: number | "any"; set: (n: number) => void;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  return (
    <label className="chat-field">
      <span>{label}</span>
      <input type="number" min={min} step={step} value={draft}
        onChange={({ currentTarget: input }) => {
          setDraft(input.value);
          const n = input.valueAsNumber;
          if (input.validity.valid && Number.isFinite(n) && (step === "any" || Number.isSafeInteger(n)))
            set(n);
        }}
        onBlur={() => setDraft(String(value))}
      />
    </label>
  );
}

export function ContextSettings({ provider, messages, system, update, mode, changeMode }: {
  provider: Provider; messages: ContextMessage[]; system: string;
  update: (patch: Partial<Provider>) => void;
  mode: SendMode; changeMode: (mode: SendMode) => void;
}) {
  const rules = provider.contextCompression ?? defaultCompression;
  const change = (patch: Partial<ContextCompression>) =>
    update({ contextCompression: { ...rules, ...patch } });
  const plan = planContext(provider, messages, system, mode);
  const note = compressionNote(plan);
  return (
    <section className="chat-context-settings">
      <div className="chat-section-line"><h3>上下文与压缩</h3><small>{provider.name}</small></div>
      <div className="chat-mode-setting">
        <label className="chat-field"><span>本会话发送方式</span><SendModeSelect value={mode} onChange={changeMode} /></label>
        <p>{sendModeHint(mode)}</p>
      </div>
      <div className="chat-grid">
        <NumberField label="发送消息上限（含本条）" value={provider.context}
          set={(context) => update({ context })} />
        <label className="chat-check">
          <input type="checkbox" checked={rules.enabled}
            onChange={(e) => change({ enabled: e.target.checked })} />
          自动压缩历史
        </label>
      </div>
      {rules.enabled && (
        <div className="chat-grid chat-context-rules">
          <NumberField label="文本阈值（tokens）" min={256} value={rules.thresholdTokens}
            set={(thresholdTokens) => change({ thresholdTokens })} />
          <NumberField label="体积阈值（MiB）" min={0.25} step="any" value={rules.thresholdMiB}
            set={(thresholdMiB) => change({ thresholdMiB })} />
          <NumberField label="保留最近原文（条）" value={rules.keepRecent}
            set={(keepRecent) => change({ keepRecent })} />
          <p className="span-two">达到任一阈值时，早期文字取首尾摘录，历史附件只带文件名。本条消息不截断，图片按上方发送方式处理。</p>
        </div>
      )}
      <section className="chat-context-preview" aria-label="上下文预览">
        <div className="chat-section-line"><h4>本分支预览</h4><span>{plan.turns.length} 条消息</span></div>
        <dl>
          <dt>文本估算</dt>
          <dd>{plan.before.tokens !== plan.after.tokens && <span>{plan.before.tokens.toLocaleString("zh-CN")} → </span>}
            {plan.after.tokens.toLocaleString("zh-CN")} tokens</dd>
          <dt>内容与附件</dt>
          <dd>{plan.before.bytes !== plan.after.bytes && <span>{formatBytes(plan.before.bytes)} → </span>}
            {formatBytes(plan.after.bytes)}</dd>
        </dl>
        {note && <p>{note}</p>}
        <small title="文本按每 3 个 UTF-8 字节约 1 token 估算">含当前输入和系统提示词。token 仅估算文本；附件按原文件编码估算{mode === "scaled" ? "，适屏图的实际大小见回复底部" : ""}。</small>
      </section>
    </section>
  );
}
