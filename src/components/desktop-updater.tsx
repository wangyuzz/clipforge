"use client";

import { useEffect, useState } from "react";
import { LuArrowDownToLine, LuCircleCheck, LuLoaderCircle, LuRefreshCw, LuRotateCw, LuSparkles, LuX } from "react-icons/lu";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { useLocale } from "@/lib/i18n";

export interface DesktopUpdaterState {
  status: "idle" | "checking" | "available" | "not-available" | "downloading" | "downloaded" | "installing" | "error";
  currentVersion: string;
  latestVersion: string;
  notes: string;
  publishedAt: string;
  feedSource: string;
  percent: number;
  transferredBytes: number;
  totalBytes: number;
  bytesPerSecond: number;
  canInstall: boolean;
  isPackaged: boolean;
  checkedAt: number;
  error: string;
}

interface ClipforgeUpdaterBridge {
  getState: () => Promise<DesktopUpdaterState>;
  checkForUpdates: () => Promise<DesktopUpdaterState>;
  downloadUpdate: () => Promise<DesktopUpdaterState>;
  installUpdate: () => Promise<DesktopUpdaterState>;
  onStateChange: (listener: (state: DesktopUpdaterState) => void) => () => void;
}

function getUpdaterBridge(): ClipforgeUpdaterBridge | null {
  if (typeof window === "undefined") return null;
  const bridge = (window as unknown as { clipforgeUpdater?: ClipforgeUpdaterBridge }).clipforgeUpdater;
  return bridge && typeof bridge.getState === "function" ? bridge : null;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  const mb = bytes / (1024 * 1024);
  return mb >= 100 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`;
}

export function useDesktopUpdater() {
  const [state, setState] = useState<DesktopUpdaterState | null>(null);
  const bridgeAvailable = state !== null;

  useEffect(() => {
    const bridge = getUpdaterBridge();
    if (!bridge) return;
    let active = true;
    void bridge.getState().then((s) => {
      if (active && s) setState(s);
    }).catch(() => {});
    const off = bridge.onStateChange((next) => {
      if (active) setState(next);
    });
    return () => {
      active = false;
      off();
    };
  }, []);

  const check = async () => {
    const bridge = getUpdaterBridge();
    if (!bridge) return;
    try {
      const next = await bridge.checkForUpdates();
      if (next) setState(next);
    } catch (err) {
      setState((prev) => (prev ? { ...prev, status: "error", error: err instanceof Error ? err.message : "检查更新失败" } : prev));
    }
  };

  const download = async () => {
    const bridge = getUpdaterBridge();
    if (!bridge) return;
    try {
      const next = await bridge.downloadUpdate();
      if (next) setState(next);
    } catch (err) {
      setState((prev) => (prev ? { ...prev, status: "error", error: err instanceof Error ? err.message : "下载更新失败" } : prev));
    }
  };

  const install = async () => {
    const bridge = getUpdaterBridge();
    if (!bridge) return;
    try {
      const next = await bridge.installUpdate();
      if (next) setState(next);
    } catch (err) {
      setState((prev) => (prev ? { ...prev, status: "error", error: err instanceof Error ? err.message : "启动安装失败" } : prev));
    }
  };

  return { bridgeAvailable, state, check, download, install };
}

/** Compact sidebar update pill — stays invisible when up-to-date, surfaces only when an update is ready or downloading. */
export function SidebarUpdatePill({ collapsed }: { collapsed: boolean }) {
  const locale = useLocale();
  const isZh = locale !== "en";
  const { bridgeAvailable, state, download, install } = useDesktopUpdater();
  const [modalOpen, setModalOpen] = useState(false);

  if (!bridgeAvailable || !state) return null;
  const hasActionableUpdate =
    state.status === "available" ||
    state.status === "downloading" ||
    state.status === "downloaded" ||
    (state.status === "error" && Boolean(state.latestVersion));
  if (!hasActionableUpdate && !modalOpen) return null;

  const pillLabel =
    state.status === "downloaded"
      ? (isZh ? `重启更新 v${state.latestVersion}` : `Restart to v${state.latestVersion}`)
      : state.status === "downloading"
        ? (isZh ? `下载更新 ${state.percent}%` : `Updating ${state.percent}%`)
        : state.status === "error"
          ? (isZh ? "更新失败 · 点击重试" : "Update failed · Retry")
          : (isZh ? `发现新版 v${state.latestVersion}` : `Update v${state.latestVersion}`);

  return (
    <>
      <button
        type="button"
        onClick={() => setModalOpen(true)}
        title={pillLabel}
        className={`flex w-full items-center gap-2 rounded-xl border border-[var(--studio-accent)]/35 bg-[var(--studio-accent)]/10 px-2.5 py-2 text-xs font-medium text-[var(--studio-accent)] transition-colors hover:bg-[var(--studio-accent)]/15 ${collapsed ? "justify-center px-0" : ""}`}
      >
        {state.status === "downloading" ? (
          <LuLoaderCircle className="h-3.5 w-3.5 shrink-0 animate-spin" />
        ) : state.status === "downloaded" ? (
          <LuRotateCw className="h-3.5 w-3.5 shrink-0" />
        ) : (
          <LuSparkles className="h-3.5 w-3.5 shrink-0" />
        )}
        {!collapsed && <span className="truncate">{pillLabel}</span>}
      </button>

      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
          <Card className="w-full max-w-md rounded-2xl border-border/80 bg-card py-0 shadow-xl">
            <CardContent className="p-5 space-y-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-base font-semibold">
                    {isZh ? `发现片小二新版本 v${state.latestVersion}` : `New version v${state.latestVersion}`}
                  </h3>
                  <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                    {isZh
                      ? `当前版本 v${state.currentVersion} → 最新版本 v${state.latestVersion}（升级保留所有项目与设置）`
                      : `v${state.currentVersion} → v${state.latestVersion} (all local projects & settings preserved)`}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="rounded-lg p-1 text-muted-foreground hover:bg-secondary hover:text-foreground"
                >
                  <LuX className="h-4 w-4" />
                </button>
              </div>

              {state.notes && (
                <div className="max-h-44 overflow-y-auto rounded-xl bg-secondary/50 p-3 text-xs leading-relaxed whitespace-pre-wrap text-foreground">
                  {state.notes}
                </div>
              )}

              {state.status === "downloading" && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs tabular-nums text-muted-foreground">
                    <span>
                      {formatBytes(state.transferredBytes)} / {formatBytes(state.totalBytes)}
                      {state.bytesPerSecond > 0 ? ` · ${formatBytes(state.bytesPerSecond)}/s` : ""}
                    </span>
                    <span className="font-medium text-foreground">{state.percent}%</span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-secondary">
                    <div
                      className="h-full rounded-full brand-gradient transition-[width] duration-300"
                      style={{ width: `${state.percent}%` }}
                    />
                  </div>
                </div>
              )}

              {state.error && (
                <p className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">{state.error}</p>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                <Button variant="outline" size="sm" className="text-xs" onClick={() => setModalOpen(false)}>
                  {isZh ? "稍后" : "Later"}
                </Button>
                {state.status === "downloaded" ? (
                  <Button size="sm" className="brand-gradient text-white text-xs" onClick={() => void install()}>
                    <LuRotateCw className="mr-1.5 h-3.5 w-3.5" />
                    {isZh ? "立即重启安装" : "Restart & install"}
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    disabled={state.status === "downloading" || state.status === "installing"}
                    className="brand-gradient text-white text-xs"
                    onClick={() => void download()}
                  >
                    {state.status === "downloading" ? (
                      <>
                        <LuLoaderCircle className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                        {isZh ? `下载中 ${state.percent}%` : `Downloading ${state.percent}%`}
                      </>
                    ) : (
                      <>
                        <LuArrowDownToLine className="mr-1.5 h-3.5 w-3.5" />
                        {state.status === "error"
                          ? (isZh ? "重试下载" : "Retry download")
                          : (isZh ? "立即下载更新" : "Download update")}
                      </>
                    )}
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </>
  );
}

/** Settings card for checking, downloading, and installing desktop online updates. */
export function SettingsUpdateCard() {
  const locale = useLocale();
  const isZh = locale !== "en";
  const { bridgeAvailable, state, check, download, install } = useDesktopUpdater();

  return (
    <div className="rounded-2xl border border-border/70 bg-card p-4 sm:p-5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-foreground">
              {isZh ? "版本与在线更新" : "Version & Online Updates"}
            </h3>
            <span className="rounded-full bg-secondary px-2.5 py-0.5 text-xs font-mono text-muted-foreground tabular-nums">
              v{state?.currentVersion || "0.16.0"}
            </span>
          </div>
          <p className="text-xs text-muted-foreground">
            {bridgeAvailable
              ? (isZh
                  ? "更新源：阿里云 OSS（mamamafeng.oss-cn-shanghai.aliyuncs.com/pianxiaoer）优先，GitHub Release 自动兜底；升级保留所有项目与设置。"
                  : "Feed: Aliyun OSS primary with GitHub Releases fallback; upgrades preserve all local projects and settings.")
              : (isZh ? "当前在浏览器模式下运行；在线更新功能仅在片小二桌面客户端内可用。" : "Running in browser mode; in-app updater is available in the desktop app.")}
          </p>
        </div>

        {bridgeAvailable && state && (
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {state.status === "available" && (
              <Button size="sm" className="brand-gradient text-white text-xs" onClick={() => void download()}>
                <LuArrowDownToLine className="mr-1.5 h-3.5 w-3.5" />
                {isZh ? `下载 v${state.latestVersion}` : `Download v${state.latestVersion}`}
              </Button>
            )}
            {state.status === "downloaded" && (
              <Button size="sm" className="brand-gradient text-white text-xs" onClick={() => void install()}>
                <LuRotateCw className="mr-1.5 h-3.5 w-3.5" />
                {isZh ? `重启更新到 v${state.latestVersion}` : `Restart to v${state.latestVersion}`}
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              className="text-xs"
              disabled={state.status === "checking" || state.status === "downloading" || state.status === "installing"}
              onClick={() => void check()}
            >
              {state.status === "checking" ? (
                <>
                  <LuLoaderCircle className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  {isZh ? "检查中…" : "Checking…"}
                </>
              ) : (
                <>
                  <LuRefreshCw className="mr-1.5 h-3.5 w-3.5" />
                  {isZh ? "检查更新" : "Check for updates"}
                </>
              )}
            </Button>
          </div>
        )}
      </div>

      {bridgeAvailable && state?.status === "not-available" && (
        <p className="flex items-center gap-1.5 text-xs text-emerald-700 dark:text-emerald-300">
          <LuCircleCheck className="h-3.5 w-3.5 shrink-0" />
          {isZh ? `当前已是最新版本（v${state.currentVersion}）` : `You are up to date (v${state.currentVersion})`}
        </p>
      )}

      {bridgeAvailable && state?.status === "downloading" && (
        <div className="space-y-1.5 pt-1">
          <div className="flex items-center justify-between text-xs tabular-nums text-muted-foreground">
            <span>
              {isZh ? `正在下载 v${state.latestVersion}` : `Downloading v${state.latestVersion}`} · {formatBytes(state.transferredBytes)} / {formatBytes(state.totalBytes)}
              {state.bytesPerSecond > 0 ? ` · ${formatBytes(state.bytesPerSecond)}/s` : ""}
            </span>
            <span className="font-medium text-foreground">{state.percent}%</span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-secondary">
            <div
              className="h-full rounded-full brand-gradient transition-[width] duration-300"
              style={{ width: `${state.percent}%` }}
            />
          </div>
        </div>
      )}

      {bridgeAvailable && state?.notes && (state.status === "available" || state.status === "downloaded") && (
        <div className="rounded-xl bg-secondary/45 p-3 text-xs leading-relaxed whitespace-pre-wrap text-foreground">
          {state.notes}
        </div>
      )}

      {bridgeAvailable && state?.error && (
        <p className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">{state.error}</p>
      )}
    </div>
  );
}
