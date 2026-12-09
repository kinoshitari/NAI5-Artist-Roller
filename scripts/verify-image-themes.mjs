import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { zipSync } from "fflate";
import { chromium } from "playwright";
import { preview } from "vite";

const out = path.resolve("qa-results", "image-themes");
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ headless: true, executablePath: process.env.NAI5_BROWSER_EXECUTABLE || undefined });
const calls = [];
const generated = (p = "") => "https://nai5-fixture.test" + p;
const chatReply = [
  "我会保留留白，让月光成为构图的重心。",
  "",
  "~~~image-gen",
  '{"prompt":"月与海，单色极简插画","negative":"文字、水印"}',
  "~~~",
  "",
  "~~~text",
  "Moon above the tide, fine paper texture",
  "~~~",
].join("\n");
let png, zip, api, mock, web;
const btn = (page, name) => page.getByRole("button", { name, exact: true });
const label = (page, name) => page.getByLabel(name, { exact: true });
const key = "nai5-image-settings-v1";
const studioKey = "nai5-artist-roller-v1";
const shot = async (p, name) => {
  await p.evaluate(() => document.fonts.ready);
  const sizes = await p.evaluate(() => ({
    canvas: document.documentElement.clientWidth,
    doc: document.documentElement.scrollWidth,
    dialogs: [...document.querySelectorAll("dialog[open]")].map(d => ({ width:d.clientWidth, scroll:d.scrollWidth })),
  }));
  assert(sizes.doc <= sizes.canvas + 1, JSON.stringify({ name, sizes }));
  assert(sizes.dialogs.every(d => d.scroll <= d.width + 1), JSON.stringify({ name, sizes }));
  await p.screenshot({ path: path.join(out, name + ".png"), animations: "disabled" });
};

async function configure(p, provider, base, format) {
  await label(p, "生图供应商").selectOption(provider);
  await label(p, "生图基础地址").fill(base);
  await label(p, "生图 API Key").fill("fixture-image-only");
  if (format) await label(p, "返回格式").selectOption(format);
  await btn(p, "保存生图设置").click();
  await p.getByText("生图设置已保存到本机", { exact: true }).waitFor();
}
async function imageReady(p, selector) {
  await p.waitForFunction(sel => {
    const img = document.querySelector(sel);
    return img?.naturalWidth === 720 && img?.naturalHeight === 480;
  }, selector);
}
async function scanLayout(p, device, mode) {
  await label(p, "界面主题").selectOption(mode);
  const color = await p.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
  assert.equal(color, mode === "light" ? "rgb(255, 255, 255)" : "rgb(33, 33, 33)");
  await p.evaluate(() => window.scrollTo(0,0));
  await shot(p, device + "-" + mode + "-studio-list");
  await btn(p, "生成预览").click();
  await shot(p, device + "-" + mode + "-studio-image");
  await btn(p, "画师列表").click();
  await btn(p, "设备同步").click();
  await btn(p, "生成同步邀请").click();
  await p.getByAltText("设备同步二维码").waitFor();
  await shot(p, device + "-" + mode + "-sync");
  await btn(p, "关闭弹窗").click();
  await btn(p, "AI 聊天").click();
  await p.locator(".chat-log").evaluate(el => {
    const card = el.querySelector(".chat-image-card");
    if (card) el.scrollTop = card.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - 10;
  });
  if(device==="mobile") {
    const top = await p.locator(".chat-compose-tools > *").evaluateAll(els => els.map(e => Math.round(e.getBoundingClientRect().top)));
    assert.equal(new Set(top).size,1,"mobile composer chips fit on one row");
  }
  await shot(p, device + "-" + mode + "-chat");
  if ((device === "desktop" && mode === "light") || (device === "mobile" && mode === "dark")) {
    await p.locator(".chat-log").evaluate(el => {
      const code = el.querySelector(".chat-code");
      el.scrollTop = code.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - 8;
    });
    await shot(p, device + "-" + mode + "-code");
  }
  await btn(p, "聊天设置").click();
  await btn(p, "生图").click();
  await shot(p, device + "-" + mode + "-settings");
  await btn(p, "关闭弹窗").click();
  await btn(p, "画师调配台").click();
  await p.reload();
  assert.equal(await label(p, "界面主题").inputValue(), mode);
}

