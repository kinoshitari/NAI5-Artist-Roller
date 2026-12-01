import { useEffect, useRef } from "react";
import { Capacitor } from "@capacitor/core";
import { App } from "@capacitor/app";
import { webHome } from "./invite";
export function useIncomingInvite(open: (url: string)=>void) {
  const read=useRef(open);read.current=open;
  useEffect(()=>{
    let live=true;
    const hash=()=>{
      if(!location.hash.startsWith("#sync="))return;
      read.current(webHome+location.hash);
      history.replaceState(null,"",location.pathname+location.search);
    };
    hash();window.addEventListener("hashchange",hash);
    const deliver=(url?:string)=>{if(live && url?.startsWith("nai5roller://sync#sync="))read.current(url);};
    const native=Capacitor.isNativePlatform();
    const listener=native?App.addListener("appUrlOpen",event=>deliver(event.url)):undefined;
    if(native)void App.getLaunchUrl().then(r=>deliver(r?.url)).catch(()=>{});
    return()=>{live=false;window.removeEventListener("hashchange",hash);void listener?.then(h=>h.remove());};
  },[]);
}
