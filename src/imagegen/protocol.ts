import { unzipSync } from "fflate";
import { httpUrl, request, type WireRequest } from "../chat/transport";

export type ImageProvider = "openai" | "novelai";
export type ImageProfile = {
  baseUrl: string; model: string; apiKey: string; size: string; negative: string;
  format: "auto" | "b64_json" | "url"; steps: number; cfg: number;
};
export type ImageSettings = { provider: ImageProvider } & Record<ImageProvider, ImageProfile>;
export const defaults: ImageSettings = {
  provider: "openai",
  openai: { baseUrl: "https://api.openai.com/v1", model: "gpt-image-1", apiKey: "", size: "1024x1024", negative: "", format: "auto", steps: 28, cfg: 5 },
  novelai: { baseUrl: "https://image.novelai.net", model: "nai-diffusion-4-5-full", apiKey: "", size: "832x1216", negative: "", format: "auto", steps: 28, cfg: 5 },
};
export const imageSettingsKey = "nai5-image-settings-v1";
export const imageToolKey = "nai5-chat-image-tool-v1";
export const promptLimit = 12_000;
export function loadImageSettings(): ImageSettings {
  try {
    const saved = JSON.parse(localStorage.getItem(imageSettingsKey) ?? "null");
    if (!saved) return defaults;
    const read = (provider: ImageProvider) => {
      const values = { ...defaults[provider] };
      for (const k of Object.keys(values) as (keyof ImageProfile)[]) {
        const v = saved[provider]?.[k];
        if (typeof v === typeof values[k]) Object.assign(values, { [k]: v });
      }
      return values;
    };
    return { provider: saved.provider === "novelai" ? "novelai" : "openai", openai: read("openai"), novelai: read("novelai") };
  } catch { return defaults; }
}

export type ImagePrompt = { prompt: string; size?: string; negative?: string; artists?: string };
export interface ImageParams {
  provider: ImageProvider; model: string; size: string; steps?: number; cfg?: number;
  negative?: string; seed?: number;
}
const sizePattern = /^(\d{2,4})x(\d{2,4})$/;
const pattern = (s: string) => s.trim().toLowerCase().replace(/[×*]/g, "x");
export function readImagePrompt(text: string): ImagePrompt {
  const plain = text.trim();
  if (plain.startsWith("{")) {
    let obj;
    try { obj = JSON.parse(plain); }
    catch { throw new Error("生图块 JSON 格式有误。也可以直接在块内写普通提示词。"); }
    if (!obj || typeof obj.prompt !== "string" || !obj.prompt.trim() ||
        (obj.size !== undefined && (typeof obj.size !== "string" || !/^(auto|\d{2,4}x\d{2,4})$/.test(pattern(obj.size)))) ||
        (obj.negative !== undefined && typeof obj.negative !== "string"))
      throw new Error("生图块需要 prompt，size 和 negative 可省略。");
    return { prompt: obj.prompt.trim(), size: obj.size, negative: obj.negative };
  }
  if (!plain) throw new Error("请输入生图提示词。");
  return { prompt: plain };
}
export const imageToolInstruction = "如果用户希望生成或修改图片，可先讨论构图；准备执行时输出一个语言名为 image-gen 的 Markdown 围栏代码块，内容为完整、可独立使用的生图提示词纯文本（或 JSON：prompt 必填，negative 和 size 可选，size 形如 1024x1024）。只有用户点击卡片后才调用生图服务；不要说图片已生成。若收到图片附件，可以观察并写出下一版提示词；生图服务接收文本，不直接编辑原图。";
export const withImageTool = (system: string, enabled: boolean) =>
  enabled ? [system, imageToolInstruction].filter(Boolean).join("\n\n") : system;
export const composeRollPrompt = (subject: string, output: { artists: string; combined: string }): ImagePrompt => ({
  prompt: [subject.trim(), output.combined.trim()].filter(Boolean).join(", "),
  artists: output.artists,
});

