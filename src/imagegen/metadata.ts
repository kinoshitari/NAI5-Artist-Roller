import { gunzipSync, inflateSync, unzlibSync } from "fflate";

function decompressZlib(payload: Uint8Array): Uint8Array {
  try {
    return unzlibSync(payload);
  } catch {
    return inflateSync(payload);
  }
}

export interface ExtractedCharacterPrompt {
  prompt: string;
  negative?: string;
}

export interface ImageTagMetadata {
  format: "novelai" | "sd-webui" | "comfyui" | "raw" | "none";
  sourceLabel: string;
  prompt: string;
  negative: string;
  characters: ExtractedCharacterPrompt[];
  params: Record<string, string>;
  rawFields: Record<string, string>;
  fromStealthAlpha?: boolean;
}

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const utf8Decoder = new TextDecoder("utf-8", { fatal: false });
const latin1Decoder = new TextDecoder("latin1");

function isPng(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false;
  for (let i = 0; i < 8; i++) if (bytes[i] !== PNG_SIG[i]) return false;
  return true;
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) >>> 0) |
    (bytes[offset + 1] << 16) |
    (bytes[offset + 2] << 8) |
    bytes[offset + 3]
  ) >>> 0;
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    bytes[offset] |
    (bytes[offset + 1] << 8) |
    (bytes[offset + 2] << 16) |
    ((bytes[offset + 3] << 24) >>> 0)
  ) >>> 0;
}

function findZero(bytes: Uint8Array, start: number): number {
  for (let i = start; i < bytes.length; i++) if (bytes[i] === 0) return i;
  return -1;
}

/** Extract tEXt, zTXt and iTXt chunks from a PNG byte stream. */
export function extractPngTextChunks(bytes: Uint8Array): Record<string, string> {
  const fields: Record<string, string> = {};
  if (!isPng(bytes)) return fields;
  let pos = 8;
  while (pos + 12 <= bytes.length) {
    const len = readUint32BE(bytes, pos);
    const type = latin1Decoder.decode(bytes.subarray(pos + 4, pos + 8));
    const dataStart = pos + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > bytes.length) break;
    const chunk = bytes.subarray(dataStart, dataEnd);
    pos = dataEnd + 4;
    if (type === "IEND") break;
    if (type === "tEXt") {
      const nul = findZero(chunk, 0);
      if (nul > 0) {
        const key = latin1Decoder.decode(chunk.subarray(0, nul));
        const val = utf8Decoder.decode(chunk.subarray(nul + 1));
        fields[key] = val;
      }
    } else if (type === "zTXt") {
      const nul = findZero(chunk, 0);
      if (nul > 0 && nul + 2 <= chunk.length && chunk[nul + 1] === 0) {
        const key = latin1Decoder.decode(chunk.subarray(0, nul));
        try {
          const inflated = decompressZlib(chunk.subarray(nul + 2));
          fields[key] = utf8Decoder.decode(inflated);
        } catch {
          /* ignore malformed compressed chunk */
        }
      }
    } else if (type === "iTXt") {
      const nul1 = findZero(chunk, 0);
      if (nul1 > 0 && nul1 + 3 <= chunk.length) {
        const key = latin1Decoder.decode(chunk.subarray(0, nul1));
        const compFlag = chunk[nul1 + 1];
        const compMethod = chunk[nul1 + 2];
        const nul2 = findZero(chunk, nul1 + 3);
        const nul3 = nul2 >= 0 ? findZero(chunk, nul2 + 1) : -1;
        if (nul3 >= 0) {
          const payload = chunk.subarray(nul3 + 1);
          try {
            const decoded =
              compFlag === 1 && compMethod === 0
                ? utf8Decoder.decode(decompressZlib(payload))
                : utf8Decoder.decode(payload);
            fields[key] = decoded;
          } catch {
            /* ignore malformed iTXt payload */
          }
        }
      }
    }
  }
  return fields;
}

/**
 * Decode NovelAI stealth alpha-channel metadata (`stealth_pnginfo` / `stealth_pngcomp`)
 * from RGBA pixel bytes. Bit order follows the standard column-major (x outer, y inner) LSB protocol.
 */
