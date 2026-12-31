import { useEffect, useRef, useState } from "react";
import { capacity, compressionNote, defaultCompression, estimateTokens, planContext } from "./context-policy";
import { compactHistory, summaryBatches, summarySource } from "./compaction";
import { pathTo } from "./tree";
import type { ContextMessage } from "./context-policy";
import { formatBytes } from "./transport";
import { configureModel, usesResponseContinuation } from "./model-library";
import { SendModeSelect, sendModeHint } from "./SendModeSelect";
import type { ContextCompression, ContextDigest, Provider, SendMode, Session } from "./types";

export function NumberField({ label, value, min = 1, step = 1, set }: {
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

const num = (value:number) => value.toLocaleString("zh-CN");
export function CapacityButton({ tokens, limit, omitted = 0, open, disabled }: {
  tokens:number; limit:number; omitted?:number; open:()=>void; disabled:boolean;
}) {
  const pct = Math.ceil(tokens * 100 / limit);
  const label = "文本上下文约 " + num(tokens) + " / " + num(limit) + " tokens"
    + (omitted > 0 ? "（已截断 " + omitted + " 条早期消息）" : "");
  return <button className="chat-quick context-meter" data-high={pct>=85 || omitted > 0} title={label+" · 调整或压缩"}
    aria-label="上下文容量" disabled={disabled} onClick={open}>
    <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden>
      <circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" strokeWidth="2.5" opacity=".22"/>
      <circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" strokeWidth="2.5"
        pathLength="100" strokeDasharray={Math.min(100,pct)+" 100"} transform="rotate(-90 10 10)"/>
    </svg>
    <span>{omitted > 0 ? `${pct}% · 截断${omitted}` : `${pct}%`}</span>
  </button>;
}

export function ContextSettings({ provider, messages, system, update, mode, changeMode, session, setDigest }: {
  provider: Provider; messages: ContextMessage[]; system: string;
  session: Session; setDigest:(value?:ContextDigest)=>void;
  update: (patch: Partial<Provider>) => void;
  mode: SendMode; changeMode: (mode: SendMode) => void;
}) {
  const rules = provider.contextCompression ?? defaultCompression;
  const change = (patch: Partial<ContextCompression>) =>
    update({ contextCompression: { ...rules, ...patch } });
  const digest = session.branches.find(b=>b.id===session.activeBranchId)?.digest;
  const plan = planContext(provider, messages, system, mode, digest);
  const limit = capacity(provider), used = plan.after.tokens;
  const history = pathTo(session);
  const answerCount = history.filter(n => n.role === "assistant" && !n.interrupted && n.text.trim()).length;
  const defaultKeep = Math.min(4, Math.max(1, answerCount - 1));
  const [customKeep, setKeep] = useState<number | null>(null);
  const keep = customKeep ?? defaultKeep;
  const [status, setStatus] = useState("");
  const [running, setRunning] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(()=>()=>controller.current?.abort(), []);
  const source = summarySource(history,digest,keep);
  const batches = summaryBatches(source.text,provider).length;
  const previousInput = history.slice().reverse().find(n=>n.stats?.usage?.input !== undefined)?.stats?.usage?.input;
  async function compact() {
    if (controller.current) return;
    const c = new AbortController();
    controller.current = c;
    setRunning(true);
    try {
      const next = await compactHistory(provider,source,c.signal,(i,n)=>setStatus("正在整理历史 " + i + " / " + n + "…"));
      c.signal.throwIfAborted();
      setDigest(next);
      setStatus("摘要已应用 · 约 " + num(estimateTokens(source.previous + source.text)) + " → " + num(estimateTokens(next.text)) + " tokens");
    } catch (e) {
      setStatus(c.signal.aborted ? "已取消，原上下文未变。" : (e as Error).message);
    } finally { controller.current = null; setRunning(false); }
  }
  const note = compressionNote(plan);
  const linked = usesResponseContinuation(provider);
  const largerLimit = Math.max(80, Math.ceil(messages.length / 20) * 20);
  return (
    <section className="chat-context-settings">
      <div className="chat-section-line"><h3>上下文与压缩</h3><small>{provider.name}</small></div>
      <div className="context-usage">
        <div><strong>约 {num(used)} / {num(limit)} tokens</strong><span>{used > limit ?
          "超出 " + num(used-limit) : "剩余 " + num(limit-used)}</span></div>
        <progress aria-label="文本容量占用" max={limit} value={Math.min(used,limit)}/>
        <small>按文本估算，不含图片与 PDF。{previousInput !== undefined && "上次接口报告输入 " + num(previousInput) + " tokens。"}</small>
      </div>
      <fieldset disabled={running} className="context-fields">
        <div className="chat-grid">
          <NumberField label="模型文本预算（tokens）" min={1024} value={limit}
            set={contextTokens=>update(configureModel(provider,{contextTokens}))}/>
          <NumberField label="发送消息上限（含本条）" value={provider.context} set={context => update({context})}/>
        </div>
        <small>预算由你设定，默认以 128,000 为参考。超过自设预算时暂停发送，不会偷偷截短消息。</small>
        <div className="compact-controls">
          <label>保留最近
            <select aria-label="压缩后保留轮数" value={keep} onChange={e=>setKeep(+e.target.value)}>
              {[0,1,2,3,4,6,8,12,16].map(n=><option value={n} key={n}>{n} 轮原文</option>)}
            </select>
          </label>
          <button type="button" className="chat-compact" disabled={!provider.model || !source.count || provider.context===1}
            onClick={()=>void compact()}>手动压缩</button>
        </div>
        <small>{provider.context === 1 ? "请先调高消息上限，让摘要可随本条发送。" :
          source.count ? "将本分支较早的 " + source.count + " 条正文（含窗口外历史）和附件名交给当前模型，预计调用 " + batches + " 次，可能计费。保留原记录。" :
          "暂无可压缩的旧对话，可减少保留轮数。"}</small>
        {digest && <details className="context-digest">
          <summary>查看摘要 · 约 {num(estimateTokens(digest.text))} tokens</summary>
          <p>{digest.text}</p>
          <button type="button" onClick={()=>{ setDigest(); setStatus("已恢复按原消息发送。"); }}>恢复原文</button>
        </details>}
      </fieldset>
      {running && <button type="button" onClick={()=>controller.current?.abort()}>取消压缩</button>}
      {status && <p className="compact-status" role="status">{status}</p>}
      <div className="chat-mode-setting">
        <label className="chat-field"><span>本会话发送方式</span><SendModeSelect value={mode} onChange={changeMode} /></label>
        <p>{sendModeHint(mode)}</p>
      </div>
      <div className="chat-grid">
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
      {provider.protocol === "openai-responses" && <div className="chat-mode-setting">
        <label className="chat-check">
          <input type="checkbox" disabled={!provider.model} checked={linked}
            onChange={e => update(configureModel(provider, { continueResponses: e.target.checked }))}/>
          用回复 ID 代替历史正文
        </label>
        <p>{linked ? "仅适合能保留上轮对话的服务。若追问失去上下文，请关闭。" : "从本机发送所选历史，不依赖服务端记忆。"}</p>
      </div>}
      <section className="chat-context-preview" aria-label="上下文预览">
        <div className="chat-section-line"><h4>本分支预览</h4><span>{plan.summarized ? "摘要 ＋ " : ""}历史 {Math.max(0, plan.turns.length-1-Number(!!plan.summarized))} 条 ＋ 本条</span></div>
        {provider.context === 1 && <p>上限为 1，只发本条，不发送历史。</p>}
        {note && <p>{note}</p>}
        {(provider.context < 80 || plan.omitted > 0) &&
          <button type="button" onClick={() => update({context: largerLimit})}>将上限调至 {largerLimit} 条</button>}
        <dl>
          <dt>文本估算</dt>
          <dd>{plan.before.tokens !== plan.after.tokens && <span>{plan.before.tokens.toLocaleString("zh-CN")} → </span>}
            {plan.after.tokens.toLocaleString("zh-CN")} tokens</dd>
          <dt>内容与附件</dt>
          <dd>{plan.before.bytes !== plan.after.bytes && <span>{formatBytes(plan.before.bytes)} → </span>}
            {formatBytes(plan.after.bytes)}</dd>
        </dl>
        <small title="文本按每 3 个 UTF-8 字节约 1 token 估算">为当前输入预留一条。估算含系统提示词，附件按原文件编码后估算{mode === "scaled" ? "，适屏图的实际大小见回复底部" : ""}。</small>
      </section>
    </section>
  );
}