try {
  const painter = await browser.newPage();
  png = Buffer.from(await painter.evaluate(() => {
    const c = document.createElement("canvas"); c.width = 720; c.height = 480;
    const g = c.getContext("2d"), sky = g.createLinearGradient(0,0,0,480);
    sky.addColorStop(0,"#151f33"); sky.addColorStop(.6,"#465765"); sky.addColorStop(1,"#101c28");
    g.fillStyle = sky; g.fillRect(0,0,720,480);
    g.fillStyle = "#f3ddb2"; g.beginPath(); g.arc(463,157,77,0,2*Math.PI); g.fill();
    function hills(fill, y, points) {
      g.fillStyle = fill; g.beginPath(); g.moveTo(0, y);
      for (const p of points) g.bezierCurveTo(...p);
      g.lineTo(720,480); g.lineTo(0,480); g.fill();
    }
    hills("#3b4b56",254,[[150,159,210,299,363,254],[540,196,601,271,720,208]]);
    hills("#263743",309,[[151,300,253,212,410,300],[572,352,616,248,720,259]]);
    hills("#132634",350,[[167,299,279,400,429,328],[550,294,603,391,720,326]]);
    for(let i=0;i<100;i++) {
      const t=(i*113%100)/99;
      g.fillStyle="rgba(245,221,180," + (.09+t*.23) + ")";
      g.fillRect(335+(i*37%230),335+(i*23%127),2+t*20,1);
    }
    return c.toDataURL().split(",")[1];
  }), "base64");
  await painter.close();
  zip = zipSync({ "image_0.png": png });
  mock = createServer(async (req,res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const data = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
    calls.push({ url: req.url, auth: req.headers.authorization, data });
    const send = (type, content, status = 200) => { res.writeHead(status, { "Content-Type":type }); res.end(content); };
    if (req.url === "/v1/images/generations") {
      if (data.prompt.startsWith("busy fixture")) return send("application/json","{}",429);
      await new Promise(r => setTimeout(r, 120));
      send("application/json", JSON.stringify({ data: [data.response_format === "url"
        ? { url: api + "/picture.png" } : { b64_json: png.toString("base64") }] }));
    } else if (req.url === "/ai/generate-image") send("application/zip", zip, 201);
    else if (req.url === "/picture.png") send("image/png",png);
    else if (req.url === "/v1/models") send("application/json",JSON.stringify({data:[{id:"studio-vision"}]}));
    else if (req.url === "/v1/chat/completions") {
      if (data.stream) send("text/event-stream","data: "+JSON.stringify({choices:[{delta:{content:chatReply}}]})+"\n\ndata: [DONE]\n\n");
      else send("application/json",JSON.stringify({choices:[{message:{content:chatReply}}]}));
    } else send("application/json","{}",404);
  });
  await new Promise(r => mock.listen(0,"127.0.0.1",r));
  api = "http://127.0.0.1:" + mock.address().port;
  web = await preview({ preview: { host: "127.0.0.1", port: 0 } });
  const home = "http://127.0.0.1:" + web.httpServer.address().port + "/";
  for (const [device, viewport] of [["desktop",{width:1366,height:768}],["mobile",{width:390,height:844}]]) {
    const narrow = device === "mobile";
    const ctx = await browser.newContext({ viewport, isMobile:narrow, hasTouch:narrow, acceptDownloads:true });
    await ctx.routeWebSocket(/wss:\/\/0\.peerjs\.com/, ws => {
      ws.send(JSON.stringify({type:"OPEN"})); ws.onMessage(()=>{});
    });
    const p = await ctx.newPage();
    p.on("pageerror", err => console.error(device + " pageerror:", err));
    p.setDefaultTimeout(9000);
    await p.goto(home);
    assert.equal(await label(p,"界面主题").inputValue(),"rimworld");
    const mobileBar = p.locator(".mobile-bottom-bar");
    const panelButtons = p.locator(".studio-image-actions");
    await btn(panelButtons, "生图设置").click();
    await configure(p, "openai", api + "/v1", "url");
    await btn(p, "测试生图").click();
    await imageReady(p, ".image-settings .generation-image img");
    assert.equal(calls.at(-1).url, "/picture.png");
    assert.equal(calls.at(-1).auth, undefined);
    await btn(p, "关闭弹窗").click();

    await p.locator(".studio-prompt summary").click();
    await label(p,"主体提示词").fill("月与海，单色极简插画");
    const before = await p.evaluate(k=>JSON.parse(localStorage.getItem(k)).result.seed,studioKey);
    await btn(narrow ? mobileBar : panelButtons,"ROLL 并生成").click();
    await imageReady(p,".studio-image-result .generation-image img");
    assert.notEqual(await p.evaluate(k=>JSON.parse(localStorage.getItem(k)).result.seed,studioKey),before);
    const request = calls.findLast(x=>x.url==="/v1/images/generations");
    assert(request.data.prompt.startsWith("月与海，单色极简插画, "));
    assert.equal(request.auth,"Bearer fixture-image-only");
    const exactArtists = await p.locator(".generation-artists").textContent();
    assert(request.data.prompt.includes(exactArtists));
    const download = p.waitForEvent("download");
    await p.getByRole("link",{name:"下载",exact:true}).click();
    assert((await readFile(await (await download).path())).equals(png));
    await btn(p,"放大生成图片").click();
    await p.getByAltText("生成图片大图").waitFor();
    await btn(p,"关闭弹窗").click();
    await btn(p,"重绘").click();
    await p.locator(".generation-history button").nth(1).waitFor();
    await p.locator(".generation-history button").nth(1).click();
    await btn(p,"删除生成图片").click();
    await btn(p,"确认删除").click();
    await p.locator(".generation-history").waitFor({state:"hidden"});
    await btn(p,"画师列表").click();
    await p.getByRole("table",{name:"画师结果"}).waitFor();
    if (narrow) await p.getByRole("group",{name:"工作区",exact:true}).getByRole("button",{name:"画师串",exact:true}).click();
    await label(p,"主体提示词").fill("busy fixture");
    await btn(panelButtons,"生成当前串").click();
    await p.getByText(/HTTP 429/).waitFor();
    await p.reload();

    // Configure both image profiles independently. NovelAI exercises a binary POST through the real desktop proxy.
    await btn(p,"AI 聊天").click();
    await btn(p,"聊天设置").click();
    await label(p,"Base URL").fill(api+"/v1");
    await label(p,"API Key").fill("fixture-chat-only");
    await btn(p,"拉取模型").click();
    await label(p,"可用模型").selectOption("studio-vision");
    await label(p,"支持视觉").check();
    await btn(p,"生图").click();
    assert.equal(await label(p,"生图基础地址").inputValue(),api+"/v1");
    await configure(p,"novelai",api);
    await label(p,"采样步数").fill("23");
    await btn(p,"保存生图设置").click();
    await btn(p,"关闭弹窗").click();
    await btn(p,"生图工具").click();
    await label(p,"聊天消息").fill("画一张月夜插画。");
    await btn(p,"发送").click();
    const card = p.getByRole("region",{name:"生图卡片"}).first();
    await btn(card,"一键生成").waitFor();
    const chat = calls.findLast(x=>x.url==="/v1/chat/completions");
    assert(JSON.stringify(chat.data).includes("image-gen"));
    const genCount = calls.filter(x=>x.url==="/ai/generate-image").length;
    await btn(card,"一键生成").click();
    await imageReady(p,".chat-image-card .generation-image img");
    assert.equal(calls.filter(x=>x.url==="/ai/generate-image").length,genCount+1);
    assert.equal(calls.at(-1).data.parameters.steps,23);
    assert.equal(calls.at(-1).data.parameters.negative_prompt,"文字、水印");
    await btn(card,"作为图片附件").click();
    await p.locator(".chat-entry .chat-file").waitFor();
    const code = p.getByRole("region",{name:"TEXT 代码块"}).first();
    await btn(code,"用此提示词生图").click();
    assert.equal(await label(p,"生图提示词").inputValue(),"Moon above the tide, fine paper texture");
    await btn(p,"关闭弹窗").click();
    await p.locator("article.assistant .chat-msg-actions summary").first().click();
    await btn(p.locator("article.assistant .chat-msg-actions").first(),"用此提示词生图").click();
    await label(p,"生图提示词").waitFor();
    await btn(p,"关闭弹窗").click();
    await label(p,"聊天消息").fill("请看附件，补充更柔和的光线。");
    await btn(p,"发送").click();
    await p.getByRole("region",{name:"生图卡片"}).nth(1).waitFor();
    assert(JSON.stringify(calls.findLast(x=>x.url==="/v1/chat/completions").data).includes("data:image/png;base64,"));
    await btn(p,"聊天设置").click();
    await btn(p,"备份").click();
    const backup = p.waitForEvent("download");
    await btn(p,"导出聊天备份").click();
    const saved = await readFile(await (await backup).path(),"utf8");
    assert(!saved.includes("fixture-image-only") && !saved.includes("fixture-chat-only"));
    assert.equal(JSON.parse(saved).attachmentData[Object.keys(JSON.parse(saved).attachmentData)[0]],png.toString("base64"));
    await btn(p,"关闭弹窗").click();
    await btn(p,"画师调配台").click();
    for (const mode of ["light","dark"]) {
      if (narrow) await p.getByRole("group",{name:"工作区",exact:true}).getByRole("button",{name:"抽取结果",exact:true}).click();
      await scanLayout(p,device,mode);
    }
    assert.equal(await p.evaluate(k=>JSON.parse(localStorage.getItem(k)).novelai.model,key),"nai-diffusion-4-5-full");
    await ctx.close();
  }
  const offlineCtx=await browser.newContext();
  await offlineCtx.route(generated("/**"),r=>{
    const headers={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"Authorization, Content-Type","Access-Control-Allow-Methods":"POST,OPTIONS"};
    return r.fulfill(r.request().method()==="OPTIONS" ? {status:204,headers} :
      {status:201,headers,body:Buffer.from(zip),contentType:"application/zip"});
  });
  const offline=await offlineCtx.newPage();
  await offline.goto(pathToFileURL(path.resolve("release/NAI5-Artist-Roller-Offline.html")).href);
  await btn(offline.locator(".studio-image-actions"),"生图设置").click();
  await configure(offline,"novelai",generated());
  await btn(offline,"测试生图").click();
  await imageReady(offline,".image-settings .generation-image img");
  console.log("PASS: desktop proxy, OpenAI URL, NovelAI ZIP, ROLL and redraw, draft attachment and backup, 22 theme screenshots, offline cross-origin ZIP.");
} finally {
  await browser.close();
  if(web) await new Promise(r=>web.httpServer.close(r));
  if(mock) await new Promise(r=>mock.close(r));
}
