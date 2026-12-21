import { useLayoutEffect, useState } from "react";
import { ImageIcon } from "lucide-react";
import { ChatDialog } from "../chat/ChatDialog";
import { activeModel } from "../chat/model-library";
import type { Provider } from "../chat/types";
import { ImagePreview } from "./ImagePreview";
import { chatImagePrompt, promptLimit, resolveGuidance, withArtistPreset, type Guidance, type ImagePrompt } from "./protocol";
import { PresetSelect, useStudio } from "./ImageStudio";
import { GuidanceFields } from "./GuidanceFields";
import type { SavedImage } from "./store";
import { useImages } from "./use-images";

export interface ChatImages {
  provider?: Provider;
  scope: string; enabled: boolean; onAttach: (image: SavedImage) => void; openSettings: () => void;
  question: string; claimAuto: () => boolean;
  previousCast?: ImagePrompt["characters"];
  usePrompt: (text: string, scope: string, options?: ChatPromptOptions) => void;
}
export type ChatPromptOptions = Omit<ImagePrompt, "prompt"> & { presetId?: string; rounds?:number; goal?:string };

function usePreset(initial?: string) {
  const { settings, choices } = useStudio();
  const [override, choose] = useState(initial);
  const id = override ?? settings.artistPreset;
  const select = <label className="chat-image-preset">预设画师串
    <PresetSelect value={id} choices={choices} onChange={choose}/>
  </label>;
  return { select, settings, id, apply: (input: ImagePrompt) => withArtistPreset(input, id, choices) };
}

function useChatJob(scope:string, provider:Provider | undefined, goal:string, initial?:number) {
  const job = useImages(scope);
  const {settings} = useStudio();
  const [override, setRounds] = useState(initial);
  const rounds = override ?? (settings.goalMode ? settings.goalRounds : settings.rounds);
  const goalMode = settings.goalMode;
  const canReview = !!provider && !!activeModel(provider)?.vision;
  const disabled = !!job.pending || ((rounds>1 || goalMode) && !canReview);
  const start = (prompt?:ImagePrompt,current?:SavedImage,goalOverride?:string,roundsOverride?:number) => {
    if (!prompt || disabled) return;
    const total = roundsOverride ?? rounds;
    const series = (goalMode || total>1 || current) && provider
      ? {provider, goal:goalOverride || goal || prompt.prompt, rounds:total, timeoutSec:settings.goalTimeoutSec, start:current} : undefined;
    void job.run(prompt, undefined, series);
  };
  const select = <div className="iteration-options">
    <label>生成轮数<select aria-label="本次生成轮数" disabled={!!job.pending} value={rounds}
      onChange={e=>setRounds(+e.target.value)}>
      {[1,2,3,4,5,6].map(n=><option key={n} value={n}>{n===1 ? "单张" : "最多 "+n+" 轮"}</option>)}
    </select></label>
    {(rounds>1 || goalMode) && <small>{canReview ? "由 "+provider.model+" 看图调整正负提示词，最多生成 "+rounds+" 张，可能额外计费。" :
      "请切到支持视觉的聊天模型，或改为单张。"}</small>}
  </div>;
  const [review,setReview] = useState<SavedImage | null>(null);
  const [reviewGoal,setReviewGoal] = useState("");
  const [reviewRounds,setReviewRounds] = useState(rounds);
  const again = job.image && canReview && <button disabled={!!job.pending}
    title="把选中图片和提示词发给当前视觉模型，再生成所选轮数，可能消耗额度"
    onClick={()=>{setReview(job.image!);setReviewGoal("");setReviewRounds(rounds)}}>从此图再改 {rounds} 轮</button>;
  return {job,rounds,disabled,start,select,again,review,setReview,reviewGoal,setReviewGoal,reviewRounds,setReviewRounds};
}

