// Exercise the built workbench against local, credential-free model/search fixtures.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright";
import { preview } from "vite";
import { strToU8, zipSync } from "fflate";
const out = process.env.NAI5_CHAT_QA_DIR || path.join(tmpdir(), "nai5-chat-qa");
await mkdir(out, { recursive: true });
const calls = [];
const codeText =
  "soft rim light, three-quarter view, warm ochre, deep ink shadows, fine brushwork, dark neutral background\n  preserve edges & highlights\n\nlow angle  ";
const renderedReply = [
  "再对照线条与色彩的变化。",
  "",
  "### 完整提示词",
  "",
  "```text",
  codeText,
  "```",
  "",
  "| 画面 | 英文 |",
  "| --- | --- |",
  "| 轮廓光 | `rim light` |",
  "",
  "```json",
  '{"seed": 42}',
  "```",
].join("\n");
let firstOutput;
const readyToThink = new Promise((resolve) => {
  firstOutput = resolve;
});
let sentFirst = false;
let directoryReads = 0;
let mockRequestLimit = Infinity;
let continuationFault;
let searchRequests = 0;
const reasoningNote = "先比较路灯和橱窗的色温，再检查湿地上的投影方向。";
const summaryItem = { type: "reasoning", summary: [{ type: "summary_text", text: reasoningNote }] };
let finishSummaryReply;
let failSearch = false,
  release;
