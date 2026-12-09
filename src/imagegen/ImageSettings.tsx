import { useState } from "react";
import { ImagePreview } from "./ImagePreview";
import { defaults, imageSettingsKey, loadImageSettings, type ImageProfile, type ImageProvider } from "./protocol";
import { useImages } from "./use-images";

export function ImageSettingsPanel() {
  const [settings, update] = useState(loadImageSettings);
  const [feedback, setFeedback] = useState("");
  const [testPrompt, setTestPrompt] = useState("A small white ceramic cat on a plain grey studio backdrop, soft window light");
  const job = useImages("settings-test");
  const { provider } = settings;
  const profile = settings[provider];
  const patch = (change: Partial<ImageProfile>) => {
    update(current => ({ ...current, [provider]: { ...current[provider], ...change } }));
    setFeedback("");
  };
  const persist = () => {
    try {
      localStorage.setItem(imageSettingsKey, JSON.stringify(settings));
      setFeedback("生图设置已保存到本机");
      return true;
    } catch { setFeedback("无法保存生图设置，请检查本机存储。"); return false; }
  };
  return <section className="image-settings">
    <div className="image-setting-intro">
      <h3>选择生图服务</h3>
      <p>聊天生图和画师调配台共用此设置。密钥仅保存在本机，不随备份或设备同步发送。</p>
    </div>
    <div className="image-setting-fields">
      <label>生图供应商<select aria-label="生图供应商" value={provider} onChange={e => {
        update(current => ({ ...current, provider: e.target.value as ImageProvider }));
        setFeedback("");
      }}><option value="openai">OpenAI Images 兼容</option><option value="novelai">NovelAI</option></select></label>
      <label>模型 ID<input placeholder={defaults[provider].model} value={profile.model} onChange={e => patch({ model: e.target.value })}/></label>
      <label>生图基础地址<input spellCheck={false} inputMode="url" placeholder={defaults[provider].baseUrl} value={profile.baseUrl} onChange={e => patch({ baseUrl: e.target.value })}/></label>
      <label>生图 API Key<input type="password" autoComplete="off" value={profile.apiKey} onChange={e => patch({ apiKey: e.target.value })}/></label>
      <label className="image-setting-sample">生图尺寸<input value={profile.size} placeholder="宽x高" onChange={e => patch({ size: e.target.value })}/></label>
      {provider === "openai" ? <label className="image-setting-sample image-setting-format">返回格式<select aria-label="返回格式" value={profile.format} onChange={e => patch({ format: e.target.value as ImageProfile["format"] })}>
        <option value="auto">跟随模型（推荐）</option><option value="b64_json">Base64（兼容接口）</option><option value="url">URL（兼容接口）</option>
      </select></label> : <>
        <label className="image-setting-sample">采样步数<input type="number" min={1} max={50} value={profile.steps} onChange={e => patch({ steps: Number(e.target.value) })}/></label>
        <label className="image-setting-sample">CFG<input type="number" min={0} max={10} step={0.1} value={profile.cfg} onChange={e => patch({ cfg: Number(e.target.value) })}/></label>
      </>}
      <label className="image-setting-wide">负面提示词<textarea aria-label="负面提示词" rows={2} value={profile.negative} onChange={e => patch({ negative: e.target.value })}/></label>
    </div>
    <div className="image-setting-test">
      <label>测试提示词<input value={testPrompt} onChange={e => setTestPrompt(e.target.value)}/></label>
      <div className="generation-actions">
        <button type="button" className="image-primary" onClick={persist}>保存生图设置</button>
        <button type="button" disabled={!!job.pending || !testPrompt.trim()} onClick={() => {
          if (persist()) void job.run({ prompt: testPrompt }, settings);
        }}>测试生图</button>
      </div>
      <small>测试会保存设置并发起一次真实请求，可能消耗供应商额度。普通网页和离线 HTML 需要服务允许浏览器跨域。</small>
      {feedback && <p role="status">{feedback}</p>}
      <ImagePreview job={job} compact/>
    </div>
  </section>;
}
