import type {
  Provider,
  AttachmentData,
  Protocol,
  ReasoningEffort,
  Role,
  RollerOutput,
  TokenUsage,
} from "./types";
import { uid } from "./types";
import { headerMap, httpUrl, PreviousResponseLost, request } from "./transport";
import { NativeStreamError } from "./native-stream";
import type { WireRequest } from "./transport";
import { activeModel, usesFastTier } from "./model-library";
import { usageReader } from "./usage";
import { responseSummaryReader } from "./response-summary";
import { dataUrl, visionHint } from "./attachments";

export const protocols: Record<Protocol, [string, string, string]> = {
  openai: ["OpenAI 兼容", "https://api.openai.com/v1", "gpt-4o-mini"],
  "openai-responses": [
    "OpenAI Responses",
    "https://api.openai.com/v1",
    "gpt-4.1-mini",
  ],
  anthropic: ["Anthropic Claude", "https://api.anthropic.com", ""],
  gemini: ["Google Gemini", "https://generativelanguage.googleapis.com", ""],
};
export const reasoningEfforts: readonly [ReasoningEffort, string][] = [
  ["", "模型默认"],
  ["low", "Low"],
  ["medium", "Medium"],
  ["high", "High"],
  ["xhigh", "XHigh"],
  ["max", "Max"],
  ["ultra", "Ultra"],
];
const thinkingBudget: Record<Exclude<ReasoningEffort, "">, number> = {
  low: 1024,
  medium: 4096,
  high: 8192,
  xhigh: 16384,
  max: 24576,
  ultra: 32768,
};
export function newProvider(protocol: Protocol = "openai"): Provider {
  const [name, baseUrl, model] = protocols[protocol];
  return {
    id: uid(),
    name,
    baseUrl,
    model,
    protocol,
    apiKey: "",
    headers: "",
    temperature: "",
    topP: "",
    maxTokens: "",
    context: 30,
    stream: true,
    reasoningEffort: "",
  };
}
export function renderSystem(text: string, vars: RollerOutput) {
  return text.replace(
    /\{\{(artists|combined|preset)\}\}/g,
    (_, k: keyof RollerOutput) => vars[k],
  );
}
function root(p: Provider) {
  const u = httpUrl(p.baseUrl.trim());
  if (u.search || u.hash)
    throw new Error("Base URL 仅填写到接口前缀，不含查询参数或锚点");
  let path = u.href.replace(/\/+$/, "");
  const version =
    p.protocol === "anthropic"
      ? "/v1"
      : p.protocol === "gemini"
        ? "/v1beta"
        : "";
  if (!path.endsWith(version)) path += version;
  return path;
}
function headers(p: Provider) {
  const h: Record<string, string> = { "Content-Type": "application/json" };
  if (p.protocol === "anthropic") {
    h["anthropic-version"] = "2023-06-01";
    h["anthropic-dangerous-direct-browser-access"] = "true";
    if (p.apiKey) h["x-api-key"] = p.apiKey;
  } else if (p.protocol === "gemini") {
    if (p.apiKey) h["x-goog-api-key"] = p.apiKey;
  } else if (p.apiKey) h.Authorization = "Bearer " + p.apiKey;
  const custom = headerMap(p.headers, p.apiKey);
  try {
    const result = new Headers(h);
    for (const [name, value] of Object.entries(custom)) result.set(name, value);
    return Object.fromEntries(result);
  } catch {
    throw new Error("请求头含有无效的名称或字符，请检查认证配置");
  }
}
export interface Turn {
  role: Role;
  content: string;
  attachments?: AttachmentData[];
  contextPrepared?: boolean;
}
export interface ResponseLink {
  cacheKey: string;
  previousId?: string;
}
export interface GenerationResult {
  responseId?: string;
  reportedTier?: string;
  incomplete?: boolean;
}

export function contextWindow<T extends { role: Role }>(
  p: Provider,
  history: T[],
): T[] {
  const tail = history.slice(-Math.max(1, p.context));
  if (p.protocol === "anthropic" || p.protocol === "gemini") {
    const first = tail.findIndex((x) => x.role === "user");
    if (first > 0) return tail.slice(first);
  }
  return tail;
}

