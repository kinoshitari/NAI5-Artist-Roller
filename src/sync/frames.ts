export const packetLimit = 16 * 1024 * 1024;
export const chunkBytes = 12 * 1024;
const minPacket = 28; // AES-GCM IV + authentication tag

// Reliable ordered channel: 4-byte length prefix, then payload in bounded chunks.
export function* frameChunks(frame: ArrayBuffer) {
  const header = new ArrayBuffer(4);
  new DataView(header).setUint32(0, frame.byteLength);
  yield header;
  for (let i = 0; i < frame.byteLength; i += chunkBytes) yield frame.slice(i, i + chunkBytes);
}

const badFrame = () => new Error("同步数据分片大小无效");
export class FrameReader {
  private frame?: Uint8Array<ArrayBuffer>;
  private offset = 0;
  accept(raw: unknown, queuedBytes: number): ArrayBuffer | undefined {
    const bytes = raw instanceof ArrayBuffer ? new Uint8Array(raw) : ArrayBuffer.isView(raw)
      ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength) : undefined;
    if (!bytes) throw badFrame();
    if (!this.frame) {
      if (bytes.byteLength !== 4) throw badFrame();
      const size = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0);
      if (size < minPacket || size > packetLimit || size + queuedBytes > 2 * packetLimit) throw badFrame();
      this.frame = new Uint8Array(size);
      return;
    }
    if (bytes.byteLength !== Math.min(chunkBytes, this.frame.length - this.offset)) throw badFrame();
    this.frame.set(bytes, this.offset);
    this.offset += bytes.byteLength;
    if (this.offset !== this.frame.length) return;
    const frame = this.frame.buffer;
    this.frame = undefined;
    this.offset = 0;
    return frame;
  }
}

const waterMark = 256 * 1024;
export async function sendFrame(dc: RTCDataChannel, frame: ArrayBuffer, signal: AbortSignal) {
  dc.bufferedAmountLowThreshold = waterMark / 2;
  for (const chunk of frameChunks(frame)) {
    signal.throwIfAborted();
    if (dc.readyState !== "open") throw new Error("传输已中断，未能送出同步数据。");
    if (dc.bufferedAmount > waterMark) {
      await new Promise<void>((resolve, reject) => {
        const clean = () => {
          dc.removeEventListener("bufferedamountlow", ready);
          dc.removeEventListener("close", stop);
          signal.removeEventListener("abort", stop);
        };
        const ready = () => { clean(); resolve(); };
        const stop = () => { clean(); reject(new Error("同步传输已停止。")); };
        dc.addEventListener("bufferedamountlow", ready, { once: true });
        dc.addEventListener("close", stop, { once: true });
        signal.addEventListener("abort", stop, { once: true });
        if (signal.aborted || dc.readyState !== "open") stop();
        else if (dc.bufferedAmount <= dc.bufferedAmountLowThreshold) ready();
      });
    }
    signal.throwIfAborted();
    dc.send(chunk);
  }
}
