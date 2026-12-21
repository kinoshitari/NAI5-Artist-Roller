import { afterEach, expect, it, vi } from "vitest";
import { configureModel, usesResponseCacheKey, usesResponseContinuation } from "../src/chat/model-library";
import { buildChatRequest, generate, newProvider } from "../src/chat/providers";
import { matchingResponse, responseCacheKey } from "../src/chat/response-continuation";
import type { ReplyScope, ResponseCheckpoint } from "../src/chat/response-continuation";
import { PreviousResponseLost } from "../src/chat/transport";
import { exportChat, importChat, initialChat } from "../src/chat/storage";
import type { ChatAttachment } from "../src/chat/types";

const provider = {
  ...newProvider("openai-responses"), model: "codex/gpt-6.2-astra",
  baseUrl: "http://127.0.0.1:3425/v1", reasoningEffort: "max" as const,
};
const image: ChatAttachment = { id: "picture", kind: "image", mime: "image/png", size: 21, name: "参考.png" };
const scope: ReplyScope = {
  provider, sessionId: "session", branchId: "main", system: "绘图",
  turns: [
    { role: "user", content: "原图", files: [image] },
    { role: "assistant", content: "早前回答", files: [] },
    { role: "user", content: "继续", files: [] },
  ],
};
const saved: ResponseCheckpoint = {
  ...scope, turns: scope.turns.slice(0, -1), cacheKey: "opaque", responseId: "resp-a", assistantId: "local-a",
};
afterEach(() => vi.unstubAllGlobals());

it("Magpie 默认保留缓存提示并发送本地历史，只有显式勾选才用续接 ID", () => {
  for (const p of [provider, { ...provider, baseUrl: "http://192.168.5.98:3425/v1/" }]) {
    expect(usesResponseContinuation(p)).toBe(false);
    expect(usesResponseCacheKey(p)).toBe(true);
  }
  expect(usesResponseCacheKey({ ...provider, baseUrl: "https://other.invalid/v1" })).toBe(false);
  expect(usesResponseContinuation({ ...provider, baseUrl: "https://other.invalid/v1" })).toBe(false);
  expect(usesResponseContinuation(configureModel(provider, { continueResponses: false }))).toBe(false);
  expect(buildChatRequest(provider, "", []).body).not.toHaveProperty("service_tier");
  const fast = configureModel(provider, { requestFast: true, continueResponses: true });
  expect(usesResponseContinuation(fast)).toBe(true);
  const link = { previousId: "resp-a", cacheKey: "opaque" };
  expect(buildChatRequest(fast, "绘图", [{ role: "user", content: "继续" }], link).body)
    .toMatchObject({
      service_tier: "priority", reasoning: { effort: "max" }, instructions: "绘图",
      previous_response_id: "resp-a", prompt_cache_key: "opaque", input: [{ role: "user", content: "继续" }],
    });
  const chat = { ...fast, protocol: "openai" as const };
  expect(usesResponseContinuation(chat)).toBe(false);
  const body = buildChatRequest(chat, "", [], link).body;
  for (const key of ["service_tier", "previous_response_id", "prompt_cache_key"])
    expect(body).not.toHaveProperty(key);
  const state = initialChat();
  state.providers = [fast]; state.providerId = fast.id;
  expect(importChat(exportChat(state)).providers[0].models).toEqual(fast.models);
});

it("只有同一分支、同一接入配置、相同有效历史和当前父节点才能沿用上一轮", () => {
  expect(matchingResponse(saved, scope, "local-a")).toBe(saved);
  expect(matchingResponse(saved, scope, "old-a")).toBeUndefined();
  const changes: Partial<ReplyScope>[] = [
    { branchId: "fork" }, { sessionId: "other" }, { system: "更换提示" },
    { provider: { ...provider, baseUrl: "https://other.invalid/v1" } },
    { provider: { ...provider, apiKey: "fixture-key" } },
    { provider: { ...provider, headers: '{"X-Scope":"other"}' } },
    { provider: { ...provider, model: "another-model" } },
    { provider: { ...provider, id: "another-provider" } },
    { sendMode: "scaled" },
    { turns: scope.turns.slice(1) }, { turns: scope.turns.slice(-1) },
    { turns: scope.turns.map((turn, i) => i === 0 ? { ...turn, content: "已摘录" } : turn) },
    { turns: scope.turns.map((turn, i) => i === 0 ? { ...turn, files: [] } : turn) },
    { turns: scope.turns.map((turn, i) => i === 0 ? { ...turn, files: [{ ...image, id: "replacement" }] } : turn) },
  ];
  for (const patch of changes)
    expect(matchingResponse(saved, { ...scope, ...patch }, "local-a")).toBeUndefined();
});

it("调整思考或优先档不重传相同历史；窗口滑动只复用缓存提示，不续接已移出窗口的内容", () => {
  const next = { ...scope, provider: configureModel(provider, { reasoningEffort: "high", requestFast: true }) };
  expect(matchingResponse(saved, next, "local-a")).toBe(saved);
  expect(matchingResponse({ ...saved, responseId: undefined }, next, "local-a")).toBeUndefined();
  const shorter = { ...next, turns: [next.turns.at(-1)!] };
  expect(responseCacheKey(shorter, saved)).toBe(saved.cacheKey);
  expect(matchingResponse(saved, shorter, "local-a")).toBeUndefined();
});

it("本机生成的分支刷新后仍使用同一缓存提示，不把自定义备份 ID 当作请求元数据发送", () => {
  const chat = initialChat();
  const here = { ...scope, provider: chat.providers[0], sessionId: chat.sessions[0].id, branchId: chat.sessions[0].activeBranchId };
  const hint = responseCacheKey(here);
  expect(hint).toMatch(/^[a-f0-9]{64}$/);
  expect(responseCacheKey(structuredClone(here))).toBe(hint);
  expect(responseCacheKey({ ...here, branchId: crypto.randomUUID() })).not.toBe(hint);
  expect(responseCacheKey({ ...here, sessionId: crypto.randomUUID() })).not.toBe(hint);
  expect(responseCacheKey({ ...here, branchId: "自定义名字" })).not.toContain("自定义名字");
});

it.each([true, false])("从已完成的回答读取回复 ID 和服务实际档位，stream=%s", async (stream) => {
  const final = { id: "upstream-response", status: "completed", output_text: "回答", service_tier: "default" };
  const response = stream
    ? new Response("data: " + JSON.stringify({ type: "response.completed", response: final }) + "\n\n", { headers: { "content-type": "text/event-stream" } })
    : Response.json(final);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
  const onText = vi.fn();
  expect(await generate({ ...configureModel(provider, { requestFast: true }), stream }, "", [], onText))
    .toEqual({ responseId: final.id, reportedTier: "default" });
  expect(onText).toHaveBeenCalledExactlyOnceWith("回答");
});

it("区分失效引用与普通错误，识别 HTTP 和流内错误", async () => {
  const error = { code: "previous_response_not_found" };
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce(Response.json({ error }, { status: 400 }))
    .mockResolvedValueOnce(new Response("data: " + JSON.stringify({ type: "response.failed", response: { error } }) + "\n\n"))
    .mockResolvedValueOnce(Response.json({ error: { code: "invalid_value" } }, { status: 400 })));
  const send = () => generate(provider, "", [], vi.fn(), undefined, undefined, { cacheKey: "opaque", previousId: "expired" });
  await expect(send()).rejects.toBeInstanceOf(PreviousResponseLost);
  await expect(send()).rejects.toBeInstanceOf(PreviousResponseLost);
  await expect(send()).rejects.toThrow(/HTTP 400/);
});
