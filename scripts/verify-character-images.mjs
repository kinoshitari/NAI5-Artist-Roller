// Local file, isolated profile and in-memory responses: never calls a provider.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { zipSync } from "fflate";

const out = "qa-results/character-images";
await mkdir(out, {recursive:true});
const file = pathToFileURL(resolve("release/NAI5-Artist-Roller-Offline.html")).href;
const image = zipSync({"image.png": Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2bkAAAAASUVORK5CYII=", "base64")});
const browser = await chromium.launch({executablePath:process.env.NAI5_BROWSER_EXECUTABLE || undefined, args:["--disable-background-networking"]});
const button = (p, name) => p.getByRole("button", {name,exact:true});
const pair = {prompt:"two musicians, evening street", characters:[
  {prompt:"violinist, blue coat",negative:"hat"}, {prompt:"pianist, green jacket"},
]};
try {
  for (const width of [390,1366]) {
    const context = await browser.newContext({offline:true,viewport:{width,height:844},hasTouch:width<500,isMobile:width<500});
    const p = await context.newPage();
    p.setDefaultTimeout(5000);
    const errors = [];
    p.on("pageerror",e=>errors.push(e.message));
    await p.addInitScript(zip => {
      const stub = window.stub = { images:[], chats:[], answer:"" };
      window.fetch = async (url, opts) => {
        const body = JSON.parse(opts.body);
        if (url === "https://fixture.invalid/v1/chat/completions") {
          stub.chats.push(body);
          if (!body.stream) return Response.json({choices:[{message:{content:stub.answer}}]});
          const packet = text => "data: " + JSON.stringify({choices:[{delta:{content:text}}]}) + "\n\n";
          const sse = new ReadableStream({start(ctrl) {
            const emit = s => ctrl.enqueue(new TextEncoder().encode(s));
            emit(packet(stub.answer.slice(0,30)));
            emit(packet(stub.answer.slice(30)));
            stub.finish = () => {emit("data: [DONE]\n\n"); ctrl.close();};
            if (!stub.hold) stub.finish();
          }});
          return new Response(sse,{headers:{"content-type":"text/event-stream"}});
        }
        if (url === "https://fixture.invalid/ai/generate-image") {
          stub.images.push(body);
          return new Response(Uint8Array.from(zip),{headers:{"content-type":"application/zip"}});
        }
        throw Error("unexpected request");
      };
    },Array.from(image));
    await p.goto(file);
    await p.evaluate(() => {
      localStorage.setItem("nai5-interface-theme-v1",innerWidth<500?"dark":"light");
      localStorage.setItem("nai5-image-settings-v1", JSON.stringify({
        provider:"novelai", novelai:{baseUrl:"https://fixture.invalid",model:"nai-diffusion-5-full",cfg:6.5,cfgRescale:0.05},
        artistPreset:"custom:art",presets:[{id:"custom:art",name:"水彩",text:"watercolor"}]}));
      localStorage.setItem("nai5-chat-image-tool-v1","on");
    });
    await p.reload();
    await button(p,"AI 聊天").click();
    await button(p,"聊天设置").click();
    await p.getByLabel("Base URL",{exact:true}).fill("https://fixture.invalid/v1");
    await p.getByLabel("API Key",{exact:true}).fill("fixture-only");
    await button(p,"关闭弹窗").click();
    const send = async (question,answer,hold=false) => {
      await p.evaluate(v=>Object.assign(window.stub,v),{answer,hold});
      await p.getByLabel("聊天消息",{exact:true}).fill(question);
      await button(p,"发送").click();
      if (!hold) await button(p,"发送").waitFor();
    };
    const reply = p.locator("article.assistant").last();
    const card = reply.getByRole("region",{name:"生图卡片"});
    const calls = () => p.evaluate(()=>window.stub.images);
    const check = async label => {
      await reply.getByText(label,{exact:false}).first().waitFor();
      assert.equal(await card.count(),1,"expected one multi-character request card");
      assert.equal((await calls()).length,0);
    };
    await send("帮我画一张两个乐手的合照","这是双人构图：\n\n~~~json\n"+JSON.stringify(pair,null,2)+"\n~~~");
    await check("two musicians");
    assert((await p.evaluate(()=>window.stub.chats[0].messages[0].content)).includes("characters"));
    await button(card,"编辑提示词再生成").click();
    const dialog = p.getByRole("dialog",{name:"用此提示词生图"});
    await dialog.getByRole("textbox",{name:"角色 2 提示词",exact:true}).fill("pianist, orange jacket");
    await dialog.screenshot({path:out+"/"+width+"-edit.png"});
    await button(dialog,"生成图片").click();
    await dialog.getByAltText("生成图片",{exact:true}).waitFor();
    assert.equal((await calls())[0].parameters.v4_prompt.caption.char_captions[1].char_caption,"pianist, orange jacket");
    await button(dialog,"关闭弹窗").click();
    await button(p,"自动生图").click();
    const tool = "~~~image-gen\n"+JSON.stringify(pair)+"\n~~~";
    await send("生成双人同框插画",tool,true);
    await reply.locator(".chat-code").waitFor();
    assert.equal((await calls()).length,1);
    await p.evaluate(()=>window.stub.finish());
    await card.getByAltText("生成图片",{exact:true}).waitFor();
    const [,gen] = await calls();
    assert.equal(gen.input,"watercolor, two musicians, evening street");
    assert.deepEqual(gen.parameters.v4_prompt.caption.char_captions.map(c=>c.char_caption),pair.characters.map(c=>c.prompt));
    assert.deepEqual(gen.parameters.v4_negative_prompt.caption.char_captions.map(c=>c.char_caption),["hat",""]);
    assert.equal(gen.parameters.scale,6.5);
    assert.equal(gen.parameters.cfg_rescale,0.05);
    await send("画一张三人合照","**总提示词**\n~~~text\ntrio in a cafe\n~~~\n**角色 1**\n~~~text\nviolinist\n~~~\n**角色 2**\n~~~text\npianist\n~~~\n**角色 3**\n~~~text\ndrummer\n~~~");
    await button(card,"一键生成").waitFor();
    assert.equal((await calls()).length,2);
    await card.scrollIntoViewIfNeeded();
    assert(await card.evaluate(el=>el.scrollWidth <= el.clientWidth + 1));
    await card.screenshot({path:out+"/"+width+".png"});
    await button(card,"一键生成").click();
    await card.getByAltText("生成图片",{exact:true}).waitFor();
    assert.equal((await calls())[2].parameters.v4_prompt.caption.char_captions.length,3);
    await send("只写双人提示词，不要出图","~~~json\n"+JSON.stringify(pair)+"\n~~~");
    await reply.locator(".chat-code").waitFor();
    assert.equal(await card.count(),0);
    await send("画一张两个乐手的合照","这两人适合在街头演奏。");
    await button(card,"一键生成").waitFor();
    assert.equal((await calls()).length,3);
    await send("画一张月夜插画","~~~image-gen\n{\"prompt\":\"moonlight\"}\n~~~");
    await card.getByAltText("生成图片",{exact:true}).waitFor();
    const single = (await calls())[3];
    assert.equal(single.input,"watercolor, moonlight");
    assert.deepEqual(single.parameters.v4_prompt.caption.char_captions,[]);
    await send("画一张双人图",tool);
    await card.getByAltText("生成图片",{exact:true}).waitFor();
    await send("角色不变，只换背景为雪山，再画一张","~~~image-gen\n{\"prompt\":\"snowy peaks\"}\n~~~");
    await card.getByText("已沿用上轮角色提示词").waitFor();
    await card.getByAltText("生成图片",{exact:true}).waitFor();
    const snow = (await calls()).at(-1);
    assert.equal(snow.input,"watercolor, snowy peaks");
    assert.deepEqual(snow.parameters.v4_prompt.caption.char_captions,gen.parameters.v4_prompt.caption.char_captions);
    await send("只换光线，再画一次","~~~image-gen\n{\"prompt\":\"snowy peaks, dawn\"}\n~~~");
    await card.getByAltText("生成图片",{exact:true}).waitFor();
    assert.deepEqual((await calls()).at(-1).parameters.v4_negative_prompt.caption.char_captions,
      gen.parameters.v4_negative_prompt.caption.char_captions);
    await button(p,"上下文设置").click();
    await p.getByLabel("发送消息上限（含本条）").fill("1");
    await button(p,"关闭弹窗").click();
    await send("角色不变，再画一张","~~~image-gen\n{\"prompt\":\"cafe\"}\n~~~");
    await card.getByAltText("生成图片",{exact:true}).waitFor();
    assert.deepEqual((await calls()).at(-1).parameters.v4_prompt.caption.char_captions,[]);
    await p.reload();
    await button(p,"AI 聊天").click();
    await p.locator("article.assistant").nth(1).getByAltText("生成图片",{exact:true}).waitFor();
    assert.equal(await p.getByText("已沿用上轮角色提示词").count(),2);
    assert.equal((await calls()).length,0,"reload must not regenerate");
    assert.deepEqual(errors,[]);
    console.log("PASS",width,"multi-character card, edit, stream, auto once, split tags, negative intent, missing tool, reload");
    await context.close();
  }
} finally { await browser.close(); }
