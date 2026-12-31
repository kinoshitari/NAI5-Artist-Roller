import { describe, expect, it } from "vitest";
import { defaultCompression, historyReceipt, planContext } from "../src/chat/context-policy";
import type { ContextMessage } from "../src/chat/context-policy";
import { configureModel } from "../src/chat/model-library";
import { newProvider } from "../src/chat/providers";
import { exportChat, importChat, initialChat } from "../src/chat/storage";
import type { ChatAttachment, ContextCompression, Provider } from "../src/chat/types";

const file = (name: string, size: number): ChatAttachment =>
  ({ id: name, name, size, mime: "image/png", kind: "image" });
const photo = file("历史.png", 3 * 1024 * 1024);
const current = file("本轮.png", 3 * 1024 * 1024);
const text = "开头🔆" + "保存原始细节🌳".repeat(800) + "结尾🍃";
const messages: ContextMessage[] = [
  { role: "user", text, attachments: [photo] },
  { role: "assistant", text: "最近的回复" },
  { role: "user", text: "新问题", attachments: [current], sources: [
    { title: "当前来源", snippet: "测试摘录", url: "https://example.org/now" },
  ] },
];
const provider = configureModel(newProvider("openai-responses"), { vision: true });
const policy = (changes: Partial<ContextCompression> = {}): Provider => ({
  ...provider, contextCompression: { ...defaultCompression, enabled: true, keepRecent: 2, ...changes },
});

