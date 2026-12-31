// No provider calls: exercise the production HTML in an isolated, offline browser.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { zipSync } from "fflate";

const out = "qa-results/creative-loop";
await mkdir(out, { recursive:true });
const browser = await chromium.launch({executablePath:process.env.NAI5_BROWSER_EXECUTABLE || undefined,
  args:["--disable-background-networking"]});
try {
  for (const width of [390,1366]) {
    const ctx = await browser.newContext({offline:true,viewport:{width,height:width<500?844:860},isMobile:width<500,hasTouch:width<500});
    const p = await ctx.newPage();
    const errors = [];
    p.on("pageerror",e=>errors.push(e.message));
    p.setDefaultTimeout(5500);
    const images = await p.evaluate(()=>[0,1,2].map(i=>{
      const canvas = document.createElement("canvas");
      canvas.width=360;canvas.height=196;
      const g=canvas.getContext("2d");
      g.fillStyle=["#676c78","#445e7b","#233950"][i]; g.fillRect(0,0,360,196);
      g.fillStyle="#ffe3ad";g.beginPath();g.arc(250,65,27,0,2*Math.PI);g.fill();
      g.fillStyle="#173140";g.beginPath();g.moveTo(0,100);g.lineTo(115,58);g.lineTo(241,138);g.lineTo(360,90);g.lineTo(360,196);g.lineTo(0,196);g.fill();
      return canvas.toDataURL();
    }));
    const zips=images.map(url=>Array.from(zipSync({"image.png":Buffer.from(url.split(",")[1],"base64")})));
    await p.addInitScript(zips=>{
      const f=window.fixture={turns:[],reviews:[],images:[],summaries:[],mode:"normal",answer:""};
      window.fetch=async(url,options)=>{
        const body=JSON.parse(options.body);
        if (url==="https://offline.invalid/ai/generate-image") {
          f.images.push(body);
          return new Response(Uint8Array.from(zips[(f.images.length-1)%3]),{headers:{"content-type":"application/zip"}});
        }
        if (url!=="https://offline.invalid/v1/chat/completions") throw Error("Unexpected URL");
        const system=body.messages[0].content, user=body.messages.at(-1).content;
        let content=f.answer;
        if (system.includes("压缩历史")) {
          f.summaries.push(user);
          content="编号青桦09。目标：月下山峦，保留两位乐手；排除水印，构图留白。";
        } else if (Array.isArray(user)) {
          f.reviews.push({ messages: body.messages, user });
          if (f.mode==="delay") await new Promise((_,reject)=>options.signal.addEventListener("abort",()=>reject(new DOMException("stopped","AbortError"))));
          const first = f.reviews.length===1;
          content=JSON.stringify(f.mode==="done"?{done:true,note:"画面已符合要求"}:{
            note:first?"背景偏灰，压暗天空":"山脊不够清楚，增强轮廓",
            prompt:first?"watercolor, blue dusk, mountains":"watercolor, watercolor, deep blue night, sharp ridges",negative:first?"haze, text":"low contrast, watermark",
            model:"must-not-use",steps:49,rounds:999,
          });
        } else f.turns.push(body.messages);
        return new Response("data: "+JSON.stringify({choices:[{delta:{content}}]})+"\n\ndata: [DONE]\n\n",
          {headers:{"content-type":"text/event-stream"}});
      };
    },zips);
    const button=(root,name)=>root.getByRole("button",{name,exact:true});
    const btn=name=>button(p,name), label=name=>p.getByLabel(name,{exact:true});
    const send=async (text,answer)=>{
      const count=await p.locator(".chat-receipt").count();
      await p.evaluate(a=>{window.fixture.answer=a;},answer);
      await label("聊天消息").fill(text);
      await btn("发送").click();
      await p.locator(".chat-receipt").nth(count).waitFor();
    };
    const shot=async(name)=>{
      assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1 && [...document.querySelectorAll("dialog[open]")].every(d=>d.scrollWidth<=d.clientWidth+1)));
      await p.screenshot({path:out+"/"+width+"-"+name+".png"});
    };
    await p.goto(pathToFileURL(resolve("release/NAI5-Artist-Roller-Offline.html")).href);
    await p.evaluate(()=>{
      localStorage.setItem("nai5-interface-theme-v1",innerWidth<500?"dark":"light");
      localStorage.setItem("nai5-image-settings-v1",JSON.stringify({provider:"novelai",
        novelai:{baseUrl:"https://offline.invalid",model:"nai-diffusion-5-full",negative:"local negative"},
        artistPreset:"custom:test",presets:[{id:"custom:test",name:"水彩",text:"watercolor"}]}));
    });
    await p.reload();
    await btn("AI 聊天").click();
    await btn("聊天设置").click();
    await label("Base URL").fill("https://offline.invalid/v1");
    await label("API Key").fill("fixture-only");
    await label("支持视觉").check();
    await btn("生图").click();
    await label("聊天生图").selectOption("auto");
    await label("聊天生图轮数").selectOption("3");
    await btn("保存生图设置").click();
    await btn("关闭弹窗").click();
    await send("创作约定："+"山峦和松林，".repeat(200)+"编号青桦09，排除水印。","已记录，画面保留两位乐手。");
    await send("加月光，只讨论方案。","月亮在上方，山脊在下方。");
    await label("聊天消息").fill("保留蓝色调");
    await btn("上下文容量").click();
    await label("模型文本预算（tokens）").fill("8192");
    await shot("capacity");
    await btn("手动压缩").click();
    await p.getByText(/摘要已应用/).waitFor();
    await p.locator(".context-digest summary").click();
    await shot("compact");
    await btn("关闭弹窗").click();
    assert.equal(await label("聊天消息").inputValue(),"保留蓝色调");
    await p.reload();
    await btn("AI 聊天").click();
    const spec={prompt:"mountains, moon",characters:[{prompt:"violinist",negative:"hat"},{prompt:"pianist"}]};
    await send("按上文画一幅插画","~~~image-gen\n"+JSON.stringify(spec)+"\n~~~");
    const card=p.locator(".chat-image-card").last();
    await card.getByText("已完成 3 轮生成").waitFor();
    const f=await p.evaluate(()=>window.fixture);
    const history=JSON.stringify(f.turns.at(-1));
    assert(history.includes("编号青桦09") && history.includes("月亮在上方") && !history.includes("山峦和松林"));
    assert.equal(f.images.length,3);
    assert.equal(f.reviews.length,2);
    for (let i=0;i<2;i++) {
      assert.equal(f.reviews[i].user.find(x=>x.type==="image_url").image_url.url,images[i]);
      assert(JSON.stringify(f.reviews[i].messages).includes("编号青桦09"), "看图改图必须携带对话上下文");
    }
    assert.equal(f.images[1].input,"watercolor, blue dusk, mountains");
    assert.equal(f.images[2].input,"watercolor, deep blue night, sharp ridges");
    assert.equal(f.images[2].parameters.negative_prompt,"low contrast, watermark");
    assert.equal(f.images[2].parameters.steps,28);
    assert.equal(f.images[2].parameters.v4_prompt.caption.char_captions.length,2);
    assert.equal(await card.locator(".generation-history img").count(),3);
    assert((await card.locator(".chat-image-prompt").innerText()).includes("deep blue night, sharp ridges"), "生图卡片应更新为最新改图提示词");
    assert.equal(await p.evaluate(()=>JSON.parse(localStorage.getItem("nai5-image-settings-v1")).novelai.negative),"local negative");
    await card.locator(".generation-image").scrollIntoViewIfNeeded();
    await shot("rounds");
    await button(card,"上一轮").click();
    assert((await card.locator(".chat-image-prompt").innerText()).includes("blue dusk, mountains"), "切换到上一轮应显示该轮提示词");
    await button(card,"回到最新").click();
    assert((await card.locator(".chat-image-prompt").innerText()).includes("deep blue night, sharp ridges"));
    await card.locator(".generation-history button").last().click();
    await p.evaluate(()=>{window.fixture.mode="done";});
    await button(card,"从此图再改 3 轮").click();
    const requestDialog = p.getByRole("dialog",{name:"输入本轮改图要求"});
    await requestDialog.getByLabel("本轮改图要求").fill("未提交草稿：保留山脉轮廓");
    await button(requestDialog,"关闭弹窗").click();
    await button(card,"从此图再改 3 轮").click();
    assert.equal(await requestDialog.getByLabel("本轮改图要求").inputValue(),"未提交草稿：保留山脉轮廓","退出改图弹窗应保留已输入草稿");
    await requestDialog.getByLabel("本轮改图要求").fill("把天空改成更深的蓝色，减少雾气；负面词加入文字和水印。");
    await button(requestDialog,"开始看图改图").click();
    await card.getByText(/已结束/).waitFor();
    assert.equal(await p.evaluate(()=>window.fixture.images.length),3);
    assert.equal(await p.evaluate(()=>window.fixture.reviews.at(-1).user.find(x=>x.type==="image_url").image_url.url),images[0]);
    await p.evaluate(()=>{window.fixture.mode="delay";});
    await button(card,"从此图再改 3 轮").click();
    await p.getByRole("dialog",{name:"输入本轮改图要求"}).getByLabel("本轮改图要求").fill("提高轮廓对比度。");
    await button(p.getByRole("dialog",{name:"输入本轮改图要求"}),"开始看图改图").click();
    await p.waitForFunction(()=>window.fixture.reviews.length===4);
    await button(card,"停止迭代").click();
    await card.getByText(/已停止/).waitFor();
    assert.equal(await p.evaluate(()=>window.fixture.images.length),3);
    await btn("上下文容量").click();
    await p.locator(".context-digest summary").click();
    await btn("恢复原文").click();
    await btn("关闭弹窗").click();
    await send("继续讨论配色","好的。");
    assert((await p.evaluate(()=>JSON.stringify(window.fixture.turns.at(-1)))).includes("山峦和松林"));
    assert.deepEqual(errors,[]);
    console.log("PASS",width,"capacity, semantic checkpoint, restore, 3 different image rounds, negative edits, selected re-review, early stop and cancellation");
    await ctx.close();
  }
} finally {await browser.close();}
