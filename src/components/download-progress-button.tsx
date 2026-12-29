"use client";

import { useEffect, useRef, useState } from "react";
import { LuCheck, LuDownload, LuLoaderCircle } from "react-icons/lu";
import { cn } from "@/lib/utils";

interface DownloadProgressButtonProps {
  url: string;
  fileName?: string;
  label: string;
  locale?: "zh" | "en" | string;
  variant?: "primary" | "outline" | "ghost";
  className?: string;
  size?: "sm" | "md";
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function inferFilename(url: string, contentDisposition: string | null, fallback?: string): string {
  if (fallback?.trim()) return fallback.trim();
  if (contentDisposition) {
    const match = /filename\*?=(?:UTF-8'')?["']?([^"';\r\n]+)["']?/i.exec(contentDisposition);
    if (match?.[1]) {
      try {
        return decodeURIComponent(match[1]);
      } catch {
        return match[1];
      }
    }
  }
  try {
    const pathname = new URL(url, window.location.origin).pathname;
    const base = pathname.split("/").filter(Boolean).pop();
    if (base) return base;
  } catch {
    /* ignore */
  }
  return "video.mp4";
}

/**
 * Streaming download button with live percentage & byte progress bar.
 * Reads the response body via ReadableStream so Electron & desktop browsers
 * show clear progress instead of appearing frozen on multi-MB MP4 downloads.
 */
export function DownloadProgressButton({
  url,
  fileName,
  label,
  locale = "zh",
  variant = "outline",
  className,
  size = "md",
}: DownloadProgressButtonProps) {
  const zh = locale !== "en";
  const [state, setState] = useState<"idle" | "downloading" | "done" | "error">("idle");
  const [percent, setPercent] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(0);
  const [total, setTotal] = useState(0);
  const [errMsg, setErrMsg] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const resetTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (resetTimerRef.current) window.clearTimeout(resetTimerRef.current);
    };
  }, []);

  const triggerDownload = async () => {
    if (state === "downloading") return;
    if (resetTimerRef.current) {
      window.clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setState("downloading");
    setPercent(0);
    setLoaded(0);
    setTotal(0);
    setErrMsg("");

    try {
      const targetUrl = url.includes("?") ? `${url}&download=1` : `${url}?download=1`;
      const res = await fetch(targetUrl, { signal: ctrl.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      const contentLength = Number(res.headers.get("content-length") || 0);
      if (contentLength > 0) setTotal(contentLength);
      const resolvedName = inferFilename(url, res.headers.get("content-disposition"), fileName);

      const reader = res.body?.getReader();
      let blob: Blob;
      if (reader) {
        const chunks: BlobPart[] = [];
        let received = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            chunks.push(value);
            received += value.byteLength;
            setLoaded(received);
            if (contentLength > 0) {
              setPercent(Math.min(100, Math.round((received / contentLength) * 100)));
            } else {
              setPercent(null);
            }
          }
        }
        blob = new Blob(chunks, { type: res.headers.get("content-type") || "application/octet-stream" });
      } else {
        blob = await res.blob();
        setLoaded(blob.size);
        setPercent(100);
      }

      const objectUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = objectUrl;
      a.download = resolvedName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);

      setPercent(100);
      setState("done");
      resetTimerRef.current = window.setTimeout(() => {
        setState("idle");
        setPercent(null);
      }, 2500);
    } catch (e) {
      if (ctrl.signal.aborted) {
        setState("idle");
        return;
      }
      setState("error");
      setErrMsg(e instanceof Error ? e.message : zh ? "下载失败" : "Download failed");
      resetTimerRef.current = window.setTimeout(() => {
        setState("idle");
        setErrMsg("");
      }, 4000);
    } finally {
      abortRef.current = null;
    }
  };

  const baseTone =
    variant === "primary"
      ? "bg-primary text-primary-foreground hover:bg-primary/90 border border-transparent"
      : variant === "ghost"
      ? "bg-transparent text-primary hover:bg-muted border border-transparent"
      : "border border-border bg-background text-foreground hover:bg-muted";

  const heightCls = size === "sm" ? "h-8 px-3 text-xs" : "min-h-9 px-4 text-sm";

  const progressText =
    state === "downloading"
      ? percent !== null
        ? zh
          ? `下载中 ${percent}%${total > 0 ? ` · ${formatBytes(loaded)}/${formatBytes(total)}` : ""}`
          : `Downloading ${percent}%`
        : zh
        ? `下载中 ${formatBytes(loaded)}`
        : `Downloading ${formatBytes(loaded)}`
      : state === "done"
      ? zh
        ? "已开始保存"
        : "Saved"
      : state === "error"
      ? zh
        ? `下载失败（${errMsg || "重试"}）`
        : "Download failed"
      : label;

  return (
    <button
      type="button"
      onClick={() => void triggerDownload()}
      disabled={state === "downloading"}
      className={cn(
        "relative inline-flex items-center justify-center gap-1.5 overflow-hidden rounded-lg font-medium transition-colors disabled:cursor-wait",
        baseTone,
        heightCls,
        state === "done" && "border-emerald-500/50 bg-emerald-600 text-white hover:bg-emerald-600",
        state === "error" && "border-destructive/50 text-destructive",
        className,
      )}
    >
      {state === "downloading" && (
        <span
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute inset-y-0 left-0 transition-[width] duration-150",
            variant === "primary" ? "bg-white/20" : "bg-primary/15",
          )}
          style={{ width: `${percent ?? 35}%` }}
        />
      )}
      <span className="relative z-10 inline-flex items-center gap-1.5">
        {state === "downloading" ? (
          <LuLoaderCircle className="size-3.5 animate-spin shrink-0" />
        ) : state === "done" ? (
          <LuCheck className="size-3.5 shrink-0" />
        ) : (
          <LuDownload className="size-3.5 shrink-0" />
        )}
        <span className="tabular-nums">{progressText}</span>
      </span>
    </button>
  );
}
