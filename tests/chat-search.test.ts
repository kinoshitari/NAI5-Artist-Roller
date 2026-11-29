import { afterEach, describe, it, expect, vi } from "vitest";
import {
  buildSearchRequest,
  searchPresets,
  extractSources,
  parseApiKeys,
  resetSearchRuntime,
  searchWeb,
  searchWithProviders,
  withSources,
} from "../src/chat/search";
import {
  builtinTemplates,
  exportChat,
  importChat,
  initialChat,
} from "../src/chat/storage";

afterEach(() => {
  resetSearchRuntime();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});
describe("检索模板与供应商映射", () => {
  it("六种预设与自定义可配置；结构化插值保留引号和数值类型", () => {
    const [t, serper, brave, exa, searx, bocha, custom] = searchPresets(),
      query = '猫 "a&b"\n{{apiKey}}',
      key = "dummy";
    expect(buildSearchRequest({ ...t, apiKey: key }, query, 4)).toMatchObject({
      headers: { Authorization: "Bearer dummy" },
      body: { query, max_results: 4 },
    });
    expect(buildSearchRequest(serper, query, 3).body).toEqual({
      q: query,
      num: 3,
    });
    expect(
      new URL(buildSearchRequest(brave, query, 2).url).searchParams.get("q"),
    ).toBe(query);
    expect(buildSearchRequest(exa, query, 4).body).toMatchObject({
      query,
      numResults: 4,
    });
    expect(buildSearchRequest(searx, query, 2).method).toBe("GET");
    expect(bocha.resultsPath).toBe("data.webPages.value");
    expect(
      buildSearchRequest(
        {
          ...custom,
          url: "https://test.invalid",
          method: "POST",
          body: '{"n":{{limit}},"q":"{{query}}"}',
        },
        query,
        2,
      ).body,
    ).toEqual({ n: 2, q: query });
  });
  it("自定义点路径、自动兜底、危险链接过滤与来源注入", () => {
    const p = {
      ...searchPresets()[6],
      resultsPath: "data.entries",
      titlePath: "meta.name",
      urlPath: "meta.link",
      snippetPath: "meta.excerpt",
    };
    const src = extractSources(
      {
        data: {
          entries: [
            { meta: { link: "javascript:alert(1)" } },
            {
              meta: { name: "A", link: "https://example.org", excerpt: "正文" },
            },
            { url: "https://example.org" },
          ],
        },
      },
      p,
      5,
    );
    expect(src).toEqual([
      { title: "A", url: "https://example.org", snippet: "正文" },
    ]);
    expect(withSources("Q", src)).toContain("[1] A\nhttps://example.org\n正文");
    expect(
      extractSources(
        {
          organic: [{ title: "B", link: "http://localhost", description: "D" }],
        },
        p,
        1,
      )[0].snippet,
    ).toBe("D");
    expect(() => extractSources({ wrong: [] }, p, 3)).toThrow(/结果路径/);
    expect(extractSources({ results: [] }, p, 3)).toEqual([]);
  });
  it("单源多 Key 轮询、顺序切换与失败冷却跳过", async () => {
    expect(parseApiKeys(" k1 , k2 \n k1 \r\n k3 ")).toEqual([
      "k1",
      "k2",
      "k3",
    ]);
    const base = {
      ...searchPresets()[0],
      id: "multi-key-src",
      apiKey: "k1\nk2\nk3",
      keyPick: "round-robin" as const,
    };
    const used: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init: RequestInit) => {
        const auth = String(
          (init.headers as Record<string, string>)?.Authorization || "",
        );
        used.push(auth);
        if (auth === "Bearer k2")
          return new Response("limit", { status: 429 });
        return Response.json({
          results: [
            {
              title: auth,
              url: "https://example.org/" + used.length,
              content: "ok",
            },
          ],
        });
      }),
    );
    const r1 = await searchWeb(base, "q", 2);
    expect(r1[0].title).toBe("Bearer k1");
    // Second call starts at k2 -> fails 429 -> cools down k2 -> retries k3
    const r2 = await searchWeb(base, "q", 2);
    expect(r2[0].title).toBe("Bearer k3");
    // Next calls skip cooled-down k2
    const r3 = await searchWeb({ ...base, keyPick: "order" }, "q", 2);
    expect(r3[0].title).toBe("Bearer k1");
    expect(used).toEqual([
      "Bearer k1",
      "Bearer k2",
      "Bearer k3",
      "Bearer k1",
    ]);
  });
  it("Magpie 多源优先级故障转移与聚合混搜去重合并", async () => {
    const [p1, p2, p3] = searchPresets();
    const a = {
      ...p1,
      id: "src-a",
      name: "源A",
      url: "https://a.invalid/search",
      apiKey: "ka",
      enabled: true,
    };
    const b = {
      ...p2,
      id: "src-b",
      name: "源B",
      url: "https://b.invalid/search",
      apiKey: "kb",
      enabled: true,
    };
    const disabled = {
      ...p3,
      id: "src-off",
      name: "停用源",
      url: "https://off.invalid/search",
      apiKey: "kc",
      enabled: false,
    };
    let failA = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.startsWith("https://a.invalid")) {
          if (failA) return new Response("err", { status: 500 });
          return Response.json({
            results: [
              {
                title: "A1",
                url: "https://example.org/shared/?utm_source=a",
                content: "from A",
              },
              { title: "A2", url: "https://example.org/a2", content: "from A2" },
            ],
          });
        }
        if (url.startsWith("https://b.invalid")) {
          return Response.json({
            organic: [
              {
                title: "B1-dup",
                link: "https://example.org/shared",
                snippet: "dup",
              },
              { title: "B2", link: "https://example.org/b2", snippet: "from B2" },
            ],
          });
        }
        throw new Error("disabled source should not be called");
      }),
    );
    // fallback: A fails -> falls over to B
    const fb = await searchWithProviders(
      [disabled, a, b],
      a.id,
      "fallback",
      "test",
      3,
    );
    expect(fb.map((x) => x.title)).toEqual(["B1-dup", "B2"]);

    // mix: A + B interleaved & deduped by normalized URL
    failA = false;
    const mixed = await searchWithProviders(
      [disabled, a, b],
      a.id,
      "mix",
      "test",
      3,
    );
    expect(mixed.map((x) => x.title)).toEqual(["A1", "A2", "B2"]);
  });
  it("多 Key 导出脱敏、详尽内置预设与旧备份兼容", () => {
    const templates = builtinTemplates();
    expect(templates.length).toBeGreaterThanOrEqual(6);
    expect(templates.every((t) => t.text.length >= 250)).toBe(true);
    const s = initialChat();
    s.providers[0].protocol = "openai-responses";
    s.providers[0].reasoningEffort = "ultra";
    s.searchMode = "mix";
    s.searchProviders[0].apiKey = "secret-one\nsecret-two";
    s.searchProviders[0].body = '{"echo":"secret-two","n":{{limit}}}';
    const stripped = exportChat(s, true);
    expect(stripped).not.toContain("secret-one");
    expect(stripped).not.toContain("secret-two");
    const restored = importChat(stripped);
    expect(restored.providers[0].protocol).toBe("openai-responses");
    expect(restored.providers[0].reasoningEffort).toBe("ultra");
    expect(restored.searchMode).toBe("mix");
    // Old backup without new optional fields still imports cleanly
    const legacy = JSON.parse(stripped);
    delete legacy.searchMode;
    delete legacy.providers[0].reasoningEffort;
    legacy.searchProviders.forEach((p: Record<string, unknown>) => {
      delete p.enabled;
      delete p.keyPick;
    });
    expect(importChat(JSON.stringify(legacy)).kind).toBe("nai5-chat");
  });
});
