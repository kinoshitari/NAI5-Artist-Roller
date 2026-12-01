import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const hosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
const localIPs = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const requestLimit = 64 * 1024 * 1024;
const fail = (res, status, error, details) => {
  if (res.destroyed) return;
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify({ error, ...details }));
};
export async function handleApiProxy(req, res) {
  // Loopback + exact Origin/Host + JSON: a website may not use this endpoint as a LAN relay.
  let origin;
  try {
    origin = new URL("http://" + req.headers.host);
  } catch {
    fail(res, 403, "仅限本机");
    return;
  }
  if (
    !localIPs.has(req.socket.remoteAddress) ||
    !hosts.has(origin.hostname) ||
    (req.headers.origin !== undefined &&
      req.headers.origin !== origin.origin) ||
    req.headers["sec-fetch-site"] === "cross-site"
  ) {
    fail(res, 403, "仅限本机同源请求");
    return;
  }
  if (req.method !== "POST") {
    fail(res, 405, "仅支持 POST");
    return;
  }
  if (
    !/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? "")
  ) {
    fail(res, 415, "需要 JSON");
    return;
  }
  const declared = Number(req.headers["content-length"]);
  const rejectSize = () => fail(res, 413, "请求过大", {
    source: "local-proxy",
    limitBytes: requestLimit,
    requestBytes: Number.isSafeInteger(declared) ? declared : undefined,
  });
  if (declared > requestLimit) {
    rejectSize();
    return;
  }
  let spec, target, headers;
  try {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of req) {
      bytes += chunk.length;
      if (bytes > requestLimit) {
        rejectSize();
        return;
      }
      chunks.push(chunk);
    }
    spec = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    target = new URL(spec.url);
    if (
      !["http:", "https:"].includes(target.protocol) ||
      !["GET", "POST"].includes(spec.method) ||
      target.username ||
      target.password
    )
      throw Error();
    if (
      !spec.headers ||
      typeof spec.headers !== "object" ||
      Array.isArray(spec.headers) ||
      Object.values(spec.headers).some((v) => typeof v !== "string")
    )
      throw Error();
    headers = new Headers(spec.headers);
    for (const name of [
      "host",
      "connection",
      "content-length",
      "transfer-encoding",
      "upgrade",
      "proxy-authorization",
    ])
      headers.delete(name);
  } catch {
    fail(res, 400, "无效的 API 请求");
    return;
  }
  const controller = new AbortController();
  const disconnect = () => controller.abort();
  res.once("close", disconnect);
  if (res.destroyed) {
    controller.abort();
    return;
  }
  try {
    const body = spec.method === "POST" ? JSON.stringify(spec.body) : undefined;
    const upstream = await fetch(target, {
      method: spec.method,
      headers,
      signal: controller.signal,
      body,
      redirect: "error",
    });
    if (!upstream.ok) {
      if (spec.body?.previous_response_id && [400, 404].includes(upstream.status)) {
        const detail = await upstream.json().catch(() => null);
        if ((detail?.error?.code ?? detail?.code) === "previous_response_not_found") {
          fail(res, upstream.status, "上一轮响应已过期", { code: "previous_response_not_found" });
          return;
        }
      } else await upstream.body?.cancel();
      fail(res, upstream.status, "上游服务拒绝请求",
        upstream.status === 413 ? {
          source: "upstream",
          requestBytes: body === undefined ? undefined : Buffer.byteLength(body),
        } : undefined,
      );
      return;
    }
    // Only serve returned bytes as data, never executable same-origin HTML.
    const type = upstream.headers.get("content-type")?.split(";")[0].trim();
    const mime = [
      "text/event-stream",
      "application/json",
      "text/plain",
    ].includes(type)
      ? type
      : "application/octet-stream";
    res.writeHead(upstream.status, {
      "Content-Type": mime + "; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    res.flushHeaders();
    if (upstream.body) await pipeline(Readable.fromWeb(upstream.body), res);
    else res.end();
  } catch {
    if (!controller.signal.aborted) fail(res, 502, "上游连接失败");
  } finally {
    res.off("close", disconnect);
    controller.abort();
  }
}
