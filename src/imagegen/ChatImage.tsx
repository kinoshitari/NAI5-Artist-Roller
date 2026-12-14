import { useLayoutEffect, useState } from "react";
import { ImageIcon } from "lucide-react";
import { ChatDialog } from "../chat/ChatDialog";
import { ImagePreview } from "./ImagePreview";
import { chatImagePrompt, promptLimit, resolveGuidance, withArtistPreset, type Guidance, type ImagePrompt } from "./protocol";
import { PresetSelect, useStudio } from "./ImageStudio";
import { GuidanceFields } from "./GuidanceFields";
import type { SavedImage } from "./store";
import { useImages } from "./use-images";

export interface ChatImages {
  scope: string; enabled: boolean; onAttach: (image: SavedImage) => void; openSettings: () => void;
  question: string; claimAuto: () => boolean;
  usePrompt: (text: string, scope: string, options?: ChatPromptOptions) => void;
}
export type ChatPromptOptions = Omit<ImagePrompt, "prompt"> & { presetId?: string };

function usePreset(initial?: string) {
  const { settings, choices } = useStudio();
  const [override, choose] = useState(initial);
  const id = override ?? settings.artistPreset;
  const select = <label className="chat-image-preset">预设画师串
    <PresetSelect value={id} choices={choices} onChange={choose}/>
  </label>;
  return { select, settings, id, apply: (input: ImagePrompt) => withArtistPreset(input, id, choices) };
}

export function ChatImageCard({ scope, text, controls, complete }: {
  scope: string; text: string; controls: ChatImages; complete: boolean;
}) {
  const job = useImages(scope);
  const preset = usePreset();
  const [automatic, markAuto] = useState(false);
  let input: ImagePrompt | undefined, prepared: ImagePrompt | undefined, error: string | undefined;
  let guidance: Guidance | undefined;
  try {
    input = chatImagePrompt(text, controls.question);
    if (preset.settings.provider === "novelai") guidance = resolveGuidance(preset.settings.novelai, input);
    prepared = preset.apply(input);
  }
  catch (e) { error = (e as Error).message; }
  useLayoutEffect(() => {
    if (!complete || !prepared || !controls.claimAuto()) return;
    markAuto(true);
    void job.run(prepared);
  }, [scope]);
  return <section className="chat-image-card" aria-label="生图卡片">
    <header><ImageIcon size={18}/> <strong>{automatic ? "自动生图" : "生图请求"}</strong>
      <button onClick={controls.openSettings}>生图设置</button>
    </header>
    {input && <p className="chat-image-prompt">{input.prompt}</p>}
    {error && <p role="alert">{error}</p>}
    {controls.enabled && preset.select}
    {controls.enabled && guidance && <small className="chat-guidance">{guidance.steps} 步 · 引导 {guidance.cfg} · 缩放 {guidance.cfgRescale}</small>}
    {controls.enabled && <div className="generation-actions">
      <button className="image-primary" disabled={!prepared || !!job.pending} onClick={() => prepared && void job.run(prepared)}>{job.image ? "再次生成" : "一键生成"}</button>
      <button disabled={!!job.pending} onClick={() => controls.usePrompt(input?.prompt ?? text, scope + ":edit",
        { ...input, presetId: preset.id })}>编辑提示词再生成</button>
    </div>}
    {!controls.enabled && <small>开启输入栏的「生图工具」后可生成新图。</small>}
    <ImagePreview job={job} compact onAttach={controls.onAttach} openSettings={controls.openSettings}/>
  </section>;
}

export function PromptImageDialog({ initial, scope, options, close, onAttach }: {
  initial: string; scope: string; options?: ChatPromptOptions; close: () => void; onAttach: ChatImages["onAttach"];
}) {
  const [text, setText] = useState(initial);
  const job = useImages(scope);
  const { presetId, ...overrides } = options ?? {};
  const preset = usePreset(presetId);
  const [values, setValues] = useState<Guidance>(() => {
    const { steps, cfg, cfgRescale } = preset.settings.novelai;
    return { steps: overrides.steps ?? steps, cfg: overrides.cfg ?? cfg, cfgRescale: overrides.cfgRescale ?? cfgRescale };
  });
  const [error, setError] = useState("");
  const novel = preset.settings.provider === "novelai";
  return <ChatDialog title="用此提示词生图" onClose={close}>
    <div className="image-prompt-dialog">
      <label>生图提示词<textarea aria-label="生图提示词" rows={5} maxLength={promptLimit} value={text} onChange={e => setText(e.target.value)}/></label>
      {preset.select}
      {novel && <GuidanceFields values={values} change={patch => setValues({ ...values, ...patch })}/>}
      {error && <p role="alert" className="generation-error">{error}</p>}
      <div className="generation-actions"><button className="image-primary" disabled={!text.trim() || !!job.pending}
        onClick={() => {
          setError("");
          try { void job.run(preset.apply({ ...overrides, ...(novel ? values : {}), prompt: text })); }
          catch (e) { setError((e as Error).message); }
        }}>生成图片</button></div>
      <ImagePreview compact job={job} onAttach={image => { onAttach(image); close(); }}/>
    </div>
  </ChatDialog>;
}
