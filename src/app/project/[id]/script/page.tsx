"use client";

import { randomUUID } from "@/lib/uuid";
import { useRecentProjects } from "@/components/recent-projects";
import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { useParams, useRouter } from "next/navigation";
import { LuWand, LuClock, LuArrowRight, LuBookmarkPlus, LuLoaderCircle, LuTriangleAlert, LuCircleCheck, LuCircleX } from "react-icons/lu";
import { checkScriptCompliance } from "@/lib/ad-compliance";
import { checkPublishReadiness } from "@/lib/publish-readiness";
import Link from "next/link";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import type { Shot } from "@/lib/db/schema";
import { useTemplateStore } from "@/lib/stores/template-store";
import { useSettingsStore } from "@/lib/stores/settings-store";
import { useT, useLocale } from "@/lib/i18n";
import { friendlyError } from "@/lib/friendly-error";
import { ProjectHeader } from "@/components/project-header";
import { readSseJsonStream } from "@/lib/sse-client";
import { ThinkingProgress } from "@/components/thinking-progress";

function InlineAutoTextarea({
  value,
  onChange,
  onBlur,
  placeholder,
  className,
  ariaLabel,
}: {
  value: string;
  onChange: (next: string) => void;
  onBlur: () => void;
  placeholder?: string;
  className?: string;
  ariaLabel?: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);
  return (
    <textarea
      ref={ref}
      rows={1}
      aria-label={ariaLabel}
      value={value}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
      onBlur={onBlur}
      className={className}
    />
  );
}

