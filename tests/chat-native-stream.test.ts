import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { generate, newProvider } from "../src/chat/providers";
import {
  acquireNativeKeepAlive,
  getNativeKeepAliveStatus,
  NativeStreamError,
  openNativeBatterySettings,
  requestNativeNotifications,
} from "../src/chat/native-stream";
import { PreviousResponseLost, RequestSizeError, request } from "../src/chat/transport";

type Options = { requestId: string; url: string; body?: string };
const bridge = vi.hoisted(() => ({
  listeners: new Map<string, (e: object) => void>(),
  start: vi.fn<(options: Options) => Promise<void>>(),
  abort: vi.fn(async (_: { requestId: string }) => {}),
  setKeepAlive: vi.fn(async (_: { token: string; active: boolean; label?: string }) => {}),
  getKeepAliveStatus: vi.fn(async () => ({
    notificationsGranted: false,
    ignoringBatteryOptimizations: true,
    serviceRunning: true,
    lastServiceError: "",
    androidSdk: 35,
  })),
  requestKeepAlivePermissions: vi.fn(async () => ({
    notificationsGranted: true,
    ignoringBatteryOptimizations: true,
    serviceRunning: true,
    lastServiceError: "",
    androidSdk: 35,
    prompted: true,
  })),
  openBatterySettings: vi.fn(async () => ({ opened: true })),
  available: vi.fn(() => true),
}));
vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => true, isPluginAvailable: bridge.available },
  CapacitorHttp: {},
  registerPlugin: () => ({
    start: bridge.start,
    abort: bridge.abort,
    setKeepAlive: bridge.setKeepAlive,
    getKeepAliveStatus: bridge.getKeepAliveStatus,
    requestKeepAlivePermissions: bridge.requestKeepAlivePermissions,
    openBatterySettings: bridge.openBatterySettings,
    addListener: async (event: string, fn: (e: object) => void) => {
      if (bridge.listeners.has(event)) throw new Error("Duplicate global listener");
      bridge.listeners.set(event, fn);
      return { remove: async () => { bridge.listeners.delete(event); } };
    },
  }),
}));
const spec = { url: "http://studio.test/v1/responses", method: "POST" as const, headers: {}, stream: true };
const fetcher = vi.fn<typeof fetch>();
beforeEach(() => {
  vi.stubGlobal("fetch", fetcher);
  bridge.available.mockReturnValue(true);
  bridge.start.mockResolvedValue(undefined);
});
afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); });
const emit = (name: string, requestId: string, fields: object = {}) =>
  bridge.listeners.get(name)!({ requestId, ...fields });
const open = (id: string, status = 200, type = "text/event-stream") =>
  emit("streamOpen", id, { status, headers: { "content-type": type } });
