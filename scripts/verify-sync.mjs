// Two isolated devices; the data channel, encrypted transfer, QR decoder and storage are real.
// CI supplies only peer discovery. --live uses the same public signaling service as the released app.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { preview } from "vite";
import { randomUUID } from "node:crypto";
const live=process.argv.includes("--live");
const out=path.resolve("qa-results/device-sync");
await mkdir(out,{recursive:true});
const web=await preview({preview:{host:"127.0.0.1",port:0}});
const home="http://127.0.0.1:"+web.httpServer.address().port+"/";
const offline=pathToFileURL(path.resolve("release/NAI5-Artist-Roller-Offline.html")).href;
const browser=await chromium.launch({headless:true,...(process.env.NAI5_BROWSER_EXECUTABLE?{executablePath:process.env.NAI5_BROWSER_EXECUTABLE}:{})});
const registry=new Map();
let holdOffer=false;
async function device(viewport) {
  const ctx=await browser.newContext({viewport});
  if(!live){
    await ctx.route("https://0.peerjs.com/**",r=>r.fulfill({status:200,contentType:"text/plain",headers:{"Access-Control-Allow-Origin":"*"},body:randomUUID()}));
    await ctx.routeWebSocket(/wss:\/\/0\.peerjs\.com/,ws=>{
      const id=new URL(ws.url()).searchParams.get("id");registry.set(id,ws);ws.send(JSON.stringify({type:"OPEN"}));
      ws.onMessage(raw=>{const m=JSON.parse(String(raw));if(m.type==="HEARTBEAT")return;
        if(holdOffer && m.type==="OFFER")return;
        const dst=registry.get(m.dst);if(dst)dst.send(JSON.stringify({...m,src:id}));else ws.send(JSON.stringify({type:"EXPIRE",src:m.dst}));});
      ws.onClose(()=>registry.delete(id));
    });
  }
  if(!live) await ctx.addInitScript(()=>{
    window.RTCPeerConnection=class extends window.RTCPeerConnection {
      constructor(...args){super(...args);window.qaLastPeer=this;}
    };
    const send=RTCDataChannel.prototype.send;
    RTCDataChannel.prototype.send=function(data){if(!window.qaHoldRtcSend)send.call(this,data);
      if ((data.byteLength??0)>(window.qaBiggestRtcSend??0)) {
        window.qaBiggestRtcSend=data.byteLength;
        sessionStorage.setItem("qaBiggestRtcSend",String(data.byteLength));
      }};
  });
  const pg=await ctx.newPage();pg.setDefaultTimeout(40_000);return pg;
}
const chatKey="nai5-artist-roller-chat-v1",appKey="nai5-artist-roller-v1";
async function seed(pg,url,side){
  await pg.goto(url);
  await pg.getByRole("button",{name:"AI 聊天",exact:true}).click();
  await pg.waitForFunction(k=>localStorage.getItem(k),chatKey);
  await pg.evaluate(async({appKey,chatKey,side})=>{
    const app=JSON.parse(localStorage.getItem(appKey)),chat=JSON.parse(localStorage.getItem(chatKey));
    app.favorites=[app.catalogSnapshot[side==="A"?0:1].id];app.history[0].favorite=true;app.history[0].note="收藏-"+side;
    const canvas=document.createElement("canvas");canvas.width=96;canvas.height=96;
    const ctx=canvas.getContext("2d");ctx.fillStyle=side==="A"?"#593973":"#344b65";ctx.fillRect(0,0,96,96);
    app.history[0].referenceImage=canvas.toDataURL("image/jpeg");
    localStorage.setItem("nai5-image-settings-v1",JSON.stringify({openai:{apiKey:"image-local-"+side}}));
    const session=chat.sessions[0],node="message-"+side;
    const text="仅用于同步测试的文本-"+side+"\n"+"附件样例".repeat(4000);
    const blob = new Uint8Array(3 * 1024 * 1024);
    blob.set(new TextEncoder().encode("%PDF-1.7\n" + side)); blob[blob.length-1] = side.charCodeAt(0);
    let raw=""; for(let i=0;i<blob.length;i+=32768) raw+=String.fromCharCode(...blob.subarray(i,i+32768));
    const pdf={id:"pdf-"+side,name:side+".pdf",kind:"pdf",mime:"application/pdf",size:blob.length};
    const f={id:"file-"+side,name:side+".txt",kind:"text",mime:"text/plain",size:new TextEncoder().encode(text).length};
    session.name="会话-"+side;session.system="本机指令-"+side;
    session.nodes={[node]:{id:node,parentId:null,childrenIds:[],role:"user",text:"消息-"+side,created:1,attachments:[f,pdf]}};
    session.activeLeafId=session.branches[0].leafId=node;
    for(let i=1;i<=3;i++) chat.sessions.push({...session,id:session.id+"-"+i,name:session.name+"-"+i,system:"描述".repeat(5000)});
    chat.providers[0].apiKey="fixture-private-"+side;chat.providers[0].name="本机供应商-"+side;
    localStorage.setItem(appKey,JSON.stringify(app));localStorage.setItem(chatKey,JSON.stringify(chat));
    await new Promise((ok,fail)=>{const req=indexedDB.open("nai5-chat-attachments",1);
      req.onupgradeneeded=()=>req.result.createObjectStore("files");req.onsuccess=()=>{const db=req.result;const t=db.transaction("files","readwrite");
        t.objectStore("files").put(text,f.id);t.objectStore("files").put(btoa(raw),pdf.id);t.oncomplete=()=>{db.close();ok();};t.onerror=()=>fail(t.error);};req.onerror=()=>fail(req.error);});
  },{appKey,chatKey,side});
  await pg.reload();
}
async function verify(pg,side){
  await pg.reload();
  const data=await pg.evaluate(async({appKey,chatKey})=>{
    const app=JSON.parse(localStorage.getItem(appKey)),chat=JSON.parse(localStorage.getItem(chatKey));
    const files=await new Promise((ok,fail)=>{const r=indexedDB.open("nai5-chat-attachments",1);
      r.onsuccess=()=>{const db=r.result,req=db.transaction("files").objectStore("files").getAll();req.onsuccess=()=>{db.close();ok(req.result)};req.onerror=()=>fail(req.error)};});
    return {artists:app.favorites,imageKey:JSON.parse(localStorage.getItem("nai5-image-settings-v1")).openai.apiKey,
      refs:app.history.filter(x=>x.favorite && x.referenceImage?.startsWith("data:image/jpeg;")).length,notes:app.history.filter(x=>x.favorite).map(x=>x.note).sort(),sessions:chat.sessions.map(s=>s.name).sort(),
      bodies:files.map(s=>[s.slice(0,13),s.length,s.slice(-8)]).sort(),models:chat.providers.map(p=>[p.name,p.apiKey])};
  },{appKey,chatKey});
  assert.equal(new Set(data.artists).size,2);assert.equal(data.refs,2);assert.equal(data.imageKey,"image-local-"+side);assert.deepEqual(data.notes,["收藏-A","收藏-B"]);assert.deepEqual(data.sessions,["A","B"].flatMap(side=>["","-1","-2","-3"].map(end=>"会话-"+side+end)));
  assert.equal(data.bodies.length,4);assert.deepEqual(data.bodies.filter(x=>x[1]===4194304),[["JVBERi0xLjcKQ",4194304,"AAAAAABB"],["JVBERi0xLjcKQ",4194304,"AAAAAABC"]]);assert.deepEqual(data.models,[["本机供应商-"+side,"fixture-private-"+side]]);
}
const btn=(p,name)=>p.getByRole("button",{name,exact:true});
const open=p=>btn(p,"设备同步").click();
async function synced(p){
  const r=await Promise.race([
    p.getByText("两台设备已同步",{exact:true}).waitFor({timeout:65_000}).then(()=>""),
    p.locator(".sync-error").first().waitFor({timeout:65_000}).then(()=>p.locator(".sync-error").first().textContent()),
  ]);assert.equal(r,"");await btn(p,"完成").click();
}
let a,b;
try{
  a=await device({width:1366,height:768});b=await device({width:390,height:844});
  await Promise.all([seed(a,offline,"A"),seed(b,home,"B")]);
  for(let round=0;round<2;round++){
    await open(a);await btn(a,"生成同步邀请").click();
    const qr=a.getByRole("img",{name:"设备同步二维码"});
    await qr.waitFor(); const link=await a.getByLabel("同步邀请链接",{exact:true}).inputValue();
    assert(link.startsWith("https://kinoshitari.github.io/NAI5-Artist-Roller/#sync=1."));
    if(!round){
      const png=await qr.screenshot();await a.locator("dialog[open]").screenshot({path:path.join(out,"invite.png")});
      await open(b);await btn(b,"加入同步").click();
      await b.getByLabel("选择同步二维码图片").setInputFiles({name:"fixture-code.png",mimeType:"image/png",buffer:png});
      await b.waitForFunction(()=>!!document.querySelector(".sync-entry input")?.value ||
        [...document.querySelectorAll(".sync-panel [role=alert]")].some(el=>el.textContent),null,{timeout:5000});
      assert.equal(await b.getByLabel("另一台设备的邀请链接").inputValue(),link);
      await b.locator("dialog[open]").screenshot({path:path.join(out,"scan-390.png")});
    }else{await b.goto(home+new URL(link).hash);await b.getByLabel("另一台设备的邀请链接").waitFor();}
    await btn(b,"合并到两台设备").click();
    await Promise.all([synced(a),synced(b)]);
    await Promise.all([verify(a,"A"),verify(b,"B")]);
  }
  if(!live){
    assert.deepEqual(await Promise.all([a,b].map(p=>p.evaluate(()=>Number(sessionStorage.getItem("qaBiggestRtcSend")??0)))), [12288,12288]);
    const pair=async()=>{
      await open(a);await btn(a,"生成同步邀请").click();
      await a.getByRole("img",{name:"设备同步二维码"}).waitFor();
      const link=await a.getByLabel("同步邀请链接").inputValue();
      await b.goto(home+new URL(link).hash);
      await btn(b,"合并到两台设备").click();
      return link;
    };
    // Explicit cancellation of an open channel must not read as ICE failure or a generic close.
    await a.evaluate(()=>{window.qaHoldRtcSend=true;});
    await pair();
    await a.getByText("正在核对两端记录…").waitFor();
    await btn(b,"取消本次同步").click();
    await a.getByText("对方已取消本次同步。",{exact:true}).waitFor();
    await a.evaluate(()=>{window.qaHoldRtcSend=false;});
    await btn(a,"关闭弹窗").click();await btn(b,"关闭弹窗").click();
    // Fail negotiation before the data channel opens and verify the user sees the ICE/relay path.
    holdOffer=true;
    await pair();
    await b.waitForFunction(()=>window.qaLastPeer?.signalingState==="have-local-offer");
    await b.evaluate(()=>{
      const pc=window.qaLastPeer;
      Object.defineProperty(pc,"iceConnectionState",{value:"failed"});
      pc.dispatchEvent(new Event("iceconnectionstatechange"));
    });
    await b.getByText(/未能建立直连或中继/).waitFor();
    await btn(a,"关闭弹窗").click();await btn(b,"关闭弹窗").click();
    holdOffer=false;
    // Simulate loss of the actual WebSocket API before a guest connects.
    await open(a);await btn(a,"生成同步邀请").click();
    await a.getByRole("img",{name:"设备同步二维码"}).waitFor();
    const id=new URL(await a.getByLabel("同步邀请链接").inputValue()).hash.split(".")[1];
    registry.get("nai5s-"+id).close();
    await a.getByText(/配对信令服务.*断开/).waitFor();
    console.log("PASS: authenticated peer cancellation, injected ICE failure, lost WebSocket diagnostics.");
  }
  console.log("PASS: offline HTML ↔ mobile web, QR and link, reciprocal records and attachments, local credentials, repeat sync. Discovery:",live?"public":"local fixture");
}catch(err){for(const [p,id] of [[a,"A"],[b,"B"]])if(p){console.error(id,await p.locator(".sync-status,.sync-error").allTextContents());await p.screenshot({path:path.join(out,"failure-"+id+".png")}).catch(()=>{});}throw err;}
finally{await browser.close();await new Promise(r=>web.httpServer.close(r));}
