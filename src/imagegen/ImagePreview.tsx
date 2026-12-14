import { useEffect, useState } from "react";
import { Download, ImageIcon, RotateCw, Trash2 } from "lucide-react";
import { ImageViewer } from "./ImageViewer";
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

function Thumbnail({ image, current, choose }: { image: SavedImage; current: boolean; choose: () => void }) {
  const url = useBlobUrl(image.blob);
  return <button type="button" aria-pressed={current} aria-label={"查看 " + new Date(image.created).toLocaleString("zh-CN")}
    title={image.input.prompt.slice(0, 120)} onClick={choose}>
    {url && <img src={url} loading="lazy" alt=""/>}
  </button>;
}

export function ImagePreview({ job, onAttach, openSettings, compact = false }: {
  job: ImageJob; onAttach?: (image: SavedImage) => void; openSettings?: () => void; compact?: boolean;
}) {
  const { image, items, pending, error, last, run, redraw, remove, stop, pick, more } = job;
  const url = useBlobUrl(image?.blob);
  const [zoom, setZoom] = useState(false);
  const [drop, confirmDrop] = useState(false);
  const [notice, setNotice] = useState("");
  useEffect(() => { confirmDrop(false); setNotice(""); }, [image?.id]);
  const download = image && url && (hasNativeImageSave()
    ? <button onClick={async () => {
      try { if (!(await saveNativeImage(image)).cancelled) setNotice("图片已保存"); }
      catch { setNotice("无法保存图片，请重试。"); }
    }}><Download size={15}/> 下载</button>
    : <a className="image-download" href={url} download={imageName(image)}><Download size={15}/> 下载</a>);
  return <div className={"generation-preview" + (compact ? " compact" : "")}>
    {pending && <div className="generation-status"><p role="status"><span className="generation-spinner"/> 正在生成图片…</p><button onClick={stop}>停止等待</button></div>}
    {pending?.artists && <p className="generation-artists">{pending.artists}</p>}
    {error && <div className="generation-error"><p role="alert">{error}</p>
      <div className="generation-actions">
        {last && !pending && <button onClick={() => void run(last)}>重试本次生成</button>}
        {openSettings && <button onClick={openSettings}>打开生图设置</button>}
      </div>
    </div>}
    {image && url && <div className="generation-image">
      <button className="generation-enlarge" aria-label="放大生成图片" onClick={() => setZoom(true)}><img src={url} alt="生成图片"/></button>
      {image.input.artists && <p className="generation-artists" title={image.input.artists}>{image.input.artists}</p>}
      <div className="generation-actions">
        {download}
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
        <p>{image.input.prompt}</p>
        <small>{image.params.provider === "openai" ? "OpenAI 兼容" : "NovelAI"} · {image.params.model} · {image.params.size}
          {image.params.steps !== undefined && (" · " + image.params.steps + " 步 · 提示词引导值 " + image.params.cfg +
            (image.params.cfgRescale !== undefined ? " · 缩放引导值 " + image.params.cfgRescale : "") + " · 种子 " + image.params.seed)}</small>
        {image.params.negative && <p>负面提示词：{image.params.negative}</p>}
      </details>
      {zoom && <ImageViewer key={image.id} url={url} download={download} close={() => setZoom(false)}/>}
    </div>}
    {items.length > 1 && <div className="generation-history" aria-label="最近生成记录">
      {items.map(x => <Thumbnail key={x.id} image={x} current={x.id === image?.id} choose={() => { pick(x.id); setZoom(false); }}/>)}
      {more && <button onClick={more}>更早的记录</button>}
    </div>}
    {!image && !pending && !error && !compact && <div className="generation-empty">
      <ImageIcon size={24}/><strong>还没有生成图片</strong><p>给画师串加上主体提示词，再点击「ROLL 并生成」，或直接生成当前串。</p>
      {openSettings && <button onClick={openSettings}>生图设置</button>}
    </div>}
  </div>;
}
