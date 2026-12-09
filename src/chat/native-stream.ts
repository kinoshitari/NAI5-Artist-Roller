import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import type { WireRequest } from "./transport";
import { uid } from "./types";

interface Events {
  streamOpen: { status: number; headers: Record<string, string> };
  streamChunk: { data: string };
  streamEnd: object;
  streamError: { message: string };
}
type Session = { [K in keyof Events]: (e: Events[K]) => void };
const plugin = registerPlugin<{
  start(options: Omit<WireRequest, "body" | "stream"> & { requestId: string; body?: string }): Promise<void>;
  abort(options: { requestId: string }): Promise<void>;
  addListener<K extends keyof Events>(name: K, fn: (e: Events[K] & { requestId: string }) => void): Promise<PluginListenerHandle>;
}>("NativeStreamHttp");

export function hasNativeStreamHttp() {
  return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable("NativeStreamHttp");
}

const sessions = new Map<string, Session>();
let ready: Promise<void> | undefined;
function listen() {
  return ready ??= (async () => {
    const handles: PluginListenerHandle[] = [];
    const bind = <K extends keyof Events>(name: K) =>
      plugin.addListener(name, e => sessions.get(e.requestId)?.[name](e));
    try {
      for (const name of ["streamOpen", "streamChunk", "streamEnd", "streamError"] as const)
        handles.push(await bind(name));
    } catch (error) {
      await Promise.allSettled(handles.map(h => h.remove()));
      ready = undefined;
      throw error;
    }
  })();
}

export class NativeStreamError extends Error {
  constructor(code?: string) {
    const reason = code === "TIMEOUT" ? "连接超时"
      : code === "TLS" ? "TLS 连接失败，请检查服务证书"
      : code === "DNS" ? "无法解析主机名"
      : code === "CONNECT" ? "无法连接主机，请检查地址和端口"
      : code === "RESPONSE" ? "响应格式无效"
      : code === "NETWORK" ? "网络连接中断"
      : "未能启动原生请求";
    super("原生流式连接失败：" + reason);
  }
}

export function nativeStreamRequest(r: WireRequest, signal?: AbortSignal): Promise<Response> {
  const requestId = uid();
  return new Promise((resolve, reject) => {
    let started = false;
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    const cleanup = () => {
      sessions.delete(requestId);
      signal?.removeEventListener("abort", abort);
    };
    const cancel = () => {
      if (!sessions.has(requestId)) return;
      cleanup();
      if (started) void plugin.abort({ requestId }).catch(() => {});
    };
    const fail = (error: Error, stopNative = false) => {
      if (!sessions.has(requestId)) return;
      cleanup();
      if (started && stopNative) void plugin.abort({ requestId }).catch(() => {});
      controller?.error(error);
      reject(error);
    };
    const abort = () => fail(new DOMException("已停止", "AbortError"), true);
    sessions.set(requestId, {
      streamOpen({ status, headers }) {
        try {
          const safeHeaders = new Headers();
          for (const [k, v] of Object.entries(headers ?? {})) {
            try { safeHeaders.append(k, String(v)); } catch {}
          }
          const body = [204, 205, 304].includes(status) ? null : new ReadableStream<Uint8Array>({
            start(c) { controller = c; },
            cancel,
          });
          resolve(new Response(body, { status, headers: safeHeaders }));
        } catch { fail(new NativeStreamError("RESPONSE"), true); }
      },
      streamChunk({ data }) {
        try { controller?.enqueue(Uint8Array.from(atob(data), c => c.charCodeAt(0))); }
        catch { fail(new NativeStreamError("RESPONSE"), true); }
      },
      streamEnd() {
        controller?.close();
        cleanup();
      },
      streamError({ message }) { fail(new NativeStreamError(message)); },
    });
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) return abort();
    void listen().then(() => {
      if (!sessions.has(requestId)) return;
      started = true;
      return plugin.start({ requestId, url: r.url, method: r.method, headers: r.headers,
        body: r.body === undefined ? undefined : JSON.stringify(r.body) });
    }).catch(() => fail(new NativeStreamError()));
  });
}
