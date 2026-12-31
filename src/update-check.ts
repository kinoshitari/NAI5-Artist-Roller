import { Capacitor, CapacitorHttp } from "@capacitor/core";

export const GITHUB_REPO = "kinoshitari/NAI5-Artist-Roller";
export const GITHUB_RELEASES_API = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
export const GITHUB_RAW_PACKAGE_URL = `https://raw.githubusercontent.com/${GITHUB_REPO}/main/package.json`;
export const GITHUB_RELEASES_PAGE = `https://github.com/${GITHUB_REPO}/releases`;
export const UPDATE_PREFS_KEY = "nai5-update-prefs-v1";
export const AUTO_CHECK_COOLDOWN_MS = 6 * 60 * 60 * 1000;

export const APP_VERSION =
  typeof __NAI5_APP_VERSION__ !== "undefined" && __NAI5_APP_VERSION__
    ? __NAI5_APP_VERSION__
    : "1.9.4";

export interface ReleaseInfo {
  version: string;
  tag: string;
  title: string;
  notes: string;
  publishedAt?: string;
  releaseUrl: string;
  apkUrl?: string;
  htmlUrl?: string;
  source: "github-release" | "github-main";
}

export interface UpdatePrefs {
  autoPrompt: boolean;
  skippedVersion: string;
  lastCheckedAt: number;
  cachedLatest?: ReleaseInfo;
}

export const defaultUpdatePrefs: UpdatePrefs = {
  autoPrompt: true,
  skippedVersion: "",
  lastCheckedAt: 0,
};

export function normalizeVersion(raw: string): string {
  return String(raw || "").trim().replace(/^[vV]+/, "");
}

function parseVersionParts(raw: string): { nums: number[]; pre: string } | null {
  const clean = normalizeVersion(raw);
  const match = clean.match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/);
  if (!match) return null;
  return {
    nums: [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)],
    pre: match[4] ?? "",
  };
}

/** Returns >0 if a > b, <0 if a < b, 0 if equal or unparseable. */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersionParts(a);
  const pb = parseVersionParts(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa.nums[i] !== pb.nums[i]) return pa.nums[i] - pb.nums[i];
  }
  if (!pa.pre && pb.pre) return 1;
  if (pa.pre && !pb.pre) return -1;
  if (pa.pre === pb.pre) return 0;
  return pa.pre.localeCompare(pb.pre, undefined, { numeric: true });
}

export function isNewerVersion(latest: string, current = APP_VERSION): boolean {
  return compareVersions(latest, current) > 0;
}

