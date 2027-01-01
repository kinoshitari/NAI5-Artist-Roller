import { useEffect, useRef, useState } from "react";
import { ImagePreview } from "./ImagePreview";
import { Plus, Trash2 } from "lucide-react";
import { uid } from "../chat/types";
import { GuidanceFields } from "./GuidanceFields";
import { PresetSelect, useStudio } from "./ImageStudio";
import { defaults, promptLimit, withArtistPreset, type ImageProfile, type ImageProvider, type ImageSettings, type ImageToolMode } from "./protocol";
import { useImages } from "./use-images";

export function ImageSettingsPanel({ onOpenNotebook }: { onOpenNotebook?: () => void } = {}) {
  const studio = useStudio();
  const [settings, update] = useState(studio.settings);
  const [mode, setMode] = useState(studio.mode);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  const job = useImages("settings-test");
  const testArea = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (job.pending || job.error) testArea.current?.scrollIntoView({ block: "nearest" });
  }, [job.pending, job.error]);
  const { provider, presets, artistPreset, testPrompt } = settings;
  const profile = settings[provider];
  const choices = [...presets, ...studio.sources];
  const selected = choices.find(x => x.id === artistPreset);
  const custom = presets.find(x => x.id === artistPreset);
  const change = (values: Partial<ImageSettings>) => {
    update(current => ({ ...current, ...values }));
    setFeedback(""); setError("");
  };
  const patch = (values: Partial<ImageProfile>) => change({ [provider]: { ...profile, ...values } });
  const persist = (test = false) => {
    setFeedback(""); setError("");
    try {
      const input = withArtistPreset({ prompt: testPrompt }, artistPreset, choices);
      studio.save(settings, mode);
      if (test) void job.run(input, settings);
      else setFeedback("生图设置已保存到本机");
    } catch (e) {
      setError(e instanceof DOMException ? "无法保存生图设置，请检查本机存储。" : (e as Error).message);
    }
  };
  return <section className="image-settings">
    <div className="image-setting-intro">
      <h3>选择生图服务</h3>
      <p>聊天生图和画师调配台共用此设置。密钥仅保存在本机，不随备份或设备同步发送。</p>
    </div>
    <div className="image-setting-fields">
      <label>生图供应商<select aria-label="生图供应商" value={provider} onChange={e => change({ provider: e.target.value as ImageProvider })}><option value="openai">OpenAI Images 兼容</option><option value="novelai">NovelAI</option></select></label>
      <label>模型 ID<input placeholder={defaults[provider].model} value={profile.model} onChange={e => patch({ model: e.target.value })}/></label>
      <label>生图基础地址<input spellCheck={false} inputMode="url" placeholder={defaults[provider].baseUrl} value={profile.baseUrl} onChange={e => patch({ baseUrl: e.target.value })}/></label>
      <label>生图 API Key<input type="password" autoComplete="off" value={profile.apiKey} onChange={e => patch({ apiKey: e.target.value })}/></label>
      <label className="image-setting-sample">生图尺寸<input value={profile.size} placeholder="宽x高" onChange={e => patch({ size: e.target.value })}/></label>
      {provider === "openai" ? <label className="image-setting-sample image-setting-format">返回格式<select aria-label="返回格式" value={profile.format} onChange={e => patch({ format: e.target.value as ImageProfile["format"] })}>
        <option value="auto">跟随模型（推荐）</option><option value="b64_json">Base64（兼容接口）</option><option value="url">URL（兼容接口）</option>
      </select></label> : null}
      <label className={provider === "openai" ? "image-setting-wide" : "image-setting-sample image-setting-format"}>聊天生图<select aria-label="聊天生图" value={mode}
        onChange={e => { setMode(e.target.value as ImageToolMode); change({}); }}>
        <option value="off">关闭工具</option><option value="on">手动确认</option><option value="auto">自动生图</option>
      </select></label>
      <label className="image-setting-wide chat-check"><input type="checkbox" checked={settings.goalMode}
        onChange={e=>change({goalMode:e.target.checked})}/> 启用 Goal 看图迭代模式</label>
      {settings.goalMode && <div className="image-setting-wide iteration-options">
        <label>最大迭代轮数<input aria-label="Goal 最大迭代轮数" type="number" min={1} max={6} value={settings.goalRounds}
          onChange={e=>change({goalRounds:Math.max(1,Math.min(6,Math.floor(+e.target.value)||1))})}/></label>
        <label>每轮最长思考（秒）<input aria-label="Goal 每轮最长思考秒数" type="number" min={30} max={1800} value={settings.goalTimeoutSec}
          onChange={e=>change({goalTimeoutSec:Math.max(30,Math.min(1800,Math.floor(+e.target.value)||30))})}/></label>
      </div>}
      <label>聊天生图轮数<select aria-label="聊天生图轮数" value={settings.rounds}
        onChange={e=>change({rounds:+e.target.value})}>
        {[1,2,3,4,5,6].map(n=><option key={n} value={n}>{n===1 ? "单张" : "最多 "+n+" 轮"}</option>)}
      </select></label>
      <small className="image-setting-wide">{mode==="auto" ? "新回复会自动开始生成。" : ""}
        {settings.rounds>1 ? "每轮会把上一张图和提示词发给当前视觉模型，调整正负提示词后再画。最多消耗 "+settings.rounds+" 次生图和 "+(settings.rounds-1)+" 次看图额度。" :
          "单张不回传图片。选择多轮后，视觉模型会看图修改正负提示词，可能额外计费。"}</small>
      {provider === "novelai" && <GuidanceFields values={profile} change={patch}/>}
      <label className="image-setting-wide">负面提示词<textarea aria-label="负面提示词" rows={2} value={profile.negative} onChange={e => patch({ negative: e.target.value })}/></label>
    </div>
    <div className="image-preset-editor">
      <div className="image-preset-row">
        <label>预设画师串<PresetSelect value={artistPreset} choices={choices} onChange={id => change({ artistPreset: id })}/></label>
        <button type="button" onClick={() => {
          const item = { id: "custom:" + uid(), name: "自建画师串 " + (presets.length + 1), text: selected?.text ?? studio.sources[0].text };
          change({ presets: [...presets, item], artistPreset: item.id });
        }}><Plus size={15}/>新建预设</button>
        {onOpenNotebook && (
          <button type="button" onClick={onOpenNotebook}>画师串笔记本</button>
        )}
        {custom && <button type="button" aria-label="删除画师串预设" title="删除画师串预设，保存后生效"
          onClick={() => change({ artistPreset: "", presets: presets.filter(p => p !== custom) })}><Trash2 size={16}/></button>}
      </div>
      {custom ? <>
        <label>预设名称<input value={custom.name} maxLength={48} onChange={e => change({
          presets: presets.map(p => p === custom ? { ...p, name: e.target.value } : p),
        })}/></label>
        <label>预设内容<textarea aria-label="预设内容" rows={3} value={custom.text} maxLength={promptLimit} onChange={e => change({
          presets: presets.map(p => p === custom ? { ...p, text: e.target.value } : p),
        })}/></label>
      </> : selected && <p className="image-preset-text">{selected.text}</p>}
      <small>此处画师串预设与「画师串笔记本」完全同步，聊天和测试生图会把所选预设放在提示词开头。</small>
    </div>
    <div className="image-setting-test" ref={testArea}>
      <label>测试提示词<textarea aria-label="测试提示词" rows={2} value={testPrompt} maxLength={promptLimit}
        onChange={e => change({ testPrompt: e.target.value })}/></label>
      <small>测试会先保存设置，再调用生图服务，可能消耗额度。网页与离线 HTML 需要供应商允许跨域。</small>
      <ImagePreview job={job} compact/>
    </div>
    <footer className="image-settings-footer">
      <div className="generation-actions">
        <button type="button" className="image-primary" onClick={() => persist()}>保存生图设置</button>
        <button type="button" title="保存并调用生图接口，可能消耗额度" disabled={!!job.pending || !testPrompt.trim()} onClick={() => persist(true)}>测试生图</button>
        {feedback && <span role="status">{feedback}</span>}
      </div>
      {error && <p role="alert" className="generation-error">{error}</p>}
    </footer>
  </section>;
}
