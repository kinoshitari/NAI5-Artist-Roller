import { useEffect, useRef, useState } from "react";
import { generateImage, imageSettingsKey, loadImageSettings, type ImagePrompt, type ImageSettings } from "./protocol";
import { recentImages, removeImage, saveImage, type SavedImage } from "./store";
import { activeModel } from "../chat/model-library";
import { reviewImage, type Iteration } from "./iteration";

export function useImages(scope: string) {
  const [limit, setLimit] = useState(8);
  const [items, setItems] = useState<SavedImage[]>([]);
  const [picked, pick] = useState("");
  const [version, refresh] = useState(0);
  const [pending, setPending] = useState<ImagePrompt>();
  const [error, setError] = useState("");
  const [last, setLast] = useState<ImagePrompt>();
  const [stage, setStage] = useState("");
  const [finish, setFinish] = useState("");
  const job = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // React's development mount check reattaches synchronously.
      queueMicrotask(()=>{ if (!mounted.current) job.current?.abort(); });
    };
  }, []);
  useEffect(() => {
    let active = true;
    void recentImages(scope, limit + 1).then(records => {
      if (active) setItems(records);
    }, () => {
      if (active) setError("无法读取本机图片库，请检查浏览器是否允许本地存储。");
    });
    return () => { active = false; };
  }, [scope, limit, version]);
  const run = async (input: ImagePrompt, settings?: ImageSettings, series?:Iteration) => {
    if (job.current) return;
    const controller = new AbortController();
    job.current = controller;
    setError("");
    setFinish("");
    setLast(input);
    setPending(input);
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const begin = (label:string) => {
      clearTimeout(deadline);
      setStage(label);
      const seconds = series?.timeoutSec ?? 300;
      deadline = setTimeout(()=>controller.abort("deadline"), seconds * 1000);
    };
    try {
      if (!settings && !localStorage.getItem(imageSettingsKey)) throw new Error("请先保存生图设置。");
      const profile = settings ?? loadImageSettings();
      const total = series?.rounds ?? 1;
      if (!Number.isInteger(total) || total<1 || total>6) throw new Error("请选择 1–6 轮。");
      if (series && !activeModel(series.provider)?.vision)
        throw new Error("看图迭代需要视觉模型，请开启「支持视觉」或改成单张。");
      let previous = series?.start;
      for (let round=1; round<=total; round++) {
        controller.signal.throwIfAborted();
        let note: string | undefined;
        if (series && previous) {
          setLast(undefined);
          begin("正在看图调词 · " + round + " / " + total);
          const result = await reviewImage(series,previous,controller.signal);
          controller.signal.throwIfAborted();
          if (!result.next) { setFinish("已结束 · " + result.note); return; }
          input = result.next;
          note = result.note;
          setPending(input);
          setLast(input);
        }
        begin(series ? "正在生图 · " + round + " / " + total : "正在生成图片…");
        const result = await generateImage(profile,input,controller.signal);
        controller.signal.throwIfAborted();
        const image: SavedImage = { ...result, input, id: crypto.randomUUID(), scope, created: Date.now(),
          ...(series ? {iteration:{round,total,note}} : {}) };
        await saveImage(image);
        setItems(xs => [image, ...xs.filter(x=>x.id!==image.id)]);
        pick(image.id);
        refresh(n => n + 1);
        previous = image;
      }
      if (series) setFinish("已完成 " + total + " 轮生成");
    } catch (e) {
      if (controller.signal.reason === "deadline") setError("本轮等待超过 5 分钟，已停止。请检查服务状态后重试。");
      else if (controller.signal.aborted) setFinish("已停止，已生成的图片仍可查看。");
      else if (!controller.signal.aborted)
        setError(e instanceof DOMException && e.name === "QuotaExceededError"
          ? "本机图片库空间不足。删除不需要的生成记录后再试。"
          : e instanceof Error ? e.message : "生图失败。");
    } finally {
      clearTimeout(deadline);
      job.current = null;
      setStage("");
      setPending(undefined);
    }
  };
  const redraw = (image: SavedImage) => {
    const settings = loadImageSettings(), { provider, model, size, steps, cfg, cfgRescale, negative } = image.params;
    return run({ ...image.input, size, negative: negative ?? "", steps, cfg, cfgRescale: cfgRescale ?? 0 }, {
      ...settings, provider,
      [provider]: { ...settings[provider], model },
    });
  };
  const remove = async (id: string) => {
    try {
      await removeImage(id);
      setItems(xs => xs.filter(x => x.id !== id));
      refresh(n => n + 1);
    } catch { setError("无法删除本机图片，请重试。"); }
  };
  return {
    items: items.slice(0, limit), image: items.find(x => x.id === picked) ?? items[0], pick,
    pending, stage, finish, error, last, run, redraw, remove, stop: () => job.current?.abort(),
    more: items.length > limit ? () => setLimit(n => n + 8) : undefined,
  };
}
export type ImageJob = ReturnType<typeof useImages>;
