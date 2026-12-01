import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { handleApiProxy } from "../scripts/fetch-proxy.mjs";
const proxy = createServer((req, res) => void handleApiProxy(req, res));
let upstreamClosed: () => void,
  finish: () => void,
  receivedBody = "",
  receivedKey = "";
const upstream = createServer(async (req, res) => {
  if (req.url === "/stream") {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write("data: first\n\n");
    res.once("close", () => upstreamClosed?.());
    finish = () => res.end("data: last\n\n");
    return;
  }
  receivedBody = "";
  for await (const part of req) receivedBody += part;
  receivedKey = String(req.headers["x-api-key"] || "");
  if (req.url === "/oversize") {
    res.writeHead(413);
    res.end("private upstream error");
    return;
  }
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end('{"ok":true}');
});
const addr = (s: typeof proxy) =>
  "http://127.0.0.1:" + (s.address() as AddressInfo).port;
beforeAll(async () => {
  await Promise.all(
    [upstream, proxy].map(
      (s) => new Promise<void>((done) => s.listen(0, "127.0.0.1", done)),
    ),
  );
});
afterAll(() => {
  for (const s of [upstream, proxy]) {
    s.closeAllConnections();
    s.close();
  }
});
function post(
  path: string,
  body: Record<string, unknown>,
  options: RequestInit = {},
) {
  return fetch(addr(proxy) + "/__nai5_api_proxy", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      url: addr(upstream) + path,
      headers: {},
      method: "GET",
      ...body,
    }),
    ...options,
  });
}
describe("仅本机同源的 API 透传", () => {
  it("本机 API 收到 JSON 与认证头；跨来源、外部 Host、表单和非 HTTP(S) 被拒绝", async () => {
    expect(
      (
        await post("/json", {
          method: "POST",
          headers: { "x-api-key": "test-value" },
          body: { q: "查询" },
        })
      ).status,
    ).toBe(200);
    expect(JSON.parse(receivedBody)).toEqual({ q: "查询" });
    expect(receivedKey).toBe("test-value");
    expect(
      (
        await post(
          "/",
          {},
          {
            headers: {
              "content-type": "application/json",
              origin: "https://example.org",
            },
          },
        )
      ).status,
    ).toBe(403);
    const status = await new Promise<number | undefined>((ok, bad) => {
      const req = httpRequest(
        addr(proxy) + "/__nai5_api_proxy",
        {
          method: "POST",
          headers: {
            host: "outside.invalid",
            "content-type": "application/json",
          },
        },
        (r) => {
          r.resume();
          ok(r.statusCode);
        },
      );
      req.on("error", bad);
      req.end("{}");
    });
    expect(status).toBe(403);
    expect(
      (await post("/", {}, { headers: { "content-type": "text/plain" } }))
        .status,
    ).toBe(415);
    expect((await post("/", { url: "file:///tmp/test" })).status).toBe(400);
  });
  it("SSE 第一帧在上游结束前到达", async () => {
    const res = await post("/stream", { stream: true });
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const reader = res.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain(
      "first",
    );
    finish();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain(
      "last",
    );
    await reader.cancel();
  });
  it("两轮各带 3 MiB 图片的请求完整转发，超过旧的 8 MiB 仍成功", async () => {
    const encoded = "A".repeat(4 * 1024 * 1024);
    const body = { input: [
      { role: "user", content: [{ type: "input_image", image_url: "data:image/png;base64," + encoded }] },
      { role: "assistant", content: "已收到" },
      { role: "user", content: [{ type: "input_image", image_url: "data:image/png;base64," + encoded }] },
    ] };
    const expected = JSON.stringify(body);
    expect(Buffer.byteLength(expected)).toBeGreaterThan(8 * 1024 * 1024);
    expect((await post("/json", { method: "POST", body })).status).toBe(200);
    expect(receivedBody === expected).toBe(true);
    receivedBody = "";
  });
  it("本机超限可提前拒绝，供应商的 413 单独标记", async () => {
    const limitBytes = 64 * 1024 * 1024;
    const local = await new Promise<{status: number | undefined; body: string}>((resolve, reject) => {
      const req = httpRequest(addr(proxy), {
        method: "POST",
        headers: { "Content-Type": "application/json", "Content-Length": limitBytes + 1 },
      }, async (response) => {
        let body = "";
        for await (const part of response) body += part;
        resolve({ status: response.statusCode, body });
      });
      req.on("error", reject);
      req.end();
    });
    expect(local.status).toBe(413);
    expect(JSON.parse(local.body)).toMatchObject({ source: "local-proxy", limitBytes, requestBytes: limitBytes + 1 });
    const body = { q: "中文" };
    const res = await post("/oversize", { method: "POST", body });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({
      error: "上游服务拒绝请求", source: "upstream", requestBytes: Buffer.byteLength(JSON.stringify(body)),
    });
  });
  it("停止生成会关闭上游连接", async () => {
    const closed = new Promise<void>((resolve) => {
      upstreamClosed = resolve;
    });
    const c = new AbortController();
    const res = await post("/stream", { stream: true }, { signal: c.signal });
    await res.body!.getReader().read();
    c.abort();
    await closed;
  });
});
