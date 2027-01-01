import { useEffect, useState, type ReactNode } from "react";
import { ArrowDownToLine, Check, ChevronLeft, ChevronRight, Copy, Download, ImageIcon, RotateCw, Trash2 } from "lucide-react";
import { copyTextToClipboard } from "../browser-io";
import { ImageViewer } from "./ImageViewer";
import { ImageTagInspector } from "./ImageTagInspector";
import { imageName, hasNativeImageSave, saveNativeImage, type SavedImage } from "./store";
import type { ImageJob } from "./use-images";

function useBlobUrl(blob?: Blob) {
  const [object, setObject] = useState<{ blob: Blob; url: string }>();
  useEffect(() => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    setObject({ blob, url });
    return () => URL.revokeObjectURL(url);
  }, [blob]);
  return object?.blob === blob ? object?.url : undefined;
}

function Thumbnail({ image, index, current, choose }: { image: SavedImage; index: number; current: boolean; choose: () => void }) {
  const url = useBlobUrl(image.blob);
  return <button type="button" aria-pressed={current} aria-label={"查看第 " + index + " 轮 · " + new Date(image.created).toLocaleString("zh-CN")}
    title={"第 " + index + " 轮：" + image.input.prompt.slice(0, 120)} onClick={choose}>
    {url && <img src={url} loading="lazy" alt=""/>}
    <span className="generation-thumb-badge" aria-hidden>#{index}</span>
  </button>;
}

