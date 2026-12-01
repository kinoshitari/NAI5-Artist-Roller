import { afterEach, expect, it, vi } from "vitest";
import { chatContext } from "../src/chat/chat-context";
import { addModels, configureModel, selectModel } from "../src/chat/model-library";
import { buildChatRequest, generate, newProvider } from "../src/chat/providers";
import { exportChat, importChat, initialChat } from "../src/chat/storage";
import { append, pathTo } from "../src/chat/tree";
import type { Provider } from "../src/chat/types";

afterEach(() => vi.unstubAllGlobals());
const provider = configureModel(newProvider("openai-responses"), {
  requestReasoningSummary: true,
});
const summaryPart = (text: string) => ({ type: "summary_text", text });
const reasoning = {
  type: "reasoning",
  summary: [summaryPart("核对光源"), summaryPart("检查投影")],
  content: [{ type: "text", text: "不可显示的原始内容" }],
  encrypted_content: "opaque",
};
const message = {
  type: "message",
  content: [{ type: "output_text", text: "正文" }],
};
const snapshots = () => ({
  onSummary: vi.fn(), onUsage: vi.fn(), onStream: vi.fn(),
});
function packets(...events: object[]) {
  return new Response(events.map((event) => "data: " + JSON.stringify(event) + "\n\n").join(""), {
    headers: { "Content-Type": "text/event-stream" },
  });
}
function wire(profile: Provider) {
  return JSON.parse(JSON.stringify(buildChatRequest(profile, "", []).body));
}

it("当前模型可独立请求摘要，兼容旧配置、默认思考深度和其他协议", () => {
  expect(wire(newProvider("openai-responses"))).not.toHaveProperty("reasoning");
  expect(wire(provider).reasoning).toEqual({ summary: "auto" });
  const deeper = configureModel(provider, { reasoningEffort: "max" });
  expect(wire(deeper).reasoning).toEqual({ summary: "auto", effort: "max" });
  expect(wire(configureModel(deeper, { requestReasoningSummary: false })).reasoning)
    .toEqual({ effort: "max" });
  const other = selectModel(addModels(deeper, ["other"]), "other");
  expect(wire(other)).not.toHaveProperty("reasoning");
  expect(wire(selectModel(other, deeper.model)).reasoning.summary).toBe("auto");
  expect(wire({ ...deeper, protocol: "openai" })).not.toHaveProperty("reasoning");
});

it("流式摘要独立于正文，按段排序，完成快照不重复追加", async () => {
  const index = { output_index: 0, summary_index: 0, item_id: "r1" };
  const stream = packets(
    { type: "response.reasoning_text.delta", ...index, delta: "隐藏内容" },
    { type: "response.reasoning_summary_part.added", ...index, part: summaryPart("") },
    { type: "response.reasoning_summary_text.delta", ...index, delta: "核对" },
    { type: "response.reasoning_summary_text.delta", ...index, delta: "光源" },
    { type: "response.reasoning_summary_text.done", ...index, text: "核对光源" },
    { type: "response.reasoning_summary_part.done", ...index, summary_index: 1, part: summaryPart("检查投影") },
    { type: "response.output_item.done", output_index: 0, item: reasoning },
    { type: "response.output_text.delta", delta: "正文" },
    { type: "response.completed", response: { output: [reasoning, message] } },
  );
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(stream));
  const observe = snapshots(), body = vi.fn();
  await generate(provider, "", [], body, undefined, observe);
  expect(observe.onSummary.mock.calls.flat()).toEqual(["核对", "核对光源", "核对光源\n\n检查投影"]);
  expect(body).toHaveBeenCalledExactlyOnceWith("正文");
});

it.each([true, false])("只有最终快照时也区分摘要、正文与私有字段，stream=%s", async (stream) => {
  const response = { output: [reasoning, message, { type: "reasoning", summary: [summaryPart("收尾")] }] };
  const result = () => stream ? packets({ type: "response.completed", response }) : Response.json(response);
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => result()));
  for (const enabled of [true, false]) {
    const observe = snapshots(), body = vi.fn();
    await generate(configureModel({ ...provider, stream }, { requestReasoningSummary: enabled }), "", [], body, undefined, observe);
    expect(body).toHaveBeenCalledExactlyOnceWith("正文");
    expect(observe.onSummary.mock.calls.flat()).toEqual(enabled ? ["核对光源\n\n检查投影\n\n收尾"] : []);
  }
});

it("只有摘要时不会报作成功回答，中断时已有摘要可单独保留", async () => {
  const observe = snapshots(), body = vi.fn();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(packets({
    type: "response.incomplete", response: { output: [reasoning] },
  })));
  await expect(generate(provider, "", [], body, undefined, observe)).rejects.toThrow("提前结束");
  expect(observe.onSummary).toHaveBeenCalledExactlyOnceWith("核对光源\n\n检查投影");
  expect(body).not.toHaveBeenCalled();
});

it("摘要与独立时间随备份恢复，只有正文参与后续对话", async () => {
  const state = initialChat();
  state.providers = [provider];
  state.providerId = provider.id;
  let session = append(state.sessions[0], "user", "先看光源");
  session = append(session, "assistant", "", { interrupted: true, reasoningSummary: "先前摘要" });
  session = append(session, "user", "继续");
  session = append(session, "assistant", "正文", {
    reasoningSummary: "新的摘要",
    stats: { provider: "Responses", elapsedMs: 500, firstSummaryMs: 50, firstTextMs: 400 },
  });
  state.sessions = [session];
  const restored = importChat(exportChat(state));
  expect(restored.providers[0].models).toEqual(provider.models);
  expect(restored.sessions[0]).toEqual(session);
  const turns = await chatContext(provider, pathTo(session));
  expect(turns.map((turn) => turn.content)).toEqual(["先看光源", "继续", "正文"]);
  const last = restored.sessions[0].nodes[session.activeLeafId!]!;
  last.stats!.firstSummaryMs = 501;
  expect(() => importChat(JSON.stringify(restored))).toThrow();
});
