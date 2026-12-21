import { useEffect, useRef, useState, type ReactNode, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { Maximize, Minus, Plus } from "lucide-react";
import { ChatDialog } from "../chat/ChatDialog";

type Point = { x: number; y: number };
type View = Point & { scale: number };
const center = { x: 0, y: 0 };
const clamp = (n: number, bound: number) => Math.max(-bound, Math.min(bound, n));

function gesture(points: Map<number, Point>) {
  const [a, b] = points.values();
  if (!b) return { ...a, span: 1 };
  return {
    x: (a.x + b.x) / 2, y: (a.y + b.y) / 2,
    span: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
  };
}

export function ImageViewer({ url, download, notice, close }: {
  url: string; download: ReactNode; notice?: string; close: () => void;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const touches = useRef(new Map<number, Point>());
  const [view, setView] = useState<View>({ ...center, scale: 1 });
  const [fit, setFit] = useState(1);
  const [size, setSize] = useState("");
  const [dragging, setDragging] = useState(false);

  function fitImage() {
    const el = stage.current, img = image.current;
    if (!img?.naturalWidth || !el?.clientWidth || !el.clientHeight) return;
    const scale = Math.min(1, el.clientWidth / img.naturalWidth, el.clientHeight / img.naturalHeight);
    setFit(scale);
    setSize(img.naturalWidth + " × " + img.naturalHeight);
    setView({ ...center, scale });
  }
  useEffect(() => {
    const observer = new ResizeObserver(fitImage);
    observer.observe(stage.current!);
    return () => observer.disconnect();
  }, []);

  // Map the same image point under the cursor / pinch midpoint before and after zoom.
  // All coordinates are relative to the viewport centre, at the natural pixel scale.
  function transform(factor: number, from: Point = center, to: Point = from) {
    const el = stage.current, img = image.current;
    if (!el || !img?.naturalWidth) return;
    const w = el.clientWidth, h = el.clientHeight;
    const width = img.naturalWidth, height = img.naturalHeight;
    setView(old => {
      const scale = Math.max(fit / 2, Math.min(8, old.scale * factor));
      const ratio = scale / old.scale;
      return {
        scale,
        x: clamp(to.x + (old.x - from.x) * ratio, Math.max(0, (width * scale - w) / 2)),
        y: clamp(to.y + (old.y - from.y) * ratio, Math.max(0, (height * scale - h) / 2)),
      };
    });
  }
  function point(event: { clientX: number; clientY: number }) {
    const rect = stage.current!.getBoundingClientRect();
    return { x: event.clientX - rect.left - rect.width / 2, y: event.clientY - rect.top - rect.height / 2 };
  }
  useEffect(() => {
    const el = stage.current!;
    function wheel(event: WheelEvent) {
      event.preventDefault();
      const delta = event.deltaY * (event.deltaMode === 0 ? 1 : 16);
      transform(Math.exp(-clamp(delta, 240) * 0.002), point(event));
    }
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [fit]);

  function down(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || touches.current.size >= 2) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    touches.current.set(event.pointerId, point(event));
    setDragging(true);
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    const points = touches.current;
    if (!points.has(event.pointerId)) return;
    const before = gesture(points);
    points.set(event.pointerId, point(event));
    const after = gesture(points);
    transform(after.span / before.span, before, after);
  }
  function up(event: PointerEvent<HTMLDivElement>) {
    touches.current.delete(event.pointerId);
    if (!touches.current.size) setDragging(false);
  }

  return createPortal(
    <ChatDialog title="生成图片" onClose={close} className="image-viewer">
      <div ref={stage} className="viewer-stage" data-dragging={dragging} tabIndex={0}
        aria-label="图片查看区，滚轮或双指缩放，拖动查看细节" role="group"
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onLostPointerCapture={up}
        onDoubleClick={e => view.scale > fit ? fitImage() : transform(2, point(e))}
        onKeyDown={e => {
          if (e.key === "+" || e.key === "=") transform(1.25);
          else if (e.key === "-") transform(0.8);
          else if (e.key === "0") fitImage();
          else return;
          e.preventDefault();
        }}>
        <img ref={image} src={url} alt="生成图片大图" draggable={false} onLoad={fitImage}
          style={{ visibility: size ? "visible" : "hidden",
            transform: `translate(-50%, -50%) translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}/>
      </div>
      <div className="viewer-bar">
        <span className="viewer-size">{size}</span>
        <div role="group" aria-label="缩放工具">
          <button aria-label="缩小图片" title="缩小" disabled={view.scale <= fit / 2} onClick={() => transform(0.8)}><Minus size={18}/></button>
          <button className="viewer-percent" aria-label="原始尺寸" title="查看原始尺寸 (100%)"
            onClick={() => setView({ ...center, scale: 1 })}>{Math.round(view.scale * 100)}%</button>
          <button aria-label="放大图片" title="放大" disabled={view.scale >= 8} onClick={() => transform(1.25)}><Plus size={18}/></button>
          <button aria-label="适应窗口" title="适应窗口" onClick={fitImage}><Maximize size={17}/></button>
        </div>
        <div className="viewer-download">{download}</div>
        {notice && <p className="viewer-notice" role="status">{notice}</p>}
      </div>
    </ChatDialog>, document.body,
  );
}
