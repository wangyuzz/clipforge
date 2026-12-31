"use client";

import { randomUUID } from "@/lib/uuid";
import { useState, useCallback, useRef, useEffect, useSyncExternalStore } from "react";
import Link from "next/link";
import {
  LuCheck,
  LuChevronDown,
  LuChevronRight,
  LuClock,
  LuFileText,
  LuFilm,
  LuImage,
  LuLoaderCircle,
  LuPackage,
  LuSparkles,
  LuSquare,
  LuZap,
} from "react-icons/lu";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useProductLibraryStore } from "@/lib/stores/product-library-store";
import { useSettingsStore } from "@/lib/stores/settings-store";
import { getExampleProducts } from "@/lib/examples";
import { buildVariationPlan } from "@/lib/variation-plan";
import { readSseJsonStream } from "@/lib/sse-client";
import { useT, useLocale } from "@/lib/i18n";

type TaskStatus = "pending" | "generating" | "composing" | "done" | "failed";
type TaskStep = "queued" | "project" | "script" | "compose" | "done" | "failed";

interface BatchTask {
  id: string;
  productName: string;
  thumbnail?: string;
  status: TaskStatus;
  step: TaskStep;
  percent: number;
  stageText: string;
  writtenChars: number;
  thinkingText: string;
  startedAt?: number;
  finishedAt?: number;
  projectId?: string;
  error?: string;
  variation?: string;
}

interface BatchJobItemRow {
  id: string;
  productId: string;
  productName: string;
  variation: string | null;
  projectId: string | null;
  compositionId: string | null;
  status: TaskStatus;
  error: string | null;
}

interface ResumableJob {
  job: { id: string; total: number; config: Record<string, unknown> | null };
  items: BatchJobItemRow[];
}

const STYLE_OPTIONS = [
  { value: "auto", zh: "智能推荐", en: "Auto" },
  { value: "pain_point", zh: "痛点种草", en: "Pain point" },
  { value: "scene", zh: "场景安利", en: "Scenario" },
  { value: "comparison", zh: "对比实测", en: "Comparison" },
  { value: "talking_head", zh: "达人口播", en: "Presenter" },
  { value: "unboxing", zh: "开箱测评", en: "Unboxing" },
  { value: "drama", zh: "情景短剧", en: "Mini drama" },
] as const;

const VIDEO_MODE_OPTIONS = [
  { value: "product_closeup", zh: "产品特写", en: "Product closeup" },
  { value: "scene_demo", zh: "场景演示", en: "Scene demo" },
  { value: "live_presenter", zh: "真人出镜", en: "Presenter" },
  { value: "graphic_montage", zh: "图文混剪", en: "Montage" },
] as const;

const DURATION_OPTIONS = ["15", "30", "45", "60", "90"] as const;

const STYLE_LABELS_ZH: Record<string, string> = {
  pain_point: "痛点种草",
  scene: "场景安利",
  comparison: "对比实测",
  story: "剧情带货",
  talking_head: "达人口播",
  unboxing: "开箱测评",
  drama: "情景短剧",
  auto: "智能推荐",
};

const emptySubscribe = () => () => {};

function formatVariationClean(
  slot: ReturnType<typeof buildVariationPlan>[number],
  zh: boolean,
): string {
  const rawStyle = slot.styleType || "auto";
  const styleName = STYLE_LABELS_ZH[rawStyle] || rawStyle;
  const parts = [
    zh ? `风格：${styleName}` : `Style: ${rawStyle}`,
    slot.bgmMood ? `BGM: ${slot.bgmMood}` : null,
    slot.karaoke ? (zh ? "卡拉OK字幕" : "Karaoke") : (zh ? "短句字幕" : "Standard captions"),
  ].filter(Boolean);
  return parts.join(" · ");
}

