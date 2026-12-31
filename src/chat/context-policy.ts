import { activeModel } from "./model-library";
import { contextWindow } from "./providers";
import { withSources } from "./search";
import type { ChatAttachment, ChatNode, ContextCompression, ContextDigest, Provider, Role, SendMode } from "./types";

export const defaultCompression: ContextCompression = {
  enabled: false, thresholdTokens: 64_000, thresholdMiB: 16, keepRecent: 12,
};
const MiB = 1024 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
export type ContextMessage = Pick<ChatNode, "role" | "text" | "sources" | "attachments" | "reasoningSummary" | "revisedImage"> & { id?: string };
export const capacity = (p: Provider) => activeModel(p)?.contextTokens ?? 128_000;
export const estimateTokens = (text: string) => Math.ceil(encoder.encode(text).length / 3);
export interface PlannedTurn {
  role: Role;
  content: string;
  files: ChatAttachment[];
}

export function validCompression(value: unknown): value is ContextCompression {
  if (!value || typeof value !== "object") return false;
  const rules = value as ContextCompression;
  return typeof rules.enabled === "boolean" &&
    Number.isSafeInteger(rules.thresholdTokens) && rules.thresholdTokens >= 256 &&
    Number.isFinite(rules.thresholdMiB) && rules.thresholdMiB >= 0.25 &&
    Number.isSafeInteger(rules.keepRecent) && rules.keepRecent >= 1;
}

function estimate(turns: PlannedTurn[], system: string) {
  let textBytes = encoder.encode(system).length, binaryBytes = 0;
  for (const turn of turns) {
    textBytes += encoder.encode(turn.content).length;
    for (const file of turn.files) {
      if (file.kind === "text") textBytes += file.size + encoder.encode(file.name).length;
      else binaryBytes += 4 * Math.ceil(file.size / 3);
    }
  }
  return { tokens: Math.ceil(textBytes / 3), bytes: textBytes + binaryBytes };
}

function excerpt(text: string, budget: number) {
  const data = encoder.encode(text);
  if (data.length <= budget) return text;
  const marker = "\n〔中间略〕\n";
  const room = budget - encoder.encode(marker).length;
  let head = Math.floor(room * 0.6);
  let tail = data.length - (room - head);
  while ((data[head] & 0xc0) === 0x80) head--;
  while ((data[tail] & 0xc0) === 0x80) tail++;
  return decoder.decode(data.subarray(0, head)) + marker + decoder.decode(data.subarray(tail));
}

export function planContext(provider: Provider, history: ContextMessage[], system = "", mode: SendMode = "standard", digest?: ContextDigest) {
  const vision = activeModel(provider)?.vision;
  const anchor = digest && provider.context > 1 ? history.findIndex(n => n.id === digest.throughId) : -1;
  const summarized = anchor >= 0 && anchor < history.length - 1 ? anchor + 1 : 0;
  const eligible = history.slice(summarized).filter(
    (node) => !(node.role === "assistant" && !node.text && node.reasoningSummary),
  );
  const nodes = contextWindow(summarized ? {...provider,context:provider.context-1} : provider, eligible);
  const omitted = eligible.length - nodes.length;
  let nameOnly = 0;
  const texts = nodes.map((node) => {
    let text = withSources(node.text, node.sources);
    if (node.role === "assistant" && node.revisedImage?.prompt) {
      const { prompt, negative, characters, note, round, total } = node.revisedImage;
      const tag = round && total ? `（第 ${round}/${total} 轮）` : "";
      const summary = JSON.stringify({
        prompt,
        ...(negative !== undefined ? { negative } : {}),
        ...(characters?.length ? { characters } : {}),
        ...(note ? { note } : {}),
      });
      text += `\n\n[该消息后续经看图改图更新为最新生图提示词${tag}：${summary}]`;
    }
    return text;
  });
  const turns = nodes.map((node, index): PlannedTurn => {
    const all = node.attachments ?? [];
    const files = !vision && index < nodes.length - 1 ? all.filter((file) => file.kind === "text") : all;
    let content = texts[index];
    if (files.length < all.length) {
      nameOnly += all.length - files.length;
      const names = all.filter((file) => file.kind !== "text").map((file) => file.name);
      content += "\n[此模型仅可见历史附件名称：" + names.join("、") + "]";
    }
    return { role: node.role, content, files };
  });
  // A digest is historical data, never a system instruction. Reserve a slot so
  // the protocol's final contextWindow cannot silently drop it on long chats.
  const prefix: PlannedTurn[] = summarized && digest ? [{role:"user",files:[],
    content:"【此前对话摘要，仅作背景；以之后的用户消息为准】\n" + digest.text}] : [];
  const allTurns = [...prefix,...turns];
  const before = estimate(allTurns, system);
  const full = { turns:allTurns, before, after:before, excerpts:0, filesOmitted:nameOnly, omitted, summarized };
  const rules = provider.contextCompression;
  const compress = rules?.enabled &&
    (before.tokens >= rules.thresholdTokens || before.bytes >= rules.thresholdMiB * MiB);
  const followup = mode === "followup";
  if (turns.length < 2 || (!compress && !followup)) return full;
  const older = compress ? Math.max(0, turns.length - rules.keepRecent) : 0;
  const budget = compress ? Math.min(rules.thresholdTokens * 3, rules.thresholdMiB * MiB) : 0;
  const perExcerpt = Math.max(240, Math.min(3600, Math.floor(budget / (4 * Math.max(1, older)))));
  const lastAssistant = turns.map((turn) => turn.role).lastIndexOf("assistant");
  let excerpts = 0, filesOmitted = nameOnly;
  const compact = turns.map((turn, index) => {
    if (index === turns.length - 1) return turn;
    // Layer the session choice on top of the user's existing context limits.
    const shortAnswer = followup && turn.role === "assistant" && index < lastAssistant;
    const cap = Math.min(index < older ? perExcerpt : Infinity, shortAnswer ? 2400 : Infinity);
    let content = Number.isFinite(cap) ? excerpt(texts[index], cap) : texts[index];
    if (content !== texts[index]) excerpts++;
    const stripFiles = followup || index < older;
    const files = nodes[index].attachments ?? [];
    if (stripFiles && files.length) {
      filesOmitted += turn.files.length;
      content += "\n[历史附件，仅文件名：" + files.map((file) => file.name).join("、") + "]";
      return { role: turn.role, content, files: [] };
    }
    return { role: turn.role, content, files: turn.files };
  });
  if (!excerpts && !filesOmitted) return full;
  const final = [...prefix,...compact];
  return { turns:final, before, after:estimate(final,system), excerpts, filesOmitted, omitted, summarized };
}

export function compressionNote(plan: ReturnType<typeof planContext>): string {
  return [
    plan.summarized ? "摘要覆盖 " + plan.summarized + " 条消息" : "",
    plan.omitted ? plan.omitted + " 条早期消息超出上限" : "",
    plan.excerpts ? plan.excerpts + " 条旧消息用了摘录" : "",
    plan.filesOmitted ? plan.filesOmitted + " 个历史附件仅发文件名" : "",
  ].filter(Boolean).join(" · ");
}

export function historyReceipt(plan: ReturnType<typeof planContext>, mode: SendMode, linked: boolean) {
  if (linked) return "已请求续接上轮，仅传新增消息";
  const count = plan.turns.length - 1 - Number(plan.summarized > 0);
  return [
    count > 0 ? "已发送 " + count + " 条历史" : plan.omitted && !plan.summarized ? "未发送历史" : "",
    mode === "followup" && "轻量追问",
    compressionNote(plan),
  ].filter(Boolean).join(" · ");
}