export function safeGitHubUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== "https:") return undefined;
    const host = url.hostname.toLowerCase();
    if (
      host === "github.com" ||
      host === "raw.githubusercontent.com" ||
      host === "objects.githubusercontent.com" ||
      host.endsWith(".github.io")
    ) {
      return url.href;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function loadUpdatePrefs(): UpdatePrefs {
  try {
    const raw = localStorage.getItem(UPDATE_PREFS_KEY);
    if (!raw) return { ...defaultUpdatePrefs };
    const parsed = JSON.parse(raw) as Partial<UpdatePrefs>;
    const cached = parsed.cachedLatest;
    const validCached =
      cached &&
      typeof cached.version === "string" &&
      typeof cached.releaseUrl === "string" &&
      safeGitHubUrl(cached.releaseUrl)
        ? {
            version: normalizeVersion(cached.version),
            tag: typeof cached.tag === "string" ? cached.tag : `v${normalizeVersion(cached.version)}`,
            title: typeof cached.title === "string" ? cached.title : "",
            notes: typeof cached.notes === "string" ? cached.notes : "",
            publishedAt: typeof cached.publishedAt === "string" ? cached.publishedAt : undefined,
            releaseUrl: safeGitHubUrl(cached.releaseUrl)!,
            apkUrl: safeGitHubUrl(cached.apkUrl),
            htmlUrl: safeGitHubUrl(cached.htmlUrl),
            source: (cached.source === "github-main" ? "github-main" : "github-release") as ReleaseInfo["source"],
          }
        : undefined;
    return {
      autoPrompt: parsed.autoPrompt !== false,
      skippedVersion: typeof parsed.skippedVersion === "string" ? normalizeVersion(parsed.skippedVersion) : "",
      lastCheckedAt: typeof parsed.lastCheckedAt === "number" && Number.isFinite(parsed.lastCheckedAt) ? parsed.lastCheckedAt : 0,
      cachedLatest: validCached,
    };
  } catch {
    return { ...defaultUpdatePrefs };
  }
}

export function saveUpdatePrefs(prefs: UpdatePrefs): void {
  try {
    localStorage.setItem(UPDATE_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* ignore storage quota failures */
  }
}

export function shouldPromptForRelease(
  release: ReleaseInfo,
  prefs: UpdatePrefs,
  current = APP_VERSION,
): boolean {
  if (!prefs.autoPrompt) return false;
  if (!isNewerVersion(release.version, current)) return false;
  if (prefs.skippedVersion && normalizeVersion(prefs.skippedVersion) === normalizeVersion(release.version)) {
    return false;
  }
  return true;
}

async function fetchJson(url: string, headers: Record<string, string>, signal?: AbortSignal): Promise<any> {
  const native = typeof Capacitor !== "undefined" && typeof Capacitor.isNativePlatform === "function" && Capacitor.isNativePlatform();
  if (native && CapacitorHttp && typeof CapacitorHttp.request === "function") {
    if (signal?.aborted) throw new DOMException("已取消", "AbortError");
    const res = await CapacitorHttp.request({
      url,
      method: "GET",
      headers,
      connectTimeout: 10000,
      readTimeout: 10000,
      responseType: "text",
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`HTTP ${res.status}`);
    }
    return typeof res.data === "string" ? JSON.parse(res.data) : res.data;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const res = await fetch(url, {
      method: "GET",
      headers,
      cache: "no-store",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

export function parseGitHubReleasePayload(data: any): ReleaseInfo | null {
  if (!data || typeof data !== "object") return null;
  const tag = typeof data.tag_name === "string" ? data.tag_name.trim() : "";
  const version = normalizeVersion(tag);
  if (!parseVersionParts(version)) return null;
  const assets = Array.isArray(data.assets) ? data.assets : [];
  let apkUrl: string | undefined;
  let htmlUrl: string | undefined;
  for (const item of assets) {
    if (!item || typeof item !== "object") continue;
    const name = typeof item.name === "string" ? item.name : "";
    const dl = safeGitHubUrl(item.browser_download_url);
    if (!dl) continue;
    if (/\.apk$/i.test(name) && !apkUrl) apkUrl = dl;
    else if (/offline\.html$/i.test(name) && !htmlUrl) htmlUrl = dl;
  }
  const releaseUrl =
    safeGitHubUrl(data.html_url) ?? `${GITHUB_RELEASES_PAGE}/tag/${encodeURIComponent(tag)}`;
  return {
    version,
    tag,
    title: typeof data.name === "string" && data.name.trim() ? data.name.trim() : tag,
    notes: typeof data.body === "string" ? data.body.trim() : "",
    publishedAt: typeof data.published_at === "string" ? data.published_at : undefined,
    releaseUrl,
    apkUrl:
      apkUrl ??
      `https://github.com/${GITHUB_REPO}/releases/download/v${version}/NAI5-Artist-Roller-v${version}.apk`,
    htmlUrl:
      htmlUrl ??
      `https://github.com/${GITHUB_REPO}/releases/download/v${version}/NAI5-Artist-Roller-Offline.html`,
    source: "github-release",
  };
}

export function parseRawPackagePayload(data: any): ReleaseInfo | null {
  if (!data || typeof data !== "object") return null;
  const version = normalizeVersion(typeof data.version === "string" ? data.version : "");
  if (!parseVersionParts(version)) return null;
  const tag = `v${version}`;
  return {
    version,
    tag,
    title: `NAI5 画师串 ${tag}`,
    notes: "",
    releaseUrl: `${GITHUB_RELEASES_PAGE}/tag/${tag}`,
    apkUrl: `https://github.com/${GITHUB_REPO}/releases/download/${tag}/NAI5-Artist-Roller-${tag}.apk`,
    htmlUrl: `https://raw.githubusercontent.com/${GITHUB_REPO}/main/release/NAI5-Artist-Roller-Offline.html`,
    source: "github-main",
  };
}

/**
 * Fetches the latest GitHub release, automatically falling back to main's
 * package.json when GitHub's unauthenticated REST API hits a rate limit (403).
 */
export async function fetchLatestRelease(signal?: AbortSignal): Promise<ReleaseInfo> {
  let firstError: unknown;
  try {
    const data = await fetchJson(
      GITHUB_RELEASES_API,
      { Accept: "application/vnd.github+json" },
      signal,
    );
    const parsed = parseGitHubReleasePayload(data);
    if (parsed) return parsed;
  } catch (err) {
    if (signal?.aborted) throw err;
    firstError = err;
  }

  try {
    const pkg = await fetchJson(GITHUB_RAW_PACKAGE_URL, { Accept: "application/json" }, signal);
    const parsed = parseRawPackagePayload(pkg);
    if (parsed) return parsed;
  } catch (err) {
    if (signal?.aborted) throw err;
    throw firstError instanceof Error ? firstError : err;
  }
  throw new Error("未能解析 GitHub 最新版本信息");
}

export function formatReleaseDate(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