type Part = string | AttachmentData;
function messageContent(p: Protocol, parts: Part[]) {
  if (p !== "gemini" && parts.every((x) => typeof x === "string"))
    return parts.join("\n\n");
  return parts.map((part) => {
    if (typeof part === "string") {
      if (p === "gemini") return { text: part };
      return {
        type: p === "openai-responses" ? "input_text" : "text",
        text: part,
      };
    }
    const { file, data } = part;
    if (p === "gemini") return { inlineData: { mimeType: file.mime, data } };
    if (p === "anthropic")
      return {
        type: file.kind === "image" ? "image" : "document",
        ...(file.kind === "pdf" ? { title: file.name } : {}),
        source: { type: "base64", media_type: file.mime, data },
      };
    const url = dataUrl(part);
    if (file.kind === "pdf") {
      const doc = { filename: file.name, file_data: url };
      return p === "openai-responses"
        ? { type: "input_file", ...doc }
        : { type: "file", file: doc };
    }
    return p === "openai-responses"
      ? { type: "input_image", image_url: url }
      : { type: "image_url", image_url: { url } };
  });
}
function number(
  raw: string,
  label: string,
  min: number,
  max: number,
  integer = false,
) {
  if (!raw.trim()) return undefined;
  const n = Number(raw);
  if (
    !Number.isFinite(n) ||
    n < min ||
    n > max ||
    (integer && !Number.isInteger(n))
  )
    throw new Error(label + " 超出范围");
  return n;
}
export function buildChatRequest(
  p: Provider,
  system: string,
  history: Turn[],
  link?: ResponseLink,
): WireRequest {
  const base = root(p),
    model = p.model.trim(),
    h = headers(p);
  if (!model) throw new Error("请先在模型设置中填写模型 ID");
  const temperature = number(
    p.temperature,
    "Temperature",
    0,
    p.protocol === "anthropic" ? 1 : 2,
  );
  const topP = number(p.topP, "Top-P", 0, 1);
  const max = number(
    p.maxTokens,
    "Max Tokens",
    1,
    Number.MAX_SAFE_INTEGER,
    true,
  );
  const effort = p.reasoningEffort || "";
  const budget = effort ? thinkingBudget[effort] : undefined;
  const turns: { role: Role; parts: Part[] }[] = [];
  const source = history.some((turn) => turn.contextPrepared)
    ? history
    : contextWindow(p, history);
  for (const turn of source) {
    const parts: Part[] = [];
    for (const a of turn.attachments ?? []) {
      if (a.file.kind === "text")
        parts.push("附件「" + a.file.name + "」\n" + a.data);
      else {
        if (!activeModel(p)?.vision) throw new Error(visionHint);
        parts.push(a);
      }
    }
    if (turn.content || !parts.length) parts.push(turn.content);
    const prev = turns.at(-1);
    if (
      prev?.role === turn.role &&
      (p.protocol === "anthropic" || p.protocol === "gemini")
    )
      prev.parts.push(...parts);
    else turns.push({ role: turn.role, parts });
  }
  const msgs = turns.map(({ role, parts }) => ({
    role,
    content: messageContent(p.protocol, parts),
  }));
  let suffix: string, body: unknown;
  if (p.protocol === "anthropic") {
    suffix = "/messages";
    body = {
      model,
      system: system || undefined,
      messages: msgs,
      stream: p.stream,
      temperature,
      top_p: topP,
      max_tokens: max ?? (budget ? Math.max(4096, budget + 2048) : 4096),
      thinking: budget ? { type: "enabled", budget_tokens: budget } : undefined,
    };
  } else if (p.protocol === "gemini") {
    suffix =
      "/models/" +
      encodeURIComponent(model.replace(/^models\//, "")) +
      (p.stream ? ":streamGenerateContent?alt=sse" : ":generateContent");
    body = {
      systemInstruction: system ? { parts: [{ text: system }] } : undefined,
      contents: msgs.map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: m.content,
      })),
      generationConfig: {
        temperature,
        topP,
        maxOutputTokens: max,
        ...(budget ? { thinkingConfig: { thinkingBudget: budget } } : {}),
      },
    };
  } else if (p.protocol === "openai-responses") {
    suffix = "/responses";
    const summary = activeModel(p)?.requestReasoningSummary ? "auto" : undefined;
    body = {
      model,
      instructions: system || undefined,
      input: msgs.map((m) => ({ role: m.role, content: m.content })),
      ...(usesFastTier(p) ? { service_tier: "priority" } : {}),
      ...(link ? { prompt_cache_key: link.cacheKey } : {}),
      ...(link?.previousId ? { previous_response_id: link.previousId } : {}),
      stream: p.stream,
      temperature,
      top_p: topP,
      max_output_tokens: max,
      reasoning:
        effort || summary ? { effort: effort || undefined, summary } : undefined,
    };
  } else {
    suffix = "/chat/completions";
    body = {
      model,
      messages: [
        ...(system ? [{ role: "system", content: system }] : []),
        ...msgs,
      ],
      stream: p.stream,
      temperature,
      top_p: topP,
      max_tokens: max,
      reasoning_effort: effort || undefined,
      ...(p.stream && p.streamUsage !== false
        ? { stream_options: { include_usage: true } }
        : {}),
    };
  }
  return {
    url: base + suffix,
    method: "POST",
    headers: h,
    body,
    stream: p.stream,
  };
}
export async function listModels(
  p: Provider,
  signal?: AbortSignal,
): Promise<string[]> {
  const base = root(p) + "/models",
    h = headers(p);
  const ids = new Set<string>(),
    pages = new Set<string>();
  let url = base;
  while (!pages.has(url)) {
    pages.add(url);
    const res = await request({ url, method: "GET", headers: h }, signal);
    let data;
    try {
      data = await res.json();
    } catch {
      throw new Error("模型列表不是 JSON；可检查地址或手动填写模型 ID");
    }
    const list = p.protocol === "gemini" ? data?.models : data?.data;
    if (!Array.isArray(list))
      throw new Error("未返回可选模型；可手动填写模型 ID");
    for (const m of list) {
      if (
        p.protocol === "gemini" &&
        Array.isArray(m?.supportedGenerationMethods) &&
        !m.supportedGenerationMethods.includes("generateContent")
      )
        continue;
      const value = p.protocol === "gemini" ? m?.name : m?.id;
      if (typeof value === "string" && value.trim())
        ids.add(
          p.protocol === "gemini" ? value.replace(/^models\//, "") : value,
        );
    }
    if (
      p.protocol === "gemini" &&
      typeof data.nextPageToken === "string" &&
      data.nextPageToken
    )
      url = base + "?pageToken=" + encodeURIComponent(data.nextPageToken);
    else if (
      p.protocol === "anthropic" &&
      data.has_more &&
      typeof data.last_id === "string" &&
      data.last_id
    )
      url = base + "?after_id=" + encodeURIComponent(data.last_id);
    else break;
  }
  if (!ids.size) throw new Error("未返回可选模型；可手动填写模型 ID");
  return [...ids];
}
// Parse complete SSE records, independent of network chunks and UTF-8 character boundaries.
export async function readSSE(
  res: Response,
  consume: (data: string) => boolean | void,
) {
  if (!res.body) throw new Error("流式响应为空");
  const reader = res.body.getReader(),
    decoder = new TextDecoder();
  let buf = "",
    data: string[] = [];
  const line = (s: string) => {
    if (!s) {
      const event = data.join("\n");
      data = [];
      return event ? consume(event) : false;
    }
    if (s.startsWith("data:")) data.push(s.slice(5).replace(/^ /, ""));
    return false;
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buf += decoder.decode(value, { stream: !done });
      let nl: number;
      while ((nl = buf.search(/[\r\n]/)) !== -1) {
        if (!done && nl === buf.length - 1 && buf[nl] === "\r") break;
        const l = buf.slice(0, nl);
        buf = buf.slice(nl + (buf.slice(nl, nl + 2) === "\r\n" ? 2 : 1));
        if (line(l)) return;
      }
      if (done) {
        if (buf) line(buf);
        line("");
        return;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
function extractResponsesText(output: unknown): string {
  if (!Array.isArray(output)) return "";
  const parts: string[] = [];
  for (const item of output) {
    if (!item || typeof item !== "object") continue;
    if ("type" in item && item.type === "reasoning") continue;
    const content = (item as { content?: unknown }).content;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (
        part &&
        typeof part === "object" &&
        ["output_text", "text"].includes(
          String((part as { type?: unknown }).type || ""),
        ) &&
        typeof (part as { text?: unknown }).text === "string"
      )
        parts.push((part as { text: string }).text);
    }
  }
  return parts.join("");
}
function extract(data: any, protocol: Protocol, stream: boolean): string {
  if (data.error || data.type === "error" || data.type === "response.failed")
    throw new Error("模型服务返回错误，请检查模型、参数及额度");
  if (protocol === "openai-responses") {
    if (stream)
      return data.type === "response.output_text.delta" &&
        typeof data.delta === "string"
        ? data.delta
        : "";
    if (typeof data.output_text === "string" && data.output_text)
      return data.output_text;
    return extractResponsesText(data.output);
  }
  if (protocol === "anthropic") {
    if (stream) return data.delta?.type === "text_delta" ? data.delta.text : "";
    return (
      data.content
        ?.filter((c: any) => c.type === "text")
        .map((c: any) => c.text)
        .join("") || ""
    );
  }
  if (protocol === "gemini")
    return (
      data.candidates?.[0]?.content?.parts
        ?.filter((c: any) => !c.thought)
        .map((c: any) => c.text || "")
        .join("") || ""
    );
  const val = (stream ? data.choices?.[0]?.delta : data.choices?.[0]?.message)
    ?.content;
  return typeof val === "string" ? val : "";
}
export async function generate(
  p: Provider,
  system: string,
  msgs: Turn[],
  onText: (part: string) => void,
  signal?: AbortSignal,
  observe?: {
    onUsage: (usage: TokenUsage) => void;
    onStream: () => void;
    onSummary?: (text: string) => void;
  },
  link?: ResponseLink,
): Promise<GenerationResult> {
  const res = await request(buildChatRequest(p, system, msgs, link), signal);
  const result: GenerationResult = {};
  let terminal = false;
  const completed = (value: unknown) => {
    if (!value || typeof value !== "object") return;
    if ("id" in value && typeof value.id === "string" && value.id)
      result.responseId = value.id;
    if ("service_tier" in value && typeof value.service_tier === "string")
      result.reportedTier = value.service_tier;
  };
  const readUsage = usageReader(p.protocol);
  const readSummary =
    p.protocol === "openai-responses" &&
    activeModel(p)?.requestReasoningSummary &&
    observe?.onSummary
      ? responseSummaryReader(observe.onSummary)
      : undefined;
  const report = (packet: unknown) => {
    const usage = readUsage(packet);
    if (usage) observe?.onUsage(usage);
    readSummary?.(packet);
  };
  const checkFinish = (packet: any) => {
    const reason = packet.choices?.[0]?.finish_reason ?? packet.candidates?.[0]?.finishReason
      ?? packet.delta?.stop_reason ?? packet.stop_reason;
    if (reason) {
      terminal = true;
      if (!["stop", "STOP", "end_turn", "stop_sequence"].includes(reason)) result.incomplete = true;
    }
  };
  let got = false;
  const add = (t: string) => {
    if (t) {
      got = true;
      onText(t);
    }
  };
  if (
    p.stream &&
    !res.headers.get("content-type")?.includes("application/json")
  ) {
    observe?.onStream();
    await readSSE(res, (data) => {
      if (data === "[DONE]") { terminal = true; return true; }
      let json;
      try {
        json = JSON.parse(data);
      } catch {
        throw new Error("无效的 SSE 数据，检查供应商的流式格式");
      }
      if (link?.previousId && (json.type === "error" || json.type === "response.failed") &&
          (json.error?.code ?? json.response?.error?.code ?? json.code) === "previous_response_not_found")
        throw new PreviousResponseLost();
      report(json);
      checkFinish(json);
      if (
        p.protocol === "openai-responses" &&
        json.type === "response.incomplete"
      ) {
        if (!got && json.response)
          add(extract(json.response, p.protocol, false));
        throw new Error("模型提前结束了本次回复");
      }
      if (
        p.protocol === "openai-responses" &&
        json.type === "response.completed"
      ) {
        completed(json.response);
        terminal = true;
        if (!got) add(extract(json.response ?? json, p.protocol, false));
        return true;
      }
      add(extract(json, p.protocol, true));
      if (json.type === "message_stop") { terminal = true; return true; }
    });
    if (!terminal) result.incomplete = true;
  } else {
    let json;
    try {
      json = await res.json();
    } catch (error) {
      if (signal?.aborted) throw new DOMException("已停止", "AbortError");
      if (error instanceof NativeStreamError) throw error;
      throw new Error("模型未返回 JSON；请检查协议和接口地址");
    }
    report(json);
    checkFinish(json);
    add(extract(json, p.protocol, false));
    if (p.protocol === "openai-responses" && json.status === "incomplete")
      throw new Error("模型提前结束了本次回复");
    if (p.protocol === "openai-responses" && json.status === "completed") completed(json);
  }
  if (!got) throw new Error("模型未返回文本内容");
  return result;
}
