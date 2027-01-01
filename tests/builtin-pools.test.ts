import { describe, expect, it } from "vitest";
import { roll } from "../src/engine";
import { validateArtists, validateBackup } from "../src/imports";
import {
  builtin,
  builtinCatalog,
  builtinExtras,
  builtinTags900,
  builtinYandere2000,
  catalog,
  initialState,
  members,
} from "../src/state";

describe("扩展内置画师池（TAGs 前900 & Yande.re 2000）", () => {
  it("包含完整的 900 位 TAGs 与 2000 位 Yande.re 数据且跨池无冲突", () => {
    expect(builtinTags900).toHaveLength(900);
    expect(builtinYandere2000).toHaveLength(2000);
    expect(validateArtists(builtinTags900)).toHaveLength(900);
    expect(validateArtists(builtinYandere2000)).toHaveLength(2000);
    expect(validateArtists(builtinCatalog)).toHaveLength(builtinCatalog.length);
    expect(builtinExtras.length).toBeGreaterThan(1500);
  });

  it("可切换并从 TAGs 前900 与 Yande.re 2000 正常抽取", () => {
    const base = initialState();
    const s900 = { ...base, poolId: "tags900" };
    const s2000 = { ...base, poolId: "yandere2000" };
    expect(members(s900)).toHaveLength(900);
    expect(members(s2000)).toHaveLength(2000);
    expect(roll(s900.settings, members(s900), [], "seed-900").length).toBeGreaterThan(0);
    expect(roll(s2000.settings, members(s2000), [], "seed-2000").length).toBeGreaterThan(0);
  });

  it("兼容旧存档中与新增内置池重叠的 importedArtists，且保留自建池与收藏", () => {
    const extraFromYandere = builtinExtras.find((a) => a.id.startsWith("src:yande.re:"));
    const extraFromTags = builtinExtras.find((a) => !a.id.startsWith("src:yande.re:"));
    expect(extraFromYandere).toBeTruthy();
    expect(extraFromTags).toBeTruthy();

    const legacy = initialState();
    legacy.importedArtists = [extraFromYandere!, extraFromTags!];
    legacy.favorites = [builtin[0].id, extraFromYandere!.id];
    legacy.pools = [
      { id: "pool:legacy-900", name: "900", members: [builtin[0].id, extraFromTags!.id] },
    ];
    legacy.poolId = "pool:legacy-900";

    const restored = validateBackup(
      JSON.parse(JSON.stringify(legacy)),
      builtin,
      builtinExtras,
    );
    expect(restored.importedArtists).toEqual([]);
    expect(restored.favorites).toContain(extraFromYandere!.id);
    expect(members(restored).map((a) => a.id)).toEqual([builtin[0].id, extraFromTags!.id]);
    expect(catalog(restored).some((a) => a.id === extraFromYandere!.id)).toBe(true);
  });

  it("拒绝自建池使用 tags900 / yandere2000 保留 ID", () => {
    const s = initialState();
    s.pools = [{ id: "tags900", name: "dup", members: [] }];
    expect(() => validateBackup(JSON.parse(JSON.stringify(s)), builtin, builtinExtras)).toThrow("保留名称");
    s.pools = [{ id: "yandere2000", name: "dup", members: [] }];
    expect(() => validateBackup(JSON.parse(JSON.stringify(s)), builtin, builtinExtras)).toThrow("保留名称");
  });
});