describe("发送上下文", () => {
  it("区分本地发送、消息上限、服务端续接和历史附件降级", () => {
    const full = planContext(provider, messages);
    expect(historyReceipt(full, "standard", false)).toBe("已发送 2 条历史");
    expect(historyReceipt(full, "standard", true)).toMatch(/仅传新增消息/);
    const short = planContext({ ...provider, context:1 }, messages);
    expect(historyReceipt(short, "standard", false)).toBe("未发送历史 · 2 条早期消息超出上限");
    const textOnly = planContext(configureModel(provider,{vision:false}), messages);
    expect(historyReceipt(textOnly,"standard",false)).toContain("1 个历史附件仅发文件名");
  });
  it("旧设置和未达阈值沿用原文和附件，消息上限仍是硬边界", () => {
    const full = planContext(provider, messages);
    expect(full.turns[0]).toMatchObject({ content: text, files: [photo] });
    expect(planContext(policy({thresholdTokens: 1e6, thresholdMiB: 64}), messages)).toEqual(full);
    const limited = planContext({ ...policy(), context: 1 }, messages);
    expect(limited.turns).toEqual(full.turns.slice(-1));
    expect(limited.filesOmitted).toBe(0);
  });
  it.each([
    { thresholdTokens: 256, thresholdMiB: 64 },
    { thresholdTokens: 1e6, thresholdMiB: 8 },
  ])("文本或 Base64 体积独立触发；最新一条完整，早期文本按 Unicode 边界摘录", (limits) => {
    const original = structuredClone(messages);
    const result = planContext(policy(limits), messages, "系统约束");
    expect(result.filesOmitted).toBe(1);
    expect(result.excerpts).toBe(1);
    expect(result.turns[0].content).toContain("开头🔆");
    expect(result.turns[0].content).toContain("结尾🍃");
    expect(result.turns[0].content).not.toContain("�");
    expect(result.turns[0].content).toContain("历史.png");
    expect(result.turns[0].files).toEqual([]);
    expect(result.turns[1].content).toBe("最近的回复");
    expect(result.turns[2].files).toEqual([current]);
    expect(result.turns[2].content).toContain("https://example.org/now");
    expect(result.before.bytes - result.after.bytes).toBeGreaterThanOrEqual(4 * 1024 * 1024);
    expect(messages).toEqual(original);
  });
  it("保护区可大于触发值；系统和当前文字不被截断，隐藏的推理摘要不参加", () => {
    const history: ContextMessage[] = [
      {role: "assistant", text: "", reasoningSummary: text},
      {role: "user", text, attachments: [current]},
    ];
    const result = planContext(policy({thresholdTokens: 256}), history, text);
    expect(result.turns).toHaveLength(1);
    expect(result.turns[0]).toMatchObject({content: text, files: [current]});
    expect(result.before.tokens).toBe(Math.ceil(new TextEncoder().encode(text).length * 2 / 3));
    expect(result.after).toEqual(result.before);
  });
  it("纯文本模型的历史附件名称完整保留，精简模式不会重新发回旧文件", () => {
    const filenames = ["甲".repeat(60) + ".png", "乙".repeat(60) + ".png"];
    const profile = configureModel(policy({ thresholdTokens: 256, keepRecent: 1 }), { vision: false });
    const result = planContext(profile, [
      { role: "user", text, attachments: filenames.map((name) => file(name, 1000)) },
      { role: "user", text: "继续" },
    ]);
    for (const filename of filenames) expect(result.turns[0].content).toContain(filename);
    expect(result.turns[0].files).toEqual([]);
  });
  it("设置可随备份恢复，拒绝无效数值，旧存档不自动启用", () => {
    const state = initialChat();
    expect(importChat(exportChat(state)).providers[0].contextCompression).toBeUndefined();
    state.providers[0].contextCompression = policy().contextCompression;
    expect(importChat(exportChat(state)).providers[0].contextCompression).toEqual(policy().contextCompression);
    state.providers[0].contextCompression!.thresholdMiB = -1;
    expect(() => importChat(JSON.stringify(state))).toThrow();
  });
  it("轻量追问保留用户约束、最近的助手回答、本轮正文和附件；只精简更早的回复和文件", () => {
    const first = "第一轮的约定是青桦09；" + text;
    const history: ContextMessage[] = [
      { role: "user", text: first, attachments: [photo] },
      { role: "assistant", text },
      { role: "user", text: "保持机位" },
      { role: "assistant", text: "最近的详细方案：" + text },
      messages[2],
    ];
    const regular = planContext(provider, history, "系统", "standard");
    const light = planContext(provider, history, "系统", "followup");
    expect(light.turns[0].content).toContain(first);
    expect(light.turns[0].content).toContain(photo.name);
    expect(light.turns[0].files).toEqual([]);
    expect(light.turns[1].content).toContain("〔中间略〕");
    expect(light.turns[1].content).toContain("结尾🍃");
    expect(light.turns.slice(2)).toEqual(regular.turns.slice(2));
    expect(light.after.bytes).toBeLessThan(regular.after.bytes);
    expect(light.filesOmitted).toBe(1);
    expect(history[0].attachments).toEqual([photo]);
    expect(planContext({ ...provider, context: 1 }, history, "", "followup").turns).toEqual(regular.turns.slice(-1));
  });
  it("旧会话保留标准发送，新会话用适屏看图；会话选择可备份恢复", () => {
    const state = initialChat();
    expect(state.sessions[0].sendMode).toBe("scaled");
    delete state.sessions[0].sendMode;
    expect(importChat(exportChat(state)).sessions[0].sendMode).toBeUndefined();
    state.sessions[0].sendMode = "followup";
    expect(importChat(exportChat(state)).sessions[0].sendMode).toBe("followup");
    expect(() => importChat(exportChat(state).replace('"followup"', '"made-up"'))).toThrow();
  });

  it("默认上下文和保留窗口更充裕，自动压缩保留近期附件并同步最新改图提示词", () => {
    expect(newProvider().context).toBe(80);
    expect(defaultCompression).toMatchObject({ thresholdTokens: 64_000, thresholdMiB: 16, keepRecent: 12 });
    const recentPhoto = file("近期参考.png", 2 * 1024 * 1024);
    const longHistory: ContextMessage[] = [
      { role: "user", text, attachments: [photo] },
      { role: "assistant", text: "第一版", revisedImage: {
        prompt: "watercolor, dramatic moonlit cliff", negative: "blurry", round: 3, total: 3, note: "增强月光对比",
      } },
      { role: "user", text: "参考这张近期图", attachments: [recentPhoto] },
      { role: "user", text: "继续调整" },
    ];
    const res = planContext(policy({ thresholdTokens: 256, keepRecent: 3 }), longHistory, "系统");
    expect(res.turns[0].files).toEqual([]);
    expect(res.turns[1].content).toContain("dramatic moonlit cliff");
    expect(res.turns[1].content).toContain("增强月光对比");
    expect(res.turns[2].files).toEqual([recentPhoto]);
    expect(res.filesOmitted).toBe(1);
  });
});
