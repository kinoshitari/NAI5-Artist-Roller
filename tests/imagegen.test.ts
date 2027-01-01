import { afterEach, expect, it, vi } from "vitest";
import { zipSync } from "fflate";
import { composeRollPrompt, defaults, generateImage, imageRequest, novelZip, readImagePrompt, withImageTool } from "../src/imagegen/protocol";
import { readTheme } from "../src/theme";
import { chatImagePrompt, closedImageBlock, forbidsAutoImage, keepImageCast, loadImageSettings, manualCharacterRequest, priorImageCast, stripArtistPrefix, withArtistPreset } from "../src/imagegen/protocol";
import { reviewImage, revision } from "../src/imagegen/iteration";
import { configureModel } from "../src/chat/model-library";
import { newProvider } from "../src/chat/providers";

const png = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2bkAAAAASUVORK5CYII=", "base64"));
const fixture = vi.hoisted(() => ({ native: false, request: vi.fn() }));
vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => fixture.native },
  CapacitorHttp: { request: fixture.request },
  registerPlugin: () => ({}),
}));
afterEach(() => { fixture.native = false; fixture.request.mockReset(); vi.unstubAllGlobals(); });

it("OpenAI 只在显式配置后发送 response_format，兼容 GPT Image 和 DALL-E 风格接口", () => {
  const smart = imageRequest(defaults, { prompt: " White cat ", negative: "blur" }, 1);
  expect(smart.wire.url).toBe("https://api.openai.com/v1/images/generations");
  expect(smart.wire.body).toEqual({ model: "gpt-image-1", prompt: "White cat\n\nAvoid: blur", size: "1024x1024", n: 1 });
  expect(imageRequest({ ...defaults, openai: { ...defaults.openai, format: "url", model: "dall-e-3" } }, { prompt: "cat" }, 1).wire.body)
    .toMatchObject({ response_format: "url", model: "dall-e-3" });
});

it("从 OpenAI 兼容接口接收 Base64 或单独下载图片 URL，不向 URL 转发密钥", async () => {
  const settings = { ...defaults, openai: { ...defaults.openai, apiKey: "fixture-not-real" } };
  const b64 = Buffer.from(png).toString("base64");
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ data: [{ b64_json: b64 }] }))
    .mockResolvedValueOnce(Response.json({ data: [{ url: "https://cdn.example.test/result.png" }] }))
    .mockResolvedValueOnce(new Response(png));
  vi.stubGlobal("fetch", fetcher);
  for (let i = 0; i < 2; i++) {
    const result = await generateImage(settings, { prompt: "cat" });
    expect(result.blob.type).toBe("image/png");
    expect(new Uint8Array(await result.blob.arrayBuffer())).toEqual(png);
  }
  expect(fetcher.mock.calls[2]).toEqual(["https://cdn.example.test/result.png", expect.objectContaining({ method: "GET", headers: {}, credentials: "omit" })]);
});

it("NovelAI V4.5 正负提示词和采样参数准确进入 ZIP 接口，V5 采用参数版本 4", () => {
  const settings = { ...defaults, provider: "novelai" as const };
  const { wire } = imageRequest(settings, { prompt: "cat", negative: "blur" }, 42);
  expect(wire).toMatchObject({ url: "https://image.novelai.net/ai/generate-image", responseType: "bytes",
    body: { input: "cat", action: "generate", model: "nai-diffusion-4-5-full",
      parameters: { params_version: 3, width: 832, height: 1216, steps: 28, scale: 5, seed: 42,
        v4_prompt: { caption: { base_caption: "cat", char_captions: [] } },
        v4_negative_prompt: { caption: { base_caption: "blur", char_captions: [] } } } } });
  expect(imageRequest({ ...settings, novelai: { ...settings.novelai, model: "nai-diffusion-5-full" } }, { prompt: "cat" }, 1).wire.body)
    .toMatchObject({ parameters: { params_version: 4 } });
  expect(() => imageRequest(settings, { prompt: "cat", size: "833×1216" }, 1)).toThrow(/64 的倍数/);
  expect(() => novelZip(zipSync({ "note.txt": png }))).toThrow(/没有/);
  expect(() => novelZip(zipSync({ "fake.png": new Uint8Array(12) }))).toThrow(/未返回/);
  expect(novelZip(zipSync({ "note.txt": new Uint8Array(1), "image_0.png": png })).type).toBe("image/png");
});

