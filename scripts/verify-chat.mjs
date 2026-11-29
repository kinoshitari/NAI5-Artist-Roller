// Exercise the built workbench against local, credential-free model/search fixtures.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright";
import { preview } from "vite";
const out = process.env.NAI5_CHAT_QA_DIR || path.join(tmpdir(), "nai5-chat-qa");
await mkdir(out, { recursive: true });
const calls = [];
let failSearch = false,
  release;
const mock = createServer(async (req, res) => {
  if (req.url === "/v1/models") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end('{"data":[{"id":"studio-test"}]}');
    return;
  }
  if (req.url.startsWith("/search")) {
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
  if (req.url !== "/v1/chat/completions") {
    res.writeHead(404);
    res.end();
    return;
  }
  let body = "";
  for await (const part of req) body += part;
  const data = JSON.parse(body);
  calls.push(data);
  if (!data.stream) {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({ choices: [{ message: { content: "连接成功" } }] }),
    );
    return;
  }
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const frame = (content) =>
    "data: " + JSON.stringify({ choices: [{ delta: { content } }] }) + "\n\n";
  res.write(frame("可以先保留主画师，"));
  release = () => {
    res.end(frame("再对照线条与色彩的变化。") + "data: [DONE]\n\n");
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
  await btn("聊天设置").click();
  await label("Base URL").fill(api + "/v1");
  await label("API Key").fill("fixture-only");
  await btn("拉取模型").click();
  await label("可用模型").selectOption("studio-test");
  await btn("测试连接").click();
  await page.getByText("连接成功，模型已回应").waitFor();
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
  await page.getByText("可以先保留主画师，", { exact: true }).waitFor();
  assert(calls.at(-1).messages.at(-1).content.includes("本地检索样例"));
  assert.equal(calls.at(-1).messages[0].content, "画师：" + inserted);
  release();
  await page
    .locator("article.assistant .chat-message-text")
    .filter({ hasText: "线条与色彩" })
    .waitFor();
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
  assert.deepEqual(errors, []);
  console.log(
    "PASS 桌面与 360/390px 手机：模型设置、系统变量、检索引用、SSE、停止、分支回滚与撤销、失败重试、重载、切回画师台。截图：" +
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
