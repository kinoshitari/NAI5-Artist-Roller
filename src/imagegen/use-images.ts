import { useEffect, useRef, useState } from "react";
import { generateImage, imageSettingsKey, loadImageSettings, type ImagePrompt, type ImageSettings } from "./protocol";
import { recentImages, removeImage, saveImage, type SavedImage } from "./store";

export function useImages(scope: string) {
  const [limit, setLimit] = useState(8);
  const [items, setItems] = useState<SavedImage[]>([]);
  const [picked, pick] = useState("");
  const [version, refresh] = useState(0);
  const [pending, setPending] = useState<ImagePrompt>();
  const [error, setError] = useState("");
  const [last, setLast] = useState<ImagePrompt>();
  const job = useRef<AbortController | null>(null);
  useEffect(() => {
    let active = true;
    void recentImages(scope, limit + 1).then(records => {
      if (active) setItems(records);
    }, () => {
      if (active) setError("无法读取本机图片库，请检查浏览器是否允许本地存储。");
    });
    return () => { active = false; };
  }, [scope, limit, version]);
  const run = async (input: ImagePrompt, settings?: ImageSettings) => {
    if (job.current) return;
    const controller = new AbortController();
    job.current = controller;
    setError("");
    setLast(input);
    setPending(input);
    const deadline = setTimeout(() => controller.abort("deadline"), 300_000);
    try {
      if (!settings && !localStorage.getItem(imageSettingsKey)) throw new Error("请先保存生图设置。");
      const result = await generateImage(settings ?? loadImageSettings(), input, controller.signal);
      controller.signal.throwIfAborted();
      const image = { ...result, input, id: crypto.randomUUID(), scope, created: Date.now() };
      await saveImage(image);
      setItems(xs => [image, ...xs]);
      pick(image.id);
      refresh(n => n + 1);
    } catch (e) {
      if (controller.signal.reason === "deadline") setError("生图等待超过 5 分钟，请检查服务状态后重试。");
      else if (!controller.signal.aborted)
        setError(e instanceof DOMException && e.name === "QuotaExceededError"
          ? "本机图片库空间不足。删除不需要的生成记录后再试。"
          : e instanceof Error ? e.message : "生图失败。");
    } finally {
      clearTimeout(deadline);
      job.current = null;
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
    pending, error, last, run, redraw, remove, stop: () => job.current?.abort(),
    more: items.length > limit ? () => setLimit(n => n + 8) : undefined,
  };
}
export type ImageJob = ReturnType<typeof useImages>;
