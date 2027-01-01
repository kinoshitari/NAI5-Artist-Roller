import { useEffect, useLayoutEffect, useState } from "react";
import { ImageIcon } from "lucide-react";
import { ChatDialog } from "../chat/ChatDialog";
import type { ContextMessage } from "../chat/context-policy";
import { activeModel } from "../chat/model-library";
import type { ContextDigest, Provider } from "../chat/types";
import { ImagePreview } from "./ImagePreview";
import { chatImagePrompt, promptLimit, resolveGuidance, withArtistPreset, type Guidance, type ImagePrompt } from "./protocol";
import { PresetSelect, useStudio } from "./ImageStudio";
import { GuidanceFields } from "./GuidanceFields";
import type { SavedImage } from "./store";
import { useImages } from "./use-images";

const REVIEW_DRAFTS_KEY = "nai5-image-review-drafts-v1";
type ReviewDraft = { goal: string; rounds?: number };
const reviewDraftCache = new Map<string, ReviewDraft>();
const CARD_EDITS_KEY = "nai5-chat-image-edits-v1";
export type SavedCardEdit = {
  prompt: string;
  negative?: string;
  characters?: ImagePrompt["characters"];
  presetId?: string;
  rounds?: number;
  steps?: number;
  cfg?: number;
  cfgRescale?: number;
  updatedAt: number;
};
const cardEditCache = new Map<string, SavedCardEdit>();

