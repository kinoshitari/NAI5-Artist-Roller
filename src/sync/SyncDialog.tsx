import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { ArrowLeftRight, Check, Copy, Link, QrCode, Share2, Smartphone } from "lucide-react";
import { Capacitor } from "@capacitor/core";
import { Share } from "@capacitor/share";
import { ChatDialog } from "../chat/ChatDialog";
import { copyTextToClipboard } from "../browser-io";
import { inviteUrl, newInvite, parseInvite, type Invite } from "./invite";
import { counts } from "./merge";
import { runSync, type SyncPort } from "./transfer";
import { ScanInvite } from "./ScanInvite";
import "./sync.css";

export function SyncDialog({port, initial, close}:{port:SyncPort; initial:string;close:()=>void}) {
  const [mode,setMode]=useState<"send"|"join">(initial?"join":"send");
  const [typed,type]=useState(initial), [link,setLink]=useState<Invite|null>(null),[qr,setQR]=useState("");
  const [phase,setPhase]=useState(""),[err,setError]=useState(""),[done,setDone]=useState(false),[copied,setCopied]=useState(false);
  const stop=useRef<(()=>void)|null>(null),generation=useRef(0);
  const data=useRef(port);data.current=port;
  useEffect(()=>()=>{generation.current++;stop.current?.();},[]);
  const reset=()=>{generation.current++;stop.current?.();stop.current=null;setLink(null);setQR("");setPhase("");setDone(false);setError("");setCopied(false);};
  const start=(side:"host"|"guest")=>{
    reset();const gen=generation.current;
    try{
      const port=data.current;
      port.snapshot(); // Surface a busy chat or corrupt local save before creating an invitation.
      const invite=side==="host"?newInvite():parseInvite(typed);
      setPhase(side==="host"?"正在生成邀请…":"正在连接另一台设备…");
      stop.current=runSync(side,invite,port,{
        ready:()=>{if(gen!==generation.current)return;setLink(invite);setPhase("等待另一台设备");
          void QRCode.toDataURL(inviteUrl(invite),{width:280,margin:4,errorCorrectionLevel:"M"}).then(u=>{if(gen===generation.current)setQR(u);}).catch(()=>{if(gen===generation.current)setError("二维码生成失败，请使用邀请链接。");});},
        phase:s=>{if(gen===generation.current)setPhase(s);},
        done:()=>{if(gen!==generation.current)return;setPhase("");setDone(true);setLink(null);setQR("");},
        fail:s=>{if(gen!==generation.current)return;setError(s);setPhase("");setLink(null);setQR("");},
      });
    }catch(e){setError((e as Error).message);}
  };
  const found=(raw:string)=>{try{parseInvite(raw);type(raw);setError("");}catch{setError("这不是画师串的同步邀请。");}};
  let valid:Invite|undefined;try{if(typed)valid=parseInvite(typed);}catch{/* shown at the input */}
  let stock;try{stock=counts(port.snapshot());}catch{/* action shows the reason */}
  const share=async()=>{
    if(!link)return;
    const url=inviteUrl(link);
    try {
      if(Capacitor.isNativePlatform())await Share.share({title:"画师串 · 设备同步",url});
      else if(navigator.share)await navigator.share({title:"画师串 · 设备同步",url});
      else {const ok=await copyTextToClipboard(url);setCopied(ok);if(!ok)setError("请选中下方链接复制。");}
    }catch(e){if((e as Error).name!=="AbortError"&&!/cancel/i.test((e as Error).message))setError("无法打开分享，请复制链接。");}
  };
  return <ChatDialog title="设备同步" small onClose={close}>
    <div className="sync-panel">
      {done ? <><div className="sync-success"><Check/>两台设备已同步</div>
        {stock && <p>本机现有 {stock.artists} 位收藏画师、{stock.results} 条收藏结果、{stock.sessions} 个会话。</p>}
        <button className="sync-primary" onClick={close}>完成</button></> : <>
        {!phase && <div className="sync-tabs" role="group" aria-label="同步方式">
          <button aria-pressed={mode==="send"} onClick={()=>{reset();setMode("send");}}><QrCode size={16}/>发出邀请</button>
          <button aria-pressed={mode==="join"} onClick={()=>{reset();setMode("join");}}><Link size={16}/>加入同步</button>
        </div>}
        <div className="sync-scope"><ArrowLeftRight size={20}/><div><strong>双向合并收藏与聊天</strong>
          <p>包括收藏备注、参考图、会话分支和附件。API 设置留在本机；删除不会传到对方。</p></div></div>
        {stock && <div className="sync-counts"><span>收藏画师 <b>{stock.artists}</b></span><span>收藏结果 <b>{stock.results}</b></span><span>会话 <b>{stock.sessions}</b></span></div>}
        {phase && <div className="sync-status" role="status"><i/>{phase}</div>}
        {err && <p className="sync-error" role="alert">{err}</p>}
        {!phase && <details className="sync-help" open={err ? true : undefined}>
          <summary>连不上？改用同一 Wi-Fi 或离线备份</summary>
          <p>两端先更新到同一版本，连接同一 Wi-Fi（避免访客网络），保持同步窗口在前台。配对仍需要联网。</p>
          <p>配对不稳定时，可在画师调配台的「备份 / 导入」导出收藏，在「AI 聊天 → 聊天设置 → 备份」导出聊天（含附件，默认去除密钥），再到另一台设备导入。完整备份导入是恢复操作，不等同于双向合并；请先备份目标设备。</p>
        </details>}
        {link && <div className="sync-invitation">
          {qr && <img className="sync-qr" src={qr} alt="设备同步二维码"/>}
          <p>用另一台设备扫码，或发送邀请链接。保留此窗口；邀请 10 分钟内有效，只用一次。</p>
          <div className="sync-actions"><button onClick={async()=>{const ok=await copyTextToClipboard(inviteUrl(link));setCopied(ok);if(!ok)setError("请选中下方链接复制。");}}><Copy size={15}/>{copied?"已复制":"复制邀请链接"}</button>
          <button onClick={share}><Share2 size={15}/>分享链接</button></div>
          <input aria-label="同步邀请链接" readOnly value={inviteUrl(link)} onFocus={e=>e.target.select()}/>
        </div>}
        {!phase && (mode==="send" ? <>
          <p>只把邀请发给自己的设备。两端需联网配对，聊天内容加密传输，不上传到 GitHub。</p>
          <button className="sync-primary" onClick={()=>start("host")}><QrCode size={17}/>生成同步邀请</button>
        </> : <>
          <label className="sync-entry">另一台设备的邀请链接<input value={typed} placeholder="粘贴同步邀请链接" onChange={e=>{type(e.target.value);setError("");}}/></label>
          {typed && !valid && <p className="sync-error">链接不完整，请复制整个邀请链接。</p>}
          {!valid && <ScanInvite found={found}/>}
          {valid && !Capacitor.isNativePlatform() && /Android/i.test(navigator.userAgent) && <a className="sync-applink" href={inviteUrl(valid,true)}><Smartphone size={16}/>在已安装的 APK 中打开</a>}
          <button className="sync-primary" disabled={!valid} onClick={()=>start("guest")}><ArrowLeftRight size={17}/>合并到两台设备</button>
        </>)}
        {phase && <button className="sync-cancel" onClick={reset}>取消本次同步</button>}
      </>}
    </div>
  </ChatDialog>;
}
