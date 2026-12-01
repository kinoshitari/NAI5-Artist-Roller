import { Capacitor, CapacitorHttp } from "@capacitor/core";

export interface WireRequest {
  url: string;
  method: "GET" | "POST";
  headers: Record<string, string>;
  body?: unknown;
  stream?: boolean;
}
export class RequestSizeError extends Error {}
export class PreviousResponseLost extends Error {
  constructor() { super("上一轮响应已过期"); }
}

export function formatBytes(bytes: number) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return Math.ceil(bytes / 1024) + " KiB";
  return +(bytes / (1024 * 1024)).toFixed(2) + " MiB";
}
export function httpUrl(raw: string) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("请输入完整的 HTTP(S) 地址");
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new Error("地址须为 HTTP(S)，请在密钥或请求头中配置认证");
  return url;
}
export function headerMap(raw: string, key: string): Record<string, string> {
  if (!raw.trim()) return {};
  let obj;
  try {
    obj = JSON.parse(raw);
  } catch {
    throw new Error("请求头须为 JSON 对象");
  }
  if (
    !obj ||
    typeof obj !== "object" ||
    Array.isArray(obj) ||
    Object.values(obj).some((v) => typeof v !== "string")
  )
    throw new Error("请求头须为字符串键值对");
  return Object.fromEntries(
    Object.entries(obj as Record<string, string>).map(([k, v]) => [
      k,
      v.replaceAll("{{apiKey}}", () => key),
    ]),
  );
}
function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const stop = () => reject(new DOMException("已停止", "AbortError"));
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", stop));
  });
}
export async function request(
  r: WireRequest,
  signal?: AbortSignal,
): Promise<Response> {
  httpUrl(r.url);
  if (signal?.aborted) throw new DOMException("已停止", "AbortError");
  const native = Capacitor.isNativePlatform();
  const proxy =
    !native &&
    !(typeof __NAI5_BROWSER_ONLY__ !== "undefined" && __NAI5_BROWSER_ONLY__) &&
    typeof location !== "undefined" &&
    location.protocol === "http:" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  let res: Response;
  try {
    if (native && !r.stream) {
      const nativeRes = await abortable(
        CapacitorHttp.request({
          url: r.url,
          method: r.method,
          headers: r.headers,
          data: r.body,
          responseType: "text",
          connectTimeout: 20000,
          readTimeout: 180000,
          disableRedirects: true,
        }),
        signal,
      );
      res = new Response(
        typeof nativeRes.data === "string"
          ? nativeRes.data
          : JSON.stringify(nativeRes.data),
        { status: nativeRes.status, headers: nativeRes.headers },
      );
    } else if (proxy) {
      res = await fetch("/__nai5_api_proxy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(r),
        signal,
        redirect: "error",
      });
    } else {
      res = await fetch(r.url, {
        method: r.method,
        headers: r.headers,
        body: r.body === undefined ? undefined : JSON.stringify(r.body),
        signal,
        credentials: "omit",
        redirect: "error",
        referrerPolicy: "no-referrer",
      });
    }
  } catch {
    if (signal?.aborted) throw new DOMException("已停止", "AbortError");
    throw new Error(
      native && r.stream
        ? "流式连接失败。检查网络及跨域许可，或关闭流式输出后重试（使用 Android 原生 HTTP）。"
        : proxy || native
          ? "无法连接服务，请检查地址、网络与服务状态。"
          : "浏览器无法连接。检查网络、HTTPS 混合内容及供应商的跨域许可（CORS），或使用桌面本地服务。",
    );
  }
  if (!res.ok) {
    if ((res.status === 400 || res.status === 404) &&
        r.body && typeof r.body === "object" && "previous_response_id" in r.body) {
      const detail = await res.json().catch(() => null);
      if ((detail?.error?.code ?? detail?.code) === "previous_response_not_found")
        throw new PreviousResponseLost();
    }
    if (res.status === 413) {
      const detail = proxy ? await res.json().catch(() => null) : null;
      if (!proxy) await res.body?.cancel();
      const local = detail?.source === "local-proxy";
      const upstream = !proxy || detail?.source === "upstream";
      const bytes = proxy ? detail?.requestBytes :
        r.body === undefined ? undefined : new Blob([JSON.stringify(r.body)]).size;
      const origin = local && Number.isSafeInteger(detail.limitBytes)
        ? "本机转发上限 " + formatBytes(detail.limitBytes)
        : upstream ? "接口服务拒绝了过大的请求" : "请求体积超过限制";
      const size = Number.isSafeInteger(bytes) ? "（本次 " + formatBytes(bytes) + "）" : "";
      throw new RequestSizeError("HTTP 413 · " + origin + size);
    }
    if (!res.bodyUsed) await res.body?.cancel();
    const hint =
      res.status === 401 || res.status === 403
        ? "检查 API Key 与模型权限"
        : res.status === 429
          ? "额度或请求频率受限"
          : res.status === 404
              ? "检查服务地址、接口路径与模型 ID"
              : res.status === 400
                ? "检查模型及采样参数"
                : "检查目标服务与网络";
    throw new Error(`HTTP ${res.status} · ${hint}`);
  }
  return res;
}
