import { afterEach, expect, it, vi } from "vitest";
import { zipSync } from "fflate";
import { composeRollPrompt, defaults, generateImage, imageRequest, novelZip, readImagePrompt, withImageTool } from "../src/imagegen/protocol";
import { readTheme } from "../src/theme";

const png = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2bkAAAAASUVORK5CYII=", "base64"));
const fixture = vi.hoisted(() => ({ native: false, request: vi.fn() }));
vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => fixture.native },
  CapacitorHttp: { request: fixture.request },
  registerPlugin: () => ({}),
}));
afterEach(() => { fixture.native = false; fixture.request.mockReset(); vi.unstubAllGlobals(); });

it("OpenAI 只在显式配置后发送 response_format，兼容 GPT Image 和 DALL-E 风格接口", () => {
  const smart = imageRequest(defaults, { prompt: " White cat ", negative: "blur" }, 1);
  expect(smart.wire.url).toBe("https://api.openai.com/v1/images/generations");
  expect(smart.wire.body).toEqual({ model: "gpt-image-1", prompt: "White cat\n\nAvoid: blur", size: "1024x1024", n: 1 });
  expect(imageRequest({ ...defaults, openai: { ...defaults.openai, format: "url", model: "dall-e-3" } }, { prompt: "cat" }, 1).wire.body)
    .toMatchObject({ response_format: "url", model: "dall-e-3" });
});

it("从 OpenAI 兼容接口接收 Base64 或单独下载图片 URL，不向 URL 转发密钥", async () => {
  const settings = { ...defaults, openai: { ...defaults.openai, apiKey: "fixture-not-real" } };
  const b64 = Buffer.from(png).toString("base64");
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ data: [{ b64_json: b64 }] }))
    .mockResolvedValueOnce(Response.json({ data: [{ url: "https://cdn.example.test/result.png" }] }))
    .mockResolvedValueOnce(new Response(png));
  vi.stubGlobal("fetch", fetcher);
  for (let i = 0; i < 2; i++) {
    const result = await generateImage(settings, { prompt: "cat" });
    expect(result.blob.type).toBe("image/png");
    expect(new Uint8Array(await result.blob.arrayBuffer())).toEqual(png);
  }
  expect(fetcher.mock.calls[2]).toEqual(["https://cdn.example.test/result.png", expect.objectContaining({ method: "GET", headers: {}, credentials: "omit" })]);
});

it("NovelAI V4.5 正负提示词和采样参数准确进入 ZIP 接口，V5 采用参数版本 4", () => {
  const settings = { ...defaults, provider: "novelai" as const };
  const { wire } = imageRequest(settings, { prompt: "cat", negative: "blur" }, 42);
  expect(wire).toMatchObject({ url: "https://image.novelai.net/ai/generate-image", responseType: "bytes",
    body: { input: "cat", action: "generate", model: "nai-diffusion-4-5-full",
      parameters: { params_version: 3, width: 832, height: 1216, steps: 28, scale: 5, seed: 42,
        v4_prompt: { caption: { base_caption: "cat", char_captions: [] } },
        v4_negative_prompt: { caption: { base_caption: "blur", char_captions: [] } } } } });
  expect(imageRequest({ ...settings, novelai: { ...settings.novelai, model: "nai-diffusion-5-full" } }, { prompt: "cat" }, 1).wire.body)
    .toMatchObject({ parameters: { params_version: 4 } });
  expect(() => imageRequest(settings, { prompt: "cat", size: "833×1216" }, 1)).toThrow(/64 的倍数/);
  expect(() => novelZip(zipSync({ "note.txt": png }))).toThrow(/没有/);
  expect(() => novelZip(zipSync({ "fake.png": new Uint8Array(12) }))).toThrow(/未返回/);
  expect(novelZip(zipSync({ "note.txt": new Uint8Array(1), "image_0.png": png })).type).toBe("image/png");
});

it("原生 HTTP 解码 201 Base64 ZIP，JSON 与 HTTP 错误不误当二进制", async () => {
  fixture.native = true;
  fixture.request.mockResolvedValueOnce({ data: Buffer.from(zipSync({ "image_0.png": png })).toString("base64"), status: 201, headers: { "Content-Type": "application/zip" } })
    .mockResolvedValueOnce({ data: { data: [{ b64_json: Buffer.from(png).toString("base64") }] }, status: 200, headers: { "Content-Type": "application/json" } })
    .mockResolvedValueOnce({ data: "Access denied", status: 403, headers: { "Content-Type": "text/plain" } });
  const settings = { ...defaults, provider: "novelai" as const };
  const result = await generateImage(settings, { prompt: "cat" });
  expect(new Uint8Array(await result.blob.arrayBuffer())).toEqual(png);
  expect(fixture.request.mock.calls[0][0]).toMatchObject({ responseType: "arraybuffer", method: "POST" });
  await expect(generateImage(defaults, { prompt: "cat" })).resolves.toMatchObject({ blob: expect.any(Blob) });
  await expect(generateImage(settings, { prompt: "cat" })).rejects.toThrow(/HTTP 403/);
});

it("对话开关、提示词协议与调配台拼接采用同一输入结构", () => {
  expect(withImageTool("用户原有系统提示", false)).toBe("用户原有系统提示");
  expect(withImageTool("用户原有系统提示", true)).toContain("image-gen");
  expect(readImagePrompt(" 雨后街道 ")).toEqual({ prompt: "雨后街道" });
  expect(readImagePrompt('{"prompt":"雨后街道","size":"832×1216","negative":"blur"}')).toMatchObject({ prompt: "雨后街道", size: "832×1216", negative: "blur" });
  expect(readImagePrompt('{"prompt":"雨后街道","apiKey":"ignore"}')).not.toHaveProperty("apiKey");
  expect(() => readImagePrompt('{"size":"malformed"}')).toThrow(/需要 prompt/);
  expect(composeRollPrompt(" 雨后白猫 ", { artists: "A", combined: "A, high quality, year 2025" })).toEqual({
    artists: "A", prompt: "雨后白猫, A, high quality, year 2025",
  });
});
it("显式保存现代主题，老用户和无法识别的值仍用 RimWorld", () => {
  expect(["light", "dark", "rimworld", "solarized", null].map(readTheme))
    .toEqual(["light", "dark", "rimworld", "rimworld", "rimworld"]);
});