export default function BatchPage() {
  const t = useT("batch");
  const locale = useLocale();
  const zh = locale !== "en";
  const mounted = useSyncExternalStore(emptySubscribe, () => true, () => false);

  const { products, incrementVideoCount, addProduct } = useProductLibraryStore();
  const { llm } = useSettingsStore();

  const [selectedProducts, setSelectedProducts] = useState<Set<string>>(new Set());
  const [videoMode, setVideoMode] = useState<string>("product_closeup");
  const [scriptStyle, setScriptStyle] = useState<string>("auto");
  const [duration, setDuration] = useState<string>("45");
  const [autoCompose, setAutoCompose] = useState(false);
  const [productCard, setProductCard] = useState(true);
  const [antiHomogeneity, setAntiHomogeneity] = useState(true);
  const [configError, setConfigError] = useState("");

  const [isGenerating, setIsGenerating] = useState(false);
  const [batchTasks, setBatchTasks] = useState<BatchTask[]>([]);
  const [expandedThinking, setExpandedThinking] = useState<Record<string, boolean>>({});
  const [isComplete, setIsComplete] = useState(false);
  const [nowMs, setNowMs] = useState(0);
  const [runStartedAt, setRunStartedAt] = useState<number | null>(null);
  const [resumableJob, setResumableJob] = useState<ResumableJob | null>(null);

  const abortRef = useRef(false);

  // Tick every second while running so elapsed timers stay visibly alive
  useEffect(() => {
    if (!isGenerating) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [isGenerating]);

  // Check for interrupted batch job on mount
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const d = await fetch("/api/batch?active=1").then((r) => r.json());
        if (!cancelled && d?.job && Array.isArray(d.items)) setResumableJob(d as ResumableJob);
      } catch {
        /* non-fatal */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const importExamples = useCallback(() => {
    const existing = new Set(products.map((p) => p.name));
    getExampleProducts(locale).forEach((ex) => {
      if (existing.has(ex.name)) return;
      addProduct({
        id: randomUUID(),
        name: ex.name,
        category: ex.category,
        description: ex.sellingPoints,
        images: [ex.image],
        price: ex.price,
        targetAudience: "",
        videoCount: 0,
        createdAt: new Date(),
      });
    });
  }, [products, addProduct, locale]);

  const toggleProduct = useCallback((productId: string) => {
    setSelectedProducts((prev) => {
      const next = new Set(prev);
      if (next.has(productId)) next.delete(productId);
      else next.add(productId);
      return next;
    });
  }, []);

  const toggleSelectAll = useCallback(() => {
    setSelectedProducts((prev) =>
      prev.size === products.length ? new Set() : new Set(products.map((p) => p.id)),
    );
  }, [products]);

  interface BatchCtx {
    videoMode: string;
    scriptStyle: string;
    duration: string;
    autoCompose: boolean;
    productCard: boolean;
    jobId?: string;
    itemIdByProduct: Map<string, string>;
  }

  const patchTask = (id: string, patch: Partial<BatchTask> | ((prev: BatchTask) => BatchTask)) => {
    setBatchTasks((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        return typeof patch === "function" ? patch(item) : { ...item, ...patch };
      }),
    );
  };

  const reportItem = async (ctx: BatchCtx, productId: string, patch: Record<string, unknown>) => {
    const itemId = ctx.itemIdByProduct.get(productId);
    if (!itemId) return;
    await fetch("/api/batch", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ itemId, patch }),
    }).catch(() => {});
  };

  const pollCompose = async (
    productId: string,
    projectId: string,
    compositionId?: string,
  ): Promise<boolean> => {
    const query = compositionId ? `?compositionId=${encodeURIComponent(compositionId)}` : "";
    for (let i = 0; i < 90 && !abortRef.current; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      const pct = Math.min(96, 72 + Math.round((i / 25) * 24));
      patchTask(productId, {
        percent: pct,
        stageText: zh ? `正在 FFmpeg 合成视频…（${(i + 1) * 2}s）` : `Rendering video… (${(i + 1) * 2}s)`,
      });
      const c = await fetch(`/api/project/${projectId}/compose${query}`)
        .then((x) => x.json())
        .catch(() => ({}));
      const st = c?.composition?.status;
      if (st === "done") return true;
      if (st === "failed") throw new Error(c?.composition?.failureReason || c?.composition?.error || t("errorComposeFailed"));
    }
    return abortRef.current;
  };

  const composeSubChain = async (
    ctx: BatchCtx,
    product: (typeof products)[number],
    projectId: string,
    slot?: ReturnType<typeof buildVariationPlan>[number],
  ) => {
    patchTask(product.id, {
      status: "composing",
      step: "compose",
      percent: 70,
      stageText: zh ? "正在提交视频合成任务…" : "Submitting video render…",
    });
    const scriptResponse = await fetch(`/api/project/${projectId}/scripts`);
    if (!scriptResponse.ok) throw new Error(zh ? "项目脚本不可用" : "Project script unavailable");
    const scripts: { id: string; selected: boolean }[] = await scriptResponse.json();
    const scriptId = (scripts.find((row) => row.selected) ?? scripts[0])?.id;
    if (!scriptId) throw new Error(zh ? "项目脚本不可用" : "Project script unavailable");

    const composeRes = await fetch(`/api/project/${projectId}/compose`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scriptId,
        ...(ctx.productCard && { productCard: true }),
        ...(slot?.bgm ? { freeBgm: true, ...(slot.bgmMood ? { bgmMood: slot.bgmMood } : {}) } : {}),
        ...(slot?.karaoke ? { karaoke: true } : {}),
      }),
    });
    if (!composeRes.ok) {
      const err = await composeRes.json().catch(() => ({}));
      throw new Error(err.error || t("errorComposeFailed"));
    }
    const composeData = await composeRes.json().catch(() => ({}));
    if (composeData?.compositionId) await reportItem(ctx, product.id, { compositionId: composeData.compositionId });
    const composed = await pollCompose(product.id, projectId, composeData?.compositionId);
    if (!composed && !abortRef.current) throw new Error(t("errorComposeFailed"));
  };

  const processOne = async (
    product: (typeof products)[number],
    slot: ReturnType<typeof buildVariationPlan>[number] | undefined,
    ctx: BatchCtx,
    resume?: BatchJobItemRow,
  ) => {
    const now = Date.now();
    patchTask(product.id, {
      status: "generating",
      step: "project",
      percent: 10,
      stageText: zh ? "① 正在创建项目…" : "1. Creating project…",
      startedAt: now,
      error: undefined,
    });
    reportItem(ctx, product.id, { status: "generating" });

    try {
      // Resume shortcut when composition was already submitted (or item was already in composing state):
      // check/discover existing composition first instead of re-generating script or double-submitting FFmpeg.
      if (resume?.projectId && ctx.autoCompose && (resume.compositionId || resume.status === "composing")) {
        patchTask(product.id, {
          status: "composing",
          step: "compose",
          percent: 75,
          projectId: resume.projectId,
          stageText: zh ? "正在恢复之前的合成任务…" : "Resuming composition…",
        });
        const query = resume.compositionId ? `?compositionId=${encodeURIComponent(resume.compositionId)}` : "";
        const checkRes = await fetch(`/api/project/${resume.projectId}/compose${query}`).catch(() => null);
        const c = checkRes?.ok ? await checkRes.json().catch(() => null) : null;
        const discoveredId = (c?.composition?.id as string | undefined) || resume.compositionId || undefined;
        const existingStatus = c?.composition?.status as string | undefined;
        if (existingStatus === "done") {
          // already finished
        } else if (existingStatus === "composing" || existingStatus === "pending" || (!checkRes?.ok && discoveredId)) {
          await reportItem(ctx, product.id, { status: "composing", ...(discoveredId ? { compositionId: discoveredId } : {}) });
          const composed = await pollCompose(product.id, resume.projectId, discoveredId);
          if (!composed && !abortRef.current) throw new Error(t("errorComposeFailed"));
        } else {
          await reportItem(ctx, product.id, { status: "composing" });
          await composeSubChain(ctx, product, resume.projectId, slot);
        }
        if (abortRef.current) return;
        incrementVideoCount(product.id);
        reportItem(ctx, product.id, { status: "done" });
        patchTask(product.id, {
          status: "done",
          step: "done",
          percent: 100,
          projectId: resume.projectId,
          finishedAt: Date.now(),
          stageText: zh ? "全部完成" : "Completed",
        });
        return;
      }

      // Step 1: Create project
      let projectId = resume?.projectId ?? undefined;
      if (!projectId) {
        const projRes = await fetch("/api/project", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: t("projectNameSuffix", { name: product.name }),
            productName: product.name,
            productCategory: product.category,
            productDescription: product.description ?? "",
            productImages: product.images ?? [],
            videoMode: ctx.videoMode,
          }),
        });
        if (!projRes.ok) throw new Error(t("errorProjectCreate"));
        projectId = (await projRes.json()).id as string;
        await reportItem(ctx, product.id, { projectId });
      }

      if (abortRef.current) return;

      // Step 2: Stream script generation with live stage, chars, and thinking chain
      patchTask(product.id, {
        step: "script",
        percent: 25,
        projectId,
        stageText: zh ? "② AI 正在分析商品并构思脚本…" : "2. AI drafting script…",
      });
      const scriptRes = await fetch("/api/llm/script", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          productName: product.name,
          category: product.category,
          productDescription: product.description ?? "",
          targetDuration: Math.min(90, Math.max(15, parseInt(ctx.duration) + (slot?.durationOffset ?? 0))),
          styleType: slot?.styleType ?? ctx.scriptStyle ?? "auto",
          ...(slot?.hookId ? { preferredHookId: slot.hookId } : {}),
          videoMode: ctx.videoMode,
          productImages: product.images ?? [],
          stream: true,
          llmConfig: {
            baseUrl: llm.baseUrl,
            apiKey: llm.apiKey,
            model: llm.model,
            visionModel: llm.visionModel,
          },
        }),
      });

      const scriptCeiling = ctx.autoCompose ? 65 : 95;
      await readSseJsonStream(
        scriptRes,
        (evt) => {
          if (evt.type === "status") {
            const st = String(evt.stage || "");
            if (st === "searching") {
              patchTask(product.id, {
                percent: 28,
                stageText: zh ? "② 正在联网检索最新卖点资料…" : "2. Searching live web info…",
              });
            } else if (st === "analyzing") {
              patchTask(product.id, {
                percent: 32,
                stageText: zh ? "② 正在识别商品图片视觉特征…" : "2. Analyzing product photos…",
              });
            } else if (st === "thinking") {
              patchTask(product.id, {
                percent: 38,
                stageText: zh ? "② AI 正在深度思考分镜结构…" : "2. AI reasoning through shots…",
              });
            } else if (st === "writing") {
              patchTask(product.id, {
                percent: 50,
                stageText: zh ? "② 正在逐镜撰写中文口播与画面…" : "2. Writing shots & copy…",
              });
            } else if (st === "saving") {
              patchTask(product.id, {
                percent: scriptCeiling,
                stageText: zh ? "② 脚本已生成，正在保存…" : "2. Saving script…",
              });
            }
          } else if (evt.type === "reasoning" && typeof evt.delta === "string") {
            patchTask(product.id, (prev) => ({
              ...prev,
              thinkingText: prev.thinkingText + evt.delta,
            }));
          } else if (evt.type === "progress" && typeof evt.chars === "number") {
            const chars = evt.chars;
            const dynamicPct = Math.min(scriptCeiling - 3, 45 + Math.round(chars / 60));
            patchTask(product.id, {
              writtenChars: chars,
              percent: dynamicPct,
              stageText: zh ? `② 正在撰写分镜脚本 · 已输出 ${chars} 字` : `2. Writing script · ${chars} chars`,
            });
          }
        },
        t("errorScriptFailed"),
      );

      // Step 3 (optional): Compose video
      if (ctx.autoCompose && !abortRef.current) {
        reportItem(ctx, product.id, { status: "composing" });
        await composeSubChain(ctx, product, projectId, slot);
      }

      if (abortRef.current) return;

      if (ctx.autoCompose) incrementVideoCount(product.id);
      reportItem(ctx, product.id, { status: "done" });
      patchTask(product.id, {
        status: "done",
        step: "done",
        percent: 100,
        projectId,
        finishedAt: Date.now(),
        stageText: ctx.autoCompose
          ? (zh ? "脚本与成片已全部就绪" : "Script & video ready")
          : (zh ? "分镜脚本已生成，可进项目继续生图出片" : "Script ready — open project to generate visuals"),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : t("errorGenerateFailed");
      reportItem(ctx, product.id, { status: "failed", error: msg });
      patchTask(product.id, {
        status: "failed",
        step: "failed",
        finishedAt: Date.now(),
        stageText: zh ? "执行失败" : "Failed",
        error: msg,
      });
    }
  };

  const executeBatch = async (
    workItems: Array<{
      product: (typeof products)[number];
      slot?: ReturnType<typeof buildVariationPlan>[number];
      resume?: BatchJobItemRow;
    }>,
    ctx: BatchCtx,
  ) => {
    const CONCURRENCY = 2;
    let cursor = 0;
    const worker = async () => {
      while (!abortRef.current) {
        const idx = cursor++;
        if (idx >= workItems.length) break;
        await processOne(workItems[idx].product, workItems[idx].slot, ctx, workItems[idx].resume);
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, workItems.length) }, worker));

    if (ctx.jobId) {
      void fetch("/api/batch", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobId: ctx.jobId, status: abortRef.current ? "cancelled" : "done" }),
      }).catch(() => {});
    }
    if (!abortRef.current) setIsComplete(true);
    setIsGenerating(false);
  };

  const handleStartBatch = useCallback(async () => {
    if (selectedProducts.size === 0 || isGenerating) return;
    if (!llm.apiKey) {
      setConfigError(t("errorNoLlm"));
      return;
    }
    setConfigError("");
    abortRef.current = false;
    setIsGenerating(true);
    setIsComplete(false);
    setResumableJob(null);
    const started = Date.now();
    setRunStartedAt(started);
    setNowMs(started);

    const selected = products.filter((p) => selectedProducts.has(p.id));
    const plan = antiHomogeneity
      ? buildVariationPlan({
          count: selected.length,
          category: (selected[0]?.category ?? "other") as Parameters<typeof buildVariationPlan>[0]["category"],
          styleType: scriptStyle,
          seed: Date.now() % 100000,
        })
      : [];

    const tasks: BatchTask[] = selected.map((p, i) => ({
      id: p.id,
      productName: p.name,
      thumbnail: p.images?.[0],
      status: "pending",
      step: "queued",
      percent: 0,
      stageText: zh ? "准备生成…" : "Ready to start…",
      writtenChars: 0,
      thinkingText: "",
      ...(plan[i] ? { variation: formatVariationClean(plan[i], zh) } : {}),
    }));
    setBatchTasks(tasks);

    const ctx: BatchCtx = {
      videoMode,
      scriptStyle,
      duration,
      autoCompose,
      productCard,
      itemIdByProduct: new Map(),
    };
    try {
      const jobRes = await fetch("/api/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          config: { videoMode, scriptStyle, duration, autoCompose, productCard, antiHomogeneity, plan },
          items: selected.map((p, i) => ({
            productId: p.id,
            productName: p.name,
            variation: tasks[i].variation ?? null,
          })),
        }),
      });
      const jobData = await jobRes.json().catch(() => ({}));
      if (jobRes.ok && jobData?.jobId) {
        ctx.jobId = jobData.jobId;
        for (const row of jobData.items ?? []) ctx.itemIdByProduct.set(row.productId, row.id);
      }
    } catch {
      /* in-memory execution continues */
    }

    await executeBatch(
      selected.map((p, i) => ({ product: p, slot: plan[i] })),
      ctx,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- executeBatch uses latest state via ctx
  }, [selectedProducts, isGenerating, products, llm, videoMode, duration, scriptStyle, autoCompose, productCard, antiHomogeneity, zh, t]);

  const handleResumeBatch = async () => {
    if (!resumableJob || isGenerating) return;
    if (!llm.apiKey) {
      setConfigError(t("errorNoLlm"));
      return;
    }
    setConfigError("");
    const { job, items } = resumableJob;
    const cfg = (job.config ?? {}) as {
      videoMode?: string;
      scriptStyle?: string;
      duration?: string;
      autoCompose?: boolean;
      productCard?: boolean;
      plan?: ReturnType<typeof buildVariationPlan>;
    };
    abortRef.current = false;
    setIsGenerating(true);
    setIsComplete(false);
    setResumableJob(null);
    const started = Date.now();
    setRunStartedAt(started);
    setNowMs(started);

    const ctx: BatchCtx = {
      videoMode: cfg.videoMode ?? videoMode,
      scriptStyle: cfg.scriptStyle ?? scriptStyle,
      duration: cfg.duration ?? duration,
      autoCompose: cfg.autoCompose ?? false,
      productCard: cfg.productCard ?? true,
      jobId: job.id,
      itemIdByProduct: new Map(items.map((i) => [i.productId, i.id])),
    };
    const plan = Array.isArray(cfg.plan) ? cfg.plan : [];
    const byId = new Map(products.map((p) => [p.id, p]));

    setBatchTasks(
      items.map((it) => ({
        id: it.productId,
        productName: it.productName,
        thumbnail: byId.get(it.productId)?.images?.[0],
        status: it.status === "done" ? "done" : "pending",
        step: it.status === "done" ? "done" : "queued",
        percent: it.status === "done" ? 100 : 0,
        stageText: it.status === "done" ? (zh ? "已完成" : "Done") : (zh ? "准备恢复…" : "Ready to resume…"),
        writtenChars: 0,
        thinkingText: "",
        ...(it.projectId ? { projectId: it.projectId } : {}),
        ...(it.variation ? { variation: it.variation } : {}),
      })),
    );

    const work: Array<{
      product: (typeof products)[number];
      slot?: ReturnType<typeof buildVariationPlan>[number];
      resume?: BatchJobItemRow;
    }> = [];
    for (const [idx, it] of items.entries()) {
      if (it.status === "done") continue;
      const product = byId.get(it.productId);
      if (!product) {
        reportItem(ctx, it.productId, { status: "failed", error: t("resumeProductMissing") });
        patchTask(it.productId, { status: "failed", step: "failed", error: t("resumeProductMissing") });
        continue;
      }
      work.push({ product, slot: plan[idx], resume: it });
    }
    await executeBatch(work, ctx);
  };

  const handleDiscardResumable = () => {
    if (!resumableJob) return;
    void fetch("/api/batch", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jobId: resumableJob.job.id, status: "cancelled" }),
    }).catch(() => {});
    setResumableJob(null);
  };

  const doneCount = batchTasks.filter((tk) => tk.status === "done").length;
  const failedCount = batchTasks.filter((tk) => tk.status === "failed").length;
  const overallPercent =
    batchTasks.length > 0
      ? Math.round(batchTasks.reduce((sum, tk) => sum + tk.percent, 0) / batchTasks.length)
      : 0;
  const totalElapsedSec = runStartedAt ? Math.max(0, Math.floor((nowMs - runStartedAt) / 1000)) : 0;

  const stepLabels = autoCompose
    ? [
        { key: "project", label: zh ? "建项目" : "Project" },
        { key: "script", label: zh ? "写脚本" : "Script" },
        { key: "compose", label: zh ? "合成成片" : "Render" },
      ]
    : [
        { key: "project", label: zh ? "建项目" : "Project" },
        { key: "script", label: zh ? "AI 写脚本" : "AI Script" },
      ];

  const stepRank = (step: TaskStep) =>
    step === "queued" ? 0 : step === "project" ? 1 : step === "script" ? 2 : step === "compose" ? 3 : 4;

  return (
    <div className="min-h-screen grid-bg">
      <main className="mx-auto max-w-6xl px-5 py-8 sm:px-8">
        <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight">
              <span className="brand-gradient-text">{t("heroTitle")}</span>
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">
              {zh
                ? "从商品库多选商品，一键批量创建带货项目与分镜脚本，全程实时可见每条进度与 AI 思考。"
                : "Select multiple products from your library and track every script and render in real time."}
            </p>
          </div>
          <Link href="/products">
            <Button variant="outline" size="sm" className="gap-1.5">
              <LuPackage className="size-3.5" />
              {zh ? "管理商品库" : "Product library"}
            </Button>
          </Link>
        </header>

        {resumableJob && !isGenerating && (
          <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/35 bg-amber-500/10 px-4 py-3">
            <div>
              <p className="text-sm font-medium text-amber-700 dark:text-amber-400">
                {zh ? "检测到上次未完成的批量任务" : t("resumeTitle")}
              </p>
              <p className="text-xs text-muted-foreground">
                {t("resumeDesc", {
                  done: resumableJob.items.filter((i) => i.status === "done").length,
                  total: resumableJob.job.total,
                })}
              </p>
            </div>
            <div className="flex gap-2">
              <Button size="sm" className="brand-gradient text-white" onClick={() => void handleResumeBatch()}>
                {t("resumeContinue")}
              </Button>
              <Button size="sm" variant="outline" onClick={handleDiscardResumable}>
                {t("resumeDiscard")}
              </Button>
            </div>
          </div>
        )}

        {/* Live Batch Queue Dashboard (pinned right at top once started so user never hunts for progress) */}
        {batchTasks.length > 0 && (
          <Card className="glass-card mb-6 overflow-hidden">
            <CardContent className="p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="flex size-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
                    {isGenerating ? (
                      <LuLoaderCircle className="size-5 animate-spin" />
                    ) : (
                      <LuCheck className="size-5 text-emerald-600" />
                    )}
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="text-sm font-semibold">
                        {isGenerating
                          ? (zh ? "批量生产进行中" : "Batch running")
                          : isComplete
                          ? (zh ? "本批任务已全部结束" : "Batch finished")
                          : (zh ? "批量任务已中止" : "Batch stopped")}
                      </h2>
                      <Badge variant="secondary" className="tabular-nums text-xs">
                        {doneCount}/{batchTasks.length} {zh ? "已完成" : "done"}
                        {failedCount > 0 ? (zh ? ` · ${failedCount} 失败` : ` · ${failedCount} failed`) : ""}
                      </Badge>
                    </div>
                    <p className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
                      <span>{overallPercent}%</span>
                      {totalElapsedSec > 0 && (
                        <>
                          <span>·</span>
                          <span className="inline-flex items-center gap-1">
                            <LuClock className="size-3" />
                            {zh ? `已用 ${totalElapsedSec}s` : `${totalElapsedSec}s elapsed`}
                          </span>
                        </>
                      )}
                    </p>
                  </div>
                </div>
                {isGenerating && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="gap-1.5 border-destructive/40 text-destructive hover:bg-destructive/10"
                    onClick={() => {
                      abortRef.current = true;
                    }}
                  >
                    <LuSquare className="size-3 fill-current" />
                    {zh ? "中止剩余任务" : "Stop remaining"}
                  </Button>
                )}
              </div>

              {/* Overall progress bar */}
              <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-[#ff7832] to-[#ea4816] transition-[width] duration-300"
                  style={{ width: `${Math.max(isGenerating ? 4 : 0, overallPercent)}%` }}
                />
              </div>

              {/* Per-product live progress cards */}
              <div className="grid gap-3">
                {batchTasks.map((task) => {
                  const rank = stepRank(task.step);
                  const taskSec = task.startedAt
                    ? Math.max(0, Math.floor(((task.finishedAt ?? nowMs) - task.startedAt) / 1000))
                    : 0;
                  const showThinking = Boolean(expandedThinking[task.id]);

                  return (
                    <div
                      key={task.id}
                      className="rounded-xl border border-border/70 bg-background/60 p-3.5 transition-colors"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-3">
                          {task.thumbnail ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={task.thumbnail}
                              alt=""
                              className="size-11 shrink-0 rounded-lg border border-border/60 object-cover"
                            />
                          ) : (
                            <div className="flex size-11 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                              <LuPackage className="size-5" />
                            </div>
                          )}
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="truncate text-sm font-semibold">{task.productName}</span>
                              {task.status === "done" && (
                                <Badge className="border-0 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 text-[11px]">
                                  ✓ {zh ? "已完成" : "Done"}
                                </Badge>
                              )}
                              {task.status === "failed" && (
                                <Badge className="border-0 bg-destructive/15 text-destructive text-[11px]">
                                  {zh ? "失败" : "Failed"}
                                </Badge>
                              )}
                              {(task.status === "generating" || task.status === "composing") && (
                                <Badge className="border-0 bg-amber-500/15 text-amber-700 dark:text-amber-400 text-[11px] tabular-nums">
                                  <LuLoaderCircle className="mr-1 size-3 animate-spin" />
                                  {task.percent}%{taskSec > 0 ? ` · ${taskSec}s` : ""}
                                </Badge>
                              )}
                            </div>
                            <p className="mt-0.5 text-xs text-muted-foreground">{task.stageText}</p>
                            {task.variation && (
                              <p className="mt-0.5 text-[11px] text-muted-foreground/80">{task.variation}</p>
                            )}
                          </div>
                        </div>

                        {/* Quick navigation actions once project exists */}
                        {task.projectId && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Link href={`/project/${task.projectId}/script`}>
                              <Button size="sm" variant="outline" className="h-8 gap-1 text-xs">
                                <LuFileText className="size-3.5" />
                                {zh ? "脚本" : "Script"}
                              </Button>
                            </Link>
                            <Link href={`/project/${task.projectId}/assets`}>
                              <Button size="sm" variant="outline" className="h-8 gap-1 text-xs">
                                <LuImage className="size-3.5" />
                                {zh ? "素材" : "Assets"}
                              </Button>
                            </Link>
                            {autoCompose && task.status === "done" && (
                              <Link href={`/project/${task.projectId}/export`}>
                                <Button size="sm" className="h-8 gap-1 text-xs brand-gradient text-white">
                                  <LuFilm className="size-3.5" />
                                  {zh ? "看成片" : "Export"}
                                </Button>
                              </Link>
                            )}
                          </div>
                        )}
                      </div>

                      {/* Step pills + individual progress bar */}
                      <div className="mt-3 space-y-2">
                        <div className="flex flex-wrap items-center gap-2 text-[11px]">
                          {stepLabels.map((s, idx) => {
                            const num = idx + 1;
                            const completed = task.status === "done" || rank > num;
                            const active = task.status !== "done" && task.status !== "failed" && rank === num;
                            return (
                              <span
                                key={s.key}
                                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 ${
                                  completed
                                    ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400"
                                    : active
                                    ? "bg-primary/12 text-primary font-medium"
                                    : "bg-muted text-muted-foreground"
                                }`}
                              >
                                {completed ? "✓" : `${num}.`} {s.label}
                              </span>
                            );
                          })}
                          {task.thinkingText && (
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedThinking((prev) => ({ ...prev, [task.id]: !prev[task.id] }))
                              }
                              className="ml-auto inline-flex items-center gap-1 text-[11px] text-primary hover:underline"
                            >
                              {showThinking ? <LuChevronDown className="size-3" /> : <LuChevronRight className="size-3" />}
                              {showThinking ? (zh ? "收起思考过程" : "Hide thinking") : (zh ? "查看 AI 思考" : "View thinking")}
                            </button>
                          )}
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                          <div
                            className={`h-full rounded-full transition-[width] duration-300 ${
                              task.status === "failed"
                                ? "bg-destructive"
                                : task.status === "done"
                                ? "bg-emerald-500"
                                : "bg-primary"
                            }`}
                            style={{ width: `${task.percent}%` }}
                          />
                        </div>
                        {showThinking && task.thinkingText && (
                          <div className="max-h-36 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-border/60 bg-muted/40 p-2.5 font-mono text-[11px] leading-relaxed text-muted-foreground">
                            {task.thinkingText}
                          </div>
                        )}
                        {task.error && <p className="text-xs text-destructive">⚠ {task.error}</p>}
                      </div>
                    </div>
                  );
                })}
              </div>
            </CardContent>
          </Card>
        )}

        {/* Two-column workspace: Left = Product picker, Right = Clean concise configuration */}
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(320px,0.85fr)] items-start">
          {/* Left: Product Selection */}
          <Card className="glass-card">
            <CardContent className="p-5">
              <div className="mb-4 flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold">
                    {zh ? "1. 选择商品" : "1. Select products"}
                  </h2>
                  <p className="text-xs text-muted-foreground">
                    {zh
                      ? `已选 ${selectedProducts.size} / ${mounted ? products.length : 0} 个商品`
                      : `${selectedProducts.size} of ${mounted ? products.length : 0} selected`}
                  </p>
                </div>
                {mounted && products.length > 0 && (
                  <Button type="button" size="sm" variant="ghost" className="text-xs" onClick={toggleSelectAll} disabled={isGenerating}>
                    {selectedProducts.size === products.length
                      ? (zh ? "取消全选" : "Deselect all")
                      : (zh ? "全选" : "Select all")}
                  </Button>
                )}
              </div>

              {!mounted ? (
                <div className="py-12 text-center text-sm text-muted-foreground">{zh ? "加载商品库…" : "Loading library…"}</div>
              ) : products.length === 0 ? (
                <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border/70 py-12 px-6 text-center">
                  <LuPackage className="mb-3 size-8 text-muted-foreground/50" />
                  <p className="text-sm font-medium">{zh ? "商品库还没有商品" : "No products in your library yet"}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {zh ? "先添加商品或导入 3 个示例商品体验批量生成" : "Add products or import 3 sample items to try batch generation"}
                  </p>
                  <div className="mt-4 flex flex-wrap gap-2">
                    <Button type="button" size="sm" className="brand-gradient text-white" onClick={importExamples}>
                      <LuSparkles className="mr-1.5 size-3.5" />
                      {zh ? "导入示例商品" : "Import examples"}
                    </Button>
                    <Link href="/products">
                      <Button size="sm" variant="outline">{zh ? "前往商品库" : "Open library"}</Button>
                    </Link>
                  </div>
                </div>
              ) : (
                <div className="grid gap-2.5 sm:grid-cols-2">
                  {products.map((product) => {
                    const checked = selectedProducts.has(product.id);
                    return (
                      <button
                        key={product.id}
                        type="button"
                        disabled={isGenerating}
                        onClick={() => toggleProduct(product.id)}
                        className={`flex items-center gap-3 rounded-xl border p-3 text-left transition-all ${
                          checked
                            ? "border-primary bg-primary/5 shadow-xs"
                            : "border-border/60 bg-background/50 hover:border-border hover:bg-muted/30"
                        } disabled:opacity-60`}
                      >
                        <div
                          className={`flex size-5 shrink-0 items-center justify-center rounded-md border transition-colors ${
                            checked ? "border-primary bg-primary text-primary-foreground" : "border-input bg-background"
                          }`}
                        >
                          {checked && <LuCheck className="size-3.5" />}
                        </div>
                        {product.images?.[0] ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={product.images[0]}
                            alt=""
                            className="size-11 shrink-0 rounded-lg border border-border/50 object-cover"
                          />
                        ) : (
                          <div className="flex size-11 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                            <LuPackage className="size-4" />
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium">{product.name}</p>
                          <p className="truncate text-xs text-muted-foreground">
                            {product.description || (zh ? "暂无卖点描述" : "No description")}
                          </p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>

          {/* Right: Concise Batch Config + Primary CTA */}
          <Card className="glass-card lg:sticky lg:top-6">
            <CardContent className="p-5 space-y-5">
              <div>
                <h2 className="text-sm font-semibold">{zh ? "2. 出片设置" : "2. Batch settings"}</h2>
                <p className="text-xs text-muted-foreground">
                  {zh ? "先批量生成脚本可控性更高，也可以勾选自动合成。" : "Generate scripts first for control, or enable auto-render."}
                </p>
              </div>

              {/* Execution depth */}
              <div className="space-y-2">
                <span className="text-xs font-medium text-muted-foreground">{zh ? "生成方式" : "Output mode"}</span>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={isGenerating}
                    onClick={() => setAutoCompose(false)}
                    className={`rounded-xl border p-3 text-left transition-all ${
                      !autoCompose ? "border-primary bg-primary/5" : "border-border/60 hover:bg-muted/30"
                    }`}
                  >
                    <p className="text-xs font-semibold">{zh ? "批量生成脚本" : "Scripts only"}</p>
                    <p className="mt-0.5 text-[11px] text-muted-foreground">
                      {zh ? "速度快，逐条进素材页 AI 出图" : "Fast — review & generate visuals per project"}
                    </p>
                  </button>
                  <button
                    type="button"
                    disabled={isGenerating}
                    onClick={() => setAutoCompose(true)}
                    className={`rounded-xl border p-3 text-left transition-all ${
                      autoCompose ? "border-primary bg-primary/5" : "border-border/60 hover:bg-muted/30"
                    }`}
                  >
                    <p className="text-xs font-semibold">{zh ? "脚本 + 合成成片" : "Script + render"}</p>
                    <p className="mt-0.5 text-[11px] text-muted-foreground">
                      {zh ? "基于商品图直接合成初版成片" : "Auto-render MP4 right after scripts"}
                    </p>
                  </button>
                </div>
              </div>

              {/* Video mode & Style selects (clean compact rows instead of 15 cluttered pills) */}
              <div className="grid grid-cols-2 gap-3">
                <label className="space-y-1.5 text-xs font-medium text-muted-foreground">
                  <span>{zh ? "视频形式" : "Video mode"}</span>
                  <select
                    disabled={isGenerating}
                    value={videoMode}
                    onChange={(e) => setVideoMode(e.target.value)}
                    className="h-9 w-full rounded-lg border border-border bg-background px-2.5 text-sm text-foreground"
                  >
                    {VIDEO_MODE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {zh ? opt.zh : opt.en}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1.5 text-xs font-medium text-muted-foreground">
                  <span>{zh ? "脚本风格" : "Script style"}</span>
                  <select
                    disabled={isGenerating}
                    value={scriptStyle}
                    onChange={(e) => setScriptStyle(e.target.value)}
                    className="h-9 w-full rounded-lg border border-border bg-background px-2.5 text-sm text-foreground"
                  >
                    {STYLE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {zh ? opt.zh : opt.en}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {/* Duration */}
              <div className="space-y-1.5">
                <span className="text-xs font-medium text-muted-foreground">
                  {zh ? "目标时长（推荐 30–45s）" : "Duration (30–45s recommended)"}
                </span>
                <div className="grid grid-cols-5 gap-1.5">
                  {DURATION_OPTIONS.map((sec) => (
                    <button
                      key={sec}
                      type="button"
                      disabled={isGenerating}
                      onClick={() => setDuration(sec)}
                      className={`h-9 rounded-lg border text-xs font-medium transition-all ${
                        duration === sec
                          ? "border-primary bg-primary/10 text-primary"
                          : "border-border/60 text-muted-foreground hover:bg-muted/40"
                      }`}
                    >
                      {sec}s
                    </button>
                  ))}
                </div>
              </div>

              {/* Clean toggles (no TTS leftovers) */}
              <div className="space-y-2.5 border-t border-border/60 pt-3">
                <label className="flex cursor-pointer items-start gap-2.5 text-xs">
                  <input
                    type="checkbox"
                    checked={antiHomogeneity}
                    disabled={isGenerating}
                    onChange={(e) => setAntiHomogeneity(e.target.checked)}
                    className="mt-0.5 size-4 accent-primary"
                  />
                  <span>
                    <span className="font-medium text-foreground">{zh ? "防同质化变体" : "Anti-homogeneity rotation"}</span>
                    <span className="block text-[11px] text-muted-foreground">
                      {zh ? "每条自动切换开头钩子、风格与字幕样式，避免批量撞车" : "Vary hooks, styles, and captions across items"}
                    </span>
                  </span>
                </label>
                {autoCompose && (
                  <label className="flex cursor-pointer items-start gap-2.5 text-xs">
                    <input
                      type="checkbox"
                      checked={productCard}
                      disabled={isGenerating}
                      onChange={(e) => setProductCard(e.target.checked)}
                      className="mt-0.5 size-4 accent-primary"
                    />
                    <span>
                      <span className="font-medium text-foreground">{zh ? "左下角叠加商品卡贴片" : "Overlay product card"}</span>
                      <span className="block text-[11px] text-muted-foreground">
                        {zh ? "合成时在左下角展示商品缩略图与名称" : "Show product thumbnail and name in the corner"}
                      </span>
                    </span>
                  </label>
                )}
              </div>

              {configError && <p className="text-xs text-destructive">{configError}</p>}

              <Button
                type="button"
                disabled={selectedProducts.size === 0 || isGenerating}
                onClick={() => void handleStartBatch()}
                className="h-11 w-full gap-2 text-sm font-semibold brand-gradient text-white"
              >
                {isGenerating ? (
                  <>
                    <LuLoaderCircle className="size-4 animate-spin" />
                    {zh ? `正在批量生成 (${doneCount}/${batchTasks.length})…` : `Generating (${doneCount}/${batchTasks.length})…`}
                  </>
                ) : (
                  <>
                    <LuZap className="size-4" />
                    {selectedProducts.size > 0
                      ? zh
                        ? `开始批量生成（${selectedProducts.size} 个商品）`
                        : `Start batch (${selectedProducts.size})`
                      : zh
                      ? "请先在左侧勾选商品"
                      : "Select products first"}
                  </>
                )}
              </Button>
            </CardContent>
          </Card>
        </div>
      </main>
    </div>
  );
}
