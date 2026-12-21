import { describe, expect, it } from "vitest";
import { historyReceipt, planContext } from "../src/chat/context-policy";
import { summaryBatches, summarySource } from "../src/chat/compaction";
import { append, newSession } from "../src/chat/tree";
import { configureModel } from "../src/chat/model-library";
import { newProvider } from "../src/chat/providers";

describe("Codex/Pi 风格历史摘要", () => {
  it("保留最近原文，摘要作为受约束的历史背景并显示容量", () => {
    let session = newSession("压缩");
    session = append(session, "user", "目标：青桦09，两个角色，蓝色调");
    session = append(session, "assistant", "已确认角色顺序和构图");
    session = append(session, "user", "只换背景");
    session = append(session, "assistant", "已改成雪山背景");
    const digest = { throughId: Object.values(session.nodes)[1].id, text: "用户约定青桦09，保留双人角色和蓝色调。" };
    const p = configureModel(newProvider("openai-responses"), { contextTokens: 8192 });
    const plan = planContext(p, Object.values(session.nodes).map(n => ({ ...n })), "系统", "standard", digest);
    expect(plan.summarized).toBe(2);
    expect(plan.turns[0].content).toContain("此前对话摘要");
    expect(plan.turns.at(-1)?.content).toContain("雪山");
    expect(historyReceipt(plan, "standard", false)).toContain("摘要覆盖");
  });

  it("分段摘要按 UTF-8 边界切分，不生成空段", () => {
    const p = configureModel(newProvider("openai"), { contextTokens: 4096 });
    const batches = summaryBatches("青桦09🌙\n".repeat(4000), p);
    expect(batches.length).toBeGreaterThan(1);
    expect(batches.every(Boolean)).toBe(true);
    expect(batches.join("")).toBe("青桦09🌙\n".repeat(4000));
  });

  it("摘要源按轮次保留最近回答，附件只保留文件名", () => {
    let session = newSession("压缩");
    session = append(session, "user", "旧约定", { attachments: [{ id:"a",name:"old.png",kind:"image",mime:"image/png",size:3 }] });
    session = append(session, "assistant", "旧答");
    session = append(session, "user", "新问题");
    session = append(session, "assistant", "新答");
    const source = summarySource(Object.values(session.nodes), undefined, 1);
    expect(source.count).toBe(2);
    expect(source.text).toContain("旧约定");
    expect(source.text).not.toContain("新问题");
    expect(source.text).toContain("old.png");
  });
});