function readAllCardEdits(): Record<string, SavedCardEdit> {
  try {
    const raw = localStorage.getItem(CARD_EDITS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function loadCardEdit(scope: string): SavedCardEdit | undefined {
  if (cardEditCache.has(scope)) return cardEditCache.get(scope);
  const stored = readAllCardEdits()[scope];
  if (stored && typeof stored.prompt === "string") {
    cardEditCache.set(scope, stored);
    return stored;
  }
  return undefined;
}

function persistCardEdit(scope: string, edit: SavedCardEdit | undefined) {
  if (!edit) {
    cardEditCache.delete(scope);
    try {
      const all = readAllCardEdits();
      if (scope in all) {
        delete all[scope];
        localStorage.setItem(CARD_EDITS_KEY, JSON.stringify(all));
      }
    } catch { /* ignore */ }
    return;
  }
  cardEditCache.set(scope, edit);
  try {
    const all = readAllCardEdits();
    all[scope] = edit;
    const keys = Object.keys(all);
    while (keys.length > 40) delete all[keys.shift()!];
    localStorage.setItem(CARD_EDITS_KEY, JSON.stringify(all));
  } catch { /* ignore */ }
}

function readAllReviewDrafts(): Record<string, ReviewDraft> {
  try {
    const raw = localStorage.getItem(REVIEW_DRAFTS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function loadReviewDraft(scope: string): ReviewDraft {
  const cached = reviewDraftCache.get(scope);
  if (cached) return cached;
  const stored = readAllReviewDrafts()[scope];
  if (stored && typeof stored.goal === "string") {
    const draft = { goal: stored.goal, ...(typeof stored.rounds === "number" ? { rounds: stored.rounds } : {}) };
    reviewDraftCache.set(scope, draft);
    return draft;
  }
  return { goal: "" };
}

function saveReviewDraft(scope: string, draft: ReviewDraft) {
  if (!draft.goal && draft.rounds === undefined) {
    clearReviewDraft(scope);
    return;
  }
  reviewDraftCache.set(scope, draft);
  try {
    const all = readAllReviewDrafts();
    all[scope] = draft;
    const keys = Object.keys(all);
    while (keys.length > 40) delete all[keys.shift()!];
    localStorage.setItem(REVIEW_DRAFTS_KEY, JSON.stringify(all));
  } catch { /* ignore quota errors */ }
}

function clearReviewDraft(scope: string) {
  reviewDraftCache.delete(scope);
  try {
    const all = readAllReviewDrafts();
    if (scope in all) {
      delete all[scope];
      localStorage.setItem(REVIEW_DRAFTS_KEY, JSON.stringify(all));
    }
  } catch { /* ignore */ }
}

export interface ChatImages {
  provider?: Provider;
  scope: string; enabled: boolean; onAttach: (image: SavedImage) => void; openSettings: () => void;
  question: string; claimAuto: () => boolean;
  previousCast?: ImagePrompt["characters"];
  history?: ContextMessage[];
  digest?: ContextDigest;
  onImageUpdate?: (image: SavedImage) => void;
  usePrompt: (text: string, scope: string, options?: ChatPromptOptions) => void;
}
export type ChatPromptOptions = Omit<ImagePrompt, "prompt"> & {
  presetId?: string; rounds?: number; goal?: string;
  history?: ContextMessage[]; digest?: ContextDigest;
  onSaveEdit?: (edit: Omit<SavedCardEdit, "updatedAt">) => void;
};

function usePreset(initial?: string) {
  const { settings, choices } = useStudio();
  const [override, choose] = useState(initial);
  const id = override ?? settings.artistPreset;
  const select = <label className="chat-image-preset">预设画师串
    <PresetSelect value={id} choices={choices} onChange={choose}/>
  </label>;
  return { select, settings, id, choose, apply: (input: ImagePrompt) => withArtistPreset(input, id, choices) };
}

function useChatJob(
  scope: string,
  provider: Provider | undefined,
  goal: string,
  initial?: number,
  extra?: { context?: ContextMessage[]; digest?: ContextDigest; onSaved?: (image: SavedImage) => void },
) {
  const job = useImages(scope, extra?.onSaved);
  const {settings} = useStudio();
  const [override, setRounds] = useState(initial);
  const rounds = override ?? (settings.goalMode ? settings.goalRounds : settings.rounds);
  const goalMode = settings.goalMode;
  const canReview = !!provider && !!activeModel(provider)?.vision;
  const disabled = !!job.pending || ((rounds>1 || goalMode) && !canReview);
  const start = (prompt?:ImagePrompt,current?:SavedImage,goalOverride?:string,roundsOverride?:number) => {
    if (!prompt || disabled) return;
    const total = roundsOverride ?? rounds;
    const existingHistory = job.items
      .slice()
      .reverse()
      .map((item, idx) => ({
        round: item.iteration?.round ?? idx + 1,
        goal: item.iteration?.goal,
        note: item.iteration?.note,
        prompt: item.input.prompt,
        negative: item.params.negative,
      }));
    const series = (goalMode || total>1 || current) && provider
      ? {
          provider,
          goal: goalOverride?.trim() || goal || prompt.prompt,
          originalGoal: goal || prompt.prompt,
          rounds: total,
          timeoutSec: settings.goalTimeoutSec,
          start: current,
          context: extra?.context,
          digest: extra?.digest,
          roundHistory: existingHistory,
        }
      : undefined;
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
  const [reviewGoal,setReviewGoal] = useState(() => loadReviewDraft(scope).goal);
  const [reviewRounds,setReviewRounds] = useState<number>(() => loadReviewDraft(scope).rounds ?? rounds);
  useEffect(() => {
    const draft = loadReviewDraft(scope);
    setReviewGoal(draft.goal);
    setReviewRounds(draft.rounds ?? rounds);
  }, [scope]);
  const updateReviewGoal = (value: string) => {
    setReviewGoal(value);
    saveReviewDraft(scope, { goal: value, rounds: reviewRounds });
  };
  const updateReviewRounds = (value: number) => {
    setReviewRounds(value);
    saveReviewDraft(scope, { goal: reviewGoal, rounds: value });
  };
  const again = job.image && canReview && <button disabled={!!job.pending}
    title="把选中图片和提示词发给当前视觉模型，再生成所选轮数，可能消耗额度"
    onClick={() => {
      const draft = loadReviewDraft(scope);
      setReviewGoal(draft.goal);
      setReviewRounds(draft.rounds ?? rounds);
      setReview(job.image!);
    }}>从此图再改 {rounds} 轮</button>;
  const reviewDialog = review && <ChatDialog title="输入本轮改图要求" onClose={() => setReview(null)}>
    <div className="image-prompt-dialog">
      <label>这轮要改什么<textarea aria-label="本轮改图要求" rows={5} autoFocus
        placeholder="例如：人物脸部更成熟，保留服装和角色顺序；背景改成雨夜；减少雾气和过曝"
        value={reviewGoal} onChange={e => updateReviewGoal(e.target.value)}/></label>
      <label>最多迭代轮数<select aria-label="改图迭代轮数" value={reviewRounds}
        onChange={e => updateReviewRounds(+e.target.value)}>
        {[1,2,3,4,5,6].map(n => <option key={n} value={n}>{n} 轮</option>)}
      </select></label>
      <small>视觉模型会结合当前对话上下文和前面几轮记录检查这张图，逐轮调整正向和负面提示词；退出弹窗会保留草稿，留空则按原目标继续优化。</small>
      <div className="generation-actions">
        <button className="image-primary" disabled={!!job.pending}
          onClick={() => {
            const currentGoal = reviewGoal;
            const currentRounds = reviewRounds;
            clearReviewDraft(scope);
            setReviewGoal("");
            setReview(null);
            start(review.input, review, currentGoal, currentRounds);
          }}>开始看图改图</button>
        {reviewGoal && <button type="button" onClick={() => { clearReviewDraft(scope); setReviewGoal(""); }}>清空草稿</button>}
      </div>
    </div>
  </ChatDialog>;
  return {job,rounds,setRounds,disabled,start,select,again,reviewDialog};
}

export function ChatImageCard({ scope, text, controls, complete, note }: {
  scope: string; text: string; controls: ChatImages; complete: boolean; note?: string;
}) {
  const [savedEdit, setSavedEdit] = useState<SavedCardEdit | undefined>(() => loadCardEdit(scope));
  useEffect(() => {
    setSavedEdit(loadCardEdit(scope));
  }, [scope]);
  const {job,rounds,setRounds,disabled,start,select,again,reviewDialog} = useChatJob(
    scope,
    controls.provider,
    controls.question,
    savedEdit?.rounds,
    { context: controls.history, digest: controls.digest, onSaved: controls.onImageUpdate },
  );
  const preset = usePreset(savedEdit?.presetId);
  const [automatic, markAuto] = useState(false);
  let initialInput: ImagePrompt | undefined, initialPrepared: ImagePrompt | undefined, error: string | undefined;
  let guidance: Guidance | undefined;
  let inheritedCast = false;
  try {
    initialInput = chatImagePrompt(text, controls.question);
    if (!initialInput.characters && controls.previousCast) {
      initialInput.characters = controls.previousCast;
      inheritedCast = true;
    }
    initialPrepared = preset.apply(initialInput);
  }
  catch (e) { error = (e as Error).message; }
  const latest = job.items[0];
  const viewed = job.image ?? latest;
  const currentIdx = viewed ? job.items.findIndex((x) => x.id === viewed.id) : -1;
  const viewingOlder = currentIdx > 0;
  const editActive = !!savedEdit && !viewingOlder && (!latest || savedEdit.updatedAt >= latest.created);
  const editInput: ImagePrompt | undefined = editActive
    ? {
        ...(initialInput ?? {}),
        prompt: savedEdit.prompt,
        negative: savedEdit.negative,
        characters: savedEdit.characters,
        steps: savedEdit.steps ?? initialInput?.steps,
        cfg: savedEdit.cfg ?? initialInput?.cfg,
        cfgRescale: savedEdit.cfgRescale ?? initialInput?.cfgRescale,
      }
    : undefined;
  const activeInput: ImagePrompt | undefined = job.pending
    ?? editInput
    ?? (viewed ? { ...viewed.input, negative: viewed.params.negative ?? viewed.input.negative } : undefined)
    ?? initialInput;
  let activePrepared: ImagePrompt | undefined;
  try {
    if (activeInput) {
      if (preset.settings.provider === "novelai") guidance = resolveGuidance(preset.settings.novelai, activeInput);
      activePrepared = preset.apply(activeInput);
    }
  } catch (e) { error = (e as Error).message; }
  const hasUpdatedPrompt = !!viewed && !!initialInput && (
    viewed.input.prompt !== (initialPrepared?.prompt ?? initialInput.prompt) ||
    (viewed.params.negative ?? "") !== (initialInput.negative ?? "") ||
    job.items.length > 1 ||
    !!viewed.iteration?.note
  );
  useLayoutEffect(() => {
    if (!complete || !initialPrepared || !controls.claimAuto()) return;
    markAuto(true);
    start(initialPrepared);
  }, [scope]);
  return <section className="chat-image-card" aria-label="生图卡片">
    <header><ImageIcon size={18}/> <strong>{automatic ? "自动生图" : "生图请求"}</strong>
      {editActive ? <small>已编辑提示词</small> : hasUpdatedPrompt && <small>{viewingOlder
        ? `第 ${job.items.length - currentIdx} / ${job.items.length} 轮`
        : `最新提示词${job.items.length > 1 ? ` · 第 ${job.items.length} 轮` : ""}`}</small>}
      {activeInput?.characters && <small>{activeInput.characters.length} 个角色</small>}
      {editActive && <button type="button" onClick={() => {
        persistCardEdit(scope, undefined);
        setSavedEdit(undefined);
      }}>还原</button>}
      <button onClick={controls.openSettings}>生图设置</button>
    </header>
    {note && <small className="chat-guidance">{note}</small>}
    {inheritedCast && activeInput?.characters?.length &&
      <small className="chat-guidance">已沿用上轮角色提示词</small>}
    {activeInput && <p className="chat-image-prompt">{activeInput.prompt}</p>}
    {activeInput?.negative !== undefined && <small className="chat-guidance">负面：{activeInput.negative || "不使用"}</small>}
    {activeInput?.characters && <div className="chat-characters">
      {activeInput.characters.map((c, i) => <div key={i}>
        <span>角色 {i+1}</span>
        <div>{c.prompt}{c.negative && <small>排除：{c.negative}</small>}</div>
      </div>)}
    </div>}
    {error && <p role="alert">{error}</p>}
    {controls.enabled && preset.select}
    {controls.enabled && guidance && <small className="chat-guidance">{guidance.steps} 步 · 引导 {guidance.cfg} · 缩放 {guidance.cfgRescale}</small>}
    {controls.enabled && select}
    {controls.enabled && <div className="generation-actions">
      <button className="image-primary" disabled={!activePrepared || disabled}
        onClick={()=>start(activePrepared)}>{rounds>1 ? "开始迭代" : job.image ? "再次生成" : "一键生成"}</button>
      <button disabled={!!job.pending} onClick={() => controls.usePrompt(activeInput?.prompt ?? text, scope + ":edit",
        {
          ...activeInput,
          presetId: preset.id,
          rounds,
          goal: controls.question,
          history: controls.history,
          digest: controls.digest,
          onSaveEdit: (next) => {
            const saved: SavedCardEdit = { ...next, updatedAt: Date.now() };
            persistCardEdit(scope, saved);
            setSavedEdit(saved);
            if (next.presetId !== undefined) preset.choose(next.presetId);
            if (next.rounds !== undefined) setRounds(next.rounds);
          },
        })}>编辑提示词再生成</button>
    </div>}
    {!controls.enabled && <small>开启输入栏的「生图工具」后可生成新图。</small>}
    <ImagePreview job={job} compact onAttach={controls.onAttach} openSettings={controls.openSettings} refine={controls.enabled && again}/>
    {reviewDialog}
  </section>;
}

export function PromptImageDialog({ initial, scope, options, close, onAttach, provider }: {
  provider?:Provider;
  initial: string; scope: string; options?: ChatPromptOptions; close: () => void; onAttach: ChatImages["onAttach"];
}) {
  const [text, setText] = useState(initial);
  const [characters, setCharacters] = useState(options?.characters);
  const { presetId, rounds: initialRounds, goal, history, digest, onSaveEdit, ...overrides } = options ?? {};
  const {job,rounds,disabled,start,select,again,reviewDialog} = useChatJob(scope, provider, goal ?? text, initialRounds, { context: history, digest });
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
      <div className="generation-actions">
        {onSaveEdit && (
          <button
            type="button"
            className="image-primary"
            disabled={!text.trim() || characters?.some(c => !c.prompt.trim())}
            onClick={() => {
              setError("");
              onSaveEdit({
                prompt: text.trim(),
                negative,
                characters,
                presetId: preset.id,
                rounds,
                ...(novel ? values : {}),
              });
              close();
            }}
          >
            保存并返回
          </button>
        )}
        <button
          className={onSaveEdit ? undefined : "image-primary"}
          disabled={!text.trim() || characters?.some(c => !c.prompt.trim()) || disabled}
          onClick={() => {
            setError("");
            try { start(preset.apply({ ...overrides, ...(novel ? values : {}), prompt: text, characters, negative })); }
            catch (e) { setError((e as Error).message); }
          }}
        >
          生成图片
        </button>
      </div>
      <ImagePreview compact job={job} refine={again} onAttach={image => { onAttach(image); close(); }}/>
    </div>
    {reviewDialog}
  </ChatDialog>;
}
