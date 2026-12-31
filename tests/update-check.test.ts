import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  compareVersions,
  defaultUpdatePrefs,
  fetchLatestRelease,
  isNewerVersion,
  loadUpdatePrefs,
  parseGitHubReleasePayload,
  safeGitHubUrl,
  saveUpdatePrefs,
  shouldPromptForRelease,
} from "../src/update-check";
import { defaultChatChrome, loadChatChrome, saveChatChrome } from "../src/chat/chrome";

function mockStorage() {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
    clear: () => { store.clear(); },
  });
  return store;
}

describe("GitHub update checker", () => {
  beforeEach(() => {
    mockStorage();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("正确比较版本号并忽略前缀 v", () => {
    expect(compareVersions("v1.10.0", "1.9.4")).toBeGreaterThan(0);
    expect(compareVersions("1.9.4", "v1.9.4")).toBe(0);
    expect(compareVersions("1.9.3", "1.9.4")).toBeLessThan(0);
    expect(compareVersions("1.9.4", "1.9.4-beta.1")).toBeGreaterThan(0);
    expect(isNewerVersion("v2.0.0", "1.9.4")).toBe(true);
    expect(isNewerVersion("1.9.1", "1.9.4")).toBe(false);
  });

  it("校验 GitHub 链接白名单并解析 Release 附件", () => {
    expect(safeGitHubUrl("https://github.com/kinoshitari/NAI5-Artist-Roller/releases")).toBeTruthy();
    expect(safeGitHubUrl("https://evil.example/fake.apk")).toBeUndefined();
    expect(safeGitHubUrl("http://github.com/kinoshitari/NAI5-Artist-Roller")).toBeUndefined();

    const parsed = parseGitHubReleasePayload({
      tag_name: "v1.10.0",
      name: "v1.10.0 · 紧凑界面",
      body: "- 支持收起上下框与侧栏\n- 新增更新提醒",
      published_at: "2026-12-31T08:00:00Z",
      html_url: "https://github.com/kinoshitari/NAI5-Artist-Roller/releases/tag/v1.10.0",
      assets: [
        {
          name: "NAI5-Artist-Roller-v1.10.0.apk",
          browser_download_url: "https://github.com/kinoshitari/NAI5-Artist-Roller/releases/download/v1.10.0/NAI5-Artist-Roller-v1.10.0.apk",
        },
        {
          name: "NAI5-Artist-Roller-Offline.html",
          browser_download_url: "https://github.com/kinoshitari/NAI5-Artist-Roller/releases/download/v1.10.0/NAI5-Artist-Roller-Offline.html",
        },
      ],
    });
    expect(parsed).toMatchObject({
      version: "1.10.0",
      tag: "v1.10.0",
      source: "github-release",
    });
    expect(parsed?.apkUrl).toContain("NAI5-Artist-Roller-v1.10.0.apk");
    expect(parsed?.htmlUrl).toContain("NAI5-Artist-Roller-Offline.html");
  });

  it("在 GitHub Releases API 限流 403 时自动回退到 main 分支 package.json", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("rate limit", { status: 403 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ version: "1.10.2" }), { status: 200 }));
    vi.stubGlobal("fetch", fetcher);

    const latest = await fetchLatestRelease();
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(latest.source).toBe("github-main");
    expect(latest.version).toBe("1.10.2");
    expect(latest.apkUrl).toContain("v1.10.2");
    expect(latest.htmlUrl).toContain("NAI5-Artist-Roller-Offline.html");
  });

  it("遵守不再弹窗、跳过此版本与版本偏好持久化", () => {
    const release = {
      version: "2.0.0",
      tag: "v2.0.0",
      title: "v2.0.0",
      notes: "",
      releaseUrl: "https://github.com/kinoshitari/NAI5-Artist-Roller/releases/tag/v2.0.0",
      source: "github-release" as const,
    };
    expect(shouldPromptForRelease(release, defaultUpdatePrefs, "1.9.4")).toBe(true);
    expect(shouldPromptForRelease(release, { ...defaultUpdatePrefs, skippedVersion: "2.0.0" }, "1.9.4")).toBe(false);
    expect(shouldPromptForRelease(release, { ...defaultUpdatePrefs, autoPrompt: false }, "1.9.4")).toBe(false);
    expect(shouldPromptForRelease(release, defaultUpdatePrefs, "2.0.0")).toBe(false);

    saveUpdatePrefs({
      autoPrompt: false,
      skippedVersion: "2.0.0",
      lastCheckedAt: 123456,
      cachedLatest: release,
    });
    const reloaded = loadUpdatePrefs();
    expect(reloaded.autoPrompt).toBe(false);
    expect(reloaded.skippedVersion).toBe("2.0.0");
    expect(reloaded.cachedLatest?.version).toBe("2.0.0");
  });

  it("持久化聊天顶栏、侧栏、输入区与工具栏折叠偏好", () => {
    expect(loadChatChrome()).toEqual(defaultChatChrome);
    saveChatChrome({
      topCollapsed: true,
      railCollapsed: true,
      composeCollapsed: false,
      toolsCollapsed: true,
    });
    expect(loadChatChrome()).toEqual({
      topCollapsed: true,
      railCollapsed: true,
      composeCollapsed: false,
      toolsCollapsed: true,
    });
  });
});