export function extractStealthAlphaJson(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
): Record<string, string> | null {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) return null;
  const totalPixels = width * height;
  if (totalPixels < 160) return null;

  // NovelAI stealth writes bits in column-major order (x from 0..w-1, y from 0..h-1), MSB first per byte.
  let pixelIdx = 0;
  const readBits = (bitCount: number): Uint8Array | null => {
    if (pixelIdx + bitCount > totalPixels) return null;
    const byteLen = Math.ceil(bitCount / 8);
    const out = new Uint8Array(byteLen);
    for (let i = 0; i < bitCount; i++) {
      const x = Math.floor(pixelIdx / height);
      const y = pixelIdx % height;
      pixelIdx++;
      const alpha = rgba[(y * width + x) * 4 + 3];
      const bit = alpha & 1;
      out[i >> 3] = (out[i >> 3] << 1) | bit;
    }
    return out;
  };

  const sigBytes = readBits(15 * 8);
  if (!sigBytes) return null;
  const sig = latin1Decoder.decode(sigBytes);
  if (sig !== "stealth_pnginfo" && sig !== "stealth_pngcomp") return null;

  const lenBytes = readBits(32);
  if (!lenBytes) return null;
  const payloadBits = readUint32BE(lenBytes, 0);
  if (payloadBits <= 0 || payloadBits % 8 !== 0 || payloadBits > (totalPixels - pixelIdx)) return null;

  const payload = readBits(payloadBits);
  if (!payload) return null;
  try {
    const text =
      sig === "stealth_pngcomp"
        ? utf8Decoder.decode(gunzipSync(payload))
        : utf8Decoder.decode(payload);
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const fields: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === "string") fields[k] = v;
        else if (v !== null && v !== undefined) fields[k] = JSON.stringify(v);
      }
      return fields;
    }
    return { Comment: text };
  } catch {
    return null;
  }
}

function extractAsciiOrUtf16UserComment(bytes: Uint8Array): string | null {
  // Look for EXIF UserComment markers "UNICODE\0" or "ASCII\0\0\0"
  const asciiMarker = [0x41, 0x53, 0x43, 0x49, 0x49, 0x00, 0x00, 0x00];
  const unicodeMarker = [0x55, 0x4e, 0x49, 0x43, 0x4f, 0x44, 0x45, 0x00];
  const findSeq = (seq: number[]) => {
    outer: for (let i = 0; i <= bytes.length - seq.length; i++) {
      for (let j = 0; j < seq.length; j++) if (bytes[i + j] !== seq[j]) continue outer;
      return i + seq.length;
    }
    return -1;
  };
  const uPos = findSeq(unicodeMarker);
  if (uPos >= 0) {
    const tail = bytes.subarray(uPos);
    // Detect UTF-16BE vs UTF-16LE by checking null byte parity
    let evenZeros = 0, oddZeros = 0;
    const sampleLen = Math.min(tail.length, 64);
    for (let i = 0; i < sampleLen; i++) {
      if (tail[i] === 0) {
        if (i % 2 === 0) evenZeros++;
        else oddZeros++;
      }
    }
    const encoding = evenZeros > oddZeros ? "utf-16be" : "utf-16le";
    const text = new TextDecoder(encoding).decode(tail).replace(/\u0000+$/g, "").trim();
    if (text) return text;
  }
  const aPos = findSeq(asciiMarker);
  if (aPos >= 0) {
    const text = utf8Decoder.decode(bytes.subarray(aPos)).replace(/\u0000+$/g, "").trim();
    if (text) return text;
  }
  return null;
}

/** Extract text metadata from WebP RIFF EXIF/XMP chunks or JPEG APP1/COM segments. */
export function extractNonPngTextFields(bytes: Uint8Array): Record<string, string> {
  const fields: Record<string, string> = {};
  // WebP: "RIFF" .... "WEBP"
  if (
    bytes.length >= 16 &&
    latin1Decoder.decode(bytes.subarray(0, 4)) === "RIFF" &&
    latin1Decoder.decode(bytes.subarray(8, 12)) === "WEBP"
  ) {
    let pos = 12;
    while (pos + 8 <= bytes.length) {
      const tag = latin1Decoder.decode(bytes.subarray(pos, pos + 4));
      const size = readUint32LE(bytes, pos + 4);
      const start = pos + 8;
      const end = Math.min(bytes.length, start + size);
      pos = start + size + (size % 2);
      if (tag === "EXIF") {
        const comment = extractAsciiOrUtf16UserComment(bytes.subarray(start, end));
        if (comment) fields.parameters = comment;
      } else if (tag === "XMP ") {
        const xmp = utf8Decoder.decode(bytes.subarray(start, end)).trim();
        if (xmp) fields.XMP = xmp;
      }
    }
    return fields;
  }
  // JPEG: 0xFF 0xD8
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let pos = 2;
    while (pos + 4 <= bytes.length) {
      if (bytes[pos] !== 0xff) break;
      const marker = bytes[pos + 1];
      if (marker === 0xda || marker === 0xd9) break;
      const segLen = (bytes[pos + 2] << 8) | bytes[pos + 3];
      if (segLen < 2 || pos + 2 + segLen > bytes.length) break;
      const payload = bytes.subarray(pos + 4, pos + 2 + segLen);
      pos += 2 + segLen;
      if (marker === 0xe1) {
        const comment = extractAsciiOrUtf16UserComment(payload);
        if (comment) fields.parameters = comment;
      } else if (marker === 0xfe) {
        const com = utf8Decoder.decode(payload).trim();
        if (com) fields.Comment = com;
      }
    }
  }
  return fields;
}

