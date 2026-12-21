// Run after npm run build. Real IndexedDB, FileReader, Capacitor proxy and UI; simulated Android sink.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";
import { preview } from "vite";

const out = "qa-results/image-save";
await mkdir(out, { recursive:true });
const web = await preview({ preview: { host:"127.0.0.1", port:0 } });
const browser = await chromium.launch({ executablePath:process.env.NAI5_BROWSER_EXECUTABLE || undefined });
try {
  const page = await browser.newPage({ viewport:{ width:360, height:800 }, isMobile:true, hasTouch:true });
  page.setDefaultTimeout(8000);
  const failures = [];
  page.on("pageerror", error => failures.push(error.message));
  await page.addInitScript(() => {
    window.androidBridge = {};
    const test = window.saveTest = { mode:"ok", saves:[], dropped:0, staged:new Map() };
    const methods = names => names.map(name => ({name, rtype:"promise"}));
    window.Capacitor = {
      PluginHeaders:[
        {name:"NativeImageSave", methods:methods(["append","save","discard"])},
        {name:"App", methods:[{name:"addListener",rtype:"callback"},...methods(["getLaunchUrl","removeListener"])]},
      ],
      nativeCallback:() => "listener",
      async nativePromise(plugin, method, options) {
        if (plugin !== "NativeImageSave") return;
        const {id, data, offset, size, document: picker} = options;
        if (method === "discard") {
          test.dropped++;
          test.staged.delete(id);
          return;
        }
        const parts = test.staged.get(id) ?? { bytes:0, chunks:[] };
        if (method === "append") {
          if (!/^[a-f0-9]{32}$/.test(id) || offset !== parts.bytes || data.length > 262144) throw Error("bad chunk");
          if (test.mode === "fail" && offset > 0) throw {code:"STAGE"};
          const raw = atob(data);
          parts.chunks.push(raw);
          parts.bytes += raw.length;
          test.staged.set(id, parts);
          return;
        }
        if (method !== "save" || "data" in options || parts.bytes !== size) throw Error("bad final call");
        const actual = parts.chunks.join("");
        const original = new Uint8Array(await (await fetch(document.querySelector(".generation-enlarge img").src)).arrayBuffer());
        if (original.length !== size || original.some((b,i) => actual.charCodeAt(i) !== b)) throw Error("changed bytes");
        test.saves.push({ ...options, chunks:parts.chunks.length });
        if (test.mode === "galleryError") throw {code:"GALLERY"};
        if (test.mode === "short") return { bytes:size-1 };
        test.staged.delete(id);
        return test.mode === "cancel" ? { cancelled:true } : { bytes:size, gallery:!picker };
      },
    };
  });
  await page.goto("http://127.0.0.1:" + web.httpServer.address().port + "/");
  const size = await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 832; canvas.height = 1216;
    const ctx = canvas.getContext("2d");
    const pixels = ctx.createImageData(canvas.width,canvas.height);
    let seed = 22;
    for (let i=0;i<pixels.data.length;i+=4) {
      for (let c=0;c<3;c++) {
        seed = Math.imul(seed,1664525) + 1013904223 | 0;
        pixels.data[i+c] = (seed >>> 26) + Math.floor(60*i/pixels.data.length) + c*40;
      }
      pixels.data[i+3] = 255;
    }
    ctx.putImageData(pixels,0,0);
    const blob = await new Promise(resolve=>canvas.toBlob(resolve,"image/png"));
    const db = await new Promise((resolve,reject) => {
      const req = indexedDB.open("nai5-generated-images",1);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const tx = db.transaction("images","readwrite");
    tx.objectStore("images").add({ id:crypto.randomUUID(), scope:"studio", created:Date.now(), blob,
      input:{prompt:"蓝色纸纹"}, params:{provider:"novelai",model:"fixture",size:"832x1216"} });
    await new Promise((resolve,reject)=>{tx.oncomplete=resolve; tx.onabort=reject;});
    db.close();
    return blob.size;
  });
  assert(size > 2 * 1024 * 1024);
  await page.reload();
  const button = (root, name) => root.getByRole("button", {name,exact:true});
  await button(page.getByRole("group",{name:"工作区",exact:true}),"抽取结果").click();
  await button(page,"生成预览").click();
  const card = page.locator(".studio-image-result");
  const gallery = "已保存到相册 · Pictures/NAI5";
  await button(card,"下载").click();
  await card.getByText(gallery).waitFor();
  const first = await page.evaluate(()=>window.saveTest.saves[0]);
  assert.match(first.name,/^nai5-[a-f0-9]{8}\.png$/);
  assert.equal(first.mime,"image/png");
  assert.equal(first.size,size);
  assert.equal(first.document,false);
  assert.equal(first.chunks,Math.ceil(size/196608));
  await card.screenshot({path:out+"/card.png"});
  await button(card,"放大生成图片").click();
  const viewer = page.getByRole("dialog",{name:"生成图片",exact:true});
  const mode = m => page.evaluate(value=>{window.saveTest.mode=value;},m);
  for (const [failure,message] of [["fail","暂存图片失败"],["short","未能验证保存"],["galleryError","未能保存到相册"]]) {
    await mode(failure);
    await button(viewer,"下载").click();
    await viewer.getByText(message,{exact:false}).waitFor();
    assert.equal(await page.evaluate(()=>window.saveTest.staged.size),0);
  }
  await viewer.screenshot({path:out+"/error.png"});
  await mode("cancel");
  await button(viewer,"另存为").click();
  await page.waitForFunction(()=>window.saveTest.saves.at(-1)?.document);
  await button(viewer,"下载").waitFor();
  assert.equal(await viewer.getByRole("status").count(),0);
  await mode("ok");
  await button(viewer,"另存为").click();
  await viewer.getByText("原图已保存").waitFor();
  await button(viewer,"下载").click();
  await viewer.getByText(gallery).waitFor();
  assert(await viewer.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await viewer.screenshot({path:out+"/saved.png"});
  assert.deepEqual(await page.evaluate(()=>[window.saveTest.dropped,window.saveTest.staged.size]),[3,0]);
  assert.deepEqual(failures,[]);
  console.log("PASS: simulated Android, IndexedDB PNG",size,"bytes in",first.chunks,"chunks; gallery, picker, cancel, staging failure, short write, gallery error.");
} finally {
  await browser.close();
  await new Promise(resolve=>web.httpServer.close(resolve));
}
