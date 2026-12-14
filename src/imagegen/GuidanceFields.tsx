import { useState, type CSSProperties } from "react";
import { Minus, Plus, SlidersHorizontal } from "lucide-react";
import { ChatDialog } from "../chat/ChatDialog";
import { useStudio } from "./ImageStudio";
import type { Guidance } from "./protocol";

const controls = [
  ["steps", "采样步数", 1, 50, 1],
  ["cfg", "提示词引导值", 0, 10, 0.1],
  ["cfgRescale", "缩放引导值", 0, 1, 0.01],
] as const;

export function GuidanceFields({ values, change }: {
  values: Guidance; change: (patch: Partial<Guidance>) => void;
}) {
  return <div className="image-guidance">
    {controls.map(([key, label, min, max, step]) => {
      const value = values[key];
      const current = Number.isFinite(value) ? value : min;
      const adjust = (n: number) => change({ [key]: Math.min(max, Math.max(min, +((current + n * step).toFixed(2)))) });
      return <div key={key} className="guidance-row">
        <label><span>{label}</span>
          <input type="number" inputMode={step === 1 ? "numeric" : "decimal"} aria-label={label}
            min={min} max={max} step={step} value={Number.isFinite(value) ? value : ""}
            onChange={e => change({ [key]: e.currentTarget.valueAsNumber })}/>
        </label>
        <div>
          <button type="button" aria-label={"降低" + label} disabled={current <= min} onClick={() => adjust(-1)}><Minus size={15}/></button>
          <input type="range" aria-label={label + "滑杆"} min={min} max={max} step={step} value={current}
            style={{ "--fill": (current - min) / (max - min) * 100 + "%" } as CSSProperties}
            onChange={e => change({ [key]: e.currentTarget.valueAsNumber })}/>
          <button type="button" aria-label={"提高" + label} disabled={current >= max} onClick={() => adjust(1)}><Plus size={15}/></button>
        </div>
      </div>;
    })}
  </div>;
}

export function StudioGuidance() {
  const { settings, save, mode } = useStudio();
  const [values, setValues] = useState<Guidance>();
  const [error, setError] = useState("");
  const { steps, cfg, cfgRescale } = settings.novelai;
  return <>
    <button className="studio-guidance-button" aria-label="调配台生图参数"
      title={`步数 ${steps} · 提示词引导值 ${cfg} · 缩放引导值 ${cfgRescale}`}
      onClick={() => { setValues({ steps, cfg, cfgRescale }); setError(""); }}>
      <SlidersHorizontal size={15}/> <span>引导</span>{cfg} / {cfgRescale}
    </button>
    {values && <ChatDialog title="NovelAI 生图参数" onClose={() => setValues(undefined)}>
      <div className="chat-settings-body studio-guidance-dialog">
        <GuidanceFields values={values} change={patch => { setValues({ ...values, ...patch }); setError(""); }}/>
        <p>调配台与聊天共用这些默认值。对话里指定的参数只用于当次生成。</p>
        {error && <p role="alert" className="generation-error">{error}</p>}
        <button className="image-primary" onClick={() => {
          try {
            save({ ...settings, novelai: { ...settings.novelai, ...values } }, mode);
            setValues(undefined);
          } catch (e) { setError(e instanceof DOMException ? "无法保存，请检查本机存储。" : (e as Error).message); }
        }}>保存为默认值</button>
      </div>
    </ChatDialog>}
  </>;
}
