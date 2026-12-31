import { useEffect, useRef, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { Download, ExternalLink, RefreshCw, X } from "lucide-react";
import {
  APP_VERSION,
  fetchLatestRelease,
  formatReleaseDate,
  isNewerVersion,
  loadUpdatePrefs,
  saveUpdatePrefs,
  type ReleaseInfo,
  type UpdatePrefs,
} from "./update-check";

export function UpdateDialog({
  release,
  onClose,
  onSkipVersion,
  onDisableAutoPrompt,
}: {
  release: ReleaseInfo;
  onClose: () => void;
  onSkipVersion: (version: string) => void;
  onDisableAutoPrompt: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const isNative =
    typeof Capacitor !== "undefined" &&
    typeof Capacitor.isNativePlatform === "function" &&
    Capacitor.isNativePlatform();
  const dateLabel = formatReleaseDate(release.publishedAt);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    if (!el.open) el.showModal();
    return () => {
      if (el.open) el.close();
      document.body.style.overflow = prev;
    };
  }, []);

  const primaryHref = isNative
    ? release.apkUrl || release.releaseUrl
    : release.htmlUrl || release.releaseUrl;
  const primaryLabel = isNative ? "下载新版 APK" : "下载新版离线 HTML";

  return (
    <dialog
      ref={ref}
      className="modal update-dialog"
      aria-labelledby="update-dialog-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      <div className="modal-head">
        <h2 id="update-dialog-title">发现新版本 v{release.version}</h2>
        <button
          type="button"
          className="close"
          aria-label="关闭更新弹窗"
          onClick={onClose}
        >
          <X size={19} />
        </button>
      </div>
      <div className="modal-body update-dialog-body">
        <div className="update-version-row">
          <span className="update-pill">当前 v{APP_VERSION}</span>
          <span className="update-arrow" aria-hidden="true">→</span>
          <span className="update-pill latest">最新 v{release.version}</span>
          {dateLabel && <small className="update-date">{dateLabel}</small>}
        </div>
        {release.title && release.title !== release.tag && (
          <p className="update-title">{release.title}</p>
        )}
        {release.notes ? (
          <pre className="update-notes">{release.notes}</pre>
        ) : (
          <p className="update-hint">
            GitHub 已有新版本发布。{isNative ? "下载 APK 后可直接覆盖安装（沿用固定签名，数据与设置不会丢失）。" : "可下载新版离线 HTML 或前往发布页查看更新详情。"}
          </p>
        )}
        <div className="update-primary-actions">
          <a
            className="update-action-link primary"
            href={primaryHref}
            target="_blank"
            rel="noopener noreferrer"
          >
            <Download size={16} />
            {primaryLabel}
          </a>
          {!isNative && release.apkUrl && (
            <a
              className="update-action-link"
              href={release.apkUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              <Download size={16} />
              下载 Android APK
            </a>
          )}
          <a
            className="update-action-link"
            href={release.releaseUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            <ExternalLink size={15} />
            GitHub 发布页
          </a>
        </div>
        <div className="update-dismiss-actions">
          <button type="button" onClick={onClose}>
            稍后提醒
          </button>
          <button
            type="button"
            onClick={() => onSkipVersion(release.version)}
          >
            跳过此版本
          </button>
          <button
            type="button"
            className="update-never-btn"
            onClick={onDisableAutoPrompt}
          >
            不再弹窗
          </button>
        </div>
      </div>
    </dialog>
  );
}

export function UpdateSettingsSection({
  onFoundRelease,
}: {
  onFoundRelease?: (release: ReleaseInfo) => void;
}) {
  const [prefs, setPrefs] = useState<UpdatePrefs>(loadUpdatePrefs);
  const [checking, setChecking] = useState(false);
  const [status, setStatus] = useState("");

  function toggleAutoPrompt(enabled: boolean) {
    const next: UpdatePrefs = {
      ...prefs,
      autoPrompt: enabled,
      ...(enabled ? { skippedVersion: "" } : {}),
    };
    setPrefs(next);
    saveUpdatePrefs(next);
    setStatus(enabled ? "已开启启动时自动检测更新弹窗。" : "已关闭自动更新弹窗，仍可随时手动检查。");
  }

  async function manualCheck() {
    if (checking) return;
    setChecking(true);
    setStatus("正在连接 GitHub 检查最新版本…");
    try {
      const latest = await fetchLatestRelease();
      const next: UpdatePrefs = {
        ...prefs,
        lastCheckedAt: Date.now(),
        cachedLatest: latest,
      };
      setPrefs(next);
      saveUpdatePrefs(next);
      if (isNewerVersion(latest.version, APP_VERSION)) {
        setStatus(`发现新版本 v${latest.version}（当前 v${APP_VERSION}）`);
        onFoundRelease?.(latest);
      } else {
        setStatus(`当前已是最新版本（v${APP_VERSION}，GitHub 最新 v${latest.version}）。`);
      }
    } catch {
      setStatus("无法连接 GitHub 获取版本信息，请检查网络或代理后重试。");
    } finally {
      setChecking(false);
    }
  }

  return (
    <section className="update-settings-section">
      <div className="update-settings-head">
        <h3>版本与 GitHub 更新</h3>
        <small>当前版本 v{APP_VERSION}</small>
      </div>
      <label className="chat-check update-auto-toggle">
        <input
          type="checkbox"
          checked={prefs.autoPrompt}
          onChange={(e) => toggleAutoPrompt(e.target.checked)}
        />
        启动时自动检测 GitHub 新版本并弹窗提示
      </label>
      {prefs.skippedVersion && (
        <small>已跳过 v{prefs.skippedVersion} 的自动弹窗。</small>
      )}
      <div className="update-settings-actions">
        <button
          type="button"
          disabled={checking}
          onClick={() => void manualCheck()}
        >
          <RefreshCw size={15} />
          {checking ? "正在检查…" : "检查 GitHub 更新"}
        </button>
        <a
          className="update-action-link"
          href="https://github.com/kinoshitari/NAI5-Artist-Roller/releases"
          target="_blank"
          rel="noopener noreferrer"
        >
          <ExternalLink size={14} />
          发布页
        </a>
      </div>
      {status && (
        <p className="update-status-note" role="status">
          {status}
        </p>
      )}
    </section>
  );
}
