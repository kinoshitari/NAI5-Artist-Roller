import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  appendPromptText,
  loadSubjectNotebook,
  saveSubjectNotebook,
  upsertNoteEntry,
} from "../src/prompt-notebook";
import { imageSettingsKey, loadImageSettings } from "../src/imagegen/protocol";

function mockStorage() {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
    clear: () => { store.clear(); },
  });
}

describe("提示词与画师串笔记本", () => {
  beforeEach(() => mockStorage());
  afterEach(() => vi.unstubAllGlobals());

  it("主体提示词笔记本支持新建、编辑、持久化与逗号安全追加", () => {
    expect(loadSubjectNotebook()).toEqual([]);
    const first = upsertNoteEntry(
      [],
      { name: "雨夜霓虹", text: "1girl, rainy neon street, reflections", note: "赛博夜景" },
      "subj:",
      "主体提示词",
    );
    saveSubjectNotebook(first.list);
    const loaded = loadSubjectNotebook();
    expect(loaded).toHaveLength(1);
    expect(loaded[0]).toMatchObject({
      name: "雨夜霓虹",
      text: "1girl, rainy neon street, reflections",
      note: "赛博夜景",
    });

    const updated = upsertNoteEntry(
      loaded,
      { id: loaded[0].id, name: "雨夜霓虹 v2", text: "1girl, umbrella, neon", note: "加雨伞" },
      "subj:",
      "主体提示词",
    );
    expect(updated.list).toHaveLength(1);
    expect(updated.entry.name).toBe("雨夜霓虹 v2");

    expect(appendPromptText("1girl, solo,", ", sunset sky")).toBe("1girl, solo, sunset sky");
    expect(appendPromptText("", "sunset sky")).toBe("sunset sky");
  });

  it("画师串笔记本兼容旧版生图预设并保留新增备注字段", () => {
    localStorage.setItem(
      imageSettingsKey,
      JSON.stringify({
        provider: "novelai",
        artistPreset: "custom:old1",
        presets: [
          { id: "custom:old1", name: "旧生图预设", text: "0.9::artist:alpha ::" },
          { id: "custom:new2", name: "厚涂", text: "0.8::artist:beta ::", note: "暖光", updatedAt: 1700000000000 },
        ],
      }),
    );
    const settings = loadImageSettings();
    expect(settings.presets).toHaveLength(2);
    expect(settings.presets[0]).toEqual({
      id: "custom:old1",
      name: "旧生图预设",
      text: "0.9::artist:alpha ::",
    });
    expect(settings.presets[1]).toMatchObject({
      id: "custom:new2",
      name: "厚涂",
      note: "暖光",
      updatedAt: 1700000000000,
    });
  });
});
