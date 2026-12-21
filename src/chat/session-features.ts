import type { Session } from "./types";

export const sessionSystem = (session: Session, base: string) => {
  const parts = [base];
  if (session.planMode) parts.push([
    "当前处于 Plan / 讨论模式。先帮助用户澄清目标、约束、取舍和可执行步骤，再给建议或询问关键选择；不要擅自调用生图或执行高成本动作，除非用户明确确认开始执行。",
    "计划内容要简洁分为：目标理解、已知事实、建议方案、待确认项。用户确认后再按确认方案继续。",
  ].join("\n"));
  if (session.promptFormat !== false) parts.push([
    "提示词输出格式已开启。凡是可直接用于生图的英文提示词，必须放在独立、完整闭合的 ~~~prompt 代码块中，代码块内只放可复制的英文提示词。",
    "代码块后必须给出逐词或逐短语中文对照，使用 Markdown 表格「英文片段 | 中文含义」，不要把对照文字混进提示词代码块。普通回答仍可使用正常 Markdown。",
  ].join("\n"));
  return parts.filter(Boolean).join("\n\n");
};