function parseSdWebUiParameters(raw: string): Omit<ImageTagMetadata, "rawFields"> | null {
  const text = raw.trim();
  if (!text) return null;
  // If it's actually NovelAI JSON placed inside EXIF UserComment
  if (text.startsWith("{")) {
    try {
      const obj = JSON.parse(text);
      if (obj && typeof obj === "object" && ("prompt" in obj || "v4_prompt" in obj)) {
        return parseNovelAiFields({ Comment: text });
      }
    } catch {
      /* continue as SD WebUI text */
    }
  }
  const lines = text.split(/\r?\n/);
  const stepsIdx = lines.findIndex((l) => /^Steps:\s*\d+/i.test(l.trim()));
  const negIdx = lines.findIndex((l) => /^Negative prompt:/i.test(l.trim()));
  if (stepsIdx < 0 && negIdx < 0) return null;

  const promptEnd = negIdx >= 0 ? negIdx : stepsIdx >= 0 ? stepsIdx : lines.length;
  const prompt = lines.slice(0, promptEnd).join("\n").trim();
  let negative = "";
  if (negIdx >= 0) {
    const negEnd = stepsIdx > negIdx ? stepsIdx : lines.length;
    const negLines = lines.slice(negIdx, negEnd);
    negLines[0] = negLines[0].replace(/^Negative prompt:\s*/i, "");
    negative = negLines.join("\n").trim();
  }
  const params: Record<string, string> = {};
  if (stepsIdx >= 0) {
    const paramStr = lines.slice(stepsIdx).join(", ");
    for (const part of paramStr.split(/,\s*(?=[A-Za-z0-9 _-]+:)/)) {
      const colon = part.indexOf(":");
      if (colon > 0) {
        const k = part.slice(0, colon).trim();
        const v = part.slice(colon + 1).trim();
        if (k && v && Object.keys(params).length < 16) params[k] = v;
      }
    }
  }
  return {
    format: "sd-webui",
    sourceLabel: params.Model ? `SD WebUI · ${params.Model}` : "Stable Diffusion WebUI",
    prompt,
    negative,
    characters: [],
    params,
  };
}

