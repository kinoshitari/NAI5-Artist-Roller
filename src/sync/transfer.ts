import Peer, { util, type DataConnection } from "peerjs";
import type { AttachmentData, ChatAttachment } from "../chat/types";
import { isAttachmentData } from "../chat/attachments";
import { fileIndex, type Snapshot } from "./merge";
import { inviteLifetime, type Invite } from "./invite";
import { FrameReader, packetLimit, sendFrame } from "./frames";

export interface SyncPort {
  snapshot(): Snapshot;
  validate(snapshot: unknown): Snapshot;
  missing(snapshot: Snapshot): Promise<string[]>;
  read(file: ChatAttachment): Promise<AttachmentData>;
  commit(snapshot: Snapshot, files: AttachmentData[]): Promise<void>;
}
type Packet = { type: string; snapshot?: Snapshot; ids?: string[]; id?: string; data?: string; error?: string };
type Role = "host" | "guest";
const enc = new TextEncoder(), dec = new TextDecoder();

const wire = "nai5-sync-v2";
const signalLost = "配对信令服务已断开。请检查网络并重新生成邀请。";
const signalErrors = new Set(["network","server-error","socket-error","socket-closed","disconnected"]);
const noPath = "已找到另一台设备，但未能建立直连或中继。请让两端连同一 Wi-Fi、保持同步窗口在前台，或改用离线备份。";
const iceConfig: RTCConfiguration = {
  ...util.defaultConfig,
  iceServers: [...(util.defaultConfig.iceServers ?? []), { urls: "stun:stun.cloudflare.com:3478" }],
};
function keyFor(invite: Invite) {
  if (!crypto.subtle) throw new Error("设备同步需要 HTTPS、本机页面或 APK");
  return crypto.subtle.importKey("raw", Uint8Array.from(atob(invite.key.replaceAll("-", "+").replaceAll("_", "/") + "="), c => c.charCodeAt(0)), "AES-GCM", false, ["encrypt", "decrypt"]);
}
function netError(error: unknown, open: boolean, signalingWasOpen = false) {
  const type = (error as { type?: string })?.type;
  return new Error(type === "peer-unavailable" ? "邀请已关闭或过期，请在另一台设备重新生成。" :
    type === "unavailable-id" ? "邀请编号不可用，请重新生成。" :
    type && signalErrors.has(type) ? (signalingWasOpen ? signalLost :
      "配对信令服务连接失败。请检查两端网络后重试，或改用离线备份。") :
    type === "negotiation-failed" && !open ? noPath :
    open ? "WebRTC 传输中断。请在两端保持同步窗口打开后重试。" : noPath);
}
interface Hooks { phase: (text: string) => void; ready: () => void; done: () => void; fail: (text: string) => void }
export function runSync(role: Role, invite: Invite, port: SyncPort, hooks: Hooks) {
  const name = "nai5s-" + invite.id;
  const life = new AbortController();
  let peer: Peer | undefined, conn: DataConnection | undefined, timer: ReturnType<typeof setTimeout>;
  let applied = false, finished = false, opened = false, cancelling = false, signalingWasOpen = false;
  let sendCancel: (() => Promise<void>) | undefined;
  const close = () => {
    clearTimeout(timer);
    if (life.signal.aborted) return;
    life.abort(); conn?.close(); peer?.destroy();
  };
  const fail = (err: unknown) => {
    if (life.signal.aborted || finished || cancelling) return;
    close();
    hooks.fail((applied ? "本机已合并，未确认另一台完成；可再次同步。 " : "") + (err instanceof Error ? err.message : "同步中断"));
  };
  const timeout = (ms: number, message: string) => {
    clearTimeout(timer); timer = setTimeout(() => fail(new Error(message)), ms);
  };
  const done = () => { if (life.signal.aborted) return; finished = true; clearTimeout(timer); hooks.done(); };
  const active = () => { if (life.signal.aborted || cancelling) throw new Error("已结束同步"); };
  function attach(c: DataConnection, key: CryptoKey) {
    if (conn || life.signal.aborted) { c.close(); return; }
    conn=c;
    if (c.label !== wire) { fail(new Error("两端同步协议不同；请在两端更新到同一版本后重试。")); return; }
    hooks.phase("已找到设备，正在建立加密通道…");
    timeout(35_000,noPath);
    const queue: ArrayBuffer[] = [], reader = new FrameReader();
    let wake: (() => void) | undefined, queuedBytes = 0;
    c.on("data", raw => {
      if (life.signal.aborted || finished) return;
      try {
        const frame = reader.accept(raw,queuedBytes);
        if (!frame) return;
        queuedBytes += frame.byteLength; queue.push(frame);
        wake?.(); wake = undefined;
      } catch (e) { fail(e); }
    });
    life.signal.addEventListener("abort", () => { wake?.(); }, {once:true});
    const begin = () => {
      if (opened || life.signal.aborted) return;
      opened = true;
      void exchange(c,key,queue, n=>{queuedBytes-=n;}, resolve => {wake=resolve;}).catch(fail);
    };
    c.on("open", begin);
    c.on("error", e=>fail(netError(e,opened)));
    c.on("close",()=>{
      if (finished) close();
      else fail(new Error(opened ?
        "同步通道意外断开（可能是网络切换或对端退出）。请保持两端在前台后重试。" : noPath));
    });
    c.on("iceStateChanged", state => {
      if (life.signal.aborted || finished || !opened) return;
      if (state === "disconnected") hooks.phase("设备网络暂时中断，正在等待恢复…");
      if (state === "connected" || state === "completed") hooks.phase("设备已连通，正在同步…");
    });
    if (c.open) begin();
  }
  async function exchange(c: DataConnection, key: CryptoKey, queue: ArrayBuffer[],
      consumed: (n:number)=>void, waitForData: (resolve:()=>void)=>void) {
    const incoming = role === "host" ? "guest" : "host";
    const guestId = role === "guest" ? peer!.id : c.peer;
    const aad = (from: Role) => enc.encode(wire + "/" + name + "/" + guestId + "/" + from);
    let pending = Promise.resolve();
    const send = (msg: Packet, sending = true) => {
      const task = pending.then(async () => {
        if (sending) active();
        if (sending) timeout(120_000, "发送同步数据超时，请重试或使用离线备份。");
        const plain = enc.encode(JSON.stringify(msg));
        if (plain.length + 28 > packetLimit) throw new Error("单份同步清单超过 16 MiB，请备份后整理收藏参考图或会话。");
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const bytes = await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:aad(role)},key,plain);
        const frame = new Uint8Array(12 + bytes.byteLength); frame.set(iv); frame.set(new Uint8Array(bytes),12);
        await sendFrame(c.dataChannel,frame.buffer,life.signal);
      });
      pending = task.catch(()=>{});
      return task;
    };
    sendCancel = () => send({type:"cancel"},false);
    const read = async (): Promise<Packet> => {
      active(); timeout(120_000, "另一台设备长时间没有回应，请重新同步。");
      if (!queue.length) await new Promise<void>(waitForData);
      active();
      const frame = queue.shift()!; consumed(frame.byteLength);
      const bytes = await crypto.subtle.decrypt({ name:"AES-GCM", iv:frame.slice(0,12), additionalData:aad(incoming) }, key, frame.slice(12))
        .catch(() => { throw new Error("邀请密钥不匹配，数据未被接受"); });
      const msg = JSON.parse(dec.decode(bytes)) as Packet;
      if (msg?.type === "cancel") throw new Error("对方已取消本次同步。");
      if (msg?.type === "error") throw new Error("对方未完成：" + String(msg.error ?? "同步失败").slice(0,160));
      return msg;
    };
    const expect = async (type: string) => {
      const m = await read(); if (m?.type !== type) throw new Error("同步数据顺序无效，请重新连接"); return m;
    };
    const receiveFiles = async (ids: string[], index: Map<string,ChatAttachment>) => {
      const files: AttachmentData[] = [];
      for (const [i,id] of ids.entries()) {
        const m = await expect("file"), file = index.get(id)!;
        if (m.id !== id || !isAttachmentData(file, m.data)) throw new Error("附件不完整：" + file.name);
        files.push({file,data:m.data});
        hooks.phase("接收附件 " + (i+1) + " / " + ids.length);
        await send({type:"file-ok",id});
      }
      return files;
    };
    const sendFiles = async (ids: unknown, index: Map<string,ChatAttachment>) => {
      if (!Array.isArray(ids) || ids.length > index.size || new Set(ids).size !== ids.length ||
        ids.some(id => typeof id !== "string" || !index.has(id))) throw new Error("对方请求了同步范围外的附件");
      for (const [i,id] of ids.entries()) {
        hooks.phase("发送附件 " + (i+1) + " / " + ids.length);
        const {data}=await port.read(index.get(id)!);
        await send({type:"file",id,data});
        if ((await expect("file-ok")).id !== id) throw new Error("附件未获确认");
      }
    };
    hooks.phase("正在核对两端记录…");
    try {
      if (role === "guest") await send({type:"hello"});
      else await expect("hello"); // Prove possession of the fragment key before disclosing the manifest.
      const local = port.snapshot(), ours = fileIndex(local.sessions);
      if (role === "host") await send({type:"manifest",snapshot:local});
      const received = await expect(role === "host" ? "exchange" : "manifest");
      const remote = port.validate(received.snapshot), theirs = fileIndex(remote.sessions);
      const need = await port.missing(remote);
      let files: AttachmentData[];
      if (role === "guest") {
        await send({type:"exchange",snapshot:local,ids:need});
        files = await receiveFiles(need,theirs);
        await sendFiles((await expect("request")).ids,ours);
        await send({type:"ready"}); await expect("committed");
      } else {
        await sendFiles(received.ids,ours);
        await send({type:"request",ids:need});
        files=await receiveFiles(need,theirs); await expect("ready");
      }
      active(); hooks.phase("正在保存到本机…");
      await port.commit(remote,files); applied=true;
      if (role === "host") {
        await send({type:"committed"}); await expect("saved");
        await send({type:"done"}); done();
        // The guest closes the data channel after observing this final acknowledgement.
        if (!life.signal.aborted) timer=setTimeout(close,5000);
      } else {
        await send({type:"saved"}); await expect("done"); done(); close();
      }
    } catch (e) {
      if (!life.signal.aborted && !cancelling && c.open && !(e instanceof Error && e.message === "对方已取消本次同步。")) {
        await send({type:"error",error:e instanceof Error ? e.message.slice(0,160) : "同步失败"}).catch(()=>{});
      }
      throw e;
    }
  }
  void (async()=>{
    const key=await keyFor(invite); active();
    peer=role==="host"?new Peer(name,{debug:0,config:iceConfig}):new Peer({debug:0,config:iceConfig});
    timeout(25_000,"无法连接设备配对服务。请检查两台设备的网络后重试。");
    peer.on("error",e=>{
      if (!opened || !signalErrors.has(e.type)) fail(netError(e,opened,signalingWasOpen));
    });
    peer.on("disconnected",()=>{
      // Once SCTP is open, data no longer needs the signaling socket.
      if (!opened) fail(new Error(signalLost));
    });
    peer.on("connection",c=>{if(role==="host")attach(c,key);else c.close();});
    peer.on("open",()=>{
      if (life.signal.aborted) return;
      signalingWasOpen = true;
      if(role==="host"){timeout(inviteLifetime,"邀请已过期，请重新生成。");hooks.ready();}
      else attach(peer!.connect(name,{label:wire,serialization:"raw",reliable:true}),key);
    });
  })().catch(fail);
  return () => {
    if (cancelling) return;
    if (finished || !sendCancel || life.signal.aborted) { close(); return; }
    cancelling = true;
    // Give explicit cancellation a chance to arrive; never keep the connection alive indefinitely.
    const cancelTimer = setTimeout(close,800);
    void sendCancel().catch(()=>{ clearTimeout(cancelTimer); close(); });
  };
}