it("原生 HTTP 解码 201 Base64 ZIP，JSON 与 HTTP 错误不误当二进制", async () => {
  fixture.native = true;
  fixture.request.mockResolvedValueOnce({ data: Buffer.from(zipSync({ "image_0.png": png })).toString("base64"), status: 201, headers: { "Content-Type": "application/zip" } })
    .mockResolvedValueOnce({ data: { data: [{ b64_json: Buffer.from(png).toString("base64") }] }, status: 200, headers: { "Content-Type": "application/json" } })
    .mockResolvedValueOnce({ data: "Access denied", status: 403, headers: { "Content-Type": "text/plain" } });
  const settings = { ...defaults, provider: "novelai" as const };
  const result = await generateImage(settings, { prompt: "cat" });
  expect(new Uint8Array(await result.blob.arrayBuffer())).toEqual(png);
  expect(fixture.request.mock.calls[0][0]).toMatchObject({ responseType: "arraybuffer", method: "POST" });
  await expect(generateImage(defaults, { prompt: "cat" })).resolves.toMatchObject({ blob: expect.any(Blob) });
  await expect(generateImage(settings, { prompt: "cat" })).rejects.toThrow(/HTTP 403/);
});

it("对话开关、提示词协议与调配台拼接采用同一输入结构", () => {
  expect(withImageTool("用户原有系统提示", false)).toBe("用户原有系统提示");
  expect(withImageTool("用户原有系统提示", true)).toContain("image-gen");
  expect(readImagePrompt(" 雨后街道 ")).toEqual({ prompt: "雨后街道" });
  expect(readImagePrompt('{"prompt":"雨后街道","size":"832×1216","negative":"blur"}')).toMatchObject({ prompt: "雨后街道", size: "832×1216", negative: "blur" });
  expect(readImagePrompt('{"prompt":"雨后街道","apiKey":"ignore"}')).not.toHaveProperty("apiKey");
  expect(() => readImagePrompt('{"size":"malformed"}')).toThrow(/需要 prompt/);
  expect(composeRollPrompt(" 雨后白猫 ", { artists: "A", combined: "A, high quality, year 2025" })).toEqual({
    artists: "A", prompt: "A, high quality, year 2025, 雨后白猫",
  });
});
it("显式保存现代主题，老用户和无法识别的值仍用 RimWorld", () => {
  expect(["light", "dark", "rimworld", "solarized", null].map(readTheme))
    .toEqual(["light", "dark", "rimworld", "rimworld", "rimworld"]);
});

it("旧生图设置保留 CFG 并迁移缩放值；测试提示词与命名预设原样恢复", () => {
  const saved = { provider: "novelai", novelai: { cfg: 6.5 } };
  const getItem = vi.fn(() => JSON.stringify(saved));
  vi.stubGlobal("localStorage", { getItem });
  const migrated = loadImageSettings();
  expect(migrated.novelai).toMatchObject({ cfg: 6.5, cfgRescale: 0 });
  expect(migrated.presets).toEqual([]);
  const settings = { ...migrated, testPrompt: "白猫\n月光", artistPreset: "custom:1",
    presets: [{ id: "custom:1", name: "水彩", text: "watercolor" }] };
  getItem.mockReturnValue(JSON.stringify(settings));
  expect(loadImageSettings()).toEqual(settings);
  getItem.mockReturnValue(JSON.stringify({ ...settings, testPrompt: "" }));
  expect(loadImageSettings().testPrompt).toBe("");
});

