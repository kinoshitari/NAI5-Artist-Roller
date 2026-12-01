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
async function device(viewport) {
  const ctx=await browser.newContext({viewport});
  if(!live){
    await ctx.route("https://0.peerjs.com/**",r=>r.fulfill({status:200,contentType:"text/plain",headers:{"Access-Control-Allow-Origin":"*"},body:randomUUID()}));
    await ctx.routeWebSocket(/wss:\/\/0\.peerjs\.com/,ws=>{
      const id=new URL(ws.url()).searchParams.get("id");registry.set(id,ws);ws.send(JSON.stringify({type:"OPEN"}));
      ws.onMessage(raw=>{const m=JSON.parse(String(raw));if(m.type==="HEARTBEAT")return;
        const dst=registry.get(m.dst);if(dst)dst.send(JSON.stringify({...m,src:id}));else ws.send(JSON.stringify({type:"EXPIRE",src:m.dst}));});
      ws.onClose(()=>registry.delete(id));
    });
  }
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
    const session=chat.sessions[0],node="message-"+side;
    const text="仅用于同步测试的文本-"+side+"\n"+"附件样例".repeat(4000);
    const f={id:"file-"+side,name:side+".txt",kind:"text",mime:"text/plain",size:new TextEncoder().encode(text).length};
    session.name="会话-"+side;session.system="本机指令-"+side;
    session.nodes={[node]:{id:node,parentId:null,childrenIds:[],role:"user",text:"消息-"+side,created:1,attachments:[f]}};
    session.activeLeafId=session.branches[0].leafId=node;
    chat.providers[0].apiKey="fixture-private-"+side;chat.providers[0].name="本机供应商-"+side;
    localStorage.setItem(appKey,JSON.stringify(app));localStorage.setItem(chatKey,JSON.stringify(chat));
    await new Promise((ok,fail)=>{const req=indexedDB.open("nai5-chat-attachments",1);
      req.onupgradeneeded=()=>req.result.createObjectStore("files");req.onsuccess=()=>{const db=req.result;const t=db.transaction("files","readwrite");
        t.objectStore("files").put(text,f.id);t.oncomplete=()=>{db.close();ok();};t.onerror=()=>fail(t.error);};req.onerror=()=>fail(req.error);});
  },{appKey,chatKey,side});
  await pg.reload();
}
async function verify(pg,side){
  await pg.reload();
  const data=await pg.evaluate(async({appKey,chatKey})=>{
    const app=JSON.parse(localStorage.getItem(appKey)),chat=JSON.parse(localStorage.getItem(chatKey));
    const files=await new Promise((ok,fail)=>{const r=indexedDB.open("nai5-chat-attachments",1);
      r.onsuccess=()=>{const db=r.result,req=db.transaction("files").objectStore("files").getAll();req.onsuccess=()=>{db.close();ok(req.result)};req.onerror=()=>fail(req.error)};});
    return {artists:app.favorites,notes:app.history.filter(x=>x.favorite).map(x=>x.note).sort(),sessions:chat.sessions.map(s=>s.name).sort(),
      bodies:files.map(s=>s.slice(0,13)).sort(),models:chat.providers.map(p=>[p.name,p.apiKey])};
  },{appKey,chatKey});
  assert.equal(new Set(data.artists).size,2);assert.deepEqual(data.notes,["收藏-A","收藏-B"]);assert.deepEqual(data.sessions,["会话-A","会话-B"]);
  assert.equal(data.bodies.length,2);assert.notEqual(data.bodies[0],data.bodies[1]);assert.deepEqual(data.models,[["本机供应商-"+side,"fixture-private-"+side]]);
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
  console.log("PASS: offline HTML ↔ mobile web, QR and link, reciprocal records and attachments, local credentials, repeat sync. Discovery:",live?"public":"local fixture");
}catch(err){for(const [p,id] of [[a,"A"],[b,"B"]])if(p){console.error(id,await p.locator(".sync-status,.sync-error").allTextContents());await p.screenshot({path:path.join(out,"failure-"+id+".png")}).catch(()=>{});}throw err;}
finally{await browser.close();await new Promise(r=>web.httpServer.close(r));}
