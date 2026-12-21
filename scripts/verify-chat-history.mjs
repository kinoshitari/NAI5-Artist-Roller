// Exercise the bundled client without a network. The in-memory relay ignores
// previous_response_id, always returns HTTP 200 and never replays saved history.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { chromium } from "playwright";

const file = pathToFileURL(resolve("release/NAI5-Artist-Roller-Offline.html")).href;
const out = "qa-results/chat-history";
await mkdir(out, { recursive:true });
const browser = await chromium.launch({executablePath:process.env.NAI5_BROWSER_EXECUTABLE || undefined, args:["--disable-background-networking"]});
try {
  const ctx = await browser.newContext({ offline:true, viewport:{width:390,height:844}, hasTouch:true, isMobile:true });
  const p = await ctx.newPage();
  const errors = [];
  p.on("pageerror",e=>errors.push(e.message));
  p.setDefaultTimeout(5000);
  const button = name => p.getByRole("button",{name,exact:true});
  const label = name => p.getByLabel(name,{exact:true});
  const last = p.locator("article.assistant").last();
  const send = async text => {
    const count = await p.locator("article.assistant .chat-receipt").count();
    await label("聊天消息").fill(text);
    await button("发送").click();
    await p.locator("article.assistant .chat-receipt").nth(count).waitFor();
    return p.evaluate(()=>window.calls.at(-1));
  };
  await p.addInitScript(()=>{
    window.calls=[];
    window.fetch = async (_,init)=>{
      const body = JSON.parse(init.body);
      const remembered = body.input.some(m=>m.role==="user" && m.content.includes("青桦09"));
      window.calls.push(body);
      const response = {status:"completed", id:"fixture-"+window.calls.length,
        output_text: remembered ? "青桦09" : "没有收到约定"};
      if (!body.stream) return Response.json(response);
      return new Response("data: "+JSON.stringify({type:"response.completed",response})+"\n\n",
        {headers:{"content-type":"text/event-stream"}});
    };
  });
  await p.goto(file);
  await button("AI 聊天").click();
  await p.waitForFunction(()=>!!localStorage.getItem("nai5-artist-roller-chat-v1"));
  await p.evaluate(()=>{
    const key = "nai5-artist-roller-chat-v1", state = JSON.parse(localStorage.getItem(key));
    Object.assign(state.providers[0],{protocol:"openai-responses",baseUrl:"http://localhost:3425/v1",model:"codex/fixture",stream:true});
    localStorage.setItem(key,JSON.stringify(state));
    localStorage.setItem("nai5-interface-theme-v1","dark");
  });
  await p.reload();
  await button("AI 聊天").click();
  const first = await send("本分支约定编号：青桦09，左侧蓝衣，右侧绿衣。");
  const next = await send("编号是什么？");
  console.log("Second request:",next.input.map(m=>m.role),"previous ID:",!!next.previous_response_id,"reply:",await last.locator(".chat-markdown").innerText());
  assert.equal(next.input.length,3);
  assert.equal(next.previous_response_id,undefined);
  assert.equal(next.prompt_cache_key,first.prompt_cache_key);
  assert.equal(await last.locator(".chat-markdown").innerText(),"青桦09");
  await last.getByText(/已发送 2 条历史/).waitFor();
  await button("上下文设置").click();
  await label("发送消息上限（含本条）").fill("1");
  await label("上下文预览").getByText(/不发送历史/).waitFor();
  await p.locator(".chat-dialog").screenshot({path:out+"/short-window.png"});
  await button("关闭弹窗").click();
  assert.equal((await send("只发本条")).input.length,1);
  await last.getByText(/未发送历史/).waitFor();
  await button("上下文设置").click();
  await button("将上限调至 30 条").click();
  await button("关闭弹窗").click();
  const restored = await send("现在约定是什么？");
  assert.equal(restored.input.length,7);
  assert.equal(await last.locator(".chat-markdown").innerText(),"青桦09");
  await button("聊天设置").click();
  await label("续接上轮响应").check();
  await button("关闭弹窗").click();
  await send("启用服务端续接");
  const linked = await send("只发增量");
  assert.equal(linked.input.length,1);
  assert(linked.previous_response_id);
  await button("上下文设置").click();
  await label("用回复 ID 代替历史正文").uncheck();
  await button("关闭弹窗").click();
  const local = await send("回到本地上下文");
  assert(!local.previous_response_id && local.input.length===13);
  await p.setViewportSize({width:1366,height:768});
  await p.reload();
  await button("AI 聊天").click();
  assert.equal((await send("重开后继续")).input.length,15);
  await button("上下文设置").click();
  await p.locator(".chat-dialog").screenshot({path:out+"/local-context.png"});
  assert.deepEqual(errors,[]);
  console.log("PASS: local Responses history on silent stateless relay, hard limits, restoration, opt-in continuation and reload");
} finally {await browser.close();}