it("模型只覆盖本轮指定的 NovelAI 参数，保留零值且不污染下一次请求", () => {
  const saved = { ...defaults, provider: "novelai" as const, novelai: { ...defaults.novelai, cfg: 6.5, cfgRescale: 0.05 } };
  const text = '{"prompt":"moon","scale":7.2,"cfg_rescale":0,"steps":21}';
  for (const [question, scale, rescale, steps] of [
    ["来一张月夜插画",6.5,0.05,28], ["只把缩放引导值设成 0",6.5,0,28],
    ["CFG 7.2",7.2,0.05,28], ["用 21 步",6.5,0.05,21], ["自动调参",7.2,0,21],
    ["下一张也画月亮",6.5,0.05,28],
  ] as const) {
    const { wire, params } = imageRequest(saved, chatImagePrompt(text, question));
    expect(wire.body).toMatchObject({ parameters: { scale, cfg_rescale: rescale, steps } });
    expect(params).toMatchObject({ cfg: scale, cfgRescale: rescale, steps });
  }
  expect(() => readImagePrompt('{"prompt":"moon","cfg_rescale":1.1}')).toThrow(/缩放引导值/);
  expect(() => readImagePrompt('{"prompt":"moon","scale":"0.4"}')).toThrow(/提示词引导值/);
  expect(imageRequest(defaults, readImagePrompt(text)).wire.body).toEqual({ model:"gpt-image-1", prompt:"moon", size:"1024x1024", n:1 });
  const profile = { ...saved.novelai, apiKey:"fixture-only" };
  const system = withImageTool("", true, true, profile);
  expect(system).toContain("cfg_rescale");
  expect(system).not.toContain("fixture-only");
});

it("画师预设不重复附加，缺失时停止而不悄悄换串", () => {
  const choices = [{ id: "artists", name: "当前画师", text: "  1.0::ink :: " }];
  const input = { prompt:"{{a cat}}", cfgRescale: 0.03 };
  const composed = withArtistPreset(input, "artists", choices);
  expect(composed).toEqual({ prompt:"1.0::ink ::, {{a cat}}", artists: "1.0::ink ::", cfgRescale: 0.03 });
  expect(withArtistPreset({prompt:"a cat, 1.0::ink ::, outdoors"}, "artists", choices).prompt).toBe("1.0::ink ::, a cat, outdoors");
  expect(composeRollPrompt("pink", { artists:"ink", combined:"ink" }).prompt).toBe("ink, pink");
  expect(composeRollPrompt("  ", { artists:"A", combined:"A, shade" }).prompt).toBe("A, shade");
  expect(withArtistPreset(composed, "artists", choices)).toEqual(composed);
  expect(withArtistPreset(input, "", choices)).toEqual(input);
  expect(() => withArtistPreset(input, "deleted", choices)).toThrow(/不可用/);
  expect(readImagePrompt("{{a cat}}")).toEqual({ prompt:"{{a cat}}" });
});

it("自动生图只接受闭合且标记正确的代码块", () => {
  expect(forbidsAutoImage("不要生图，只写提示词")).toBe(true);
  expect(forbidsAutoImage("直接生图，不要文字")).toBe(false);
  expect(() => readImagePrompt('{prompt:"invalid"}')).toThrow(/JSON/);
  expect(closedImageBlock("~~~image-gen\nnight\n~~~")).toBe(true);
  expect(closedImageBlock("```image-gen\r\nnight\r\n```")).toBe(true);
  for (const s of ["~~~text\nnight\n~~~","~~~image-gen\nnight","~~~~image-gen\nnight\n~~~","~~~image-gen\nnight\n```"])
    expect(closedImageBlock(s)).toBe(false);
});

it("同框角色只生成一张，按顺序保留正负提示词，预设只放在主画面开头", () => {
  const input = withArtistPreset(readImagePrompt(JSON.stringify({
    base_prompt:"street, two people", negative_prompt:"blur",
    character_prompts:["left, red scarf",{prompt:"right, blue scarf",uc:"glasses",apiKey:"ignored"}],
  })), "a", [{id:"a", name:"ink", text:"ink"}]);
  for (const model of ["nai-diffusion-4-5-full","nai-diffusion-5-full"]) {
    const settings = {...defaults, provider:"novelai" as const, novelai:{...defaults.novelai,model}};
    const {wire} = imageRequest(settings, input, 7);
    expect(wire.body).toMatchObject({
      input:"ink, street, two people", parameters:{n_samples:1,
        v4_prompt:{caption:{base_caption:"ink, street, two people",
          char_captions:[{char_caption:"left, red scarf"},{char_caption:"right, blue scarf"}]}},
        v4_negative_prompt:{caption:{base_caption:"blur",
          char_captions:[{char_caption:""},{char_caption:"glasses"}]}},
      },
    });
    expect(JSON.stringify(wire)).not.toContain("ignored");
    expect(readImagePrompt(JSON.stringify(wire.body))).toMatchObject({
      prompt:input.prompt, characters:input.characters, negative:"blur",
    });
  }
  const combined = "ink, street, two people\nCharacter 1: left, red scarf\nCharacter 2: right, blue scarf (avoid: glasses)";
  expect(imageRequest(defaults,input).wire.body).toMatchObject({prompt:combined + "\n\nAvoid: blur", n:1});
  const legacy = {...defaults, provider:"novelai" as const, novelai:{...defaults.novelai,model:"nai-diffusion-3"}};
  expect(imageRequest(legacy,input).wire.body).toMatchObject({input:combined});
});