function parseNovelAiFields(fields: Record<string, string>): Omit<ImageTagMetadata, "rawFields"> | null {
  const software = fields.Software || "";
  const source = fields.Source || "";
  const description = (fields.Description || "").trim();
  let commentObj: Record<string, any> | null = null;
  if (fields.Comment) {
    try {
      const parsed = JSON.parse(fields.Comment);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        commentObj = parsed as Record<string, any>;
      }
    } catch {
      commentObj = null;
    }
  }
  const looksNovelAi =
    /novelai/i.test(software) ||
    /novelai/i.test(source) ||
    !!(commentObj && ("v4_prompt" in commentObj || ("prompt" in commentObj && ("uc" in commentObj || "sampler" in commentObj || "scale" in commentObj))));
  if (!looksNovelAi) return null;

  const v4Base =
    typeof commentObj?.v4_prompt?.caption?.base_caption === "string"
      ? commentObj.v4_prompt.caption.base_caption.trim()
      : "";
  const v4NegBase =
    typeof commentObj?.v4_negative_prompt?.caption?.base_caption === "string"
      ? commentObj.v4_negative_prompt.caption.base_caption.trim()
      : "";
  const prompt =
    v4Base ||
    (typeof commentObj?.prompt === "string" ? commentObj.prompt.trim() : "") ||
    description;
  const negative =
    v4NegBase ||
    (typeof commentObj?.uc === "string" ? commentObj.uc.trim() : "");

  const posChars: any[] = Array.isArray(commentObj?.v4_prompt?.caption?.char_captions)
    ? commentObj.v4_prompt.caption.char_captions
    : [];
  const negChars: any[] = Array.isArray(commentObj?.v4_negative_prompt?.caption?.char_captions)
    ? commentObj.v4_negative_prompt.caption.char_captions
    : [];
  const characters: ExtractedCharacterPrompt[] = [];
  for (let i = 0; i < posChars.length; i++) {
    const pText = typeof posChars[i]?.char_caption === "string" ? posChars[i].char_caption.trim() : "";
    const nText = typeof negChars[i]?.char_caption === "string" ? negChars[i].char_caption.trim() : "";
    if (pText || nText) {
      characters.push({ prompt: pText, ...(nText ? { negative: nText } : {}) });
    }
  }

  const params: Record<string, string> = {};
  if (commentObj) {
    if (commentObj.width && commentObj.height) params["尺寸"] = `${commentObj.width}×${commentObj.height}`;
    if (commentObj.steps !== undefined) params["步数"] = String(commentObj.steps);
    if (commentObj.scale !== undefined) params["提示词引导"] = String(commentObj.scale);
    if (commentObj.cfg_rescale !== undefined) params["缩放引导"] = String(commentObj.cfg_rescale);
    if (commentObj.sampler) params["采样器"] = String(commentObj.sampler);
    if (commentObj.noise_schedule) params["噪声计划"] = String(commentObj.noise_schedule);
    if (commentObj.seed !== undefined) params["种子"] = String(commentObj.seed);
  }

  return {
    format: "novelai",
    sourceLabel: source || software || "NovelAI",
    prompt,
    negative,
    characters,
    params,
  };
}

function parseComfyUiFields(fields: Record<string, string>): Omit<ImageTagMetadata, "rawFields"> | null {
  const rawPrompt = fields.prompt;
  if (!rawPrompt || !rawPrompt.trim().startsWith("{")) return null;
  let graph: Record<string, any>;
  try {
    const parsed = JSON.parse(rawPrompt);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    graph = parsed as Record<string, any>;
  } catch {
    return null;
  }
  const nodes = Object.entries(graph).filter(
    ([, v]) => v && typeof v === "object" && typeof (v as any).class_type === "string",
  );
  if (!nodes.length) return null;

  const textOfNode = (id: unknown): string => {
    const nodeId = Array.isArray(id) ? String(id[0]) : typeof id === "string" ? id : "";
    const node = graph[nodeId];
    if (!node || typeof node !== "object") return "";
    const inp = node.inputs;
    if (!inp || typeof inp !== "object") return "";
    for (const key of ["text", "prompt", "positive", "string", "text_g", "text_l"]) {
      if (typeof inp[key] === "string" && inp[key].trim()) return inp[key].trim();
    }
    return "";
  };

  let prompt = "";
  let negative = "";
  const params: Record<string, string> = {};

  for (const [, node] of nodes) {
    const ct = String(node.class_type);
    const inp = node.inputs || {};
    if (/KSampler/i.test(ct)) {
      if (!prompt && inp.positive) prompt = textOfNode(inp.positive);
      if (!negative && inp.negative) negative = textOfNode(inp.negative);
      if (inp.steps !== undefined) params["步数"] = String(inp.steps);
      if (inp.cfg !== undefined) params["CFG"] = String(inp.cfg);
      if (inp.sampler_name) params["采样器"] = String(inp.sampler_name);
      if (inp.scheduler) params["调度器"] = String(inp.scheduler);
      if (inp.seed !== undefined) params["种子"] = String(inp.seed);
    }
  }
  if (!prompt) {
    const textNodes = nodes
      .filter(([, n]) => /CLIPTextEncode|Prompt/i.test(String(n.class_type)))
      .map(([, n]) => (typeof n.inputs?.text === "string" ? n.inputs.text.trim() : ""))
      .filter(Boolean);
    if (textNodes[0]) prompt = textNodes[0];
    if (!negative && textNodes[1]) negative = textNodes[1];
  }
  if (!prompt && !negative) return null;

  return {
    format: "comfyui",
    sourceLabel: "ComfyUI",
    prompt,
    negative,
    characters: [],
    params,
  };
}

