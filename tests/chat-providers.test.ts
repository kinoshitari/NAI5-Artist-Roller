import { afterEach, describe, it, expect, vi } from "vitest";
import { Capacitor, CapacitorHttp } from "@capacitor/core";
import {
  buildChatRequest,
  generate,
  listModels,
  newProvider,
  readSSE,
  renderSystem,
} from "../src/chat/providers";
import { request, RequestSizeError } from "../src/chat/transport";
import type { Protocol } from "../src/chat/types";
vi.mock("@capacitor/core", () => ({
  registerPlugin: () => ({}),
  Capacitor: { isNativePlatform: vi.fn() },
  CapacitorHttp: { request: vi.fn() },
}));
const turns = [
  { role: "user" as const, content: "旧问题" },
  { role: "assistant" as const, content: "旧答案" },
  { role: "user" as const, content: "新问题" },
];
const testP = (protocol: Protocol) => ({
  ...newProvider(protocol),
  apiKey: "dummy",
  model: "model-one",
  context: 1,
  maxTokens: "64",
  temperature: "0.8",
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});
describe("协议与上下文", () => {
  it("OpenAI 兼容保留中转路径、注入系统提示与采样参数", () => {
    const r = buildChatRequest(
      { ...testP("openai"), baseUrl: "http://127.0.0.1:11434/v1/" },
      "s",
      turns,
    );
    expect(r.url).toBe("http://127.0.0.1:11434/v1/chat/completions");
    expect(r.headers.authorization).toBe("Bearer dummy");
    expect(r.body).toMatchObject({
      messages: [{ role: "system", content: "s" }, turns[2]],
      stream: true,
      temperature: 0.8,
      max_tokens: 64,
    });
    expect(
      renderSystem("{{artists}}｜{{combined}}｜{{preset}}", {
        artists: "A",
        combined: "A B",
        preset: "B",
      }),
    ).toBe("A｜A B｜B");
  });
  it("已由上下文规划器裁剪的历史不会在协议层再次丢消息或摘要前缀", () => {
    const r = buildChatRequest(
      { ...testP("openai-responses"), context: 1 },
      "系统",
      [
        { role: "user", content: "摘要：青桦09", contextPrepared: true },
        { role: "assistant", content: "最近回答", contextPrepared: true },
        { role: "user", content: "新问题", contextPrepared: true },
      ],
    );
    expect((r.body as any).input).toHaveLength(3);
    expect(JSON.stringify(r.body)).toContain("青桦09");
  });
  it("Claude 和 Gemini 使用各自的版本前缀、角色和认证", () => {
    const a = buildChatRequest(
      { ...testP("anthropic"), baseUrl: "https://example.org/v1" },
      "系统",
      turns,
    );
    expect(a.url).toBe("https://example.org/v1/messages");
    expect(a.headers["x-api-key"]).toBe("dummy");
    expect(a.body).toMatchObject({
      system: "系统",
      messages: [turns[2]],
      max_tokens: 64,
    });
    const g = buildChatRequest(
      { ...testP("gemini"), context: 3 },
      "系统",
      turns,
    );
    expect(g.url).toMatch(
      /v1beta\/models\/model-one:streamGenerateContent\?alt=sse$/,
    );
    expect(g.headers["x-goog-api-key"]).toBe("dummy");
    expect(g.body).toMatchObject({
      contents: [{ role: "user" }, { role: "model" }, { role: "user" }],
      systemInstruction: { parts: [{ text: "系统" }] },
    });
  });
  it("跨字节分片、CRLF、注释及多行 SSE", async () => {
    const bytes = new TextEncoder().encode(
      ":keepalive\r\ndata: 中文\r\ndata: next\r\n\r\ndata: [DONE]\n\n",
    );
    const stream = new ReadableStream({
      start(c) {
        for (const n of bytes) c.enqueue(Uint8Array.of(n));
        c.close();
      },
    });
    const events: string[] = [];
    await readSSE(new Response(stream), (x) => {
      events.push(x);
      return x === "[DONE]";
    });
    expect(events).toEqual(["中文\nnext", "[DONE]"]);
  });
  it.each([
    ["openai", { choices: [{ delta: { content: "甲" } }] }],
    [
      "openai-responses",
      { type: "response.output_text.delta", delta: "甲" },
    ],
    [
      "anthropic",
      {
        type: "content_block_delta",
        delta: { type: "text_delta", text: "甲" },
      },
    ],
    [
      "gemini",
      {
        candidates: [
          {
            content: {
              parts: [{ thought: true, text: "hidden" }, { text: "甲" }],
            },
          },
        ],
      },
    ],
  ] as const)("解析 %s 流式响应", async (proto, event) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            "data: " + JSON.stringify(event) + "\n\ndata: [DONE]\n\n",
            { headers: { "Content-Type": "text/event-stream" } },
          ),
      ),
    );
    const add = vi.fn();
    await generate(testP(proto), "", turns, add);
    expect(add).toHaveBeenCalledExactlyOnceWith("甲");
  });
  it("OpenAI Responses 请求构造、非流式/完成兜底解析与思考深度映射（low 到 ultra）", async () => {
    const r = buildChatRequest(
      {
        ...testP("openai-responses"),
        baseUrl: "https://relay.invalid/v1/",
        reasoningEffort: "ultra",
      },
      "系统规则",
      turns,
    );
    expect(r.url).toBe("https://relay.invalid/v1/responses");
    expect(r.headers.authorization).toBe("Bearer dummy");
    expect(r.body).toMatchObject({
      model: "model-one",
      instructions: "系统规则",
      input: [turns[2]],
      max_output_tokens: 64,
      reasoning: { effort: "ultra" },
    });
    expect(
      buildChatRequest(
        { ...testP("openai"), reasoningEffort: "xhigh" },
        "",
        turns,
      ).body,
    ).toMatchObject({ reasoning_effort: "xhigh" });
    expect(
      buildChatRequest(
        { ...testP("anthropic"), maxTokens: "", reasoningEffort: "high" },
        "",
        turns,
      ).body,
    ).toMatchObject({
      thinking: { type: "enabled", budget_tokens: 8192 },
      max_tokens: 10240,
    });
    expect(
      buildChatRequest(
        { ...testP("gemini"), reasoningEffort: "low" },
        "",
        turns,
      ).body,
    ).toMatchObject({
      generationConfig: { thinkingConfig: { thinkingBudget: 1024 } },
    });

    // Non-streaming output_text and nested output array fallback
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(Response.json({ output_text: "直出文本" }))
        .mockResolvedValueOnce(
          Response.json({
            output: [
              {
                type: "message",
                content: [{ type: "output_text", text: "嵌套文本" }],
              },
            ],
          }),
        )
        .mockResolvedValueOnce(
          new Response(
            'data: {"type":"response.output_text.delta","delta":"片段"}\n\n' +
              'data: {"type":"response.completed","response":{"output_text":"片段"}}\n\n',
            { headers: { "Content-Type": "text/event-stream" } },
          ),
        )
        .mockResolvedValueOnce(
          new Response(
            'data: {"type":"response.completed","response":{"output_text":"仅完成事件"}}\n\n',
            { headers: { "Content-Type": "text/event-stream" } },
          ),
        )
        .mockResolvedValueOnce(
          new Response('data: {"type":"response.failed"}\n\n', {
            headers: { "Content-Type": "text/event-stream" },
          }),
        ),
    );
    const p = testP("openai-responses");
    const nonStream1 = vi.fn();
    await generate({ ...p, stream: false }, "", turns, nonStream1);
    expect(nonStream1).toHaveBeenCalledExactlyOnceWith("直出文本");

    const nonStream2 = vi.fn();
    await generate({ ...p, stream: false }, "", turns, nonStream2);
    expect(nonStream2).toHaveBeenCalledExactlyOnceWith("嵌套文本");

    const dedupStream = vi.fn();
    await generate(p, "", turns, dedupStream);
    expect(dedupStream).toHaveBeenCalledExactlyOnceWith("片段");

    const completedFallback = vi.fn();
    await generate(p, "", turns, completedFallback);
    expect(completedFallback).toHaveBeenCalledExactlyOnceWith("仅完成事件");

    await expect(generate(p, "", turns, vi.fn())).rejects.toThrow(
      /模型服务返回错误/,
    );
  });
  it("模型列表按协议解析；失败不暴露响应体和凭据", async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          models: [
            {
              name: "models/gen",
              supportedGenerationMethods: ["generateContent"],
            },
            {
              name: "models/embed",
              supportedGenerationMethods: ["embedContent"],
            },
          ],
        }),
      )
      .mockResolvedValueOnce(new Response("dummy", { status: 401 }));
    vi.stubGlobal("fetch", f);
    expect(await listModels(testP("gemini"))).toEqual(["gen"]);
    expect(f.mock.calls[0][0]).toMatch(/v1beta\/models$/);
    await expect(listModels(testP("openai"))).rejects.toThrow(
      /^HTTP 401 · 检查 API Key 与模型权限$/,
    );
  });
  it("本机用专用代理；单文件直连；Android 非流式使用原生 HTTP，不重复发送 POST", async () => {
    const spec = buildChatRequest(
      { ...testP("openai"), stream: false },
      "",
      turns,
    );
    vi.stubGlobal("location", new URL("http://localhost:4173"));
    const f = vi.fn(async () => Response.json({ ok: true }));
    vi.stubGlobal("fetch", f);
    await request(spec);
    expect(f).toHaveBeenCalledWith(
      "/__nai5_api_proxy",
      expect.objectContaining({ method: "POST" }),
    );
    vi.stubGlobal("__NAI5_BROWSER_ONLY__", true);
    await request(spec);
    expect(f).toHaveBeenLastCalledWith(spec.url, expect.anything());
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(CapacitorHttp.request).mockResolvedValue({
      status: 200,
      data: "{}",
      headers: {},
      url: spec.url,
    });
    await request(spec);
    expect(CapacitorHttp.request).toHaveBeenCalledOnce();
    expect(CapacitorHttp.request).toHaveBeenCalledWith(expect.objectContaining({ readTimeout: 600000 }));
    expect(f).toHaveBeenCalledTimes(2);
  });
  it("区分本机与直连接口的 HTTP 413，只显示大小，不回显上游正文", async () => {
    const spec = buildChatRequest(testP("openai-responses"), "", turns);
    vi.stubGlobal("location", new URL("http://127.0.0.1:4173"));
    const upstreamText = "private diagnostic";
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json(
        { source: "local-proxy", limitBytes: 64 * 2**20, requestBytes: 65 * 2**20 },
        { status: 413 },
      ))
      .mockResolvedValueOnce(new Response(upstreamText, { status: 413 }));
    vi.stubGlobal("fetch", fetcher);
    await expect(request(spec)).rejects.toThrow("本机转发上限 64 MiB（本次 65 MiB）");
    vi.stubGlobal("__NAI5_BROWSER_ONLY__", true);
    const failure = await request(spec).catch((error) => error);
    expect(failure).toBeInstanceOf(RequestSizeError);
    expect(failure.message).toContain("接口服务拒绝了过大的请求");
    expect(failure.message).not.toContain(upstreamText);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