it("角色字段错误时指出对应角色；总长度限制也包含每个角色", () => {
  expect(() => readImagePrompt('{"prompt":"pair","characters":["A",{}]}')).toThrow(/角色 2/);
  expect(() => readImagePrompt('{"prompt":"pair","characters":"wrong"}')).toThrow(/characters/);
  expect(() => imageRequest(defaults,{prompt:"pair",characters:[{prompt:"A",negative:"x".repeat(12000)}]})).toThrow(/12,000/);
  expect(readImagePrompt('{"characters":["violinist","pianist"]}')).toMatchObject({prompt:"2 characters"});
});

it("续画只继承当前分支有效上下文内的完整角色，换人、截断或中断不能沿用", () => {
  expect(keepImageCast("角色保持不变，只换背景")).toBe(true);
  expect(keepImageCast("换人，改成单人图")).toBe(false);
  const source = {role:"assistant",text:'~~~image-gen\n{"prompt":"pair","characters":["A","B"]}\n~~~'};
  const question = {role:"user",text:"只换背景"};
  const history = [source,question];
  const sent = history.map(t=>({role:t.role,content:t.text}));
  expect(priorImageCast(history,0,sent)).toEqual([{prompt:"A"},{prompt:"B"}]);
  expect(priorImageCast(history,0,sent.slice(1))).toBeUndefined();
  expect(priorImageCast(history,0,[{...sent[0],content:"〔中间略〕"},sent[1]])).toBeUndefined();
  expect(priorImageCast([{...source,interrupted:true}],0)).toBeUndefined();
  expect(priorImageCast([{...source,text:source.text.slice(0,-3)}],0)).toBeUndefined();
});

it("分段、JSON 和助手漏标的多角色请求可手动确认，不重复补卡或把讨论当成生成", () => {
  const question = "请画一张双人合照";
  const text = "### Base Prompt\n\nbridge, snow\n\n**角色 A**：red scarf\n【角色 B】blue scarf\n负面提示词：blur";
  const recovered = manualCharacterRequest(text, question);
  expect(readImagePrompt(recovered!.text)).toEqual({prompt:"bridge, snow",negative:"blur",
    characters:[{prompt:"red scarf"},{prompt:"blue scarf"}]});
  expect(readImagePrompt("角色一（左侧）：red scarf\n角色二（右侧）：blue scarf").characters)
    .toEqual([{prompt:"左侧, red scarf"},{prompt:"右侧, blue scarf"}]);
  const json = '{"prompt":"group","characters":["blue","green"]}';
  expect(manualCharacterRequest("~~~json\n"+json+"\n~~~","直接出图")?.text).toBe(json);
  expect(manualCharacterRequest("~~~image-gen\n"+json+"\n~~~",question)).toBeUndefined();
  expect(manualCharacterRequest("没有工具块",question)?.text).toBe(JSON.stringify({prompt:question}));
  for (const q of ["帮我写一段普通代码","只写双人提示词","不要生成双人图","多角色生图怎么设置？"])
    expect(manualCharacterRequest(text,q)).toBeUndefined();
  expect(manualCharacterRequest("普通回复","画一只猫")).toBeUndefined();
});