const mock = createServer(async (req, res) => {
  if (req.url === "/v1/models") {
    res.writeHead(200, { "Content-Type": "application/json" });
    directoryReads++;
    const ids = ["studio-test", "studio-vision"];
    if (directoryReads > 1) ids.push("studio-new");
    res.end(JSON.stringify({ data: ids.map((id) => ({ id })) }));
    return;
  }
  if (req.url.startsWith("/search")) {
    searchRequests++;
    res.writeHead(failSearch ? 503 : 200, {
      "Content-Type": "application/json",
    });
    res.end(
      JSON.stringify({
        results: [
          {
            title: "本地检索样例",
            url: "https://example.org/reference",
            content: "这是一段检索资料。",
          },
        ],
      }),
    );
    return;
  }
  if (!["/v1/chat/completions", "/v1/responses"].includes(req.url)) {
    res.writeHead(404);
    res.end();
    return;
  }
  let body = "";
  for await (const part of req) body += part;
  const data = JSON.parse(body);
  calls.push(data);
  if (data.previous_response_id && continuationFault) {
    const code = continuationFault;
    continuationFault = undefined;
    res.writeHead(code === "previous_response_not_found" ? 400 : 502, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { code } }));
    return;
  }
  if (Buffer.byteLength(body) > mockRequestLimit) {
    res.writeHead(413);
    res.end();
    return;
  }
  if (!data.stream) {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify(
        req.url === "/v1/responses"
          ? {
              status: "completed", id: "fixture-" + calls.length, service_tier: "default",
              output_text: "已收到这轮消息",
              ...(data.reasoning?.summary === "auto" ? { output: [summaryItem] } : {}),
              usage: {
                input_tokens: 19,
                output_tokens: 4,
                total_tokens: 23,
                input_tokens_details: { cached_tokens: 0 },
              },
            }
          : { choices: [{ message: { content: "连接成功" } }] },
      ),
    );
    return;
  }
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.flushHeaders();
  if ((data.input ?? data.messages)?.at(-1)?.content === "只回复 OK。") {
    const events = req.url === "/v1/responses"
      ? [{ type: "response.output_text.delta", delta: "OK" }, { type: "response.completed", response: {} }]
      : [{ choices: [{ delta: { content: "OK" } }] }, "[DONE]"];
    res.end(events.map(e => "data: " + (typeof e === "string" ? e : JSON.stringify(e)) + "\n\n").join(""));
    return;
  }
  if (req.url === "/v1/responses" && data.reasoning?.summary === "auto") {
    const send = (event) => res.write("data: " + JSON.stringify(event) + "\n\n");
    send({ type: "response.reasoning_summary_text.delta", output_index: 0, summary_index: 0, delta: reasoningNote });
    finishSummaryReply = () => {
      send({ type: "response.output_text.delta", delta: "用暖色路灯作主光，橱窗的冷光作补光。" });
      send({ type: "response.completed", response: { output: [summaryItem] } });
      res.end();
    };
    return;
  }
  const frame = (content) =>
    "data: " + JSON.stringify({ choices: [{ delta: { content } }] }) + "\n\n";
  const begin = () => res.write(frame("可以先保留主画师，"));
  if (!sentFirst) {
    sentFirst = true;
    firstOutput(begin);
  } else begin();
  release = () => {
    const usage = {
      prompt_tokens: 32010,
      completion_tokens: 3601,
      total_tokens: 35611,
      prompt_tokens_details: { cached_tokens: 28928 },
    };
    res.end(
      frame(renderedReply) +
        "data: " +
        JSON.stringify({ choices: [], usage }) +
        "\n\ndata: [DONE]\n\n",
    );
  };
});
let web, browser, page;
try {
  await new Promise((resolve) => mock.listen(0, "127.0.0.1", resolve));
  const api = "http://127.0.0.1:" + mock.address().port;
  web = await preview({ preview: { host: "127.0.0.1", port: 0 } });
  browser = await chromium.launch({
    headless: true,
    ...(process.env.NAI5_BROWSER_EXECUTABLE
      ? { executablePath: process.env.NAI5_BROWSER_EXECUTABLE }
      : {}),
  });
  page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  page.setDefaultTimeout(6500);
  const errors = [];
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (value) => {
          window.__testClipboard = value;
        },
      },
    });
  });
  page.on("pageerror", (err) => errors.push(err.message));
  const btn = (name) => page.getByRole("button", { name, exact: true }),
    label = (name) => page.getByLabel(name, { exact: true });
  const state = () =>
    page.evaluate(() =>
      JSON.parse(localStorage.getItem("nai5-artist-roller-chat-v1")),
    );
  await page.goto("http://127.0.0.1:" + web.httpServer.address().port);
  await page.waitForFunction(
    () => !!localStorage.getItem("nai5-artist-roller-v1"),
  );
  const roller = await page.evaluate(() =>
    localStorage.getItem("nai5-artist-roller-v1"),
  );
  await btn("AI 聊天").click();
  await page.screenshot({ path: path.join(out, "desktop-empty.png") });
  const originalHeight = (await label("聊天消息").boundingBox()).height;
  const grip = label("调整输入区高度");
  const gripBox = await grip.boundingBox();
  await page.mouse.move(gripBox.x + gripBox.width / 2, gripBox.y + 5);
  await page.mouse.down();
  await page.mouse.move(gripBox.x + gripBox.width / 2, gripBox.y - 90, {
    steps: 4,
  });
  await page.mouse.up();
  assert((await label("聊天消息").boundingBox()).height > originalHeight + 65);
  await grip.press("Home");
  await btn("聊天设置").click();
  await label("Base URL").fill(api + "/v1");
  await label("API Key").fill("fixture-only");
  await btn("拉取模型").click();
  await label("可用模型").selectOption("studio-test");
  await btn("测试连接").click();
  await page.getByText("流式连接成功，模型已回应", { exact: true }).waitFor();
  assert.equal(calls.at(-1).stream, true);
  await btn("检索").click();
  await label("当前检索供应商").selectOption({ label: "SearXNG" });
  await label("URL 模板").fill(api + "/search?q={{query}}");
  await btn("测试检索").click();
  await page.getByText(/检索成功 · 1 条/).waitFor();
  await page
    .getByRole("navigation", { name: "聊天设置分类" })
    .getByText("提示词")
    .click();
  await label("系统提示词").fill("画师：{{artists}}");
  await btn("关闭弹窗").click();
  await btn("联网检索").click();
  await btn("画师串").click();
  const inserted = await label("聊天消息").inputValue();
  assert(inserted.length);
  await label("聊天消息").fill("请对比这组画师的搭配。");
  await btn("发送").click();
  const startFirstReply = await readyToThink;
  await page.waitForFunction(() =>
    /正在思考 · (?:0\.[1-9]|[1-9])/.test(
      document.querySelector(".chat-live-time")?.textContent || "",
    ),
  );
  startFirstReply();
  await page.getByText("可以先保留主画师，", { exact: true }).waitFor();
  await page.getByText(/正在输出 ·/).waitFor();
  assert.equal(calls.at(-1).stream_options.include_usage, true);
  assert(calls.at(-1).messages.at(-1).content.includes("本地检索样例"));
  assert(calls.at(-1).messages[0].content.startsWith("画师：" + inserted));
  release();
  await page
    .locator("article.assistant .chat-message-text")
    .filter({ hasText: "线条与色彩" })
    .waitFor();
  const receipt = page.getByLabel("本次回复统计").first();
  await receipt.getByText(/35,611 tokens · 缓存命中 28,928/).waitFor();
  const node = Object.values((await state()).sessions[0].nodes).find(
    (n) => n.role === "assistant",
  );
  assert(
    node.stats.firstTextMs >= 100 &&
      node.stats.elapsedMs >= node.stats.firstTextMs,
  );
  assert.equal(node.stats.usage.total, 35611);
  const block = page.getByRole("region", { name: "TEXT 代码块" }).first();
  await block.getByRole("button", { name: "复制代码" }).click();
  assert.equal(await page.evaluate(() => window.__testClipboard), codeText);
  await page
    .getByRole("region", { name: "JSON 代码块" })
    .first()
    .getByRole("button", { name: "复制代码" })
    .click();
  assert.equal(
    await page.evaluate(() => window.__testClipboard),
    '{"seed": 42}',
  );
  await block.getByRole("button", { name: "代码自动换行" }).click();
  await block.getByRole("button", { name: "收起代码" }).click();
  assert.equal(await block.locator("pre").count(), 0);
  await block.getByRole("button", { name: "展开代码" }).click();
  await page.locator(".chat-markdown table").first().waitFor();
  await page.screenshot({ path: path.join(out, "reply-usage-code.png") });
  await page.getByText("检索来源 · 1").click();
  await page.getByRole("link", { name: "[1] 本地检索样例" }).waitFor();
  await label("第 1 条消息操作").click();
  await btn("从此建新分支").click();
  await label("名称").fill("配色对照");
  await btn("建立分支").click();
  assert.equal((await state()).sessions[0].branches.length, 2);
  await label("聊天消息").fill("另一个问题");
  await btn("发送").click();
  await page.getByText("可以先保留主画师，", { exact: true }).waitFor();
  await btn("停止生成").click();
  await page.getByText("未完成", { exact: true }).waitFor();
  await page.getByText("用量未返回", { exact: true }).waitFor();
  await page.screenshot({ path: path.join(out, "desktop-branch.png") });
  await label("第 1 条消息操作").click();
  await btn("回滚到此").click();
  assert.equal(await page.locator("article").count(), 1);
  await btn("撤销").click();
  assert.equal(await page.locator("article").count(), 3);
  failSearch = true;
  await label("聊天消息").fill("只使用会话历史");
  await btn("发送").click();
  await btn("关闭检索并重试").click();
  await page.getByText("可以先保留主画师，", { exact: true }).last().waitFor();
  release();
  await btn("停止生成").waitFor({ state: "hidden" });
  assert.equal(
    await page.evaluate(
      () => localStorage.getItem("nai5-artist-roller-v1") === null,
    ),
    false,
  );
  assert(
    await page.evaluate(
      (original) => localStorage.getItem("nai5-artist-roller-v1") === original,
      roller,
    ),
    "Chat must not alter the original roller state",
  );
  await page.reload();
  await btn("AI 聊天").click();
  assert.equal((await state()).sessions[0].branches.length, 2);
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: width === 360 ? 800 : 844 });
    const overflow = () =>
      page.evaluate(() => document.documentElement.scrollWidth);
    assert((await overflow()) <= width, "聊天页面横向溢出");
    await btn("会话与分支").click();
    await page.screenshot({ path: path.join(out, "drawer-" + width + ".png") });
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "主线", exact: true })
      .click();
    await page.screenshot({ path: path.join(out, "chat-" + width + ".png") });
    assert((await overflow()) <= width, "长代码及用量统计造成溢出");
    await page
      .getByText(/35,611 tokens · 缓存命中 28,928/)
      .first()
      .waitFor();
    for (const b of await page
      .locator(".chat-header button:visible,.chat-compose button:visible")
      .all()) {
      const rect = await b.boundingBox();
      assert(
        rect.height >= 44 && rect.width >= 44,
        "触控尺寸：" + (await b.innerText()),
      );
    }
    await btn("聊天设置").click();
    await page.screenshot({
      path: path.join(out, "settings-" + width + ".png"),
    });
    await btn("关闭弹窗").click();
    await btn("画师调配台").click();
    assert((await overflow()) <= width);
    assert(await page.getByRole("group", { name: "工作区" }).isVisible());
    await btn("AI 聊天").click();
  }
  const before = JSON.parse(roller),
    after = await page.evaluate(() =>
      JSON.parse(localStorage.getItem("nai5-artist-roller-v1")),
    );
  for (const key of [
    "formatVersion",
    "result",
    "settings",
    "history",
    "catalogSnapshot",
  ])
    assert.deepEqual(after[key], before[key], key + " changed");
  await page.setViewportSize({ width: 1366, height: 768 });
  await btn("新建会话").click();
  await btn("聊天设置").click();
  await label("接口协议").selectOption("openai-responses");
  await label("可用模型").selectOption("studio-vision");
  await label("支持视觉").check();
  await label("推理摘要").check();
  await label("思考深度").selectOption("high");
  await label("流式输出").uncheck();
  await label("模型 ID").fill("studio-manual");
  await btn("添加模型").click();
  assert.equal(await label("可用模型").inputValue(), "studio-manual");
  assert.equal(await label("支持视觉").isChecked(), false);
  assert.equal(await label("推理摘要").isChecked(), false);
  await label("可用模型").selectOption("studio-test");
  await btn("关闭弹窗").click();
  const picker = () => page.getByRole("dialog", { name: "选择聊天模型" });
  const choose = async (id) => {
    await btn("切换聊天模型").click();
    await picker()
      .getByRole("button", { name: new RegExp("^" + id + "\\b") })
      .click();
  };
  await btn("切换聊天模型").click();
  await picker().getByRole("button", { name: "拉取模型" }).click();
  await picker().getByRole("button", { name: "studio-new" }).waitFor();
  await label("搜索模型").fill("studio-v");
  assert.equal(await picker().locator(".chat-model-option").count(), 1);
  await label("搜索模型").press("Escape");
  const imageFile = {
    name: "参考色板.png",
    mimeType: "image/png",
    buffer: await readFile("web/icon-192.png"),
  };
  const textFile = {
    name: "配色.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("样本：琥珀色和石墨灰。"),
  };
  const docx = {
    name: "分镜.docx",
    mimeType:
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer: Buffer.from(
      zipSync({
        "word/document.xml": strToU8(
          '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>逆光下的轮廓</w:t></w:r></w:p></w:body></w:document>',
        ),
      }),
    ),
  };
  const compose = page.locator(".chat-compose");
  const chooser = page.waitForEvent("filechooser");
  await btn("添加文件或图片").click();
  await (await chooser).setFiles([imageFile, textFile, docx]);
  await compose.getByText(/图片和 PDF 需要视觉模型/).waitFor();
  assert.equal(await btn("发送").isEnabled(), false);
  await btn("切换聊天模型").click();
  await page.screenshot({ path: path.join(out, "models-and-attachments.png") });
  await picker()
    .getByRole("button", { name: /^studio-vision/ })
    .click();
  assert.equal(await label("快捷切换思考深度").inputValue(), "high");
  await compose.getByRole("button", { name: "查看附件 分镜.docx" }).click();
  await page
    .getByRole("dialog", { name: "分镜.docx" })
    .getByText("逆光下的轮廓")
    .waitFor();
  await btn("关闭弹窗").click();
  await page.setViewportSize({ width: 360, height: 800 });
  await btn("切换聊天模型").click();
  await page.screenshot({
    path: path.join(out, "models-and-attachments-360.png"),
  });
  const menuBox = await picker().boundingBox();
  assert(menuBox.x >= 0 && menuBox.x + menuBox.width <= 360 && menuBox.y >= 0);
  await label("搜索模型").press("Escape");
  assert(await btn("发送").isEnabled(), "允许只发附件");
  await page.screenshot({ path: path.join(out, "attachments-360.png") });
  await btn("发送").click();
  await page.locator("article.assistant").getByText("已收到这轮消息").waitFor();
  const received = calls.at(-1);
  await page
    .getByLabel("本次回复统计")
    .getByText(/23 tokens · 缓存命中 0/)
    .waitFor();
  assert.equal(
    await page
      .getByLabel("本次回复统计")
      .getByText(/首字等待/)
      .count(),
    0,
  );
  assert.equal(received.model, "studio-vision");
  assert.equal(received.reasoning.effort, "high");
  assert.equal(received.reasoning.summary, "auto");
  const savedSummary = page.locator("article.assistant .chat-reasoning").last();
  assert.equal(await savedSummary.getAttribute("open"), null);
  await savedSummary.locator("summary").click();
  await savedSummary.getByText(reasoningNote).waitFor();
  assert.equal(await savedSummary.locator("summary small").count(), 0);
  assert(
    received.input[0].content.some(
      (p) =>
        p.image_url ===
        "data:image/png;base64," + imageFile.buffer.toString("base64"),
    ),
  );
  assert(JSON.stringify(received.input).includes("逆光下的轮廓"));
  assert(JSON.stringify(received.input).includes("琥珀色"));
  await page.reload();
  await btn("AI 聊天").click();
  await page.locator("article.user .chat-file-open img").waitFor();
  await btn("查看附件 配色.md").click();
  await page
    .getByRole("dialog", { name: "配色.md" })
    .getByText(/琥珀色/)
    .waitFor();
  await btn("关闭弹窗").click();
  await choose("studio-test");
  assert.equal(await label("快捷切换思考深度").inputValue(), "");
  await label("聊天消息").fill("根据笔记继续");
  await btn("发送").click();
  await page.waitForFunction(
    () =>
      document.querySelectorAll("article.assistant .chat-turn").length === 2,
  );
  assert.equal(calls.at(-1).model, "studio-test");
  assert(!JSON.stringify(calls.at(-1).input).includes(reasoningNote));
  assert(!JSON.stringify(calls.at(-1).input).includes("base64,"));
  assert(JSON.stringify(calls.at(-1).input).includes("琥珀色"));
  await page.setViewportSize({ width: 1366, height: 768 });
  await btn("聊天设置").click();
  await btn("备份").click();
  const downloading = page.waitForEvent("download");
  await btn("导出聊天备份").click();
  const backup = await readFile(await (await downloading).path(), "utf8");
  assert(!backup.includes("fixture-only"));
  assert(
    Object.values(JSON.parse(backup).attachmentData).includes(
      imageFile.buffer.toString("base64"),
    ),
  );
  await label("导入聊天备份").setInputFiles({
    name: "chat.json",
    mimeType: "application/json",
    buffer: Buffer.from(backup),
  });
  await btn("确认恢复").click();
  await btn("查看附件 分镜.docx").click();
  await page
    .getByRole("dialog", { name: "分镜.docx" })
    .getByText("逆光下的轮廓")
    .waitFor();
  await btn("关闭弹窗").click();
  await compose.getByRole("textbox", { name: "聊天消息" }).evaluate((el) => {
    const clipboard = new DataTransfer();
    clipboard.items.add(
      new File(["palette"], "剪贴板.txt", { type: "text/plain" }),
    );
    el.dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: clipboard,
      }),
    );
  });
  await compose.getByRole("button", { name: "移除附件 剪贴板.txt" }).click();
  await compose.evaluate((el) => {
    const transfer = new DataTransfer();
    transfer.items.add(
      new File(["draft only"], "草稿.txt", { type: "text/plain" }),
    );
    el.dispatchEvent(
      new DragEvent("drop", {
        bubbles: true,
        cancelable: true,
        dataTransfer: transfer,
      }),
    );
  });
  await compose.getByRole("button", { name: "移除附件 草稿.txt" }).waitFor();
  await btn("新建会话").click();
  assert.equal(
    await compose.getByRole("button", { name: "移除附件 草稿.txt" }).count(),
    0,
  );
  await page.getByRole("button", { name: /参考色板\.png.*条分支/ }).click();
  await compose.getByRole("button", { name: "移除附件 草稿.txt" }).click();
  await label("第 1 条消息操作").click();
  await btn("编辑并重发").click();
  const editor = page.getByRole("dialog", { name: "编辑并重发" });
  await editor.getByRole("button", { name: "移除附件 参考色板.png" }).click();
  await label("编辑消息正文").fill("重新阅读两份笔记");
  await editor.getByRole("button", { name: "新建分支发送" }).click();
  await page.locator("article.assistant").getByText("已收到这轮消息").waitFor();
  assert(!JSON.stringify(calls.at(-1).input).includes("base64,"));
  assert(JSON.stringify(calls.at(-1).input).includes("逆光下的轮廓"));
  assert.equal(
    (await state()).sessions.find((s) => s.name === "参考色板.png").branches
      .length,
    2,
  );
  await btn("新建会话").click();
  await choose("studio-vision");
  await btn("聊天设置").click();
  assert(await label("推理摘要").isChecked());
  await label("流式输出").check();
  await btn("关闭弹窗").click();
  await label("聊天消息").fill("雨夜街景里，路灯和橱窗分别应该怎么打光？");
  await btn("发送").click();
  const lastSummary = page.locator("article.assistant .chat-reasoning").last();
  await lastSummary.getByText(reasoningNote).waitFor();
  assert(await lastSummary.evaluate((panel) => panel.open));
  await btn("停止生成").click();
  await btn("重试").waitFor();
  const currentReply = async () => {
    const chat = await state();
    const session = chat.sessions.find((entry) => entry.id === chat.sessionId);
    return session.nodes[session.activeLeafId];
  };
  const stopped = await currentReply();
  assert(stopped.interrupted && !stopped.text && stopped.reasoningSummary === reasoningNote);
  assert.equal(stopped.stats.firstTextMs, undefined);
  await btn("重试").click();
  await lastSummary.getByText(reasoningNote).waitFor();
  await page.getByText(/正在思考 ·/).waitFor();
  await page.screenshot({ path: path.join(out, "reasoning-live.png") });
  await page.setViewportSize({ width: 360, height: 800 });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: path.join(out, "reasoning-live-360.png") });
  finishSummaryReply();
  await btn("停止生成").waitFor({ state: "hidden" });
  const finished = await currentReply();
  assert.equal(finished.text, "用暖色路灯作主光，橱窗的冷光作补光。");
  assert.equal(finished.reasoningSummary, reasoningNote);
  assert(finished.stats.firstTextMs > finished.stats.firstSummaryMs);
  assert.equal(await lastSummary.getAttribute("open"), null);
  await page.reload();
  await btn("AI 聊天").click();
  await lastSummary.locator("summary").click();
  await lastSummary.getByText(reasoningNote).waitFor();
  await page.setViewportSize({ width: 1366, height: 768 });
  await btn("新建会话").click();
  await btn("聊天设置").click();
  await label("流式输出").uncheck();
  await btn("关闭弹窗").click();
  failSearch = false;
  if (await btn("联网检索").getAttribute("aria-pressed") === "true")
    await btn("联网检索").click();
  const oldText = "旧图开头" + "蓝色".repeat(600) + "旧图中部细节" + "橙色".repeat(600) + "旧图结尾";
  const attach = (name) => compose.locator('input[type="file"]').setInputFiles({ ...imageFile, name });
  const replyAt = (index) => page.locator("article.assistant").nth(index)
    .getByText("已收到这轮消息", { exact: true }).waitFor();
  await label("聊天消息").fill(oldText);
  await attach("旧图.png");
  await btn("发送").click();
  await replyAt(0);
  await btn("联网检索").click();
  mockRequestLimit = Buffer.byteLength(JSON.stringify(calls.at(-1))) + 128;
  const beforeFailure = calls.length;
  await label("聊天消息").fill("比较第二张色板");
  await attach("第二张.png");
  await btn("发送").click();
  await page.getByText(/HTTP 413 · 接口服务拒绝了过大的请求/).waitFor();
  assert.equal(calls.length, beforeFailure + 1);
  const rejected = calls.at(-1);
  const searchesAtError = searchRequests;
  await btn("仅发本轮重试").click();
  await replyAt(1);
  assert.equal(searchRequests, searchesAtError);
  assert.deepEqual(calls.at(-1).input, rejected.input.slice(-1));
  assert.equal(calls.at(-1).instructions, rejected.instructions);
  assert.equal((await currentReply()).stats.contextNote, "仅使用本轮消息和附件");

  await label("聊天消息").fill("以本轮色板为准");
  await attach("本轮.png");
  await btn("上下文设置").click();
  await label("发送消息上限（含本条）").fill("12");
  await label("自动压缩历史").check();
  await label("文本阈值（tokens）").fill("256");
  await label("保留最近原文（条）").fill("1");
  await label("上下文预览").getByText(/2 个历史附件仅发文件名/).waitFor();
  await page.locator(".chat-dialog").screenshot({ path: path.join(out, "context-settings.png") });
  await page.setViewportSize({ width: 360, height: 800 });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.locator(".chat-dialog").screenshot({ path: path.join(out, "context-settings-360.png") });
  await btn("关闭弹窗").click();
  await btn("发送").click();
  await replyAt(2);
  const compact = JSON.stringify(calls.at(-1).input);
  assert(!compact.includes("旧图中部细节") && compact.includes("旧图开头") && compact.includes("旧图结尾"));
  assert(compact.includes("旧图.png") && compact.includes("第二张.png"));
  assert.equal(compact.split("data:image/png;base64,").length - 1, 1);
  assert((await currentReply()).stats.contextNote.includes("2 个历史附件"));
  const saved = await state();
  const savedNodes = Object.values(saved.sessions.find((item) => item.id === saved.sessionId).nodes);
  assert(savedNodes.some((item) => item.text === oldText && item.attachments[0].name === "旧图.png"));
  await page.reload();
  await btn("AI 聊天").click();
  await btn("上下文设置").click();
  assert(await label("自动压缩历史").isChecked());
  assert.equal(await label("发送消息上限（含本条）").inputValue(), "12");
  await btn("关闭弹窗").click();
  await page.setViewportSize({ width: 1366, height: 768 });
  await btn("新建会话").click();
  mockRequestLimit = 1;
  await label("聊天消息").fill("检查本条大小限制");
  await btn("发送").click();
  await btn("编辑本条").click();
  assert.equal(await label("编辑消息正文").inputValue(), "检查本条大小限制");
  assert.equal(await btn("仅发本轮重试").count(), 0);
  await btn("关闭弹窗").click();
  mockRequestLimit = Infinity;
  await btn("新建会话").click();
  if (await btn("联网检索").getAttribute("aria-pressed") === "true") await btn("联网检索").click();
  await btn("聊天设置").click();
  await label("续接上轮响应").check();
  await btn("关闭弹窗").click();
  await btn("上下文设置").click();
  await label("自动压缩历史").uncheck();
  await btn("关闭弹窗").click();
  await label("快捷切换思考深度").selectOption("max");
  await btn("请求 Fast 优先处理").click();
  const sendMessage = async (text) => {
    await label("聊天消息").fill(text);
    await btn("发送").click();
  };
  const begin = calls.length;
  await attach("续接参考.png");
  await sendMessage("以这张图为当前场景");
  await replyAt(0);
  assert.equal(calls.at(-1).service_tier, "priority");
  assert.equal(calls.at(-1).reasoning.effort, "max");
  assert(JSON.stringify(calls.at(-1).input).includes("data:image/png;base64,"));
  assert(!calls.at(-1).previous_response_id);
  await label("快捷切换思考深度").selectOption("high");
  await sendMessage("接着看构图");
  await replyAt(1);
  assert.equal(calls.length, begin + 2);
  assert.equal(calls.at(-1).previous_response_id, "fixture-" + (begin + 1));
  assert.equal(calls.at(-1).reasoning.effort, "high");
  assert.deepEqual(calls.at(-1).input, [{role:"user",content:"接着看构图"}]);
  assert.equal(calls.at(-1).prompt_cache_key, calls[begin].prompt_cache_key);
  await page.locator("article.assistant").last().getByText("已请求 Fast · 服务返回 default").waitFor();
  assert((await currentReply()).stats.contextNote.includes("仅传新增消息"));
  await page.setViewportSize({ width: 360, height: 800 });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: path.join(out, "responses-fast-360.png") });
  await page.setViewportSize({ width: 1366, height: 768 });
  continuationFault = "previous_response_not_found";
  await sendMessage("引用失效后继续");
  await replyAt(2);
  assert.equal(calls.length, begin + 4);
  assert(calls.at(-2).previous_response_id && !calls.at(-1).previous_response_id);
  assert(JSON.stringify(calls.at(-1).input).includes("data:image/png;base64,"));
  assert(!(await currentReply()).stats.contextNote?.includes("仅传新增消息"));
  continuationFault = "server_error";
  await sendMessage("普通断线只显示一次错误");
  await page.getByText(/生成失败 · HTTP 502/).waitFor();
  assert.equal(calls.length, begin + 5);
  await btn("重试").click();
  await replyAt(3);
  await btn("上下文设置").click();
  await label("发送消息上限（含本条）").fill("1");
  await btn("关闭弹窗").click();
  await sendMessage("只采用这一条");
  await replyAt(4);
  assert(!calls.at(-1).previous_response_id);
  assert.deepEqual(calls.at(-1).input, [{role:"user",content:"只采用这一条"}]);
  assert.equal(calls.at(-1).prompt_cache_key, calls[begin].prompt_cache_key);
  await btn("上下文设置").click();
  await label("发送消息上限（含本条）").fill("30");
  await btn("关闭弹窗").click();
  await label("本会话发送方式").selectOption("followup");
  await sendMessage("不再参考旧图，只调整措辞");
  await replyAt(5);
  const lightWire = JSON.stringify(calls.at(-1).input);
  assert(!calls.at(-1).previous_response_id && !lightWire.includes("data:image/"));
  assert(lightWire.includes("续接参考.png") && lightWire.includes("以这张图为当前场景"));
  assert.equal(calls.at(-1).reasoning.effort, "high");
  assert((await currentReply()).stats.contextNote.includes("轻量追问"));
  await page.reload();
  await btn("AI 聊天").click();
  assert.equal(await label("本会话发送方式").inputValue(), "followup");
  await label("本会话发送方式").selectOption("standard");
  await sendMessage("再检查原图");
  await replyAt(6);
  assert.equal(calls.at(-1).previous_response_id, undefined);
  assert.equal(calls.at(-1).prompt_cache_key, calls[begin].prompt_cache_key);
  assert(JSON.stringify(calls.at(-1).input).includes("data:image/png;base64,"));
  assert.deepEqual(errors, []);
  console.log(
    "PASS 聊天计时、摘要、分支、检索、多模型、附件、备份、上下文压缩和 413 恢复（桌面与 360/390px）。截图：" +
      out,
  );
} catch (e) {
  if (page) await page.screenshot({ path: path.join(out, "failure.png") });
  throw e;
} finally {
  await browser?.close();
  await web?.close();
  mock.closeAllConnections();
  mock.close();
}