export function ChatImageCard({ scope, text, controls, complete, note }: {
  scope: string; text: string; controls: ChatImages; complete: boolean; note?: string;
}) {
  const {job,rounds,disabled,start,select,again,review,setReview,reviewGoal,setReviewGoal,reviewRounds,setReviewRounds} = useChatJob(scope,controls.provider,controls.question);
  const preset = usePreset();
  const [automatic, markAuto] = useState(false);
  let input: ImagePrompt | undefined, prepared: ImagePrompt | undefined, error: string | undefined;
  let guidance: Guidance | undefined;
  try {
    input = chatImagePrompt(text, controls.question);
    if (!input.characters && controls.previousCast) input.characters = controls.previousCast;
    if (preset.settings.provider === "novelai") guidance = resolveGuidance(preset.settings.novelai, input);
    prepared = preset.apply(input);
  }
  catch (e) { error = (e as Error).message; }
  useLayoutEffect(() => {
    if (!complete || !prepared || !controls.claimAuto()) return;
    markAuto(true);
    start(prepared);
  }, [scope]);
  return <section className="chat-image-card" aria-label="生图卡片">
    <header><ImageIcon size={18}/> <strong>{automatic ? "自动生图" : "生图请求"}</strong>
      {input?.characters && <small>{input.characters.length} 个角色</small>}
      <button onClick={controls.openSettings}>生图设置</button>
    </header>
    {note && <small className="chat-guidance">{note}</small>}
    {controls.previousCast && input?.characters === controls.previousCast &&
      <small className="chat-guidance">已沿用上轮角色提示词</small>}
    {input && <p className="chat-image-prompt">{input.prompt}</p>}
    {input?.negative !== undefined && <small className="chat-guidance">负面：{input.negative || "不使用"}</small>}
    {input?.characters && <div className="chat-characters">
      {input.characters.map((c, i) => <div key={i}>
        <span>角色 {i+1}</span>
        <div>{c.prompt}{c.negative && <small>排除：{c.negative}</small>}</div>
      </div>)}
    </div>}
    {error && <p role="alert">{error}</p>}
    {controls.enabled && preset.select}
    {controls.enabled && guidance && <small className="chat-guidance">{guidance.steps} 步 · 引导 {guidance.cfg} · 缩放 {guidance.cfgRescale}</small>}
    {controls.enabled && select}
    {controls.enabled && <div className="generation-actions">
      <button className="image-primary" disabled={!prepared || disabled}
        onClick={()=>start(prepared)}>{rounds>1 ? "开始迭代" : job.image ? "再次生成" : "一键生成"}</button>
      <button disabled={!!job.pending} onClick={() => controls.usePrompt(input?.prompt ?? text, scope + ":edit",
        { ...input, presetId: preset.id, rounds, goal:controls.question })}>编辑提示词再生成</button>
    </div>}
    {!controls.enabled && <small>开启输入栏的「生图工具」后可生成新图。</small>}
    <ImagePreview job={job} compact onAttach={controls.onAttach} openSettings={controls.openSettings} refine={controls.enabled && again}/>
    {review && <ChatDialog title="输入本轮改图要求" onClose={()=>setReview(null)}>
      <div className="image-prompt-dialog">
        <label>这轮要改什么<textarea aria-label="本轮改图要求" rows={5} autoFocus
          placeholder="例如：人物脸部更成熟，保留服装和角色顺序；背景改成雨夜；减少雾气和过曝"
          value={reviewGoal} onChange={e=>setReviewGoal(e.target.value)}/></label>
        <label>最多迭代轮数<select aria-label="改图迭代轮数" value={reviewRounds}
          onChange={e=>setReviewRounds(+e.target.value)}>
          {[1,2,3,4,5,6].map(n=><option key={n} value={n}>{n} 轮</option>)}
        </select></label>
        <small>视觉模型会按这段要求检查当前图片，逐轮调整正向和负面提示词；留空则按原目标继续优化。</small>
        <div className="generation-actions"><button className="image-primary" disabled={!!job.pending}
          onClick={()=>{start(review.input,review,reviewGoal,reviewRounds);setReview(null)}}>开始看图改图</button></div>
      </div>
    </ChatDialog>}
  </section>;
}

export function PromptImageDialog({ initial, scope, options, close, onAttach, provider }: {
  provider?:Provider;
  initial: string; scope: string; options?: ChatPromptOptions; close: () => void; onAttach: ChatImages["onAttach"];
}) {
  const [text, setText] = useState(initial);
  const [characters, setCharacters] = useState(options?.characters);
  const { presetId, rounds, goal, ...overrides } = options ?? {};
  const {job,disabled,start,select,again} = useChatJob(scope, provider, goal ?? text, rounds);
  const preset = usePreset(presetId);
  const [negative, setNegative] = useState(overrides.negative ?? preset.settings[preset.settings.provider].negative);
  const [values, setValues] = useState<Guidance>(() => {
    const { steps, cfg, cfgRescale } = preset.settings.novelai;
    return { steps: overrides.steps ?? steps, cfg: overrides.cfg ?? cfg, cfgRescale: overrides.cfgRescale ?? cfgRescale };
  });
  const [error, setError] = useState("");
  const novel = preset.settings.provider === "novelai";
  return <ChatDialog title="用此提示词生图" onClose={close}>
    <div className="image-prompt-dialog">
      <label>{characters?.length ? "整体画面提示词" : "生图提示词"}<textarea aria-label="生图提示词" rows={characters?.length ? 3 : 5} maxLength={promptLimit} value={text} onChange={e => setText(e.target.value)}/></label>
      <label>负面提示词<textarea aria-label="本次负面提示词" rows={2} maxLength={promptLimit} value={negative} onChange={e=>setNegative(e.target.value)}/></label>
      {characters?.map((c, i) => <div className="image-character-edit" key={i}>
        <label>角色 {i+1} 提示词<textarea rows={2} maxLength={promptLimit} value={c.prompt}
          onChange={e => setCharacters(characters.map((item, j) => j === i ? { ...item, prompt:e.target.value } : item))}/></label>
        <label>角色 {i+1} 负面提示词<input value={c.negative ?? ""} maxLength={promptLimit} placeholder="可选"
          onChange={e => setCharacters(characters.map((item, j) => j === i ? { ...item, negative:e.target.value } : item))}/></label>
      </div>)}
      {preset.select}
      {select}
      {novel && <GuidanceFields values={values} change={patch => setValues({ ...values, ...patch })}/>}
      {error && <p role="alert" className="generation-error">{error}</p>}
      <div className="generation-actions"><button className="image-primary" disabled={!text.trim() || characters?.some(c => !c.prompt.trim()) || disabled}
        onClick={() => {
          setError("");
          try { start(preset.apply({ ...overrides, ...(novel ? values : {}), prompt: text, characters, negative })); }
          catch (e) { setError((e as Error).message); }
        }}>生成图片</button></div>
      <ImagePreview compact job={job} refine={again} onAttach={image => { onAttach(image); close(); }}/>
    </div>
  </ChatDialog>;
}
