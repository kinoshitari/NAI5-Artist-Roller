import { afterEach, describe, expect, it, vi } from "vitest";
import { buildChatRequest, generate, newProvider } from "../src/chat/providers";
import { usageReader, validReplyStats } from "../src/chat/usage";
import type { Protocol } from "../src/chat/types";
import { initialChat, exportChat, readChatBackup } from "../src/chat/storage";
import { append } from "../src/chat/tree";

const detail = {
  total: 35611,
  input: 32010,
  output: 3601,
  cached: 28928,
  reasoning: 104,
};
const openai = {
  prompt_tokens: 32010,
  completion_tokens: 3601,
  total_tokens: 35611,
  prompt_tokens_details: { cached_tokens: 28928 },
  completion_tokens_details: { reasoning_tokens: 104 },
};
const responses = {
  input_tokens: 32010,
  output_tokens: 3601,
  total_tokens: 35611,
  input_tokens_details: { cached_tokens: 28928 },
  output_tokens_details: { reasoning_tokens: 104 },
};
const gemini = {
  promptTokenCount: 32010,
  candidatesTokenCount: 3497,
  thoughtsTokenCount: 104,
  cachedContentTokenCount: 28928,
  totalTokenCount: 35611,
};
const claude = {
  input_tokens: 3000,
  cache_creation_input_tokens: 82,
  cache_read_input_tokens: 28928,
  output_tokens: 3601,
};
const claudeDetail = {
  total: 35611,
  input: 32010,
  output: 3601,
  cached: 28928,
  cacheWrite: 82,
};
afterEach(() => vi.unstubAllGlobals());
describe("单条回复的服务端用量", () => {
  it.each([
    [
      "openai",
      { usage: openai, choices: [{ message: { content: "ok" } }] },
      detail,
    ],
    ["openai-responses", { usage: responses, output_text: "ok" }, detail],
    [
      "anthropic",
      { usage: claude, content: [{ type: "text", text: "ok" }] },
      claudeDetail,
    ],
    [
      "gemini",
      {
        usageMetadata: gemini,
        candidates: [{ content: { parts: [{ text: "ok" }] } }],
      },
      detail,
    ],
  ] as const)("%s 非流式", async (proto, data, counts) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(data)),
    );
    const onUsage = vi.fn();
    await generate(
      { ...newProvider(proto), model: "fixture", stream: false },
      "",
      [],
      vi.fn(),
      undefined,
      { onUsage, onStream: vi.fn() },
    );
    expect(onUsage).toHaveBeenCalledExactlyOnceWith(counts);
  });
  it.each([
    [
      "openai",
      [
        { choices: [{ delta: { content: "ok" } }] },
        { choices: [], usage: openai },
      ],
      detail,
    ],
    [
      "openai-responses",
      [
        { type: "response.output_text.delta", delta: "ok" },
        {
          type: "response.completed",
          response: { output_text: "ok", usage: responses },
        },
      ],
      detail,
    ],
    [
      "anthropic",
      [
        {
          type: "message_start",
          message: { usage: { ...claude, output_tokens: 1 } },
        },
        {
          type: "content_block_delta",
          delta: { type: "text_delta", text: "ok" },
        },
        { type: "message_delta", usage: { output_tokens: 3601 } },
        { type: "message_stop" },
      ],
      claudeDetail,
    ],
    [
      "gemini",
      [
        {
          usageMetadata: { promptTokenCount: 32010 },
          candidates: [{ content: { parts: [{ text: "ok" }] } }],
        },
        { usageMetadata: gemini },
      ],
      detail,
    ],
  ] as const)("%s 流式含独立统计事件", async (proto, data, counts) => {
    const payload =
      data.map((x) => "data: " + JSON.stringify(x) + "\n\n").join("") +
      "data: [DONE]\n\n";
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(payload, {
            headers: { "Content-Type": "text/event-stream" },
          }),
      ),
    );
    const onUsage = vi.fn(),
      onStream = vi.fn(),
      onText = vi.fn();
    await generate(
      { ...newProvider(proto), model: "fixture" },
      "",
      [],
      onText,
      undefined,
      { onUsage, onStream },
    );
    expect(onUsage).toHaveBeenLastCalledWith(counts);
    expect(onText).toHaveBeenCalledExactlyOnceWith("ok");
    expect(onStream).toHaveBeenCalledOnce();
  });
  it("用量缺项与实际的 0 各自保留", () => {
    const read = usageReader("openai");
    expect(read({ usage: null })).toBeUndefined();
    expect(read({ usage: { total_tokens: -1 } })).toBeUndefined();
    expect(read({ usage: { total_tokens: 45 } })).toEqual({ total: 45 });
    expect(
      read({ usage: { prompt_tokens_details: { cached_tokens: 0 } } }),
    ).toEqual({ total: 45, cached: 0 });
  });
  it("仅兼容协议的流式请求附带用量开关，允许中转关闭", () => {
    const wire = (protocol: Protocol, stream: boolean, streamUsage = true) =>
      buildChatRequest(
        { ...newProvider(protocol), model: "test", stream, streamUsage },
        "",
        [],
      ).body;
    expect(wire("openai", true)).toHaveProperty(
      "stream_options.include_usage",
      true,
    );
    expect(wire("openai", false)).not.toHaveProperty("stream_options");
    expect(wire("openai", true, false)).not.toHaveProperty("stream_options");
    expect(wire("openai-responses", true)).not.toHaveProperty("stream_options");
  });
  it("回复统计随历史和备份恢复，并拒绝无效计时或负数", () => {
    const stats = {
      provider: "magpie",
      elapsedMs: 1350,
      firstTextMs: 420,
      usage: detail,
    };
    const s = initialChat();
    const thread = append(s.sessions[0], "assistant", "ok", { stats });
    s.sessions[0] = thread;
    const backup = readChatBackup(exportChat(s));
    expect(backup.state.sessions[0].nodes[thread.activeLeafId!].stats).toEqual(
      stats,
    );
    expect(validReplyStats({ ...stats, firstTextMs: 1351 })).toBe(false);
    expect(validReplyStats({ ...stats, usage: { cached: -2 } })).toBe(false);
  });
});