it("多轮改图不会重复叠加画师串，即使模型微调了空格、小数或权重", () => {
  const presetText = "1.2::artist:caisan ::, 0.70::artist:dkclaus ::, masterpiece, best quality";
  const choices = [{ id: "p1", name: "测试画师串", text: presetText }];
  const r1 = withArtistPreset({ prompt: "1girl, blue dress" }, "p1", choices);
  expect(r1.prompt).toBe(presetText + ", 1girl, blue dress");

  const echoed = "1.2::artist:caisan::, 0.7::artist:dkclaus::, 1.1::artist:caisan ::, masterpiece, best quality, 1girl, blue dress, dramatic rain";
  const r2 = withArtistPreset({ prompt: echoed, artists: presetText }, "p1", choices);
  expect(r2.prompt).toBe(presetText + ", 1girl, blue dress, dramatic rain");
  expect(r2.prompt.match(/artist:caisan/gi)?.length).toBe(1);
  expect(r2.prompt.match(/artist:dkclaus/gi)?.length).toBe(1);

  expect(stripArtistPrefix("pink hair, ink, cat", "ink")).toBe("pink hair, cat");
  expect(stripArtistPrefix("月与海，单色极简插画", "1.0::artist:a ::")).toBe("月与海，单色极简插画");
  expect(composeRollPrompt("月与海，单色极简插画", { artists: "A", combined: "A, best quality" }).prompt)
    .toBe("A, best quality, 月与海，单色极简插画");
});

it("看图改图携带对话上下文与历史轮次，并将画师前缀独立隔离不重复叠加", async () => {
  const presetText = "1.2::artist:caisan ::, 0.70::artist:dkclaus ::";
  const provider = configureModel({ ...newProvider("openai"), apiKey: "k", model: "vision-test" }, { vision: true });
  const blob = new Blob([png], { type: "image/png" });
  const image = {
    id: "img-1",
    scope: "chat:s:n",
    created: Date.now(),
    blob,
    input: { prompt: presetText + ", 1girl, lantern", artists: presetText },
    params: { provider: "novelai" as const, model: "nai-diffusion-5-full", size: "832x1216", negative: "lowres" },
    iteration: { round: 1, total: 3, note: "初版" },
  };
  let captured: any;
  vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
    captured = JSON.parse(String(init?.body));
    const reply = JSON.stringify({
      note: "已按上文约定保留红灯笼并加强雨夜反光",
      prompt: "1.2::artist:caisan::, 0.7::artist:dkclaus::, 1girl, red lantern, wet street reflections",
      negative: "lowres, fog",
    });
    return new Response("data: " + JSON.stringify({ choices: [{ delta: { content: reply } }] }) + "\n\ndata: [DONE]\n\n", {
      headers: { "content-type": "text/event-stream" },
    });
  }));
  const out = await reviewImage(
    {
      provider,
      goal: "加强雨夜地面反光",
      originalGoal: "画一位提着红灯笼的少女，编号青桦09",
      rounds: 3,
      context: [
        { role: "user", text: "约定：主角提红灯笼，编号青桦09，保持冷静神情。" },
        { role: "assistant", text: "明白，已记录红灯笼与青桦09设定。" },
      ],
      roundHistory: [{ round: 1, prompt: image.input.prompt, negative: "lowres", note: "初版" }],
    },
    image,
    new AbortController().signal,
  );
  expect(captured.messages.some((m: any) => typeof m.content === "string" && m.content.includes("青桦09"))).toBe(true);
  const reviewPayload = JSON.parse(captured.messages.at(-1).content.find((p: any) => p.type === "text").text);
  expect(reviewPayload.originalGoal).toContain("青桦09");
  expect(reviewPayload.goal).toBe("加强雨夜地面反光");
  expect(reviewPayload.lockedArtistPrefix).toBe(presetText);
  expect(reviewPayload.prompt).toBe("1girl, lantern");
  expect(reviewPayload.previousRounds).toHaveLength(1);
  expect(out.next?.prompt).toBe(presetText + ", 1girl, red lantern, wet street reflections");
  expect(out.next?.prompt.match(/artist:caisan/gi)?.length).toBe(1);

  const direct = revision(JSON.stringify({
    note: "修正光线",
    prompt: presetText + ", " + presetText + ", 1girl, sunset",
  }), image);
  expect(direct.next?.prompt).toBe(presetText + ", 1girl, sunset");
});
