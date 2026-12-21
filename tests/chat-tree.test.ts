import { describe, it, expect } from "vitest";
import {
  append,
  deleteBranch,
  editAndResend,
  fork,
  newSession,
  pathTo,
  renameBranch,
  rollback,
  switchBranch,
  switchChild,
} from "../src/chat/tree";
import { importChat, exportChat, initialChat } from "../src/chat/storage";
const conversation = () =>
  append(append(newSession(), "user", "Q"), "assistant", "A");
describe("会话与命名分支", () => {
  it("新会话沿用聊天设置中的默认提示词模板", () => {
    const state = initialChat();
    const chosen = state.templates[2];
    state.defaultTemplateId = chosen.id;
    const next = newSession(chosen.name, chosen.text, chosen.id);
    expect(next.system).toBe(chosen.text);
    expect(next.promptTemplateId).toBe(chosen.id);
  });
  it("在共享用户节点生成新版本，按命名分支或兄弟节点切换", () => {
    const a = conversation(),
      q = pathTo(a)[0].id,
      b = append(fork(a, q, "对照"), "assistant", "B");
    expect(pathTo(b).map((n) => n.text)).toEqual(["Q", "B"]);
    expect(b.nodes[q].childrenIds).toEqual([a.activeLeafId, b.activeLeafId]);
    expect(switchChild(b, a.activeLeafId!).activeBranchId).toBe(
      a.activeBranchId,
    );
    expect(
      switchBranch(renameBranch(b, "新名字"), a.activeBranchId).activeLeafId,
    ).toBe(a.activeLeafId);
  });
  it("回滚截短当前分支，不改变共享历史或不可变撤销快照", () => {
    const a = conversation(),
      b = append(fork(a, a.activeLeafId, "副线"), "user", "more");
    const back = rollback(b, pathTo(b)[0].id);
    expect(pathTo(back).map((m) => m.text)).toEqual(["Q"]);
    expect(back.nodes[a.activeLeafId!].text).toBe("A");
    expect(back.nodes[b.activeLeafId!]).toBeUndefined();
    expect(pathTo(b).at(-1)?.text).toBe("more");
    expect(deleteBranch(back).activeBranchId).toBe(a.activeBranchId);
  });
  it("编辑根消息时可分支或替换，不制造不可达节点", () => {
    const a = conversation(),
      id = pathTo(a)[0].id;
    const alt = editAndResend(a, id, "Q2", "fork"),
      replace = editAndResend(a, id, "Q2", "rollback");
    expect(alt.branches).toHaveLength(2);
    expect(Object.keys(alt.nodes)).toHaveLength(3);
    expect(pathTo(replace).map((n) => n.text)).toEqual(["Q2"]);
    expect(Object.keys(replace.nodes)).toHaveLength(1);
  });
});
describe("独立聊天备份", () => {
  it("默认剔除供应商凭据及自定义头；完整导出可复原", () => {
    const s = initialChat(),
      p = s.providers[0],
      q = s.searchProviders[0];
    p.apiKey = "test-sentinel";
    p.headers = '{"X-Fixed":"literal-secret","X-Token":"{{apiKey}}"}';
    q.apiKey = "search-secret";
    q.url = "https://example.org/?query={{query}}&api_key=inline-secret";
    q.body = '{"token":"body-secret","count":{{limit}}}';
    const scrub = exportChat(s);
    for (const v of [
      "test-sentinel",
      "literal-secret",
      "search-secret",
      "inline-secret",
      "body-secret",
    ])
      expect(scrub).not.toContain(v);
    expect(importChat(scrub).providers[0].headers).toContain("{{apiKey}}");
    expect(importChat(exportChat(s, false))).toEqual(s);
    expect(() => importChat('{"formatVersion":1}')).toThrow();
  });
  it("拒绝循环、丢失 parent/children 边和悬空叶节点", () => {
    const s = initialChat(),
      a = conversation();
    s.sessions = [a];
    s.sessionId = a.id;
    const serialize = () => JSON.stringify(s);
    expect(importChat(serialize()).sessions[0]).toEqual(a);
    const [q, r] = pathTo(a);
    r.childrenIds.push(q.id);
    q.parentId = r.id;
    expect(() => importChat(serialize())).toThrow();
    q.parentId = null;
    r.childrenIds = [];
    q.childrenIds = [];
    expect(() => importChat(serialize())).toThrow();
    q.childrenIds = [r.id];
    a.activeLeafId = "missing";
    expect(() => importChat(serialize())).toThrow();
  });
});
