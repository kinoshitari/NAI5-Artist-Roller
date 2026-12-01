import { useEffect, useRef, useState } from "react";
import jsQR from "jsqr";
import { Camera, ImagePlus } from "lucide-react";

function decode(input: CanvasImageSource,w:number,h:number) {
  const c=document.createElement("canvas"), scale=Math.min(1,900/Math.max(w,h));
  c.width=Math.max(1,Math.round(w*scale));c.height=Math.max(1,Math.round(h*scale));
  const ctx=c.getContext("2d",{willReadFrequently:true});if(!ctx)return;
  ctx.drawImage(input,0,0,c.width,c.height);
  return jsQR(ctx.getImageData(0,0,c.width,c.height).data,c.width,c.height,{inversionAttempts:"dontInvert"})?.data;
}
export function ScanInvite({ found }: { found:(url:string)=>void }) {
  const [cam,open]=useState(false),[err,error]=useState("");
  const video=useRef<HTMLVideoElement>(null), file=useRef<HTMLInputElement>(null), read=useRef(found);
  read.current=found;
  useEffect(()=>{
    if(!cam)return;
    let stop=false,stream:MediaStream|undefined,timer:ReturnType<typeof setTimeout>;
    const tick=()=>{
      if(stop)return;
      const el=video.current;
      if(el?.videoWidth) {
        const value=decode(el,el.videoWidth,el.videoHeight);
        if(value){open(false);read.current(value);return;}
      }
      timer=setTimeout(tick,200);
    };
    void(async()=>{
      try{
        if(!navigator.mediaDevices?.getUserMedia)throw new Error();
        stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:"environment"}},audio:false});
        if(stop){stream.getTracks().forEach(t=>t.stop());return;}
        video.current!.srcObject=stream;await video.current!.play();tick();
      }catch{if(!stop){open(false);error("相机不可用。可以识别二维码图片，或粘贴邀请链接。");}}
    })();
    return()=>{stop=true;clearTimeout(timer);stream?.getTracks().forEach(t=>t.stop());};
  },[cam]);
  return <>
    <div className="sync-actions">
      <button type="button" onClick={()=>{error("");open(!cam);}}><Camera size={16}/>{cam?"关闭相机":"扫一扫"}</button>
      <button type="button" onClick={()=>file.current?.click()}><ImagePlus size={16}/>识别二维码图片</button>
    </div>
    {cam && <video className="sync-camera" aria-label="扫码取景" ref={video} muted playsInline/>}
    <input hidden ref={file} type="file" accept="image/*" aria-label="选择同步二维码图片" onChange={async e=>{
      const input=e.target.files?.[0];e.target.value="";if(!input)return;
      const url=URL.createObjectURL(input);
      try{const img=new Image();img.src=url;await img.decode();const v=decode(img,img.naturalWidth,img.naturalHeight);
        if(!v)throw new Error();error("");open(false);read.current(v);
      }catch{error("没有识别到二维码，请使用清晰的完整截图。");}finally{URL.revokeObjectURL(url);}
    }}/>
    {err && <p role="alert">{err}</p>}
  </>;
}
