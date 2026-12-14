import { expect, it } from "vitest";
import { moveEdit, pushEdit, replaceArtists } from "../src/prompt-editor";
import { initialState, builtin, restoreHistory } from "../src/state";
import { validateBackup } from "../src/imports";

it("连续输入合并为一次撤销，撤销后新输入清空旧重做记录", () => {
  const base = { value: "原稿", past: [] as string[], future: [] as string[] };
  const one = pushEdit(base, "a", "artists", 100);
  const two = pushEdit(one, "ab", "artists", 200);
  const three = pushEdit(two, "abc", "artists", 1400);
  expect(moveEdit(two, false).value).toBe("原稿");
  const undone = moveEdit(three, false);
  expect(undone.value).toBe("ab");
  expect(moveEdit(undone, true).value).toBe("abc");
  expect(pushEdit(undone, "new").future).toEqual([]);
});

it("替换画师保留预设和年份；编辑稿独立于原始抽取结果，通过备份和历史恢复", () => {
  const source = { artists: "ink", combined: "ink, soft, year 2026" };
  const edit = replaceArtists(source, source, "pencil");
  expect(edit.combined).toBe("pencil, soft, year 2026");
  const original = initialState();
  const current = { ...original, edit, subject: "Moonlight", history: [{...original.history[0], edit}] };
  const restored = validateBackup(JSON.parse(JSON.stringify(current)), builtin);
  expect(restored.subject).toBe("Moonlight");
  expect(restoreHistory(original, restored.history[0]).edit).toEqual(edit);
  expect(restored.history[0].combinedText).toBe(original.history[0].combinedText);
  expect(() => validateBackup({ ...current, edit: { artists: 3, combined: "" } }, builtin)).toThrow();
});
