import { describe, expect, it } from "vitest";
import { gzipSync, zlibSync } from "fflate";
import {
  extractPngTextChunks,
  extractStealthAlphaJson,
  parseImageMetadataBytes,
  parseMetadataFields,
  splitLeadingArtists,
} from "../src/imagegen/metadata";

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
  return out;
}

function makePng(chunks: Uint8Array[]): Uint8Array {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const iend = makeChunk("IEND", new Uint8Array(0));
  const parts = [sig, ...chunks, iend];
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

function textChunk(key: string, value: string): Uint8Array {
  const enc = new TextEncoder();
  const k = enc.encode(key);
  const v = enc.encode(value);
  const buf = new Uint8Array(k.length + 1 + v.length);
  buf.set(k, 0);
  buf[k.length] = 0;
  buf.set(v, k.length + 1);
  return makeChunk("tEXt", buf);
}

function ztxtChunk(key: string, value: string): Uint8Array {
  const enc = new TextEncoder();
  const k = enc.encode(key);
  const compressed = zlibSync(enc.encode(value));
  const buf = new Uint8Array(k.length + 2 + compressed.length);
  buf.set(k, 0);
  buf[k.length] = 0;
  buf[k.length + 1] = 0;
  buf.set(compressed, k.length + 2);
  return makeChunk("zTXt", buf);
}

function encodeStealthAlpha(
  payloadText: string,
  compressed: boolean,
  width: number,
  height: number,
): Uint8Array {
  const enc = new TextEncoder();
  const sig = enc.encode(compressed ? "stealth_pngcomp" : "stealth_pnginfo");
  const body = compressed ? gzipSync(enc.encode(payloadText)) : enc.encode(payloadText);
  const lenBuf = new Uint8Array(4);
  new DataView(lenBuf.buffer).setUint32(0, body.length * 8, false);
  const stream = new Uint8Array(sig.length + 4 + body.length);
  stream.set(sig, 0);
  stream.set(lenBuf, sig.length);
  stream.set(body, sig.length + 4);

  const rgba = new Uint8Array(width * height * 4);
  rgba.fill(254); // alpha LSB = 0
  let pixelIdx = 0;
  for (const byte of stream) {
    for (let bitIdx = 7; bitIdx >= 0; bitIdx--) {
      const bit = (byte >> bitIdx) & 1;
      const x = Math.floor(pixelIdx / height);
      const y = pixelIdx % height;
      pixelIdx++;
      rgba[(y * width + x) * 4 + 3] = 254 | bit;
    }
  }
  return rgba;
}

describe("图片原始 Tag 元数据解析", () => {
  it("解析 NovelAI V5 PNG 的正向/负向/多角色提示词与生成参数", () => {
    const comment = JSON.stringify({
      prompt: "0.9::artist:foo ::, 1girl, moonlight, rooftop",
      uc: "lowres, watermark",
      steps: 28,
      scale: 5.7,
      cfg_rescale: 0.15,
      sampler: "k_euler_ancestral",
      noise_schedule: "karras",
      seed: 123456789,
      width: 832,
      height: 1216,
      v4_prompt: {
        caption: {
          base_caption: "0.9::artist:foo ::, 1girl, moonlight, rooftop",
          char_captions: [{ char_caption: "silver hair, blue coat" }],
        },
      },
      v4_negative_prompt: {
        caption: {
          base_caption: "lowres, watermark",
          char_captions: [{ char_caption: "hat" }],
        },
      },
    });
    const png = makePng([
      textChunk("Software", "NovelAI"),
      textChunk("Source", "NovelAI Diffusion V5 0ADF9AB7"),
      textChunk("Comment", comment),
    ]);

    const meta = parseImageMetadataBytes(png);
    expect(meta.format).toBe("novelai");
    expect(meta.sourceLabel).toContain("NovelAI Diffusion V5");
    expect(meta.prompt).toBe("0.9::artist:foo ::, 1girl, moonlight, rooftop");
    expect(meta.negative).toBe("lowres, watermark");
    expect(meta.characters).toEqual([{ prompt: "silver hair, blue coat", negative: "hat" }]);
    expect(meta.params["步数"]).toBe("28");
    expect(meta.params["提示词引导"]).toBe("5.7");
    expect(meta.params["缩放引导"]).toBe("0.15");
    expect(meta.params["种子"]).toBe("123456789");
  });

  it("支持 PNG zTXt 压缩文本块与 SD WebUI parameters 格式", () => {
    const params = [
      "masterpiece, best quality, rainy neon street",
      "Negative prompt: blurry, bad hands",
      "Steps: 30, Sampler: DPM++ 2M, CFG scale: 7, Seed: 42, Size: 1024x1024, Model: illustriousXL",
    ].join("\n");
    const png = makePng([ztxtChunk("parameters", params)]);
    expect(extractPngTextChunks(png).parameters).toContain("rainy neon street");
    const meta = parseImageMetadataBytes(png);
    expect(meta.format).toBe("sd-webui");
    expect(meta.prompt).toBe("masterpiece, best quality, rainy neon street");
    expect(meta.negative).toBe("blurry, bad hands");
    expect(meta.params.Steps).toBe("30");
    expect(meta.params.Seed).toBe("42");
  });

  it("支持 ComfyUI 节点图 JSON 提取正负提示词与采样参数", () => {
    const graph = JSON.stringify({
      "3": {
        class_type: "KSampler",
        inputs: {
          steps: 24,
          cfg: 6,
          seed: 99,
          sampler_name: "euler",
          positive: ["6", 0],
          negative: ["7", 0],
        },
      },
      "6": { class_type: "CLIPTextEncode", inputs: { text: "autumn forest, fox spirit" } },
      "7": { class_type: "CLIPTextEncode", inputs: { text: "ugly, lowres" } },
    });
    const meta = parseMetadataFields({ prompt: graph });
    expect(meta.format).toBe("comfyui");
    expect(meta.prompt).toBe("autumn forest, fox spirit");
    expect(meta.negative).toBe("ugly, lowres");
    expect(meta.params["步数"]).toBe("24");
  });

  it("正确解码 NovelAI Stealth Alpha LSB 隐写数据（gzip 与未压缩）", () => {
    const payload = JSON.stringify({
      Software: "NovelAI",
      Comment: JSON.stringify({ prompt: "1girl, starry sky", uc: "bad anatomy", steps: 28, scale: 5 }),
    });
    const rgbaComp = encodeStealthAlpha(payload, true, 64, 64);
    const decodedComp = extractStealthAlphaJson(rgbaComp, 64, 64);
    expect(decodedComp).toBeTruthy();
    const metaComp = parseMetadataFields(decodedComp!, true);
    expect(metaComp.format).toBe("novelai");
    expect(metaComp.prompt).toBe("1girl, starry sky");
    expect(metaComp.fromStealthAlpha).toBe(true);

    const rgbaPlain = encodeStealthAlpha(payload, false, 64, 64);
    const decodedPlain = extractStealthAlphaJson(rgbaPlain, 64, 64);
    expect(parseMetadataFields(decodedPlain!, true).prompt).toBe("1girl, starry sky");
  });

  it("准确拆分开头画师串与主体提示词", () => {
    const full = "0.9::artist:k-rha's ::, 0.5::artist:starshadowmagician ::, 1girl, solo, sunset beach";
    expect(splitLeadingArtists(full)).toEqual({
      artists: "0.9::artist:k-rha's ::, 0.5::artist:starshadowmagician ::",
      subject: "1girl, solo, sunset beach",
    });
    expect(splitLeadingArtists("1girl, blue sky")).toEqual({
      artists: "",
      subject: "1girl, blue sky",
    });
  });
});
