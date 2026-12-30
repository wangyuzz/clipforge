"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { LuDownload, LuLoaderCircle, LuMaximize2, LuSmartphone } from "react-icons/lu";
import { useRouter } from "next/navigation";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useLocale, useT } from "@/lib/i18n";
import { PlatformPreview } from "@/components/platform-preview";
import { DownloadProgressButton } from "@/components/download-progress-button";
import { PLATFORM_SPECS } from "@/lib/platform-specs";
import { DEFAULT_VIDEO_FRAMING, type VideoFraming } from "@/lib/video-framing";

export interface ExportComposition {
  id: string;
  url: string | null;
  label?: string | null;
  createdAt?: string | number | null;
}
type Result = { status: "running" | "done" | "error"; url?: string; error?: string; report?: { message: { zh: string; en: string } } };
const platformKeys = Object.keys(PLATFORM_SPECS);
const nameKeys: Record<string, string> = { douyin: "platformDouyin", kuaishou: "platformKuaishou", xiaohongshu: "platformXiaohongshu", shipinhao: "platformShipinhao", tiktok: "platformTiktok", reels: "platformReels", shorts: "platformShorts" };

export function PlatformExportPanel({ projectId, compositions, compositionId, video }: { projectId: string; compositions: ExportComposition[]; compositionId: string; video: RefObject<HTMLVideoElement | null> }) {
  const t = useT("exportPage");
  const locale = useLocale();
  const router = useRouter();
  const source = compositions.find((item) => item.id === compositionId);
  const [framing, setFraming] = useState<VideoFraming>({ ...DEFAULT_VIDEO_FRAMING });
  const [selected, setSelected] = useState<string[]>(platformKeys);
  const [previewPlatform, setPreviewPlatform] = useState("douyin");
  const [sourceRatio, setSourceRatio] = useState(0);
  const [guide, setGuide] = useState(true);
  const spec = PLATFORM_SPECS[previewPlatform];
  const cropAxis = !sourceRatio || sourceRatio === spec.w / spec.h ? null
    : sourceRatio > spec.w / spec.h ? "positionX" : "positionY";
  const zh = locale === "zh";
  const platformName = t(nameKeys[previewPlatform]);
  const [preview, setPreview] = useState<{ image: string; time: number } | null>(null);
  const [results, setResults] = useState<Record<string, Result>>({});
  const [busy, setBusy] = useState<"preview" | "export" | null>(null);
  const [message, setMessage] = useState<null | { kind: "progress"; done: number; total: number } | { kind: "cancelled" } | { kind: "error"; text: string }>(null);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  const reset = () => { setPreview(null); setResults({}); setMessage(null); };
  const updateFraming = (next: VideoFraming) => { reset(); setFraming(next); };
  const request = async (platform: string, signal: AbortSignal, previewOnly = false) => {
    const response = await fetch(`/api/project/${projectId}/export-platform`, {
      method: "POST", signal,
      headers: { "Content-Type": "application/json", "Accept-Language": locale },
      body: JSON.stringify({ compositionId, platform, framing, ...(previewOnly ? { preview: true, previewTime: video.current?.currentTime ?? 0 } : {}) }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || t("exportFailed"));
    return data;
  };
  const previewFrame = async () => {
    if (controller.current || !source?.url) return;
    const active = new AbortController();
    controller.current = active;
    video.current?.pause();
    const time = video.current?.currentTime;
    setBusy("preview"); setMessage(null); setPreview(null);
    try {
      const data = await request(previewPlatform, active.signal, true);
      if (!active.signal.aborted && video.current?.paused && video.current.currentTime === time) {
        setPreview({ image: data.preview, time: data.previewTime });
      }
    } catch (error) {
      setMessage(active.signal.aborted ? { kind: "cancelled" } : { kind: "error", text: error instanceof Error ? error.message : t("exportFailed") });
    } finally { controller.current = null; setBusy(null); }
  };
  const [exportElapsed, setExportElapsed] = useState(0);
  const [exportProgress, setExportProgress] = useState<{ processed: number; succeeded: number; failed: number; total: number } | null>(null);
  useEffect(() => {
    if (busy !== "export") return;
    const started = Date.now();
    const timer = window.setInterval(() => {
      setExportElapsed(Math.floor((Date.now() - started) / 1000));
    }, 500);
    return () => window.clearInterval(timer);
  }, [busy]);

  const exportPlatforms = async (platforms: string[]) => {
    if (controller.current || !source?.url || !platforms.length) return;
    const active = new AbortController();
    controller.current = active;
    setExportElapsed(0);
    setBusy("export"); setMessage(null);
    setExportProgress({ processed: 0, succeeded: 0, failed: 0, total: platforms.length });
    let processed = 0;
    let succeeded = 0;
    let failed = 0;
    try {
      for (const platform of platforms) {
        if (active.signal.aborted) break;
        setResults((previous) => ({ ...previous, [platform]: { status: "running" } }));
        try {
          const data = await request(platform, active.signal);
          setResults((previous) => ({ ...previous, [platform]: { status: "done", url: data.url, report: data.report } }));
          succeeded++;
        } catch (error) {
          const detail = active.signal.aborted ? t("framingCancelled") : error instanceof Error ? error.message : t("exportFailed");
          setResults((previous) => ({ ...previous, [platform]: { status: "error", error: detail } }));
          failed++;
        }
        processed++;
        if (!active.signal.aborted) {
          setExportProgress({ processed, succeeded, failed, total: platforms.length });
          setMessage({ kind: "progress", done: processed, total: platforms.length });
        }
      }
      if (active.signal.aborted) setMessage({ kind: "cancelled" });
    } finally { controller.current = null; setBusy(null); }
  };

  const failedPlatforms = platformKeys.filter((k) => results[k]?.status === "error");
  const messageText = message?.kind === "progress"
    ? (exportProgress && exportProgress.failed > 0
        ? (zh
            ? `已处理 ${exportProgress.processed}/${exportProgress.total} 个平台（成功 ${exportProgress.succeeded}，失败 ${exportProgress.failed}）`
            : `Processed ${exportProgress.processed}/${exportProgress.total} (${exportProgress.succeeded} succeeded, ${exportProgress.failed} failed)`)
        : t("framingProgress", { done: message.done, total: message.total }))
    : message?.kind === "cancelled" ? t("framingCancelled") : message?.kind === "error" ? message.text : "";
  return <Card className="glass-card mb-6">
    <CardContent className="p-5 space-y-4">
      <div className="flex items-center gap-2"><LuSmartphone aria-hidden="true" className="size-4 text-primary" /><h3 className="text-sm font-semibold">{t("multiExportTitle")}</h3></div>
      <p className="text-sm text-muted-foreground">{t("framingIntro")}</p>
      <fieldset disabled={busy !== null} className="space-y-4 disabled:opacity-70">
        <label className="block text-sm space-y-1.5">
          <span>{t("framingSource")}</span>
          <select className="w-full min-h-11 rounded-md border border-border bg-background px-3" value={compositionId} onChange={event => router.push(`/project/${projectId}/export?compositionId=${encodeURIComponent(event.target.value)}`)}>
            {compositions.map((item, index) => <option key={item.id} value={item.id}>{index + 1}. {item.label || t("historyUnlabeled")} · {item.createdAt ? new Date(item.createdAt).toLocaleString(locale === "en" ? "en-US" : "zh-CN") : item.id}</option>)}
          </select>
        </label>
        <div className="grid gap-3 sm:grid-cols-3" role="radiogroup" aria-label={t("framingMode")}>
          {(["blur", "fit", "crop"] as const).map((mode) => <label key={mode} className={`flex min-h-11 items-center gap-2 rounded-lg border p-3 text-sm cursor-pointer ${framing.mode === mode ? "border-primary bg-primary/5" : "border-border"}`}>
            <input type="radio" name={`framing-${projectId}`} value={mode} checked={framing.mode === mode} onChange={() => updateFraming({ ...framing, mode })} />
            {t(`framingMode_${mode}`)}
          </label>)}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
            {t("framingPreviewPlatform")}
            <select className="h-10 rounded-md border border-border bg-background px-2" value={previewPlatform}
              onChange={event => { setPreview(null); setMessage(null); setPreviewPlatform(event.target.value); }}>
              {platformKeys.map(key => <option key={key} value={key}>{t(nameKeys[key])}</option>)}
            </select>
          </label>
          <label className="flex min-h-10 items-center gap-2 text-sm">
            <input type="checkbox" checked={guide} onChange={event => setGuide(event.target.checked)} />
            {zh ? "显示安全区" : "Show safe area"}
          </label>
          <Button variant="outline" disabled={!source?.url} className="h-10 sm:ml-auto" onClick={() => void previewFrame()}>
            {busy === "preview" && <LuLoaderCircle aria-hidden="true" className="size-4 animate-spin" />}
            {zh ? "核对当前导出帧" : "Check exact frame"}
          </Button>
        </div>
        {sourceRatio > 0 && !cropAxis && <p className="text-xs text-muted-foreground">
          {zh ? "原片与预览平台比例相同，三种构图效果一致。原片自带的黑边会保留。" : "Source and target ratios match. All modes preserve the frame, including existing black bars."}
        </p>}
        {framing.mode === "crop" && cropAxis && <label className="block text-sm">
          <span>{t(cropAxis === "positionX" ? "framingHorizontal" : "framingVertical")} · {Math.round(framing[cropAxis] * 100)}%</span>
          <input type="range" min="0" max="100" step="1" value={Math.round(framing[cropAxis] * 100)} onChange={(event) => updateFraming({ ...framing, [cropAxis]: Number(event.target.value) / 100 })} className="block w-full h-9 accent-primary" />
          <span className="text-xs text-muted-foreground">{t("framingCropHint")}</span>
        </label>}
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="min-w-0 space-y-2">
            <div className="flex min-h-8 items-center justify-between gap-2">
              <p className="text-sm font-medium">{t("framingOriginal")}</p>
              {source?.url && (
                <button
                  type="button"
                  onClick={() => {
                    const el = video.current;
                    if (el && typeof el.requestFullscreen === "function") {
                      void el.requestFullscreen().catch(() => {});
                    }
                  }}
                  className="inline-flex h-7 items-center gap-1 rounded-lg border border-border/70 bg-card px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-secondary"
                >
                  <LuMaximize2 className="h-3 w-3" />
                  {zh ? "全屏观看" : "Fullscreen"}
                </button>
              )}
            </div>
            {source?.url && <video key={source.id} ref={video} src={source.url} controls playsInline preload="auto"
              onLoadedMetadata={({ currentTarget }) => setSourceRatio(currentTarget.videoWidth / currentTarget.videoHeight)}
              onPlay={() => setPreview(null)} onSeeking={() => setPreview(null)}
              aria-label={t("framingOriginal")} className="h-96 w-full rounded-lg bg-black object-contain sm:h-[460px]" />}
            <p className="text-xs leading-5 text-muted-foreground">
              {zh ? "播放或拖动原片，平台画面同步更新。核对导出帧会暂停播放，使用本地导出引擎生成这一帧。" :
                "Play or seek to update both views. Check exact frame pauses playback and renders a local still."}
            </p>
          </div>
          <div className="min-w-0 space-y-2">
            <div className="flex min-h-8 flex-wrap items-center justify-between gap-1">
              <strong className="text-sm">{platformName} · {spec.ratio}</strong>
              <span className="text-xs tabular-nums text-muted-foreground">{spec.w} × {spec.h} · ≤ {spec.maxFps} fps · {spec.maxVideoKbps / 1000} Mbps</span>
            </div>
            <div className="flex h-96 items-center justify-center overflow-hidden rounded-lg bg-zinc-900 [container-type:size] sm:h-[460px]">
              <PlatformPreview video={video} platform={previewPlatform} sourceId={compositionId} framing={framing}
                guide={guide} still={preview?.image} label={platformName + " · " + t("framingPreviewAlt")} />
            </div>
            {preview && <p className="text-xs text-emerald-700 dark:text-emerald-400">{t("framingPreviewAt", { time: preview.time.toFixed(1) })}</p>}
            <p className="text-xs leading-5 text-muted-foreground">
              {guide && (zh ? "暗区可能被平台按钮或文案遮挡，辅助线不会导出。" : "Shaded areas may be covered by app controls. Guides are not exported. ")}
              {zh ? "相同比例的平台构图一致，预览不改变下方批量选择。" : "Same ratios share framing. Preview does not change the batch selection."}
            </p>
            <Button disabled={!source?.url} onClick={() => void exportPlatforms([previewPlatform])} className="h-10 w-full">
              {results[previewPlatform]?.status === "running" ? <LuLoaderCircle className="animate-spin" /> : <LuDownload />}
              {results[previewPlatform]?.status === "running"
                ? (zh ? `正在导出${platformName}版… (${exportElapsed}s)` : `Exporting ${platformName}… (${exportElapsed}s)`)
                : t("exportPlatform", { platform: platformName })}
            </Button>
            {results[previewPlatform]?.url && (
              <DownloadProgressButton
                url={results[previewPlatform].url!}
                label={t("downloadPlatform", { platform: platformName })}
                locale={locale}
                variant="outline"
                className="w-full h-10"
              />
            )}
            {results[previewPlatform]?.error && <p role="alert" className="text-xs text-destructive">{results[previewPlatform].error}</p>}
          </div>
        </div>
      </fieldset>
      {(busy || messageText) && <div className="space-y-2 rounded-lg border border-border/60 bg-muted/20 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p role="status" aria-live="polite" className="text-sm text-muted-foreground">
            {busy && <LuLoaderCircle aria-hidden="true" className="inline size-4 mr-1.5 animate-spin" />}
            {messageText || (busy === "export"
              ? (zh ? `正在本地转码导出…（已用 ${exportElapsed}s）` : `${t("batchExporting")} (${exportElapsed}s)`)
              : busy === "preview" ? t("framingPreviewLoading") : "")}
          </p>
          {busy && <Button variant="outline" size="sm" onClick={() => controller.current?.abort()}>{t("framingCancel")}</Button>}
          {!busy && failedPlatforms.length > 0 && (
            <Button variant="outline" size="sm" onClick={() => void exportPlatforms(failedPlatforms)}>
              {zh ? `仅重试失败平台 (${failedPlatforms.length})` : `Retry failed (${failedPlatforms.length})`}
            </Button>
          )}
        </div>
        {busy === "export" && (
          <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-primary transition-[width] duration-300"
              style={{
                width: `${
                  exportProgress && exportProgress.total > 1
                    ? Math.max(8, Math.round((exportProgress.processed / exportProgress.total) * 100))
                    : Math.min(92, 15 + exportElapsed * 8)
                }%`,
              }}
            />
          </div>
        )}
      </div>}
      <details className="group border-t pt-3">
        <summary className="cursor-pointer text-sm font-medium">{zh ? "批量导出" : "Batch export"} · {selected.length} / {platformKeys.length}</summary>
      <div className="my-3 flex flex-wrap gap-2 items-center">
        <Button variant="outline" disabled={busy !== null || selected.length === 0 || !source?.url} className="min-h-11" onClick={() => void exportPlatforms(selected)}><LuDownload aria-hidden="true" className="size-4" />{t("framingExportSelected", { count: selected.length })}</Button>

      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        {platformKeys.map((key) => {
          const spec = PLATFORM_SPECS[key]; const result = results[key];
          return <div key={key} className="rounded-lg border border-border/50 bg-muted/10 p-3 space-y-2">
            <label className="flex min-h-11 items-center gap-2 text-sm font-medium"><input type="checkbox" checked={selected.includes(key)} disabled={busy !== null} onChange={(event) => setSelected((items) => event.target.checked ? platformKeys.filter((item) => items.includes(item) || item === key) : items.filter((item) => item !== key))} />{t(nameKeys[key])}</label>
            <p className="text-xs text-muted-foreground">{spec.ratio} · {spec.w} × {spec.h}</p>
            {result?.url && (
              <DownloadProgressButton
                url={result.url}
                label={t("downloadPlatform", { platform: t(nameKeys[key]) })}
                locale={locale}
                variant="outline"
                className="w-full min-h-11 text-primary"
              />
            )}
            {result?.report && <p className="text-xs text-muted-foreground">{result.report.message[locale === "en" ? "en" : "zh"]}</p>}
            {result?.error && <p role="alert" className="text-xs text-destructive">{result.error}</p>}
            {result?.status !== "done" && <Button variant="outline" className="w-full min-h-11 text-xs" disabled={busy !== null || !source?.url} onClick={() => void exportPlatforms([key])}>{result?.status === "running" ? t("exporting") : result?.status === "error" ? t("retryExport") : t("exportPlatform", { platform: t(nameKeys[key]) })}</Button>}
          </div>;
        })}
      </div>
      </details>
    </CardContent>
  </Card>;
}
