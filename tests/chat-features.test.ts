import { expect, it } from "vitest";
import { newSession } from "../src/chat/tree";
import { sessionSystem } from "../src/chat/session-features";

it("默认强制提示词代码块和中英对照，Plan 模式可独立关闭执行", () => {
  const normal = newSession("普通");
  const base = sessionSystem(normal, "基础指令");
  expect(base).toContain("~~~prompt");
  expect(base).toContain("逐词或逐短语中文对照");
  const plan = sessionSystem({ ...normal, planMode: true, promptFormat: false }, "基础指令");
  expect(plan).toContain("Plan / 讨论模式");
  expect(plan).not.toContain("~~~prompt");
});
