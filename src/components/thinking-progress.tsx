"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Loader2, Sparkles } from "lucide-react";

export interface ThinkingStep {
  id: string;
  label: string;
}

interface ThinkingProgressProps {
  active: boolean;
  stageLabel?: string;
  steps?: ThinkingStep[];
  activeStepIndex?: number;
  thinkingText: string;
  writtenChars?: number;
  previewImageUrl?: string;
  previewCaption?: string;
  locale?: "zh" | "en";
  className?: string;
  /** Keep the collapsible thinking drawer visible after completion when reasoning was produced */
  keepAfterDone?: boolean;
}

/**
 * Shared live progress + collapsible AI reasoning (chain-of-thought) panel
 * used across all interactive LLM workflows (Media Lab, Script Judge, Clone, Publish).
 */
export function ThinkingProgress({
  active,
  stageLabel,
  steps,
  activeStepIndex = 0,
  thinkingText,
  writtenChars = 0,
  previewImageUrl,
  previewCaption,
  locale = "zh",
  className = "",
  keepAfterDone = false,
}: ThinkingProgressProps) {
  const [expanded, setExpanded] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!active) return;
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setElapsedSec(Math.max(1, Math.floor((Date.now() - startedAt) / 1000)));
    }, 1000);
    return () => {
      window.clearInterval(timer);
      setElapsedSec(0);
    };
  }, [active]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el && expanded) el.scrollTop = el.scrollHeight;
  }, [thinkingText, expanded]);

  const hasThinking = thinkingText.trim().length > 0;
  if (!active && !(keepAfterDone && hasThinking)) return null;

  const zh = locale !== "en";

  return (
    <div
      role="status"
      aria-live="polite"
      className={`rounded-xl border border-border/70 bg-card/70 p-3.5 text-xs ${className}`}
    >
      {active && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2 font-medium text-foreground">
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-primary" aria-hidden="true" />
            <span className="truncate">{stageLabel || (zh ? "AI 处理中…" : "AI working…")}</span>
          </div>
          <div className="flex shrink-0 items-center gap-2 text-[11px] tabular-nums text-muted-foreground">
            {writtenChars > 0 && (
              <span>{zh ? `已输出 ${writtenChars} 字` : `${writtenChars} chars`}</span>
            )}
            <span>{zh ? `已用时 ${elapsedSec}s` : `${elapsedSec}s`}</span>
          </div>
        </div>
      )}

      {active && steps && steps.length > 0 && (
        <div className="mt-2.5 grid gap-1.5" style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}>
          {steps.map((step, idx) => {
            const done = idx < activeStepIndex;
            const current = idx === activeStepIndex;
            return (
              <div
                key={step.id}
                className={`rounded-lg border px-2 py-1.5 text-center text-[11px] transition-colors ${
                  current
                    ? "border-primary/50 bg-primary/10 font-medium text-primary"
                    : done
                      ? "border-emerald-500/35 bg-emerald-500/8 text-emerald-600 dark:text-emerald-400"
                      : "border-border/50 text-muted-foreground"
                }`}
              >
                {done ? "✓ " : ""}{step.label}
              </div>
            );
          })}
        </div>
      )}

      {previewImageUrl && (
        <div className="mt-3 overflow-hidden rounded-lg border border-border/60 bg-black/40">
          {/* eslint-disable-next-line @next/next/no-img-element -- local data URI preview */}
          <img src={previewImageUrl} alt={previewCaption || ""} className="w-full object-contain" />
          {previewCaption && (
            <div className="border-t border-border/40 bg-background/70 px-2.5 py-1 text-[11px] text-muted-foreground">
              {previewCaption}
            </div>
          )}
        </div>
      )}

      {(hasThinking || active) && (
        <div className={active || previewImageUrl ? "mt-2.5" : ""}>
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="flex w-full items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/30 px-2.5 py-1.5 text-left text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
          >
            <span className="inline-flex items-center gap-1.5">
              <Sparkles className="h-3 w-3 text-primary" aria-hidden="true" />
              {zh ? "AI 思考过程（思维链）" : "AI reasoning (chain of thought)"}
              {hasThinking && (
                <span className="font-normal opacity-75">
                  · {thinkingText.length} {zh ? "字" : "chars"}
                </span>
              )}
            </span>
            {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          </button>
          {expanded && (
            <div
              ref={scrollRef}
              className="mt-1.5 max-h-52 overflow-y-auto whitespace-pre-wrap rounded-lg border border-border/50 bg-background/70 p-2.5 font-mono text-[11px] leading-relaxed text-muted-foreground"
            >
              {hasThinking
                ? thinkingText
                : zh
                  ? "等待模型输出思考过程（部分非思考模型不返回思维链，将直接输出结果）…"
                  : "Waiting for model reasoning (non-reasoning models output directly)…"}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
