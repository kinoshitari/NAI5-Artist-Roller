import { activeModel } from "./model-library";
import { contextWindow } from "./providers";
import { withSources } from "./search";
import type { ChatAttachment, ChatNode, ContextCompression, Provider, Role, SendMode } from "./types";

export const defaultCompression: ContextCompression = {
  enabled: false, thresholdTokens: 16_000, thresholdMiB: 8, keepRecent: 4,
};
const MiB = 1024 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
export type ContextMessage = Pick<ChatNode, "role" | "text" | "sources" | "attachments" | "reasoningSummary">;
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

export function planContext(provider: Provider, history: ContextMessage[], system = "", mode: SendMode = "standard") {
  const vision = activeModel(provider)?.vision;
  const nodes = contextWindow(provider, history.filter(
    (node) => !(node.role === "assistant" && !node.text && node.reasoningSummary),
  ));
  const texts = nodes.map((node) => withSources(node.text, node.sources));
  const turns = nodes.map((node, index): PlannedTurn => {
    const all = node.attachments ?? [];
    const files = !vision && index < nodes.length - 1 ? all.filter((file) => file.kind === "text") : all;
    let content = texts[index];
    if (files.length < all.length) {
      const names = all.filter((file) => file.kind !== "text").map((file) => file.name);
      content += "\n[此模型仅可见历史附件名称：" + names.join("、") + "]";
    }
    return { role: node.role, content, files };
  });
  const before = estimate(turns, system);
  const full = { turns, before, after: before, excerpts: 0, filesOmitted: 0 };
  const rules = provider.contextCompression;
  const compress = rules?.enabled &&
    (before.tokens >= rules.thresholdTokens || before.bytes >= rules.thresholdMiB * MiB);
  const followup = mode === "followup";
  if (turns.length < 2 || (!compress && !followup)) return full;
  const older = compress ? Math.max(0, turns.length - rules.keepRecent) : 0;
  const budget = compress ? Math.min(rules.thresholdTokens * 3, rules.thresholdMiB * MiB) : 0;
  const perExcerpt = Math.max(64, Math.min(1200, Math.floor(budget / (4 * Math.max(1, older)))));
  const lastAssistant = turns.map((turn) => turn.role).lastIndexOf("assistant");
  let excerpts = 0, filesOmitted = 0;
  const compact = turns.map((turn, index) => {
    if (index === turns.length - 1) return turn;
    // Layer the session choice on top of the user's existing context limits.
    const shortAnswer = followup && turn.role === "assistant" && index < lastAssistant;
    const cap = Math.min(index < older ? perExcerpt : Infinity, shortAnswer ? 900 : Infinity);
    let content = Number.isFinite(cap) ? excerpt(texts[index], cap) : texts[index];
    if (content !== texts[index]) excerpts++;
    const files = nodes[index].attachments ?? [];
    if (files.length) {
      filesOmitted += turn.files.length;
      content += "\n[历史附件，仅文件名：" + files.map((file) => file.name).join("、") + "]";
    }
    return { role: turn.role, content, files: [] };
  });
  if (!excerpts && !filesOmitted) return full;
  const after = estimate(compact, system);
  return { turns: compact, before, after, excerpts, filesOmitted };
}

export function compressionNote(plan: ReturnType<typeof planContext>): string {
  return [
    plan.excerpts ? plan.excerpts + " 条旧消息用了摘录" : "",
    plan.filesOmitted ? plan.filesOmitted + " 个历史附件仅发文件名" : "",
  ].filter(Boolean).join(" · ");
}
