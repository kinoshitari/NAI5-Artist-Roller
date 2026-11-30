import { unzipSync } from "fflate";
import { uid } from "./types";
import type { AttachmentData, ChatAttachment, Session } from "./types";

const MiB = 1024 * 1024;
export const MAX_FILES = 4;
export const MAX_FILE_BYTES = 5 * MiB;
const MAX_TEXT_BYTES = MiB;
const textExtensions =
  "txt md markdown csv tsv json jsonl log yaml yml xml html css js jsx ts tsx py java c cpp h cs go rs sh toml ini sql".split(
    " ",
  );
const imageTypes = ["image/jpeg", "image/png", "image/webp"];
const docxType =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const fileAccept = [
  ...imageTypes,
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
  ".pdf",
  ".docx",
  "text/*",
  ...textExtensions.map((x) => "." + x),
].join(",");
export const visionHint =
  "图片和 PDF 需要视觉模型。请在下方切换模型，或在模型设置里开启「支持视觉」。";
export const needsVision = (files: ChatAttachment[]) =>
  files.some((f) => f.kind !== "text");

export function readableSize(bytes: number) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < MiB) return Math.ceil(bytes / 1024) + " KB";
  return (bytes / MiB).toFixed(1) + " MB";
}

function textFromDocx(bytes: Uint8Array): string {
  const part = "word/document.xml";
  let xml: Uint8Array | undefined;
  try {
    xml = unzipSync(bytes, {
      filter: (entry) => entry.name === part && entry.originalSize <= 8 * MiB,
    })[part];
  } catch {
    /* An unreadable archive cannot supply document text. */
  }
  if (!xml) throw new Error("无法读取 DOCX 正文，请另存为 DOCX 或 TXT 后重试");
  const doc = new DOMParser().parseFromString(
    new TextDecoder().decode(xml),
    "application/xml",
  );
  if (doc.getElementsByTagName("parsererror").length)
    throw new Error("DOCX 正文格式无效");
  const lines = Array.from(doc.getElementsByTagNameNS("*", "p"), (p) =>
    Array.from(p.getElementsByTagNameNS("*", "*"), (el) => {
      if (el.localName === "t") return el.textContent;
      if (el.localName === "tab") return "\t";
      if (el.localName === "br" || el.localName === "cr") return "\n";
      return "";
    }).join(""),
  );
  return lines.join("\n").trim();
}

function decodeText(bytes: Uint8Array): string {
  let encoding = "utf-8";
  if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = "utf-16le";
  if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = "utf-16be";
  try {
    const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
    if (!text.includes("\0")) return text;
  } catch {
    /* Show a format hint for binary or incompatible encodings. */
  }
  throw new Error("无法按文本读取，请将文件另存为 UTF-8");
}

function binaryMime(bytes: Uint8Array): string | undefined {
  const start = String.fromCharCode(...bytes.subarray(0, 12));
  if (start.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (start.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (start.startsWith("RIFF") && start.slice(8) === "WEBP")
    return "image/webp";
  if (start.startsWith("%PDF-")) return "application/pdf";
}

function base64(bytes: Uint8Array) {
  let raw = "";
  for (let i = 0; i < bytes.length; i += 32768)
    raw += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(raw);
}

export async function prepareAttachment(input: File): Promise<AttachmentData> {
  if (!input.size || input.size > MAX_FILE_BYTES)
    throw new Error("请选择 5 MB 以内的非空文件");
  const bytes = new Uint8Array(await input.arrayBuffer());
  const ext = input.name.split(".").pop()?.toLowerCase() ?? "";
  const mime = binaryMime(bytes);
  const name =
    input.name.trim() || (mime?.startsWith("image/") ? "粘贴的图片" : "附件");
  const meta = { id: uid(), name, size: input.size };
  if (mime) {
    const kind = mime === "application/pdf" ? "pdf" : "image";
    return { file: { ...meta, kind, mime }, data: base64(bytes) };
  }
  let text: string;
  if (ext === "docx" || input.type === docxType) text = textFromDocx(bytes);
  else if (input.type.startsWith("text/") || textExtensions.includes(ext)) {
    if (input.size > MAX_TEXT_BYTES)
      throw new Error("文本附件上限为 1 MB，请分段添加");
    text = decodeText(bytes);
  } else throw new Error("请选择 JPG、PNG、WebP、PDF、DOCX 或文本文件");
  if (!text.trim()) throw new Error("文件中没有可读取的正文");
  const size = new TextEncoder().encode(text).length;
  if (size > MAX_TEXT_BYTES) throw new Error("正文超过 1 MB，请分段添加");
  return {
    file: { ...meta, kind: "text", mime: "text/plain", size },
    data: text,
  };
}

export function isAttachment(value: unknown): value is ChatAttachment {
  if (!value || typeof value !== "object") return false;
  const f = value as ChatAttachment;
  return (
    typeof f.id === "string" &&
    !!f.id &&
    !(f.id in Object.prototype) &&
    typeof f.name === "string" &&
    !!f.name.trim() &&
    Number.isSafeInteger(f.size) &&
    f.size > 0 &&
    f.size <= MAX_FILE_BYTES &&
    ((f.kind === "image" && imageTypes.includes(f.mime)) ||
      (f.kind === "pdf" && f.mime === "application/pdf") ||
      (f.kind === "text" &&
        f.mime === "text/plain" &&
        f.size <= MAX_TEXT_BYTES))
  );
}

export function isAttachmentData(
  file: ChatAttachment,
  data: unknown,
): data is string {
  if (typeof data !== "string") return false;
  if (file.kind === "text")
    return (
      data.length <= MAX_TEXT_BYTES &&
      new TextEncoder().encode(data).length === file.size
    );
  if (
    data.length !== 4 * Math.ceil(file.size / 3) ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(data)
  )
    return false;
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  if ((data.length / 4) * 3 - padding !== file.size) return false;
  const head = Uint8Array.from(atob(data.slice(0, 16)), (c) => c.charCodeAt(0));
  return binaryMime(head) === file.mime;
}

export const dataUrl = ({ file, data }: AttachmentData) =>
  "data:" + file.mime + ";base64," + data;

export function sessionFiles(sessions: Session[]): ChatAttachment[] {
  const files = new Map<string, ChatAttachment>();
  for (const session of sessions)
    for (const node of Object.values(session.nodes))
      for (const file of node.attachments ?? []) files.set(file.id, file);
  return [...files.values()];
}