// shot type labels (label changed to i18n key, resolved per locale at render time)
const shotTypeLabels: Record<Shot["type"], { labelKey: string; color: string }> = {
  hook: { labelKey: "shotTypeHook", color: "bg-rose-500/12 text-rose-700 dark:text-rose-300" },
  pain_point: { labelKey: "shotTypePainPoint", color: "bg-orange-500/12 text-orange-700 dark:text-orange-300" },
  product_reveal: { labelKey: "shotTypeProductReveal", color: "bg-sky-500/12 text-sky-700 dark:text-sky-300" },
  demo: { labelKey: "shotTypeDemo", color: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300" },
  social_proof: { labelKey: "shotTypeSocialProof", color: "bg-violet-500/12 text-violet-700 dark:text-violet-300" },
  cta: { labelKey: "shotTypeCta", color: "bg-amber-500/12 text-amber-700 dark:text-amber-300" },
};

// script style → i18n key (resolved per locale at render time)
const styleLabelKeys: Record<string, string> = {
  pain_point: "stylePainPoint",
  scene: "styleScene",
  comparison: "styleComparison",
  story: "styleStory",
};

// structure of a script row returned from the backend scripts table
interface DbScript {
  id: string;
  title: string | null;
  styleType: string;
  totalDuration: number | null;
  shots: Shot[];
  selected: boolean | null;
}

export default function ScriptPage() {
  const t = useT("script");
  const tc = useT("common");
  const locale = useLocale();
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [selectedScript, setSelectedScript] = useState(0);
  const [scripts, setScripts] = useState<
    { id: string; title: string; styleType: string; totalDuration: number; shots: Shot[] }[]
  >([]);
  const [loading, setLoading] = useState(true);
  const [projectName, setProjectName] = useState("");
  // project metadata: reused when re-generating the script from the empty state
  const [projectMeta, setProjectMeta] = useState<{
    productName: string;
    category: string;
    description: string;
    productImages: string[];
    videoMode: string;
    contentType: string;
    topic: string;
  } | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [genError, setGenError] = useState("");
  const [genThinking, setGenThinking] = useState("");
  const [genStage, setGenStage] = useState("");
  const [genChars, setGenChars] = useState(0);
  const { llm } = useSettingsStore();
  // beginner/director split: simple mode keeps a clean storyboard preview + Next step to Assets
  const uiMode = useSettingsStore((st) => st.uiMode);
  const setUiMode = useSettingsStore((st) => st.setUiMode);

  // fetch real scripts by projectId (stored in the scripts table)
  const { refreshProjects } = useRecentProjects();
  const [progress, setProgress] = useState<{ activeScriptId: string; savedShots: number }>();
  const [loadFailed, setLoadFailed] = useState(false);
  const loadScripts = useCallback(async (signal?: AbortSignal) => {
    if (!signal) {
      setLoadFailed(false);
      setLoading(true);
    }
    try {
      const [scriptsRes, projectRes] = await Promise.all([
        fetch(`/api/project/${id}/scripts`, { signal }),
        fetch(`/api/project/${id}`, { signal }),
      ]);
      if (!scriptsRes.ok || !projectRes.ok) throw new Error();
      const dbScripts: DbScript[] = await scriptsRes.json();
      const proj = await projectRes.json();
      if (signal?.aborted) return;
      if (!proj || !Array.isArray(dbScripts)) throw new Error();
      setLoadFailed(false);
      setProgress({ activeScriptId: proj.activeScriptId, savedShots: proj.savedShots });
      if (proj) {
        setProjectName(proj.name ?? proj.productName ?? "");
        setProjectMeta({
          productName: proj.productName ?? "",
          category: proj.productCategory ?? "",
          description: proj.productDescription ?? "",
          productImages: Array.isArray(proj.productImages) ? proj.productImages : [],
          videoMode: proj.videoMode ?? "product_closeup",
          contentType: proj.contentType ?? "product",
          topic: proj.topic ?? "",
        });
      }
      if (dbScripts.length > 0) {
        setScripts(
          dbScripts.map((s) => ({
            id: s.id,
            title: s.title ?? t("untitledScript"),
            styleType: s.styleType,
            totalDuration: s.totalDuration ?? 0,
            shots: s.shots ?? [],
          }))
        );
        const selIdx = dbScripts.findIndex((s) => s.selected);
        setSelectedScript(selIdx >= 0 ? selIdx : 0);
      } else {
        // no real scripts: stay empty so the render layer shows the "generate" empty state
        // (fixes issue #3: old logic fell back to the Debao demo data, so users opening their own
        //  projects saw someone else's demo and thought "I can't find the task I created")
        setScripts([]);
      }
    } catch {
      if (!signal?.aborted) setLoadFailed(true);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [id, t]);

  // empty-state "generate script" click: topic projects use the de-commercialized script engine, commerce projects use the product script engine
  const handleGenerate = async () => {
    if (!projectMeta) return;
    if (!llm.apiKey) {
      setGenError(t("errorNoLlm"));
      return;
    }
    setIsGenerating(true);
    setGenError("");
    setGenThinking("");
    setGenStage(locale === "en" ? "AI thinking…" : "AI 正在思考脚本…");
    setGenChars(0);
    try {
      const isTopic = projectMeta.contentType === "topic";
      // topic projects use /api/topic/script (no product needed); otherwise use the commerce script engine
      const endpoint = isTopic ? "/api/topic/script" : "/api/llm/script";
      const existingDur = scripts[selectedScript]?.totalDuration ?? 0;
      const defaultTargetDuration = existingDur >= 15 && existingDur <= 95 ? Math.min(existingDur, 90) : 30;
      const payload = isTopic
        ? {
            projectId: id,
            topic: projectMeta.topic || projectName,
            targetDuration: defaultTargetDuration,
            stream: true,
            llmConfig: { baseUrl: llm.baseUrl, apiKey: llm.apiKey, model: llm.model },
          }
        : {
            projectId: id,
            productName: projectMeta.productName,
            category: projectMeta.category,
            productDescription: projectMeta.description,
            targetDuration: defaultTargetDuration,
            styleType: "auto",
            videoMode: projectMeta.videoMode,
            productImages: projectMeta.productImages,
            stream: true,
            llmConfig: {
              baseUrl: llm.baseUrl,
              apiKey: llm.apiKey,
              model: llm.model,
              visionModel: llm.visionModel,
            },
          };
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      await readSseJsonStream(
        res,
        (evt) => {
          if (evt.type === "status") {
            const st = String(evt.stage || "");
            if (st === "searching") setGenStage(locale === "en" ? "Searching web for latest info…" : "正在联网检索最新资料…");
            else if (st === "analyzing") setGenStage(locale === "en" ? "Analyzing product images…" : "正在分析商品图片…");
            else if (st === "thinking") setGenStage(locale === "en" ? "AI thinking…" : "AI 正在构思脚本…");
            else if (st === "writing") setGenStage(locale === "en" ? "Writing shots & dialogue…" : "正在逐镜撰写台词…");
            else if (st === "retrying") setGenStage(locale === "en" ? "Refining output format…" : "正在校验脚本格式…");
            else if (st === "saving") setGenStage(locale === "en" ? "Saving script…" : "正在保存脚本…");
          } else if (evt.type === "reasoning" && typeof evt.delta === "string") {
            setGenThinking((prev) => prev + evt.delta);
          } else if (evt.type === "progress" && typeof evt.chars === "number") {
            setGenChars(evt.chars);
          }
        },
        t("errorGenFailedCheckLlm"),
      );
      await loadScripts();
    } catch (err) {
      setGenError(friendlyError(err, locale));
    } finally {
      setIsGenerating(false);
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    void loadScripts(controller.signal);
    return () => controller.abort();
  }, [loadScripts]);

  const currentScript = scripts[selectedScript];
  const savedShots = progress && progress.activeScriptId === currentScript?.id ? progress.savedShots : 0;
  // pre-render ad compliance scan: rule-check the current script's voiceover and text overlays; warn on risky terms (non-blocking)
  const adViolations = useMemo(
    () => (currentScript ? checkScriptCompliance(currentScript.shots as { voiceover?: string; textOverlay?: { text?: string } | null }[]) : []),
    [currentScript]
  );
  // pre-publish readiness check: inspect banned words / hook / duration / subtitles / CTA / three-act structure item by item (AIGC label is handled by the compose page, not checked here)
  const readiness = useMemo(
    () =>
      currentScript
        ? checkPublishReadiness(currentScript.shots as Shot[], currentScript.totalDuration, {
            locale,
            // commerce hard rule "product visible in the first 3s" — only for product videos (topic videos have no productName)
            productName: projectMeta?.productName || undefined,
          })
        : null,
    [currentScript, locale, projectMeta?.productName]
  );

  // template-related state
  const { addTemplate } = useTemplateStore();
  const [showSaveDialog, setShowSaveDialog] = useState(false);
  const [templateName, setTemplateName] = useState("");
  // regeneration deletes and rebuilds from scratch (the route deletes old scripts first) and is irreversible — show a confirmation dialog when scripts already exist to prevent accidental loss
  const [regenConfirmOpen, setRegenConfirmOpen] = useState(false);
  const [savedTip, setSavedTip] = useState(false);

  /** click the "save as template" button */
  const handleSaveAsTemplate = () => {
    setTemplateName("");
    setShowSaveDialog(true);
  };

  /** confirm and save the template */
  const doSaveTemplate = () => {
    if (!templateName.trim() || !currentScript) return;
    addTemplate({
      id: randomUUID(),
      name: templateName.trim(),
      styleType: currentScript.styleType,
      shots: currentScript.shots as Shot[],
      totalDuration: currentScript.totalDuration,
      useCount: 0,
      createdAt: new Date(),
    });
    setShowSaveDialog(false);
    setSavedTip(true);
    setTimeout(() => setSavedTip(false), 3000);
  };

  // ---- direct inline editing with serialized per-script debounced + onBlur save ----
  const [saveState, setSaveState] = useState<"" | "saving" | "saved" | "failed">("");
  const dirtyShotsRef = useRef(
    new Map<string, { scriptId: string; shotId: number; voiceover: string; description: string; rev: number }>(),
  );
  const editRevRef = useRef(0);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushChainRef = useRef<Promise<boolean>>(Promise.resolve(true));

  const flushShotEdits = useCallback(async (): Promise<boolean> => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const run = async (): Promise<boolean> => {
      if (dirtyShotsRef.current.size === 0) return true;
      const byScript = new Map<
        string,
        Array<{ key: string; shotId: number; voiceover: string; description: string; rev: number }>
      >();
      for (const [key, item] of dirtyShotsRef.current.entries()) {
        const list = byScript.get(item.scriptId) ?? [];
        list.push({ key, shotId: item.shotId, voiceover: item.voiceover, description: item.description, rev: item.rev });
        byScript.set(item.scriptId, list);
      }
      setSaveState("saving");
      let allOk = true;
      for (const [targetScriptId, batch] of byScript.entries()) {
        try {
          const res = await fetch(`/api/project/${id}/scripts`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              scriptId: targetScriptId,
              shotTexts: batch.map((b) => ({
                shotId: b.shotId,
                voiceover: b.voiceover.trim(),
                description: b.description.trim(),
              })),
            }),
          });
          if (!res.ok) throw new Error("save failed");
          for (const b of batch) {
            const cur = dirtyShotsRef.current.get(b.key);
            if (cur && cur.rev === b.rev) dirtyShotsRef.current.delete(b.key);
          }
        } catch {
          allOk = false;
        }
      }
      if (!allOk) {
        setSaveState("failed");
        return false;
      }
      if (dirtyShotsRef.current.size > 0) {
        return run();
      }
      setSaveState("saved");
      setTimeout(() => setSaveState((cur) => (cur === "saved" ? "" : cur)), 1800);
      return true;
    };
    const next = flushChainRef.current.then(run, run);
    flushChainRef.current = next;
    return next;
  }, [id]);

  // ---- selection persistence: flush unsaved edits first, then persist active variant to DB ----
  const [selectionTip, setSelectionTip] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [selectionFailed, setSelectionFailed] = useState(false);
  const persistSelection = async (index: number) => {
    const target = scripts[index];
    if (!target || switching || index === selectedScript) return;
    const flushed = await flushShotEdits();
    if (!flushed) return;
    setSwitching(true);
    setSelectionTip(false);
    setSelectionFailed(false);
    try {
      const response = await fetch(`/api/project/${id}/scripts`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ selectedScriptId: target.id }),
      });
      if (!response.ok) throw new Error();
      setSelectedScript(index);
      refreshProjects();
      await loadScripts();
      setSelectionTip(true);
      setTimeout(() => setSelectionTip(false), 1500);
    } catch {
      setSelectionFailed(true);
    } finally {
      setSwitching(false);
    }
  };

  const navigateAfterFlush = useCallback(
    async (href: string) => {
      const ok = await flushShotEdits();
      if (!ok) return;
      router.push(href);
    },
    [flushShotEdits, router],
  );

  useEffect(() => () => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
  }, []);

  const updateShotField = (shotId: number, field: "voiceover" | "description", value: string) => {
    if (!currentScript) return;
    const targetScriptId = currentScript.id;
    const key = `${targetScriptId}:${shotId}`;
    let nextDraft: { voiceover: string; description: string } | null = null;
    setScripts((prev) =>
      prev.map((s) =>
        s.id === targetScriptId
          ? {
              ...s,
              shots: s.shots.map((sh) => {
                if (sh.shotId !== shotId) return sh;
                const updated = { ...sh, [field]: value };
                nextDraft = { voiceover: updated.voiceover ?? "", description: updated.description ?? "" };
                return updated;
              }),
            }
          : s,
      ),
    );
    const existing = currentScript.shots.find((sh) => sh.shotId === shotId);
    const prevDirty = dirtyShotsRef.current.get(key);
    const merged = nextDraft ?? {
      voiceover: field === "voiceover" ? value : (prevDirty?.voiceover ?? existing?.voiceover ?? ""),
      description: field === "description" ? value : (prevDirty?.description ?? existing?.description ?? ""),
    };
    dirtyShotsRef.current.set(key, {
      scriptId: targetScriptId,
      shotId,
      voiceover: merged.voiceover,
      description: merged.description,
      rev: ++editRevRef.current,
    });
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      void flushShotEdits();
    }, 650);
  };

  const formatStyleLabel = (styleType: string) => {
    if (styleLabelKeys[styleType]) return t(styleLabelKeys[styleType]);
    if (styleType === "custom" || styleType === "topic") return locale === "en" ? "Topic script" : "主题脚本";
    if (styleType === "auto") return locale === "en" ? "Auto" : "智能脚本";
    return styleType;
  };

  // slim context strip (shared by loading, empty and normal states); global chrome lives in AppShell
  const headerBar = <ProjectHeader projectName={projectName || t("defaultProjectName")} />;

  // loading: skeleton screen (mimics the script card layout; feels faster than a spinner and reduces perceived wait)
  if (loading) {
    return (
      <div className="min-h-screen grid-bg">
        {headerBar}
        <div className="max-w-4xl mx-auto px-6 py-8 space-y-4" aria-busy="true" aria-label={t("loadingScripts")}>
          {[0, 1, 2].map((i) => (
            <Card key={i} className="rounded-2xl bg-card py-0 border-border/80 shadow-sm animate-pulse">
              <CardContent className="p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="h-4 w-40 rounded bg-muted/60" />
                  <div className="h-4 w-16 rounded bg-muted/40" />
                </div>
                <div className="h-2 w-full rounded bg-muted/40" />
                <div className="flex gap-2">
                  <div className="h-6 w-20 rounded bg-muted/40" />
                  <div className="h-6 w-20 rounded bg-muted/40" />
                  <div className="h-6 w-24 rounded bg-muted/30" />
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      </div>
    );
  }

  if (loadFailed) return (
    <div>{headerBar}
      <div className="py-20 text-center">
        <p role="alert" className="mb-3">{locale === "zh" ? "未能读取项目，请重试。" : "Could not load the project."}</p>
        <Button onClick={() => void loadScripts()}>{tc("retry")}</Button>
      </div>
    </div>
  );

  // empty state: this project has no real scripts yet (fixes #3: no longer shows the Debao demo; provides a recoverable "generate script" entry point)
  if (scripts.length === 0) {
    return (
      <div className="min-h-screen grid-bg">
        {headerBar}
        <div className="mx-auto max-w-md flex flex-col items-center justify-center py-28 px-6 text-center">
          <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-muted/40 mb-5">
            <LuWand className="w-8 h-8 text-muted-foreground" />
          </div>
          <h2 className="text-lg font-semibold mb-2">{t("emptyTitle")}</h2>
          <p className="text-sm text-muted-foreground mb-6">
            {t("emptyDesc", { name: projectName || t("emptyDescThisProject") })}
          </p>
          {genError && (
            <div className="mb-4 flex flex-col items-center gap-2">
              <p className="text-sm text-destructive">{genError}</p>
              {/* most generation errors are LLM-config related — offer a direct jump to Settings */}
              <Link href="/settings?tab=llm" className="text-xs text-primary underline underline-offset-2 hover:text-primary/80">
                {t("goToSettings")}
              </Link>
            </div>
          )}
          <div className="flex items-center gap-3">
            <Button onClick={handleGenerate} disabled={isGenerating} className="brand-gradient text-white">
              {isGenerating ? (
                <>
                  <LuLoaderCircle className="w-4 h-4 mr-2 animate-spin" />
                  {tc("generating")}
                </>
              ) : (
                <>
                  <LuWand className="w-4 h-4 mr-2" />
                  {t("generateScript")}
                </>
              )}
            </Button>
            <Link href="/projects">
              <Button variant="outline">{t("backToProjects")}</Button>
            </Link>
          </div>
          <ThinkingProgress
            active={isGenerating}
            locale={locale}
            stageLabel={genStage}
            thinkingText={genThinking}
            writtenChars={genChars}
            className="mt-5 w-full text-left"
          />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen grid-bg">
      {headerBar}

      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
        {uiMode === "simple" ? (
          /* Beginner view: clear storyboard preview → Step 2 Assets (follows 1 脚本 → 2 素材 → 3 合成 → 4 导出 strictly) */
          <div className="mx-auto max-w-3xl space-y-5">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 className="text-2xl font-semibold tracking-tight">{currentScript?.title || t("simpleTitle")}</h2>
                <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
                  <span>
                    {locale === "zh"
                      ? `共 ${currentScript?.shots.length ?? 0} 个分镜 · 约 ${currentScript?.totalDuration ?? 0} 秒${savedShots > 0 ? ` · 已完成 ${savedShots}/${currentScript?.shots.length ?? 0} 个素材` : " · 点击台词或画面即可直接修改"}`
                      : `${currentScript?.shots.length ?? 0} shots · ~${currentScript?.totalDuration ?? 0}s${savedShots > 0 ? ` · ${savedShots}/${currentScript?.shots.length ?? 0} assets ready` : " · Click any line to edit directly"}`}
                  </span>
                  {saveState === "saving" && <span className="text-xs text-muted-foreground">{locale === "en" ? "· Saving…" : "· 自动保存中…"}</span>}
                  {saveState === "saved" && <span className="text-xs text-emerald-700 dark:text-emerald-300">{locale === "en" ? "· Saved" : "· 已自动保存"}</span>}
                  {saveState === "failed" && (
                    <span role="alert" className="inline-flex items-center gap-1.5 text-xs text-destructive">
                      {t("editSaveFailed")}
                      <button type="button" onClick={() => void flushShotEdits()} className="underline font-medium">
                        {locale === "en" ? "Retry" : "重新保存"}
                      </button>
                    </span>
                  )}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="lg"
                  disabled={saveState === "saving"}
                  className="brand-gradient text-white"
                  onClick={() => void navigateAfterFlush(`/project/${id}/assets`)}
                >
                  {savedShots > 0
                    ? (locale === "zh" ? "继续编辑素材" : "Continue to assets")
                    : t("nextStepAssets")}
                  <LuArrowRight className="ml-1.5 h-4 w-4" />
                </Button>
                {savedShots > 0 && savedShots === currentScript?.shots.length && (
                  <Button
                    size="lg"
                    variant="outline"
                    disabled={saveState === "saving"}
                    onClick={() => void navigateAfterFlush(`/project/${id}/video?scriptId=${encodeURIComponent(currentScript.id)}`)}
                  >
                    {locale === "zh" ? "去合成视频" : "Compose video"}
                  </Button>
                )}
              </div>
            </div>

            {scripts.length > 1 && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-medium text-muted-foreground">{t("scriptOptions")}</span>
                {scripts.map((s, idx) => (
                  <button
                    key={s.id}
                    type="button"
                    disabled={switching}
                    onClick={() => void persistSelection(idx)}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
                      selectedScript === idx
                        ? "bg-card text-foreground ring-2 ring-[var(--studio-accent)]/70 border-[var(--studio-accent)]/40"
                        : "border-border/70 bg-card text-muted-foreground hover:border-foreground/30 hover:text-foreground"
                    }`}
                  >
                    <span>{s.title}</span>
                    <span className="opacity-70">{s.shots.length}{locale === "zh" ? "镜" : " shots"} · {s.totalDuration}s</span>
                  </button>
                ))}
              </div>
            )}

            <ThinkingProgress
              active={isGenerating}
              locale={locale}
              stageLabel={genStage}
              thinkingText={genThinking}
              writtenChars={genChars}
            />

            <div className="space-y-4">
              {currentScript?.shots.map((shot, idx) => {
                const info = shotTypeLabels[shot.type] ?? { labelKey: "shotTypeDemo", color: "bg-muted text-muted-foreground" };
                return (
                  <Card key={shot.shotId} className="rounded-2xl bg-card py-0 border-border/80 shadow-sm transition-[border-color,box-shadow] duration-200 hover:shadow-md">
                    <CardContent className="p-4 sm:p-5 space-y-3">
                      <div className="flex items-center gap-2">
                        <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-xl bg-secondary text-sm font-semibold tabular-nums text-foreground">
                          {String(idx + 1).padStart(2, "0")}
                        </span>
                        <Badge className={`${info.color} h-6 rounded-full border-0 px-2.5 transition-colors text-xs`}>{t(info.labelKey)}</Badge>
                        <span className="ml-auto inline-flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
                          <LuClock className="h-3 w-3" />
                          {shot.duration}s
                        </span>
                      </div>
                      <div className="flex items-start gap-2 rounded-xl bg-secondary/50 px-3 py-2 focus-within:bg-card focus-within:ring-2 focus-within:ring-[var(--studio-accent)]/35 transition-all">
                        <span className="text-xs shrink-0 mt-1">🎙</span>
                        <InlineAutoTextarea
                          ariaLabel={t("editVoiceoverLabel")}
                          value={shot.voiceover ?? ""}
                          placeholder={locale === "en" ? "Spoken line (click to edit)…" : "点击直接修改口播台词…"}
                          onChange={(val) => updateShotField(shot.shotId, "voiceover", val)}
                          onBlur={() => void flushShotEdits()}
                          className="w-full resize-none overflow-hidden bg-transparent text-base font-medium leading-relaxed text-foreground outline-none placeholder:text-muted-foreground/60"
                        />
                      </div>
                      <InlineAutoTextarea
                        ariaLabel={t("editDescriptionLabel")}
                        value={shot.description ?? ""}
                        placeholder={locale === "en" ? "Visual description (click to edit)…" : "点击直接修改画面描述…"}
                        onChange={(val) => updateShotField(shot.shotId, "description", val)}
                        onBlur={() => void flushShotEdits()}
                        className="w-full resize-none overflow-hidden rounded-xl border border-transparent bg-transparent px-2 py-1.5 text-sm leading-relaxed text-muted-foreground outline-none transition-all hover:bg-secondary/35 focus:border-[var(--studio-accent)]/35 focus:bg-card focus:text-foreground focus:ring-2 focus:ring-[var(--studio-accent)]/25"
                      />
                    </CardContent>
                  </Card>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
              <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" className="text-xs" disabled={isGenerating} onClick={() => setRegenConfirmOpen(true)}>
                  <LuWand className="mr-1.5 h-3.5 w-3.5" />
                  {t("regenerate")}
                </Button>
                <Button variant="ghost" size="sm" className="text-xs text-muted-foreground" onClick={() => setUiMode("pro")}>
                  {t("simpleGoPro")}
                </Button>
              </div>
              <Button
                size="lg"
                disabled={saveState === "saving"}
                className="brand-gradient text-white"
                onClick={() => void navigateAfterFlush(`/project/${id}/assets`)}
              >
                {savedShots > 0
                  ? (locale === "zh" ? "继续编辑素材" : "Continue to assets")
                  : t("nextStepAssets")}
                <LuArrowRight className="ml-1.5 h-4 w-4" />
              </Button>
            </div>
          </div>
        ) : (
        <div className="mx-auto max-w-5xl space-y-5">
          {/* Unified top script summary card — full-width editorial header without wasted side column */}
          {currentScript && (
            <Card className="rounded-2xl border border-[var(--studio-accent)]/30 bg-gradient-to-br from-[var(--studio-accent)]/[0.06] via-card to-card py-0 shadow-sm">
              <CardContent className="p-5 sm:p-6 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-xl font-semibold tracking-tight text-foreground [overflow-wrap:anywhere]">
                        {currentScript.title}
                      </h2>
                      <Badge variant="secondary" className="rounded-full px-2.5 text-xs font-medium">
                        {formatStyleLabel(currentScript.styleType)}
                      </Badge>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
                      <span>{t("shotCount", { n: currentScript.shots.length })}</span>
                      <span>·</span>
                      <span>{currentScript.totalDuration}s</span>
                      <span>·</span>
                      <span>
                        {t("statsChars", { n: currentScript.shots.reduce((sum, s) => sum + (s.voiceover?.length || 0), 0) })}
                      </span>
                      {savedShots > 0 && (
                        <>
                          <span>·</span>
                          <span className="text-emerald-700 dark:text-emerald-300 font-medium">
                            {locale === "zh" ? `已生成 ${savedShots}/${currentScript.shots.length} 镜素材` : `${savedShots}/${currentScript.shots.length} assets ready`}
                          </span>
                        </>
                      )}
                      {saveState === "saving" && <span className="text-muted-foreground">{locale === "en" ? "Saving…" : "自动保存中…"}</span>}
                      {saveState === "saved" && <span className="text-emerald-700 dark:text-emerald-300 animate-in fade-in">{locale === "en" ? "Saved" : "已自动保存"}</span>}
                      {saveState === "failed" && (
                        <span role="alert" className="inline-flex items-center gap-1.5 text-destructive">
                          {t("editSaveFailed")}
                          <button type="button" onClick={() => void flushShotEdits()} className="underline font-medium">
                            {locale === "en" ? "Retry" : "重新保存"}
                          </button>
                        </span>
                      )}
                      {selectionFailed && <span role="alert" className="text-destructive">{locale === "zh" ? "切换失败，请重试" : "Switch failed. Try again."}</span>}
                      {switching && <LuLoaderCircle className="h-3.5 w-3.5 animate-spin" />}
                      {selectionTip && <span className="text-emerald-700 dark:text-emerald-300 animate-in fade-in">{t("selectionSaved")}</span>}
                      {savedTip && <span className="text-emerald-700 dark:text-emerald-300 animate-in fade-in">{t("savedAsTemplate")}</span>}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <Button variant="outline" size="sm" className="h-9 text-xs" onClick={handleSaveAsTemplate}>
                      <LuBookmarkPlus className="w-3.5 h-3.5 mr-1.5" />
                      {t("saveAsTemplate")}
                    </Button>
                    <Button variant="outline" size="sm" disabled={isGenerating} className="h-9 text-xs" onClick={() => setRegenConfirmOpen(true)}>
                      <LuWand className="w-3.5 h-3.5 mr-1.5" />
                      {t("regenerate")}
                    </Button>
                    <Button
                      size="sm"
                      disabled={saveState === "saving"}
                      onClick={() => void navigateAfterFlush(`/project/${id}/assets`)}
                      className="h-9 brand-gradient text-white text-xs px-4 shadow-sm"
                    >
                      {t("nextStepAssets")}
                      <LuArrowRight className="w-3.5 h-3.5 ml-1.5" />
                    </Button>
                  </div>
                </div>

                {/* Legacy multi-script switcher pills (shown only if a project has >1 script) */}
                {scripts.length > 1 && (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <span className="text-xs font-medium text-muted-foreground">{t("scriptOptions")}</span>
                    {scripts.map((s, idx) => (
                      <button
                        key={s.id}
                        type="button"
                        disabled={switching}
                        onClick={() => void persistSelection(idx)}
                        className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                          selectedScript === idx
                            ? "bg-card text-foreground ring-2 ring-[var(--studio-accent)]/70 border-[var(--studio-accent)]/40"
                            : "border-border/70 bg-card text-muted-foreground hover:border-foreground/30 hover:text-foreground"
                        }`}
                      >
                        <span>{s.title}</span>
                        <span className="opacity-70">{s.shots.length}{locale === "zh" ? "镜" : " shots"} · {s.totalDuration}s</span>
                      </button>
                    ))}
                  </div>
                )}

                {/* Full-width storyboard rhythm bar + compact segment legend */}
                <div className="space-y-2 pt-1">
                  <div className="flex gap-1 h-2 rounded-full overflow-hidden bg-secondary/70">
                    {currentScript.shots.map((shot, idx) => {
                      const colors: Record<string, string> = {
                        hook: "bg-rose-500", pain_point: "bg-orange-500",
                        product_reveal: "bg-sky-500", demo: "bg-emerald-500",
                        social_proof: "bg-violet-500", cta: "bg-amber-500",
                      };
                      const info = shotTypeLabels[shot.type] ?? { labelKey: "shotTypeDemo", color: "" };
                      return (
                        <div
                          key={shot.shotId}
                          title={`${String(idx + 1).padStart(2, "0")} ${t(info.labelKey)} · ${shot.duration}s`}
                          className={`${colors[shot.type] ?? "bg-primary"} opacity-80 first:rounded-l-full last:rounded-r-full transition-opacity hover:opacity-100`}
                          style={{ flex: Math.max(1, shot.duration) }}
                        />
                      );
                    })}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground tabular-nums">
                    {currentScript.shots.map((shot, idx) => {
                      const info = shotTypeLabels[shot.type] ?? { labelKey: "shotTypeDemo", color: "" };
                      const dotColors: Record<string, string> = {
                        hook: "bg-rose-500", pain_point: "bg-orange-500",
                        product_reveal: "bg-sky-500", demo: "bg-emerald-500",
                        social_proof: "bg-violet-500", cta: "bg-amber-500",
                      };
                      return (
                        <span key={shot.shotId} className="inline-flex items-center gap-1">
                          <span className={`h-1.5 w-1.5 rounded-full ${dotColors[shot.type] ?? "bg-primary"}`} />
                          <span>{String(idx + 1).padStart(2, "0")} {t(info.labelKey)}</span>
                          <span className="opacity-70">{shot.duration}s</span>
                        </span>
                      );
                    })}
                  </div>
                </div>
              </CardContent>
            </Card>
          )}

          <Tabs defaultValue="timeline" className="w-full space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <TabsList>
                <TabsTrigger value="timeline">{t("tabTimeline")}</TabsTrigger>
                <TabsTrigger value="text">{t("tabText")}</TabsTrigger>
              </TabsList>
              <span className="text-xs text-muted-foreground tabular-nums">
                {t("statsSpeed", {
                  n: Math.round(
                    ((currentScript?.shots.reduce((sum, s) => sum + (s.voiceover?.length || 0), 0) || 0) /
                      (currentScript?.totalDuration || 1)) *
                      10,
                  ) / 10,
                })}
              </span>
            </div>

            {/* script-generation streaming progress */}
            <ThinkingProgress
              active={isGenerating}
              locale={locale}
              stageLabel={genStage}
              thinkingText={genThinking}
              writtenChars={genChars}
            />

            {genError && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-500/40 bg-red-500/5 px-4 py-2.5 text-xs text-rose-700 dark:text-rose-300">
                <span>{genError}</span>
                <Link href="/settings?tab=llm" className="shrink-0 text-primary underline underline-offset-2 hover:text-primary/80">
                  {t("goToSettings")}
                </Link>
              </div>
            )}

            <TabsContent value="timeline" className="mt-0 space-y-3">
              {/* Compact horizontal pre-publish readiness bar */}
              {readiness && (() => {
                const passedItems = readiness.items.filter((it) => it.status === "pass");
                const issueItems = readiness.items.filter((it) => it.status !== "pass");
                return (
                  <div
                    className={`rounded-2xl border px-4 py-3 ${
                      readiness.overall === "ready"
                        ? "border-emerald-500/30 bg-emerald-500/[0.04]"
                        : readiness.overall === "needsWork"
                          ? "border-red-500/35 bg-red-500/[0.04]"
                          : "border-amber-500/35 bg-amber-500/[0.04]"
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-xs font-semibold text-foreground">{t("readinessTitle")}</span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                            readiness.overall === "ready"
                              ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                              : readiness.overall === "needsWork"
                                ? "bg-red-500/15 text-rose-700 dark:text-rose-300"
                                : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                          }`}
                        >
                          {t(
                            readiness.overall === "ready"
                              ? "readinessReady"
                              : readiness.overall === "needsWork"
                                ? "readinessNeedsWork"
                                : "readinessRisky",
                          )}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-xs text-muted-foreground">
                        {passedItems.map((it) => (
                          <span key={it.key} className="inline-flex items-center gap-1">
                            <LuCircleCheck className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                            <span>{it.message}</span>
                          </span>
                        ))}
                      </div>
                    </div>
                    {issueItems.length > 0 && (
                      <ul className="mt-2.5 space-y-1 border-t border-border/50 pt-2">
                        {issueItems.map((it) => (
                          <li key={it.key} className="flex items-start gap-2 text-xs">
                            {it.status === "fail" ? (
                              <LuCircleX className="w-3.5 h-3.5 text-red-500 mt-0.5 shrink-0" />
                            ) : (
                              <LuTriangleAlert className="w-3.5 h-3.5 text-amber-500 mt-0.5 shrink-0" />
                            )}
                            <span className={it.status === "fail" ? "text-rose-700 dark:text-rose-300" : "text-amber-700 dark:text-amber-300"}>
                              {it.message}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                );
              })()}

              {adViolations.length > 0 && (
                <div className="rounded-2xl border border-amber-500/35 bg-amber-500/[0.04] px-4 py-3">
                  <div className="flex items-center gap-2 mb-1">
                    <LuTriangleAlert className="w-4 h-4 text-amber-500" />
                    <span className="text-xs font-semibold">{t("adComplianceTitle", { n: adViolations.length })}</span>
                    <span className="text-xs text-muted-foreground">· {t("adComplianceHint")}</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5 mt-2">
                    {adViolations.map((v) => (
                      <span
                        key={v.term}
                        title={v.suggestion}
                        className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-xs cursor-help"
                      >
                        「{v.term}」· {v.category}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Full-width balanced shot cards */}
              {currentScript?.shots.map((shot, index) => {
                const typeInfo = shotTypeLabels[shot.type] ?? { labelKey: "shotTypeDemo", color: "bg-muted text-muted-foreground" };
                const showProductThumb = shot.visualSource === "product_image" && Boolean(projectMeta?.productImages?.length);
                return (
                  <Card key={shot.shotId} className="rounded-2xl bg-card py-0 border-border/80 shadow-sm transition-[border-color,box-shadow] duration-200 hover:shadow-md">
                    <CardContent className="p-0">
                      <div className="flex flex-col sm:flex-row">
                        {/* compact left-side index, type badge & duration */}
                        <div className="flex flex-wrap items-center gap-2 bg-secondary/45 px-4 py-3 sm:flex-col sm:justify-center sm:w-24 sm:px-2 sm:py-4 sm:border-r border-border/60 shrink-0">
                          <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-xl bg-card shadow-sm text-sm font-semibold tabular-nums text-foreground">
                            {String(index + 1).padStart(2, "0")}
                          </span>
                          <Badge className={`${typeInfo.color} h-5 rounded-full border-0 px-2.5 text-[11px]`}>{t(typeInfo.labelKey)}</Badge>
                          <span className="text-xs text-muted-foreground tabular-nums">{shot.duration}s</span>
                        </div>

                        {/* spacious main content column — directly editable with auto-save */}
                        <div className="min-w-0 flex-1 p-4 sm:p-5 [overflow-wrap:anywhere]">
                          <div className="flex items-start justify-between gap-4">
                            <div className="min-w-0 flex-1 space-y-2">
                              <div className="flex items-start gap-2 rounded-xl bg-secondary/55 px-3.5 py-2.5 transition-all hover:bg-secondary/75 focus-within:bg-card focus-within:ring-2 focus-within:ring-[var(--studio-accent)]/35">
                                <span className="text-xs shrink-0 mt-0.5">🎙</span>
                                <InlineAutoTextarea
                                  ariaLabel={t("editVoiceoverLabel")}
                                  value={shot.voiceover ?? ""}
                                  placeholder={locale === "en" ? "Click to edit spoken line…" : "点击直接修改口播台词…"}
                                  onChange={(val) => updateShotField(shot.shotId, "voiceover", val)}
                                  onBlur={() => void flushShotEdits()}
                                  className="w-full resize-none overflow-hidden bg-transparent text-sm font-medium leading-relaxed text-foreground outline-none placeholder:text-muted-foreground/60"
                                />
                              </div>
                              <InlineAutoTextarea
                                ariaLabel={t("editDescriptionLabel")}
                                value={shot.description ?? ""}
                                placeholder={locale === "en" ? "Click to edit visual description…" : "点击直接修改画面描述…"}
                                onChange={(val) => updateShotField(shot.shotId, "description", val)}
                                onBlur={() => void flushShotEdits()}
                                className="w-full resize-none overflow-hidden rounded-xl border border-transparent bg-transparent px-2.5 py-1.5 text-sm leading-relaxed text-muted-foreground outline-none transition-all hover:bg-secondary/40 focus:border-[var(--studio-accent)]/35 focus:bg-card focus:text-foreground focus:ring-2 focus:ring-[var(--studio-accent)]/25"
                              />
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-2.5 text-xs text-muted-foreground">
                                {shot.camera && (
                                  <span className="flex items-center gap-1">
                                    <LuClock className="w-3 h-3 shrink-0" />
                                    {shot.camera}
                                  </span>
                                )}
                                <span className="flex items-center gap-1">
                                  {shot.visualSource === "product_image" ? t("visualProductImage") : shot.visualSource === "ai_generate" ? t("visualAiGenerate") : t("visualUserUpload")}
                                </span>
                              </div>
                            </div>

                            {showProductThumb && projectMeta?.productImages && (
                              <div className="w-20 sm:w-24 aspect-square bg-secondary rounded-xl shrink-0 overflow-hidden border border-border/60 relative">
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img
                                  src={
                                    projectMeta.productImages[
                                      currentScript.shots
                                        .slice(0, index)
                                        .filter((s) => s.visualSource === "product_image").length %
                                        projectMeta.productImages.length
                                    ]
                                  }
                                  alt=""
                                  className="absolute inset-0 w-full h-full object-cover"
                                />
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}

              {/* Bottom action strip so users don't need to scroll back to the top */}
              <div className="flex items-center justify-end gap-2 pt-2">
                <Button
                  disabled={saveState === "saving"}
                  onClick={() => void navigateAfterFlush(`/project/${id}/assets`)}
                  className="brand-gradient text-white text-sm px-5 shadow-sm"
                >
                  {t("nextStepAssets")}
                  <LuArrowRight className="w-4 h-4 ml-1.5" />
                </Button>
              </div>
            </TabsContent>

            <TabsContent value="text" className="mt-0">
              <Card className="rounded-2xl bg-card py-0 border-border/80 shadow-sm">
                <CardContent className="p-6 space-y-4">
                  <h3 className="font-medium text-sm mb-2">{t("fullVoiceover")}</h3>
                  <Textarea
                    readOnly
                    className="min-h-[300px] bg-background/50 text-sm leading-relaxed cursor-default"
                    value={currentScript?.shots.map((s) => s.voiceover).filter(Boolean).join("\n\n") ?? ""}
                  />
                  <p className="text-xs text-muted-foreground">{t("textReadOnlyHint")}</p>
                  <p className="text-xs text-muted-foreground">
                    {t("statsChars", { n: currentScript?.shots.reduce((sum, s) => sum + (s.voiceover?.length || 0), 0) ?? 0 })} ·
                    {t("statsDuration", { n: currentScript?.totalDuration ?? 0 })} ·
                    {t("statsSpeed", { n: Math.round((currentScript?.shots.reduce((sum, s) => sum + (s.voiceover?.length || 0), 0) || 0) / (currentScript?.totalDuration || 1) * 10) / 10 })}
                  </p>
                </CardContent>
              </Card>
            </TabsContent>
          </Tabs>
        </div>
        )}
      </main>

      {/* save template dialog */}
      {showSaveDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
          <Card className="rounded-2xl bg-card py-0 border-border/80 shadow-sm w-full max-w-md mx-4">
            <CardContent className="p-6 space-y-4">
              <h3 className="text-base font-semibold">{t("saveTemplateTitle")}</h3>
              <p className="text-xs text-muted-foreground">{t("saveTemplateDesc")}</p>
              <Input
                placeholder={t("templateNamePlaceholder")}
                value={templateName}
                onChange={(e) => setTemplateName(e.target.value)}
              />
              <div className="flex justify-end gap-2">
                <Button variant="outline" size="sm" onClick={() => setShowSaveDialog(false)}>{tc("cancel")}</Button>
                <Button size="sm" className="brand-gradient text-white" onClick={doSaveTemplate} disabled={!templateName.trim()}>{tc("save")}</Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* regeneration confirmation dialog: deleting old scripts is irreversible, guard against accidental clicks */}
      {regenConfirmOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
          <Card className="rounded-2xl bg-card py-0 border-border/80 shadow-sm w-full max-w-md mx-4">
            <CardContent className="p-6 space-y-4">
              <h3 className="text-base font-semibold flex items-center gap-2">
                <LuTriangleAlert className="w-4 h-4 text-amber-400 shrink-0" />
                {t("regenConfirmTitle")}
              </h3>
              <p className="text-xs text-muted-foreground leading-relaxed">{t("regenConfirmDesc")}</p>
              <div className="flex justify-end gap-2">
                <Button variant="outline" size="sm" onClick={() => setRegenConfirmOpen(false)}>{t("regenConfirmCancel")}</Button>
                <Button
                  size="sm"
                  className="brand-gradient text-white"
                  onClick={() => {
                    setRegenConfirmOpen(false);
                    handleGenerate();
                  }}
                >
                  {t("regenConfirmOk")}
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