export function imageRequest(settings: ImageSettings, input: ImagePrompt, seed = crypto.getRandomValues(new Uint32Array(1))[0]) {
  const provider = settings.provider, profile = settings[provider];
  const url = httpUrl(profile.baseUrl.trim());
  if (url.search || url.hash) throw new Error("基础地址不要包含查询参数或 # 片段。");
  url.pathname = url.pathname.replace(/\/+$/, "") + (provider === "openai" ? "/images/generations" : "/ai/generate-image");
  const model = profile.model.trim(), prompt = input.prompt.trim();
  if (!model || !prompt) throw new Error("请填写模型 ID 和生图提示词。");
  const size = pattern(input.size ?? profile.size);
  const negative = (input.negative ?? profile.negative).trim();
  if (prompt.length + negative.length > promptLimit) throw new Error("正负提示词合计最多 12,000 字符。");
  const dimensions = sizePattern.exec(size), width = Number(dimensions?.[1]), height = Number(dimensions?.[2]);
  if (size !== "auto" && (!dimensions || width < 64 || height < 64 || width > 4096 || height > 4096))
    throw new Error("尺寸请输入宽x高，例如 1024x1024。");
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (profile.apiKey.trim()) headers.Authorization = "Bearer " + profile.apiKey.trim();
  const wire: WireRequest = { url: url.href, method: "POST", headers };
  const params: ImageParams = { provider, model, size, ...(negative ? { negative } : {}) };
  if (provider === "openai") {
    wire.body = { model, prompt: negative ? prompt + "\n\nAvoid: " + negative : prompt, size, n: 1,
      ...(["b64_json", "url"].includes(profile.format) ? { response_format: profile.format } : {}) };
  } else {
    const { steps, cfg } = profile;
    if (!dimensions || width % 64 || height % 64) throw new Error("NovelAI 的宽高须为 64 的倍数。");
    if (!Number.isInteger(steps) || steps < 1 || steps > 50 || !Number.isFinite(cfg) || cfg < 0 || cfg > 10)
      throw new Error("NovelAI 步数须为 1–50 的整数，CFG 须为 0–10。");
    Object.assign(params, { steps, cfg, seed });
    const caption = (base_caption: string) => ({ base_caption, char_captions: [] });
    const modern = /^nai-diffusion-[45](?:-|$)/i.test(model);
    wire.body = { model, input: prompt, action: "generate", parameters: {
      params_version: /^nai-diffusion-5(?:-|$)/i.test(model) ? 4 : 3, width, height,
      steps, scale: cfg, seed, n_samples: 1, sampler: "k_euler_ancestral", noise_schedule: "karras",
      negative_prompt: negative, qualityToggle: false, ucPreset: 0,
      ...(modern ? { v4_prompt: { caption: caption(prompt), use_coords: false, use_order: true },
        v4_negative_prompt: { caption: caption(negative) } } : {}),
    } };
    wire.responseType = "bytes";
  }
  return { wire, params };
}

const maxBytes = 32 * 1024 * 1024;
function ownBytes(bytes: Uint8Array) {
  const own = new Uint8Array(bytes.length);
  own.set(bytes);
  return own;
}
export function asImage(bytes: Uint8Array): Blob {
  if (bytes.byteLength > maxBytes) throw new Error("图片超过 32 MiB。");
  const head = String.fromCharCode(...bytes.subarray(0, 12));
  const type = head.startsWith("\x89PNG\r\n\x1a\n") ? "image/png"
    : head.startsWith("\xff\xd8\xff") ? "image/jpeg"
    : head.startsWith("RIFF") && head.slice(8) === "WEBP" ? "image/webp" : "";
  if (!type) throw new Error("接口未返回可用的 PNG、JPEG 或 WebP 图片。");
  return new Blob([ownBytes(bytes)], { type });
}
export function novelZip(bytes: Uint8Array) {
  let picked = false;
  let parts;
  try { parts = unzipSync(bytes, { filter: entry => {
    if (picked || !/\.png$/i.test(entry.name) || entry.originalSize > maxBytes) return false;
    picked = true;
    return true;
  } }); } catch { throw new Error("无法读取 NovelAI 返回的 ZIP。"); }
  const png = Object.values(parts)[0];
  if (!png) throw new Error("NovelAI 的 ZIP 内没有 32 MiB 以内的 PNG。");
  const image = asImage(png);
  if (image.type !== "image/png") throw new Error("NovelAI 的 ZIP 未包含有效 PNG。");
  return image;
}
async function bodyBytes(response: Response, limit = maxBytes): Promise<Uint8Array<ArrayBuffer>> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      total += item.value.byteLength;
      if (total > limit) {
        await reader.cancel();
        throw new Error("生图响应体积超过限制。");
      }
      chunks.push(item.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

export async function generateImage(settings: ImageSettings, input: ImagePrompt, signal?: AbortSignal) {
  const { wire, params } = imageRequest(settings, input);
  const response = await request(wire, signal);
  if (params.provider === "novelai") return { params, blob: novelZip(await bodyBytes(response)) };
  const bytes = await bodyBytes(response, Math.ceil(maxBytes * 4 / 3) + 65536);
  let json;
  try { json = JSON.parse(new TextDecoder().decode(bytes)); }
  catch { throw new Error("OpenAI 兼容接口未返回有效 JSON。"); }
  const item = json?.data?.[0];
  if (typeof item?.b64_json === "string" && item.b64_json) {
    let raw;
    try { raw = atob(item.b64_json); }
    catch { throw new Error("OpenAI 兼容接口返回了无效的 Base64 图片。"); }
    if (raw.length > maxBytes) throw new Error("图片超过 32 MiB。");
    return { params, blob: asImage(Uint8Array.from(raw, c => c.charCodeAt(0))) };
  }
  if (typeof item?.url === "string") {
    const target = httpUrl(item.url);
    if (target.origin !== new URL(wire.url).origin && target.protocol !== "https:")
      throw new Error("图片地址须为 HTTPS，或与生图服务同源。");
    // CDN requests must never receive the provider's Authorization header.
    if (signal?.aborted) signal.throwIfAborted();
    const remote = await request({ url: target.href, method: "GET", headers: {}, responseType: "bytes" }, signal);
    return { params, blob: asImage(await bodyBytes(remote)) };
  }
  throw new Error("接口未在 data[0] 返回 b64_json 或图片 URL。");
}