export function ImagePreview({
  job,
  onAttach,
  openSettings,
  compact = false,
  refine,
  onImportSubject,
  onAppendSubject,
  onImportArtists,
}: {
  refine?: ReactNode;
  job: ImageJob;
  onAttach?: (image: SavedImage) => void;
  openSettings?: () => void;
  compact?: boolean;
  onImportSubject?: (text: string) => void;
  onAppendSubject?: (text: string) => void;
  onImportArtists?: (text: string) => void;
}) {
  const { image, items, pending, error, last, run, redraw, remove, stop, pick, more } = job;
  const url = useBlobUrl(image?.blob);
  const [zoom, setZoom] = useState(false);
  const [drop, confirmDrop] = useState(false);
  const [saving, setSaving] = useState(false);
  const [receipt, setReceipt] = useState<{ id: string; text: string; success?: boolean }>();
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const notice = receipt?.id === image?.id ? receipt?.text : undefined;
  useEffect(() => { confirmDrop(false); setCopiedPrompt(false); }, [image?.id]);
  useEffect(() => {
    if (!receipt?.success) return;
    const timer = setTimeout(() => setReceipt(undefined), 3500);
    return () => clearTimeout(timer);
  }, [receipt]);
  const currentIdx = image ? items.findIndex(x => x.id === image.id) : -1;
  const chronoRound = currentIdx >= 0 ? items.length - currentIdx : 0;
  const olderImage = currentIdx >= 0 && currentIdx < items.length - 1 ? items[currentIdx + 1] : undefined;
  const newerImage = currentIdx > 0 ? items[currentIdx - 1] : undefined;
  async function save(original: SavedImage, document: boolean) {
    if (saving) return;
    setSaving(true);
    setReceipt(undefined);
    try {
      const result = await saveNativeImage(original, document);
      if (!result.cancelled) setReceipt({ id: original.id, success: true,
        text: result.gallery ? "已保存到相册 · Pictures/NAI5" : "原图已保存" });
    } catch (e) {
      setReceipt({ id: original.id, text: (e as Error).message });
    } finally { setSaving(false); }
  }
  const download = image && url && (hasNativeImageSave()
    ? <>
      <button disabled={saving} onClick={() => void save(image, false)}><Download size={15}/> {saving ? "保存中" : "下载"}</button>
      <button disabled={saving} onClick={() => void save(image, true)}>另存为</button>
    </>
    : <a className="image-download" href={url} download={imageName(image)}><Download size={15}/> 下载</a>);
  return <div className={"generation-preview" + (compact ? " compact" : "")}>
    {!compact && onImportSubject && (
      <ImageTagInspector
        onImportSubject={onImportSubject}
        onAppendSubject={onAppendSubject}
        onImportArtists={onImportArtists}
      />
    )}
    {pending && <div className="generation-status"><p role="status"><span className="generation-spinner"/> {job.stage}</p><button onClick={stop}>{job.stage.includes(" / ") ? "停止迭代" : "停止等待"}</button></div>}
    {job.finish && <small role="status">{job.finish}</small>}
    {pending?.artists && <p className="generation-artists">{pending.artists}</p>}
    {error && <div className="generation-error"><p role="alert">{error}</p>
      <div className="generation-actions">
        {last && !pending && <button onClick={() => void run(last)}>重试本次生成</button>}
        {openSettings && <button onClick={openSettings}>打开生图设置</button>}
      </div>
    </div>}
    {image && url && <div className="generation-image">
      {items.length > 1 && currentIdx >= 0 && <div className="generation-round-nav" role="group" aria-label="切换历史轮次">
        <button type="button" disabled={!olderImage} aria-label="上一轮"
          onClick={() => olderImage && (pick(olderImage.id), setZoom(false))}>
          <ChevronLeft size={15}/> 上一轮
        </button>
        <span className="generation-round-label">
          第 {chronoRound} / {items.length} 轮{currentIdx === 0 ? "（最新）" : ""}
        </span>
        <button type="button" disabled={!newerImage} aria-label="下一轮"
          onClick={() => newerImage && (pick(newerImage.id), setZoom(false))}>
          下一轮 <ChevronRight size={15}/>
        </button>
        {currentIdx > 0 && <button type="button" onClick={() => { pick(items[0].id); setZoom(false); }}>回到最新</button>}
      </div>}
      {image.iteration && <div className="iteration-note">
        <strong>第 {image.iteration.round} / {image.iteration.total} 轮</strong>
        {image.iteration.goal && <span className="iteration-goal">要求：{image.iteration.goal}</span>}
        {image.iteration.note && <span>AI 输出：{image.iteration.note}</span>}
      </div>}
      <button className="generation-enlarge" aria-label="放大生成图片" onClick={() => setZoom(true)}><img src={url} alt="生成图片"/></button>
      {image.input.artists && <p className="generation-artists" title={image.input.artists}>{image.input.artists}</p>}
      <div className="generation-actions">
        {download}
        {refine}
        <button disabled={!!pending} onClick={() => void redraw(image)}><RotateCw size={15}/> 重绘</button>
        {onAttach && <button onClick={() => onAttach(image)}>作为图片附件</button>}
        <button aria-label="删除生成图片" disabled={!!pending} onClick={() => confirmDrop(true)}><Trash2 size={15}/></button>
      </div>
      {drop && <div className="generation-actions" role="group" aria-label="删除确认">
        <span>从本机历史删除这张图？</span>
        <button onClick={() => { confirmDrop(false); void remove(image.id); }}>确认删除</button>
        <button onClick={() => confirmDrop(false)}>取消</button>
      </div>}
      {notice && <p role="status">{notice}</p>}
      <details className="generation-info"><summary>提示词与生成参数</summary>
        <div className="generation-actions">
          <button type="button" onClick={async () => {
            if (await copyTextToClipboard(image.input.prompt)) {
              setCopiedPrompt(true);
              setTimeout(() => setCopiedPrompt(false), 2000);
            }
          }}>
            {copiedPrompt ? <Check size={14}/> : <Copy size={14}/>}
            {copiedPrompt ? "已复制本轮提示词" : "复制本轮提示词"}
          </button>
          {onImportSubject && (
            <button type="button" onClick={() => onImportSubject(image.input.prompt)}>
              <ArrowDownToLine size={14}/>
              导入到主体提示词
            </button>
          )}
        </div>
        <p>{image.input.prompt}</p>
        {image.input.characters?.map((c,i) => <p key={i}>角色 {i+1}：{c.prompt}{c.negative && <>（排除：{c.negative}）</>}</p>)}
        <small>{image.params.provider === "openai" ? "OpenAI 兼容" : "NovelAI"} · {image.params.model} · {image.params.size}
          {image.params.steps !== undefined && (" · " + image.params.steps + " 步 · 提示词引导值 " + image.params.cfg +
            (image.params.cfgRescale !== undefined ? " · 缩放引导值 " + image.params.cfgRescale : "") + " · 种子 " + image.params.seed)}</small>
        {image.params.negative && <p>负面提示词：{image.params.negative}</p>}
      </details>
      {zoom && <ImageViewer key={image.id} url={url} download={download} notice={notice} close={() => setZoom(false)}/>}
    </div>}
    {items.length > 1 && <div className="generation-history" aria-label="最近生成记录">
      {items.map((x, idx) => <Thumbnail key={x.id} image={x} index={items.length - idx} current={x.id === image?.id} choose={() => { pick(x.id); setZoom(false); }}/>)}
      {more && <button onClick={more}>更早的记录</button>}
    </div>}
    {!image && !pending && !error && !compact && <div className="generation-empty">
      <ImageIcon size={24}/><strong>还没有生成图片</strong><p>给画师串加上主体提示词，再点击「ROLL 并生成」，或直接生成当前串。</p>
      {openSettings && <button onClick={openSettings}>生图设置</button>}
    </div>}
  </div>;
}
