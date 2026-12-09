import { describe, expect, it } from "vitest";
import { chunkBytes, frameChunks, FrameReader, packetLimit, sendFrame } from "../src/sync/frames";

describe("设备同步分片", () => {
  it("把近 5 MiB 的密文分为小包并按字节重组，包括 TypedArray 视图", () => {
    const source = new Uint8Array(5 * 1024 * 1024 - 7);
    for (let i = 0; i < source.length; i++) source[i] = i % 251;
    const reader = new FrameReader();
    let output: ArrayBuffer | undefined;
    for (const chunk of frameChunks(source.buffer)) {
      expect(chunk.byteLength).toBeLessThanOrEqual(chunkBytes);
      const wrapped = new Uint8Array(chunk.byteLength + 1);
      wrapped.set(new Uint8Array(chunk), 1);
      output = reader.accept(wrapped.subarray(1), 0);
    }
    expect(Buffer.from(output!).equals(Buffer.from(source))).toBe(true);
  });

  it("拒绝无效长度、总队列超限和不完整分片", () => {
    const header = new ArrayBuffer(4), view = new DataView(header);
    const reader = new FrameReader();
    view.setUint32(0, packetLimit + 1);
    expect(() => reader.accept(header, 0)).toThrow(/分片/);
    view.setUint32(0, packetLimit);
    expect(() => reader.accept(header, packetLimit + 1)).toThrow(/分片/);
    view.setUint32(0, 28);
    expect(reader.accept(header, 0)).toBeUndefined();
    expect(() => reader.accept(new ArrayBuffer(27), 0)).toThrow(/分片/);
  });

  it("等待缓冲回落再继续，取消时停止发送", async () => {
    class Channel extends EventTarget {
      readyState = "open";
      bufferedAmount = 0;
      bufferedAmountLowThreshold = 0;
      sent: number[] = [];
      send(bytes: ArrayBuffer) { this.sent.push(bytes.byteLength); this.bufferedAmount += bytes.byteLength; }
      drain() { this.bufferedAmount = 0; this.dispatchEvent(new Event("bufferedamountlow")); }
    }
    const dc = new Channel(), abort = new AbortController();
    const pending = sendFrame(dc as unknown as RTCDataChannel, new ArrayBuffer(900 * 1024), abort.signal);
    expect(dc.bufferedAmount).toBeGreaterThan(256 * 1024);
    expect(dc.bufferedAmount).toBeLessThan(256 * 1024 + chunkBytes);
    const before = dc.sent.length;
    dc.drain(); await Promise.resolve();
    expect(dc.sent.length).toBeGreaterThan(before);
    const size = dc.sent.length;
    abort.abort();
    await expect(pending).rejects.toThrow(/停止/);
    expect(dc.sent).toHaveLength(size);
  });
});