/** Parse raw extracted key-value text fields into structured AI image metadata. */
export function parseMetadataFields(
  fields: Record<string, string>,
  fromStealthAlpha = false,
): ImageTagMetadata {
  const keys = Object.keys(fields);
  if (!keys.length) {
    return {
      format: "none",
      sourceLabel: "",
      prompt: "",
      negative: "",
      characters: [],
      params: {},
      rawFields: {},
    };
  }
  const nai = parseNovelAiFields(fields);
  if (nai) return { ...nai, rawFields: fields, ...(fromStealthAlpha ? { fromStealthAlpha: true } : {}) };

  const sdRaw = fields.parameters || fields.Parameters || "";
  if (sdRaw) {
    const sd = parseSdWebUiParameters(sdRaw);
    if (sd) return { ...sd, rawFields: fields, ...(fromStealthAlpha ? { fromStealthAlpha: true } : {}) };
  }

  const comfy = parseComfyUiFields(fields);
  if (comfy) return { ...comfy, rawFields: fields, ...(fromStealthAlpha ? { fromStealthAlpha: true } : {}) };

  const fallbackPrompt = (fields.Description || fields.parameters || fields.Comment || "").trim();
  return {
    format: "raw",
    sourceLabel: fields.Software || fields.Source || "图片文本元数据",
    prompt: fallbackPrompt,
    negative: "",
    characters: [],
    params: {},
    rawFields: fields,
    ...(fromStealthAlpha ? { fromStealthAlpha: true } : {}),
  };
}

/** Parse image metadata purely from file bytes (PNG/WebP/JPEG). */
export function parseImageMetadataBytes(bytes: Uint8Array): ImageTagMetadata {
  const fields = isPng(bytes) ? extractPngTextChunks(bytes) : extractNonPngTextFields(bytes);
  return parseMetadataFields(fields, false);
}

/**
 * Split leading artist-tag prefix (e.g. `0.9::artist:foo ::, 0.5::artist:bar ::, 1girl, ...`)
 * from the remaining subject prompt, without altering the original prompt text.
 */
export function splitLeadingArtists(prompt: string): { artists: string; subject: string } {
  const trimmed = prompt.trim();
  if (!trimmed) return { artists: "", subject: "" };
  // Split by comma outside parentheses/brackets
  const segments: string[] = [];
  let start = 0;
  let depth = 0;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth = Math.max(0, depth - 1);
    else if ((ch === "," || ch === "，") && depth === 0) {
      segments.push(trimmed.slice(start, i).trim());
      start = i + 1;
    }
  }
  segments.push(trimmed.slice(start).trim());

  const isArtistSeg = (seg: string) =>
    /^(?:[-+]?\d+(?:\.\d+)?::)?\s*(?:[\[{(\s]*)artist\s*:/i.test(seg);

  let splitAt = 0;
  while (splitAt < segments.length && (!segments[splitAt] || isArtistSeg(segments[splitAt]))) {
    splitAt++;
  }
  if (splitAt === 0) return { artists: "", subject: trimmed };
  const artists = segments.slice(0, splitAt).filter(Boolean).join(", ");
  const subject = segments.slice(splitAt).filter(Boolean).join(", ");
  return { artists, subject };
}

/**
 * Full browser-side reader: parses PNG/WebP/JPEG metadata bytes first, and falls back
 * to Canvas alpha-channel LSB decoding for NovelAI stealth-encoded PNGs.
 */
export async function inspectImageFile(file: Blob): Promise<ImageTagMetadata> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const direct = parseImageMetadataBytes(bytes);
  if (direct.format !== "none" && direct.prompt) return direct;

  if (isPng(bytes) && typeof document !== "undefined") {
    try {
      const stealth = await decodeStealthAlphaInBrowser(file);
      if (stealth) {
        const parsed = parseMetadataFields(stealth, true);
        if (parsed.format !== "none") return parsed;
      }
    } catch {
      /* ignore canvas decoding failures */
    }
  }
  return direct;
}

async function decodeStealthAlphaInBrowser(blob: Blob): Promise<Record<string, string> | null> {
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("无法解码图片"));
      el.src = url;
    });
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    if (!w || !h || w * h > 25_000_000) return null;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0);
    const data = ctx.getImageData(0, 0, w, h).data;
    return extractStealthAlphaJson(data, w, h);
  } finally {
    URL.revokeObjectURL(url);
  }
}