const chunk = (id: string, bytes: Buffer) => emit("streamChunk", id, { data: bytes.toString("base64") });
function nextStart() {
  return new Promise<Options>(resolve => bridge.start.mockImplementationOnce(async options => resolve(options)));
}
const turns = [{ role: "user" as const, content: "测试" }];
it("generate 按包增量输出跨分片中文，并读取 Responses 用量", async () => {
  const p = { ...newProvider("openai-responses"), baseUrl: "http://studio.test/v1" };
  const started = nextStart();
  const pieces: string[] = [];
  let markFirst!: () => void;
  const first = new Promise<void>(resolve => { markFirst = resolve; });
  const observe = { onStream: vi.fn(), onUsage: vi.fn() };
  const result = generate(p, "", turns, s => { pieces.push(s); markFirst(); }, undefined, observe);
  const { requestId: id, url, body } = await started;
  expect(url).toBe(spec.url);
  expect(JSON.parse(body!)).toMatchObject({ stream: true });
  open(id);
  const packet = Buffer.from('data: {"type":"response.output_text.delta","delta":"中文"}\n\n');
  const boundary = packet.indexOf("中") + 1;
  chunk(id, packet.subarray(0, boundary));
  chunk(id, packet.subarray(boundary));
  await first;
  expect(pieces).toEqual(["中文"]);
  chunk(id, Buffer.from('data: {"type":"response.output_text.delta","delta":"回复"}\n\ndata: {"type":"response.completed","response":{"id":"r1","usage":{"input_tokens":7,"output_tokens":2}}}\n\n'));
  emit("streamEnd", id);
  expect(await result).toMatchObject({ responseId: "r1" });
  expect(pieces.join("")).toBe("中文回复");
  expect(observe.onStream).toHaveBeenCalledOnce();
  expect(observe.onUsage).toHaveBeenCalledWith({ input: 7, output: 2, total: 9 });
  expect(fetcher).not.toHaveBeenCalled();
});
it.each([400, 404, 413, 401])("保留原生 HTTP %i 的错误语义", async status => {
  const started = nextStart();
  const result = request({ ...spec, body: { previous_response_id: "expired" } });
  const { requestId: id } = await started;
  open(id, status, "application/json");
  chunk(id, Buffer.from('{"error":{"code":"previous_response_not_found"}}'));
  emit("streamEnd", id);
  if (status === 413) await expect(result).rejects.toBeInstanceOf(RequestSizeError);
  else if (status === 401) await expect(result).rejects.toThrow("HTTP 401");
  else await expect(result).rejects.toBeInstanceOf(PreviousResponseLost);
});
it.each([false, true])("中止等待中的原生请求（已收到响应头：%s）", async opened => {
  const ac = new AbortController(), started = nextStart();
  const result = request(spec, ac.signal);
  const { requestId: id } = await started;
  if (opened) { open(id); chunk(id, Buffer.from("partial")); }
  const pending = opened ? (await result).text() : result;
  ac.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(bridge.abort).toHaveBeenCalledExactlyOnceWith({ requestId: id });
  emit("streamEnd", id);
});
it.each([false, true])("原生网络失败会脱敏并释放会话（已收到响应头：%s）", async opened => {
  const ac = new AbortController(), started = nextStart();
  const remove = vi.spyOn(ac.signal, "removeEventListener");
  const result = request(spec, ac.signal);
  const { requestId: id } = await started;
  if (opened) open(id);
  const pending = opened ? (await result).text() : result;
  emit("streamError", id, { message: opened ? "NETWORK" : "TLS" });
  await expect(pending).rejects.toThrow(opened ? "网络连接中断" : "TLS 连接失败");
  expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
  // A late native event must not revive an ended request.
  emit("streamChunk", id, { data: "invalid" });
  ac.abort();
  expect(bridge.abort).not.toHaveBeenCalled();
  expect(fetcher).not.toHaveBeenCalled();
});
it("取消响应体只中止对应的并发请求", async () => {
  const a = nextStart(), b = nextStart();
  const ra = request(spec), rb = request(spec);
  const { requestId: x } = await a, { requestId: y } = await b;
  expect(x).not.toBe(y);
  open(y); open(x);
  await (await ra).body!.cancel();
  chunk(y, Buffer.from("继续")); emit("streamEnd", y);
  expect(await (await rb).text()).toBe("继续");
  expect(bridge.abort).toHaveBeenCalledExactlyOnceWith({ requestId: x });
});
it("流式供应商回退 JSON 时，传输中断不会误报为 JSON 格式错误", async () => {
  const started = nextStart();
  const result = generate(newProvider(), "", turns, () => {});
  const { requestId: id } = await started;
  open(id, 200, "application/json");
  chunk(id, Buffer.from('{"choices":'));
  emit("streamError", id, { message: "NETWORK" });
  await expect(result).rejects.toThrow("原生流式连接失败：网络连接中断");
});
it.each([204, 205, 304])("允许没有响应体的 HTTP %i", async status => {
  const started = nextStart(), result = request(spec);
  const { requestId: id } = await started;
  open(id, status);
  emit("streamEnd", id);
  if (status === 304) await expect(result).rejects.toThrow("HTTP 304");
  else expect((await result).body).toBeNull();
});
it("插件不可用才回退 WebView fetch，不重发原生失败请求", async () => {
  bridge.available.mockReturnValue(false);
  fetcher.mockResolvedValueOnce(new Response("fallback"));
  expect(await (await request(spec)).text()).toBe("fallback");
  expect(fetcher).toHaveBeenCalledWith(spec.url, expect.objectContaining({ redirect: "error" }));
  fetcher.mockRejectedValueOnce(new Error("private detail"));
  await expect(request(spec)).rejects.toThrow("WebView 流式连接失败");
  expect(bridge.start).not.toHaveBeenCalled();
});
it("忽略非标准响应头并安全取消未读完的原生流", async () => {
  const started = nextStart(), result = request(spec);
  const { requestId: id } = await started;
  emit("streamOpen", id, {
    status: 200,
    headers: { "content-type": "text/event-stream", "x-proxy-note": "中文头" },
  });
  const res = await result;
  expect(res.headers.get("content-type")).toBe("text/event-stream");
  await res.body?.cancel();
  expect(bridge.abort).toHaveBeenCalledExactlyOnceWith({ requestId: id });
});

it("原生后台保活句柄可成对开启与幂等释放", () => {
  const release = acquireNativeKeepAlive("正在后台接收 AI 回复");
  expect(bridge.setKeepAlive).toHaveBeenCalledTimes(1);
  const call = bridge.setKeepAlive.mock.calls[0][0];
  expect(call).toMatchObject({ active: true, label: "正在后台接收 AI 回复" });
  release();
  release();
  expect(bridge.setKeepAlive).toHaveBeenCalledTimes(2);
  expect(bridge.setKeepAlive.mock.calls[1][0]).toEqual({ token: call.token, active: false });
});

it("原生流式报错附带脱敏诊断详情，并支持查询与请求保活权限", async () => {
  const started = nextStart();
  const result = generate(newProvider(), "", turns, () => {});
  const { requestId: id } = await started;
  open(id, 200, "text/event-stream");
  emit("streamError", id, {
    message: "NETWORK",
    detail: "未授予通知权限，系统可能在切后台后切断网络；ECONNABORTED · bg=1 · fgs=on · notif=off",
  });
  let caught: unknown;
  try {
    await result;
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(NativeStreamError);
  expect((caught as NativeStreamError).code).toBe("NETWORK");
  expect((caught as Error).message).toContain("原生流式连接失败：网络连接中断（未授予通知权限");
  expect(await getNativeKeepAliveStatus()).toMatchObject({ notificationsGranted: false, androidSdk: 35 });
  expect(await requestNativeNotifications()).toMatchObject({ notificationsGranted: true, prompted: true });
  expect(await openNativeBatterySettings()).toBe(true);
});
