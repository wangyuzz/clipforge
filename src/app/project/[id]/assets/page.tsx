"use client";

import { useRecentProjects } from "@/components/recent-projects";
import { useModelCatalog } from "@/lib/hooks/use-model-catalog";

import { useState, useCallback, useEffect, useRef, useMemo } from "react";
import { useParams, useRouter } from "next/navigation";
import { LuZap, LuCheck, LuCircleX, LuImage, LuArrowRight, LuLoaderCircle, LuTriangleAlert, LuUpload, LuScissors, LuMaximize2, LuPlay, LuChevronLeft, LuChevronRight, LuDownload, LuX, LuSquare } from "react-icons/lu";
import Link from "next/link";
import { Card, CardContent } from "@/components/ui/card";
import { Button, buttonVariants } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useSettingsStore, isProviderReady } from "@/lib/stores/settings-store";
import { formatResolutionLabel, getVideoModelSpec, pickSupportedDuration, pickSupportedResolution } from "@/lib/randian";
import { mergeCustomModels, buildImageOptions, buildVideoOptions, filmVideoRequest, toEditVariant, type GenResolution } from "@/lib/gen-params";
import type { FilmPreview } from "@/lib/storyboard-film";
import { useCharacterStore } from "@/lib/stores/project-store";
import type { Shot } from "@/lib/db/schema";
import { buildAssetRows, shouldOfferStockFill, needsImageModelWarning, nextChainKeyframe, type AssetItem, chainByDefault } from "@/lib/assets-view";
import { realMixFromRows, shotReality } from "@/lib/real-mix";
import { buildMotionPrompt } from "@/lib/motion-prompt";
import { keyframeInstantLine, keyframeStaticWarnings } from "@/lib/prompt-lint";
import { applyRetakePatch, RETAKE_SYMPTOMS, type RetakeSymptom } from "@/lib/retake-patch";
import {
  CAMERA_PRESETS,
  CAMERA_PRESET_CATEGORIES,
  getCameraPreset,
  cameraPresetPrompt,
  recommendedPresets,
  findPresetByPrompt,
  mixablePresets,
  mixCameraPrompt,
  type CameraPresetCategory,
} from "@/lib/camera-presets";
import { LOOK_PRESETS, getLookPreset, lookImageSuffix } from "@/lib/look-presets";
import { realFaceLine } from "@/lib/presenters";
import { modelSupportsLastFrame } from "@/lib/video-composer/transitions";
import {
  buildVideoControlPlan,
  sanitizeVideoControlSummary,
} from "@/lib/video-control-plan";
import type { GenerationControlSummary } from "@/lib/video-repair-plan";
import { ReferenceEditor } from "@/components/reference-editor";
import { useT, useLocale } from "@/lib/i18n";
import { LocalMaterialLibrary } from "./_components/local-material-library";
import { classifyMaterial, MATERIAL_ACCEPT, type PublicLocalMaterial } from "@/lib/material-library";
import { uploadLocalMaterial, type MaterialUploadProgress } from "@/lib/upload-local-material";
import { ProjectHeader } from "@/components/project-header";
import { ModelCapabilityPreflight } from "@/components/model-capability-preflight";
import {
  checkPromptConsistency,
  compileCreativePrompt,
  sanitizeCreativeIntent,
  sanitizeVisualBible,
  type CreativeIntent,
  type VisualBible,
} from "@/lib/production-system";

// shot type labels (label changed to i18n key in the assets namespace, resolved per locale)
const shotTypeLabels: Record<Shot["type"], { key: string; color: string }> = {
  hook: { key: "shotTypeHook", color: "bg-rose-500/12 text-rose-700 dark:text-rose-300" },
  pain_point: { key: "shotTypePainPoint", color: "bg-orange-500/12 text-orange-700 dark:text-orange-300" },
  product_reveal: { key: "shotTypeProductReveal", color: "bg-sky-500/12 text-sky-700 dark:text-sky-300" },
  demo: { key: "shotTypeDemo", color: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300" },
  social_proof: { key: "shotTypeSocialProof", color: "bg-violet-500/12 text-violet-700 dark:text-violet-300" },
  cta: { key: "shotTypeCta", color: "bg-amber-500/12 text-amber-700 dark:text-amber-300" },
};

// platform info for the default image model (used when initiating generation requests)
interface ImageModelTarget {
  provider: string;
  model: string;
  apiKey: string;
  baseUrl?: string;
  supportsAudio?: boolean;
}

// persisted cloud AI task row (from /api/ai/tasks, issue #16 recovery flow)
interface PendingAiTask {
  scriptId?: string | null;
  purpose?: string | null;
  resultUrls?: string[];
  id: string;
  shotId: number | null;
  provider: string;
  model: string;
  taskId: string;
  status: "submitted" | "processing" | "completed" | "failed" | "unknown";
  controlPlan?: GenerationControlSummary | null;
}

// shot types that "feature the product": when product fidelity is enabled, these AI shots use image-to-image (redraw with product photo to lock in the subject)
const PRODUCT_SHOT_TYPES = new Set(["hook", "product_reveal", "product_intro", "demo", "cta"]);
const PRODUCT_MENTION_RE = /(包装|商品|产品|瓶身|盒身|礼盒|主机|机身|外包装|正品|抽纸|原装|product|packaging|bottle|box|pack)/i;

function isProductFeaturedShot(asset: AssetItem | undefined): boolean {
  if (!asset) return false;
  if (asset.visualSource === "product_image" || PRODUCT_SHOT_TYPES.has(asset.type)) return true;
  return PRODUCT_MENTION_RE.test(`${asset.description ?? ""} ${asset.prompt ?? ""}`);
}

function productPhotoForShot(assets: AssetItem[], shotId: number, productImages: string[]) {
  if (!productImages.length) return undefined;
  const productOrder = assets.filter((a) => a.visualSource === "product_image").findIndex((a) => a.shotId === shotId);
  const shotIdx = productOrder >= 0 ? productOrder : assets.findIndex((a) => a.shotId === shotId);
  return productImages[shotIdx % productImages.length];
}

export default function AssetsPage() {
  const t = useT("assets");
  const tc = useT("common");
  const tm = useT("materials");
  const locale = useLocale();
  const { id } = useParams<{ id: string }>();
  const {
    account,
    providers,
    defaultImageModel,
    setDefaultImageModel,
    defaultVideoModel,
    setDefaultVideoModel,
    customModels,
    imageParams,
    videoParams,
    setVideoParams,
    llm,
    motionIntensity,
    setMotionIntensity,
    motionRealism,
    setMotionRealism,
    chainMode,
    setChainMode,
    visualLook,
    setVisualLook,
  } = useSettingsStore();
  // beginner/director split: simple mode hides the director panel, the storyboard-grid button
  // and per-shot camera tooling — beginners see shots + generate, nothing else
  const spendCapCny = useSettingsStore((st) => st.spendCapCny);
  const uiMode = useSettingsStore((st) => st.uiMode);

  const [assets, setAssets] = useState<AssetItem[]>([]);
  const [previewShotId, setPreviewShotId] = useState<number | null>(null);
  useEffect(() => {
    if (previewShotId === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPreviewShotId(null);
        return;
      }
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      const previewable = assets.filter((a) => a.status === "done" && Boolean(a.thumbnailUrl));
      const idx = previewable.findIndex((a) => a.shotId === previewShotId);
      if (idx < 0) return;
      if (e.key === "ArrowLeft" && idx > 0) setPreviewShotId(previewable[idx - 1].shotId);
      if (e.key === "ArrowRight" && idx < previewable.length - 1) setPreviewShotId(previewable[idx + 1].shotId);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [previewShotId, assets]);
  const [referencePath, setReferencePath] = useState("");
  const [versions, setVersions] = useState<{ id: string; version: number }[]>([]);
  const [productImages, setProductImages] = useState<string[]>([]);
  // product fidelity: when AI generates shots featuring the product, use the original product photo as a reference for redrawing to prevent AI from altering the product (critical for commerce)
  const [productSafe, setProductSafe] = useState(true);
  // after image generation, automatically run image-to-video to produce real motion shots (i2v quality path, replacing fake Ken-Burns camera moves). Only active when a video model is configured.
  const [autoMotion, setAutoMotion] = useState(true);
  const [projectName, setProjectName] = useState("");
  // project type: topic (one-sentence-to-video without a product) uses the free stock library for automatic visuals
  const [contentType, setContentType] = useState<string>("");
  // project product category — unlocks the category physical-realism layers in the i2v motion prompt
  const [projectCategory, setProjectCategory] = useState<string>("");
  const [projectCreativeIntent, setProjectCreativeIntent] = useState<CreativeIntent>({ subject: "" });
  const [projectVisualBible, setProjectVisualBible] = useState<VisualBible>({ characterAnchors: [], productAnchors: [], wardrobeAnchors: [], environmentAnchors: [], lightingAnchors: [], forbiddenChanges: [] });
  // real tail frames of videos generated THIS session (shotId → extracted last-frame URL);
  // tail-chain mode starts the next shot from here for a pixel-continuous cut
  const lastFrameByShot = useRef(new Map<number, string>());
  // shots currently being converted to motion + live per-shot progress bar state
  const [motionShots, setMotionShots] = useState<Set<number>>(new Set());
  const [motionProgress, setMotionProgress] = useState<
    Record<number, { stage: "submitting" | "generating" | "saving"; apiProgress?: number; startedAt: number; taskId?: string }>
  >({});
  const [motionNowMs, setMotionNowMs] = useState<number>(() => Date.now());
  useEffect(() => {
    if (motionShots.size === 0) return;
    const timer = window.setInterval(() => setMotionNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [motionShots.size]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isBatchGenerating, setIsBatchGenerating] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{ phase: "image" | "motion"; done: number; total: number } | null>(null);
  const [batchStopping, setBatchStopping] = useState(false);
  const batchStopRef = useRef(false);
  const autoMotionRef = useRef(autoMotion);
  useEffect(() => {
    autoMotionRef.current = autoMotion;
  }, [autoMotion]);
  // state for "auto-fill visuals (free stock)" feature
  const [isFillingStock, setIsFillingStock] = useState(false);
  const [stockMsg, setStockMsg] = useState<string | null>(null);
  // cloud paid tasks with unretrieved results (issue #16): submitted/processing/unknown rows
  // persisted server-side the moment the provider acknowledged the task
  const [pendingTasks, setPendingTasks] = useState<PendingAiTask[]>([]);
  const [resumingTasks, setResumingTasks] = useState<Set<string>>(new Set());
  const [taskMsg, setTaskMsg] = useState<string | null>(null);
  // per-shot camera editing (preset picker + inline free text): edits persist into the
  // selected script's shots via the scripts PATCH, so the next (re)generation uses them
  const [reuseRows, setReuseRows] = useState<{id: string; filePath: string; shotId: number; scriptId: string | null; scriptTitle?: string}[]>([]);
  const [reuseError, setReuseError] = useState("");
  const [reuseId, setReuseId] = useState("");
  const [reuseShot, setReuseShot] = useState("");
  const displayedScript = useRef("");
  const [scriptId, setScriptId] = useState<string>("");
  const [editingCameraShot, setEditingCameraShot] = useState<number | null>(null);
  const [cameraDraft, setCameraDraft] = useState("");
  const [savingCameraShot, setSavingCameraShot] = useState<number | null>(null);
  const [savingDuration, setSavingDuration] = useState(false);

  const videoModelSpec = useMemo(
    () => getVideoModelSpec(defaultVideoModel || "", account?.videoSpecs),
    [defaultVideoModel, account?.videoSpecs],
  );
  const shotDurationOptions = useMemo(
    () => (videoModelSpec.durations.length > 0 ? videoModelSpec.durations : [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]),
    [videoModelSpec.durations],
  );
  const effectiveVideoResolution = pickSupportedResolution(videoParams.resolution, videoModelSpec) as GenResolution;

  const updateShotDurations = useCallback(
    async (shotIds: number[], durationSec: number) => {
      if (!scriptId || shotIds.length === 0 || savingDuration) return;
      const maxAllowed = Math.min(45, Math.max(15, ...shotDurationOptions));
      const minAllowed = Math.max(2, Math.min(4, ...shotDurationOptions));
      const clamped = Math.min(maxAllowed, Math.max(minAllowed, Math.round(durationSec)));
      const idSet = new Set(shotIds);
      setSavingDuration(true);
      setAssets((prev) => prev.map((a) => (idSet.has(a.shotId) ? { ...a, duration: clamped } : a)));
      try {
        await fetch(`/api/project/${id}/scripts`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            scriptId,
            shotTexts: shotIds.map((shotId) => ({ shotId, duration: clamped })),
          }),
        });
      } finally {
        setSavingDuration(false);
      }
    },
    [id, scriptId, savingDuration, shotDurationOptions],
  );
  // storyboard grid: one generation renders all shots in a 3x3 grid → cells become keyframes
  const [isGridGenerating, setIsGridGenerating] = useState(false);
  const [gridNotice, setGridNotice] = useState<string | null>(null);
  // grid→film: one reference-to-video call turns all keyframes into a full multi-shot film
  const [isFilmGenerating, setIsFilmGenerating] = useState(false);
  const [filmNotice, setFilmNotice] = useState<{ text: string; url?: string } | null>(null);
  /** Priced dryRun awaiting confirmation — nothing has been billed while this is set */
  const [filmPlan, setFilmPlan] = useState<FilmPreview | null>(null);
  const [filmCapAck, setFilmCapAck] = useState(false);
  const filmNeedsCapAck = !!filmPlan && spendCapCny > 0;
  // on-camera presenter from the character library; their multi-view sheet rides the
  // grid and film passes as an identity reference so the person stops morphing
  const { characters: presenterLib } = useCharacterStore();
  const [presenterId, setPresenterId] = useState("");
  const presenterSheet = presenterLib.find((c) => c.id === presenterId)?.referenceImages?.[0];

  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get("filmReview") === "1") {
      setPresenterId(url.searchParams.get("presenter") || "");
      url.searchParams.delete("presenter");
      url.searchParams.delete("filmReview");
      window.history.replaceState(window.history.state, "", url);
      setFilmNotice({ text: t("filmGridReadyReview") });
    }
  }, [t]);

  const [uploadingShot, setUploadingShot] = useState<number | null>(null);
  const router = useRouter();
  const { refreshProjects } = useRecentProjects();
  const [mediaFilter, setMediaFilter] = useState("all");
  const filters = [
    { key: "all", label: locale === "zh" ? "全部" : "All", rows: assets },
    { key: "missing", label: locale === "zh" ? "待补齐" : "Missing", rows: assets.filter(row => row.status !== "done" && !row.referenceCut?.productImage) },
    { key: "video", label: locale === "zh" ? "视频" : "Video", rows: assets.filter(row => row.status === "done" && row.isVideo) },
    { key: "image", label: locale === "zh" ? "图片" : "Images", rows: assets.filter(row => !row.isVideo && (row.status === "done" || row.referenceCut?.productImage)) },
  ];
  const visibleRows = filters.find(f => f.key === mediaFilter)?.rows ?? assets;
  const doneCount = assets.filter((a) => a.status === "done").length;
  const isReference = Boolean(assets[0]?.referenceCut);
  const canCompose = assets.length > 0 && assets.every((a) => a.status === "done" || Boolean(a.referenceCut?.productImage));
  const globalBusy = isBatchGenerating || isGridGenerating || isFilmGenerating || isFillingStock;
  const busy = globalBusy || uploadingShot !== null || motionShots.size > 0 || assets.some(a => a.status === "generating");
  const staticImageShots = assets.filter(
    (a) => !a.referenceCut?.locked && a.status === "done" && Boolean(a.thumbnailUrl) && !a.isVideo && !motionShots.has(a.shotId)
  );
  const videoCount = assets.filter(a => a.status === "done" && a.isVideo).length;
  const composeLink = canCompose && !busy && !loadError && !loading ? (
    <Link className={buttonVariants({ size: "lg" })} href={`/project/${id}/video?scriptId=${encodeURIComponent(scriptId)}`}>
      {t("nextCompose")} <LuArrowRight />
    </Link>
  ) : null;
  // The sidebar remains mounted when a shot is saved. Refresh after writes settle.
  useEffect(() => {
    if (!loading && !busy && !loadError && doneCount) refreshProjects();
  }, [loading, busy, loadError, doneCount, refreshProjects]);
  // real/AI mix metering (duration-weighted) — Douyin tilts traffic toward hybrid content at ≥50% real
  const mix = realMixFromRows(assets);
  const enabledCatalogProviders = Object.entries(providers).filter(([name, p]) => isProviderReady(name, p)).map(([name, p]) => ({ name, apiKey: p.apiKey, baseUrl: p.baseUrl }));
  const catalog = useModelCatalog(enabledCatalogProviders);
  const [modelTarget, videoModelTarget] = useMemo((): [ImageModelTarget | null, ImageModelTarget | null] => {
    const enabled = Object.entries(providers).filter(([name, p]) => isProviderReady(name, p)).map(([name, p]) => ({ name, apiKey: p.apiKey, baseUrl: p.baseUrl }));
    const names = new Set(enabled.map((p) => p.name));
    const resolve = (type: "image" | "video", modelId: string) => {
      const model = mergeCustomModels(catalog.models.filter((item) => item.mediaType === type), customModels, type, names).find((item) => item.id === modelId);
      const provider = model && enabled.find((item) => item.name === model.provider);
      return model && provider ? { provider: provider.name, model: modelId, apiKey: provider.apiKey, baseUrl: provider.baseUrl, supportsAudio: model.supportsAudio } : null;
    };
    return [resolve("image", defaultImageModel), resolve("video", defaultVideoModel)];
  }, [providers, customModels, defaultImageModel, defaultVideoModel, catalog.models]);

  // when no image model is configured (modelTarget is null), offer key-free users a free stock fill entry point
  const offerStockFill = !loading && shouldOfferStockFill(assets, contentType, modelTarget !== null);
  // only show the "configure a model" warning when there are still AI shots that need generating (no warning once everything is ready, to avoid contradicting the "all done" state)
  const Tools = isReference ? "details" : "div";
  const showModelWarning = !isReference && !loading && needsImageModelWarning(assets, modelTarget !== null);

  // Use the same active script and take selection on entry and after edits.
  const loadRevision = useRef({ value: 0 });
  const reloadAssets = useCallback(async (initial = false) => {
    const revision = ++loadRevision.current.value;
    const [projectRes, scriptsRes, assetsRes] = await Promise.all([
      fetch(`/api/project/${id}`),
      fetch(`/api/project/${id}/scripts`),
      fetch(`/api/project/${id}/assets?allScripts=1`),
    ]);

    if (!projectRes.ok || !scriptsRes.ok || !assetsRes.ok) throw new Error(t("errorLoadFailed"));
    const [project, scripts, savedAssets] = await Promise.all([
      projectRes.json(), scriptsRes.json(), assetsRes.json(),
    ]);
    if (revision !== loadRevision.current.value) return;

    if (!project || !Array.isArray(scripts) || !Array.isArray(savedAssets)) throw new Error(t("errorLoadFailed"));
    const imgs: string[] = Array.isArray(project.productImages) ? project.productImages : [];
    if (initial) {
      setProjectName(project.name ?? project.productName ?? "");
      setProductImages(imgs);
      setReferencePath(project.sourceVideoUrl ?? "");
      setContentType(typeof project.contentType === "string" ? project.contentType : "");
      setProjectCategory(typeof project.productCategory === "string" ? project.productCategory : "");
      setProjectCreativeIntent(sanitizeCreativeIntent(project.creativeIntent));
      setProjectVisualBible(sanitizeVisualBible(project.visualBible));
      if (Array.isArray(project.productionWorkflow)) {
        const motionStage = project.productionWorkflow.find((stage: { id?: unknown }) => stage.id === "motion");
        if (motionStage) setAutoMotion(motionStage.enabled !== false);
      }
    }

    // use the selected script (fall back to the first one if none is marked selected)
    const selected = scripts.find(s => s.selected) ?? scripts[0];

    if (!selected || !Array.isArray(selected.shots) || selected.shots.length === 0) {
      setAssets([]);
      setLoadError(t("errorNoScript"));
      return;
    }
    // remember which script row the view came from — camera edits PATCH back into it
    setVersions(scripts.filter((s: {shots?: Shot[]}) => s.shots?.[0]?.referenceCut));
    displayedScript.current = selected.id;
    setScriptId(selected.id);
    lastFrameByShot.current.clear();
    setReuseRows(savedAssets
      .filter(row => row.scriptId !== selected.id && row.filePath && row.status === "done")
      .map(row => ({ ...row, scriptTitle: scripts.find(script => script.id === row.scriptId)?.title })));

    // selected script shots + persisted assets → view rows (shared pure function used by "refresh after filling visuals")
    const rows = buildAssetRows(selected.shots as Shot[], savedAssets.filter(row => row.scriptId === selected.id), imgs);
    for (const row of rows) if (row.lastFrameUrl) lastFrameByShot.current.set(row.shotId, row.lastFrameUrl);
    setAssets(rows);
    setLoadError(null);
  }, [id, t]);

  useEffect(() => {
    let cancelled = false;
    const revision = loadRevision.current;
    const load = async () => {
      setLoading(true);
      try {
        await reloadAssets(true);
      } catch (e) {
        if (!cancelled) setLoadError(e instanceof Error ? e.message : t("errorLoadFailed"));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
      revision.value++;
    };
  }, [reloadAssets, t]);

  // persist a per-shot camera edit into the selected script (scripts PATCH whitelists `camera`),
  // then mirror it into the view rows so the next generateMotion call picks it up immediately
  const saveCamera = useCallback(
    async (shotId: number, text: string) => {
      const trimmed = text.trim();
      setEditingCameraShot(null);
      const current = assets.find((a) => a.shotId === shotId);
      if (!scriptId || trimmed === (current?.camera ?? "")) return;
      setSavingCameraShot(shotId);
      try {
        const res = await fetch(`/api/project/${id}/scripts`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ scriptId, shotTexts: [{ shotId, camera: trimmed }] }),
        });
        if (!res.ok) {
          const d = await res.json().catch(() => ({}));
          throw new Error(d.error || t("cameraSaveFailed"));
        }
        setAssets((prev) => prev.map((a) => (a.shotId === shotId ? { ...a, camera: trimmed || undefined } : a)));
      } catch (e) {
        setAssets((prev) =>
          prev.map((a) => (a.shotId === shotId ? { ...a, error: e instanceof Error ? e.message : t("cameraSaveFailed") } : a))
        );
      } finally {
        setSavingCameraShot(null);
      }
    },
    [assets, scriptId, id, t]
  );

  // Apply a named camera preset; sentence language follows the script.
  const applyCameraPreset = useCallback(
    (shotId: number, presetId: string) => {
      const preset = getCameraPreset(presetId);
      const asset = assets.find((a) => a.shotId === shotId);
      if (!preset || !asset) return;
      void saveCamera(shotId, cameraPresetPrompt(preset, `${asset.camera ?? ""}${asset.description ?? ""}`));
    },
    [assets, saveCamera]
  );

  // Combine the currently applied preset with a second compatible move.
  // Only offered while the camera text exactly equals a preset sentence — after mixing it
  // no longer does, which naturally caps the stack at two moves.
  const applyCameraMix = useCallback(
    (shotId: number, basePresetId: string, overlayPresetId: string) => {
      const base = getCameraPreset(basePresetId);
      const overlay = getCameraPreset(overlayPresetId);
      const asset = assets.find((a) => a.shotId === shotId);
      if (!base || !overlay || !asset) return;
      const mixed = mixCameraPrompt(base, overlay, `${asset.camera ?? ""}${asset.description ?? ""}`);
      if (mixed) void saveCamera(shotId, mixed);
    },
    [assets, saveCamera]
  );

  // one-click "auto-fill visuals (free stock)": pull visuals from the free stock library (keyless Openverse images) shot-by-shot using search terms.
  // no image generation key required — this is the key step in the zero-barrier "one-sentence topic video" closed loop.
  // per-shot local image/video upload: a single hidden input, click sets the target shot; onChange uploads
  // then persists as that shot's asset. This unblocks user_upload shots (which had no action = dead end)
  // and lets users replace an AI/stock visual with their own footage.
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const pendingUploadShot = useRef<number | null>(null);

  const shotUploadAbort = useRef<AbortController | null>(null);
  const [shotUploadProgress, setShotUploadProgress] = useState<MaterialUploadProgress | null>(null);
  const [materialLibraryRevision, setMaterialLibraryRevision] = useState(0);
  useEffect(() => () => { shotUploadAbort.current?.abort(); }, [id]);
  const applyLocalMaterial = async (material: PublicLocalMaterial, shotId: number) => {
    const res = await fetch(`/api/project/${id}/assets`, {
      method: "POST", headers: { "Content-Type": "application/json", "Accept-Language": locale },
      body: JSON.stringify({ scriptId, shotId, sourceUrl: material.url, type: "user_upload", provider: "local", prompt: [material.originalName, ...material.tags].join(" ") }),
    });
    if (!res.ok) { const data = await res.json().catch(() => ({})); throw new Error(data.error || t("uploadFailed")); }
    await reloadAssets();
  };
  const openUploadFor = (shotId: number) => {
    pendingUploadShot.current = shotId;
    uploadInputRef.current?.click();
  };
  const onUploadFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const shotId = pendingUploadShot.current;
    e.target.value = ""; // allow re-picking the same file later
    if (!file || shotId == null || shotUploadAbort.current) return;
    const controller = new AbortController(); shotUploadAbort.current = controller;
    setUploadingShot(shotId);
    try {
      if (classifyMaterial(file.name)) {
        const { material } = await uploadLocalMaterial(id, file, { locale, signal: controller.signal, onProgress: setShotUploadProgress });
        controller.signal.throwIfAborted();
        setMaterialLibraryRevision((value) => value + 1);
        await applyLocalMaterial(material, shotId);
      } else {
        // Preserve the existing GIF / SVG / BMP image-only path.
        const fd = new FormData(); fd.append("files", file); fd.append("projectId", id);
        const up = await fetch("/api/upload", { method: "POST", body: fd, signal: controller.signal });
        const data = await up.json().catch(() => ({}));
        if (!up.ok || !data.paths?.[0]) throw new Error(data.error || t("uploadFailed"));
        const res = await fetch(`/api/project/${id}/assets`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ scriptId, shotId, sourceUrl: data.paths[0], type: "user_upload" }) });
        if (!res.ok) throw new Error(t("uploadFailed"));
        await reloadAssets();
      }
    } catch (err) {
      setStockMsg(controller.signal.aborted ? tm("cancelled") : err instanceof Error ? err.message : t("uploadFailed"));
    } finally {
      shotUploadAbort.current = null; setShotUploadProgress(null);
      setUploadingShot(null);
      pendingUploadShot.current = null;
    }
  };

  const fillStock = useCallback(async (localOnly = false) => {
    if (isFillingStock) return;
    setIsFillingStock(true);
    setStockMsg(null);
    try {
      const res = await fetch(`/api/project/${id}/stock-fill`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // free sources are primarily Openverse images (video sources require a Pexels/Pixabay key, to be integrated in settings later)
        // llmConfig opt-in: semantic rerank picks the best-matching footage per shot (heuristic fallback inside the route)
        body: JSON.stringify({
          scriptId, source: localOnly ? "local" : "all",
          mediaType: localOnly ? "auto" : "image",
          ...(!localOnly && llm.baseUrl && llm.model ? { llmConfig: { baseUrl: llm.baseUrl, apiKey: llm.apiKey, model: llm.model } } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || t("stockFillFailed"));
      await reloadAssets();
      setStockMsg(
        t("stockFilledMsg", { filled: data.filled ?? 0, total: data.total ?? 0 }) +
          (data.sameSourceHits ? t("stockSameSourceMsg", { n: data.sameSourceHits }) : "") +
          // fallback transparency: name the shots that got generic filler footage so the user knows
          // exactly which ones to swap, instead of discovering off-topic visuals in the final video
          (Array.isArray(data.universalFallbacks) && data.universalFallbacks.length
            ? t("stockUniversalFallbackMsg", { shots: data.universalFallbacks.join("、") })
            : "") +
          (Array.isArray(data.unmatchedShots) && data.unmatchedShots.length
            ? t("stockUnmatchedMsg", { shots: data.unmatchedShots.join("、") })
            : "")
      );
    } catch (e) {
      setStockMsg(e instanceof Error ? e.message : t("stockFillFailed"));
    } finally {
      setIsFillingStock(false);
    }
  }, [scriptId, id, isFillingStock, reloadAssets, t, llm.baseUrl, llm.apiKey, llm.model]);

  // load cloud tasks whose results were never retrieved (issue #16) so the user can
  // recover a paid task instead of resubmitting (and paying again)
  const reloadPendingTasks = useCallback(async () => {
    try {
      const res = await fetch(`/api/ai/tasks?projectId=${id}&active=1`);
      if (!res.ok) return;
      const rows = await res.json();
      if (Array.isArray(rows)) setPendingTasks(rows.filter((row: PendingAiTask) => !row.scriptId || row.scriptId === scriptId));
    } catch {
      // recovery UI is best-effort; never block the page on it
    }
  }, [id, scriptId]);

  useEffect(() => {
    reloadPendingTasks();
  }, [reloadPendingTasks]);

  // save a generated video as the shot's asset (shared by the normal flow and task recovery).
  // keyframeUrl = the static first frame the i2v ran from: persisted as thumbnailPath so the
  // keyframe survives the upsert — it powers the per-shot motion re-run and keyframe chaining
  const saveVideoAsset = useCallback(
    async (shotId: number, url: string, prompt: string | undefined, provider: string, model: string, keyframeUrl?: string, generationPlan?: GenerationControlSummary | null, providerTaskId?: string) => {
      const saveRes = await fetch(`/api/project/${id}/assets`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scriptId, providerTaskId, shotId, type: "ai_generate", sourceUrl: url, prompt, provider, model,
          ...(keyframeUrl && { thumbnailPath: keyframeUrl }),
          ...(generationPlan && { generationPlan }),
        }),
      });
      if (!saveRes.ok) throw new Error((await saveRes.json()).error || t("taskResumeFailed"));
      if (displayedScript.current !== scriptId) return;
      let savedUrl = url;
      let savedLastFrame: string | undefined;
      if (saveRes.ok) {
        const saved = await saveRes.json();
        if (saved.filePath) savedUrl = saved.filePath;
        // the server extracted this clip's REAL last frame — remember it for tail-chaining
        if (typeof saved.lastFrameUrl === "string") {
          savedLastFrame = saved.lastFrameUrl;
          lastFrameByShot.current.set(shotId, saved.lastFrameUrl);
        }
      }
      setAssets((prev) =>
        prev.map((a) =>
          a.shotId === shotId
            ? {
                ...a,
                status: "done",
                mediaUrl: savedUrl,
                thumbnailUrl: keyframeUrl ?? savedUrl,
                isVideo: true,
                keyframeUrl,
                lastFrameUrl: savedLastFrame ?? a.lastFrameUrl,
                generationPlan: generationPlan ?? a.generationPlan,
                error: undefined,
              }
            : a
        )
      );
    },
    [id, scriptId, t]
  );

  // resume a persisted cloud task: query (and wait for) its status, then save the result
  const resumeTask = useCallback(
    async (task: PendingAiTask) => {
      if (!task.scriptId && task.shotId != null) {
        if (!scriptId || !window.confirm(locale === "zh" ? "将此历史任务绑定到当前脚本的同号分镜，再恢复结果？" : "Assign this legacy task to the matching shot in the current script before recovering?")) return;
        const response = await fetch("/api/ai/tasks", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ rowId: task.id, projectId: id, scriptId }) });
        if (!response.ok) { setTaskMsg((await response.json()).error); return; }
        task = await response.json();
      }
      const attachReplica = task.purpose === "replicate" && !task.taskId;
      const taskId = attachReplica
        ? window.prompt(locale === "zh" ? "填写在原模型平台核对过的复刻任务 ID，以恢复已有任务。" : "Enter the existing task ID verified in your provider history.")?.trim()
        : task.taskId;
      if (!taskId) return;
      const prov = providers[task.provider];
      if (!prov?.apiKey) {
        setTaskMsg(t("errorNoVideoModel"));
        return;
      }
      setResumingTasks((prev) => new Set(prev).add(task.id));
      setTaskMsg(null);
      try {
        const res = await fetch("/api/ai/video/task", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            purpose: task.purpose, provider: task.provider,
            apiKey: prov.apiKey,
            baseUrl: prov.baseUrl,
            taskId, attachReplica, projectId: id,
            wait: true,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || t("taskResumeFailed"));
        if (data.compositionId && task.purpose === "replicate") {
          router.push(`/project/${id}/export?compositionId=${encodeURIComponent(data.compositionId)}`);
          return;
        }
        if (data.status === "completed" && data.videoUrls?.[0]) {
          if (task.controlPlan && "kind" in task.controlPlan && task.controlPlan.kind === "repair") {
            const finalizeRes = await fetch(`/api/project/${id}/repair`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ action: "finalize", plan: task.controlPlan, resultUrl: data.videoUrls[0] }),
            });
            const finalized = await finalizeRes.json();
            if (!finalizeRes.ok) throw new Error(finalized.error || t("taskResumeFailed"));
            await reloadAssets();
          } else if (task.shotId != null) {
            const asset = assets.find((a) => a.shotId === task.shotId);
            // best-effort keyframe provenance: the task was submitted from the shot's static frame
            const keyframe = asset && !asset.isVideo ? asset.thumbnailUrl : asset?.keyframeUrl;
            await saveVideoAsset(task.shotId, data.videoUrls[0], asset?.prompt, task.provider, task.model, keyframe, task.controlPlan, task.scriptId ? task.taskId : undefined);
          }
          setTaskMsg(t("taskResumeDone"));
        } else if (data.status === "failed" || data.status === "cancelled") {
          setTaskMsg(`${t("taskResumeFailed")}${data.error ? `: ${data.error}` : ""}`);
        } else {
          setTaskMsg(t("taskResumeProcessing"));
        }
        await reloadPendingTasks();
      } catch (e) {
        setTaskMsg(e instanceof Error ? e.message : t("taskResumeFailed"));
      } finally {
        setResumingTasks((prev) => {
          const next = new Set(prev);
          next.delete(task.id);
          return next;
        });
      }
    },
    [providers, assets, scriptId, locale, saveVideoAsset, reloadAssets, reloadPendingTasks, id, t, router]
  );

  // convert to motion shot: use the already-generated image for this shot as the first frame, call the image-to-video model, and save the result as the shot's asset (video).
  // Keyframe chaining: when the next shot's static keyframe exists and the model
  // supports a pinned last frame, the clip ends by flowing into the next scene — the transition is
  // generated inside the clip, and the composer's hard concat becomes seamless.
  const generateMotion = useCallback(
    async (shotId: number, firstFrameOverride?: string, lastFrameOverride?: string | null, retake?: RetakeSymptom) => {
      const asset = assets.find((a) => a.shotId === shotId);
      if (asset?.referenceCut?.locked) return;
      // prefer the freshly passed URL for the first frame: during auto-chaining React state hasn't updated yet, so the thumbnailUrl in the closure is stale
      const firstFrame = firstFrameOverride || asset?.thumbnailUrl;
      if (!firstFrame) return;
      if (!videoModelTarget) {
        setAssets((prev) =>
          prev.map((a) => (a.shotId === shotId ? { ...a, error: t("errorNoVideoModel") } : a))
        );
        return;
      }
      // chain target: explicit override wins (null = explicitly no chain); otherwise the next shot's static keyframe
      const chainFrame =
        chainMode !== "pin" || lastFrameOverride === null || !modelSupportsLastFrame(videoModelTarget.model)
          ? undefined
          : lastFrameOverride ??
            // demo-type shots skip auto-chaining (their ending IS the content); explicit override still chains
            (chainByDefault(asset?.type) ? nextChainKeyframe(assets, shotId) : undefined);
      // tail mode: the previous shot's REAL last frame (extracted server-side after its save)
      // becomes this shot's first frame — pixel-continuous seam; falls back to own keyframe
      let tailFirstFrame: string | undefined;
      if (chainMode === "tail" && !firstFrameOverride) {
        const idx = assets.findIndex((a) => a.shotId === shotId);
        const prev = idx > 0 ? assets[idx - 1] : undefined;
        if (prev) tailFirstFrame = prev.lastFrameUrl ?? lastFrameByShot.current.get(prev.shotId);
      }
      const effectiveFirstFrame = tailFirstFrame ?? firstFrame;
      const startedAt = Date.now();
      setMotionNowMs(startedAt);
      setMotionShots((prev) => new Set(prev).add(shotId));
      setMotionProgress((prev) => ({ ...prev, [shotId]: { stage: "submitting", startedAt } }));
      // Motion prompt, not the static image prompt: the first frame already fixes the
      // composition — the text's job is camera path + subject action + fidelity constraints
      const motionPrompt = buildMotionPrompt({
        shotType: asset?.type,
        camera: asset?.camera,
        description: asset?.description,
        productShot: isProductFeaturedShot(asset),
        chainToNext: !!chainFrame,
        intensity: motionIntensity,
        personShot: !!asset?.characterId,
        // a character WITH a line is a talking shot: mid-conversation direction + rotating
        // behavior beats (seeded by shot position so a batch never repeats the same gestures)
        talking: !!asset?.characterId && !!asset?.voiceover?.trim(),
        beatSeed: assets.findIndex((a) => a.shotId === shotId),
        // global look: short lighting anchor keeps the palette from drifting through the i2v pass;
        // "real"-family looks also prepend their camera-identity opener (front tokens weigh most)
        look: getLookPreset(visualLook)?.motion,
        opener: getLookPreset(visualLook)?.opener,
        // category physical-realism layers (tier is a user single-select; "auto" by default)
        category: projectCategory,
        realism: motionRealism,
      });
      // diagnosis retake (user-initiated, billed): patch exactly ONE dimension onto the prompt.
      // Base = the freshly rebuilt prompt — deterministic, so with unchanged settings it equals
      // what the previous submit sent, and the patch is the only difference.
      const projectDirection = compileCreativePrompt({
        ...projectCreativeIntent,
        continuity: [...(projectCreativeIntent.continuity ?? []), ...projectVisualBible.characterAnchors, ...projectVisualBible.wardrobeAnchors, ...projectVisualBible.environmentAnchors, ...projectVisualBible.lightingAnchors],
        productConstraints: [...(projectCreativeIntent.productConstraints ?? []), ...projectVisualBible.productAnchors],
      });
      let finalPrompt = projectDirection.prompt ? `${motionPrompt}. Project direction: ${projectDirection.prompt}` : motionPrompt;
      if (retake) {
        const patched = applyRetakePatch(finalPrompt, retake);
        finalPrompt = patched.prompt;
        setTaskMsg(t("retakeApplied", { change: locale === "zh" ? patched.change.zh : patched.change.en }));
      }
      const assetIndex = assets.findIndex((item) => item.shotId === shotId);
      const previousAsset = assetIndex > 0 ? assets[assetIndex - 1] : undefined;
      const previousTail = previousAsset?.lastFrameUrl ?? (previousAsset ? lastFrameByShot.current.get(previousAsset.shotId) : undefined);
      const characterReference = asset?.characterId
        ? presenterLib.find((character) => character.id === asset.characterId)?.referenceImages?.[0] ?? presenterSheet
        : undefined;
      const productReference = productSafe && isProductFeaturedShot(asset)
        ? (asset?.referenceCut?.productImage ?? productPhotoForShot(assets, shotId, productImages))
        : undefined;
      const controlPlan = buildVideoControlPlan({
        provider: videoModelTarget.provider,
        modelId: videoModelTarget.model,
        supportsAudio: videoModelTarget.supportsAudio,
        firstFrameUrl: effectiveFirstFrame,
        lastFrameUrl: chainFrame,
        characterReferenceUrl: characterReference,
        productReferenceUrl: productReference,
        continuityReferenceUrl: previousTail,
        voiceover: asset?.voiceover,
        speakerVisible: Boolean(asset?.characterId),
        description: asset?.description,
        locale,
      });
      if (controlPlan.promptSuffix) finalPrompt = `${finalPrompt}. ${controlPlan.promptSuffix}`;
      const consistencyFailure = checkPromptConsistency(finalPrompt, projectVisualBible).find((issue) => issue.severity === "fail");
      if (consistencyFailure) {
        setAssets((prev) => prev.map((item) => item.shotId === shotId ? { ...item, error: t("visualBibleBlocked", { anchor: consistencyFailure.anchor }) } : item));
        setMotionShots((prev) => { const next = new Set(prev); next.delete(shotId); return next; });
        return;
      }
      // per-shot duration: the composer's slot follows the script duration (voice-fitted), and the
      // composer trims overshoot from the TAIL — which would cut a chained ending. Round to the
      // model's supported range instead of always sending the global 5s default.
      const videoOptions = buildVideoOptions({ ...videoParams, resolution: effectiveVideoResolution });
      if (projectDirection.negativePrompt) {
        videoOptions.negativePrompt = [videoOptions.negativePrompt, projectDirection.negativePrompt].filter(Boolean).join(", ");
      }
      if (asset?.duration) {
        videoOptions.duration = pickSupportedDuration(Math.round(asset.duration), videoModelSpec);
      }
      if (controlPlan.audioMode === "native") {
        videoOptions.audioEnabled = true;
        if (asset?.voiceover?.trim()) videoOptions.voiceover = asset.voiceover.trim();
        if (controlPlan.audioPrompt) videoOptions.audioPrompt = controlPlan.audioPrompt;
      }
      const referenceImageUrls = controlPlan.referenceInputs.filter((item) => item.mediaType === "image").map((item) => item.url);
      const referenceVideoUrls = controlPlan.referenceInputs.filter((item) => item.mediaType === "video").map((item) => item.url);
      const referenceAudioUrls = controlPlan.referenceInputs.filter((item) => item.mediaType === "audio").map((item) => item.url);
      const controlSummary = sanitizeVideoControlSummary(controlPlan);
      try {
        const res = await fetch("/api/ai/video", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            provider: videoModelTarget.provider,
            model: videoModelTarget.model,
            apiKey: videoModelTarget.apiKey,
            baseUrl: videoModelTarget.baseUrl,
            mode: controlPlan.mode,
            prompt: finalPrompt,
            async: true,
            ...(controlPlan.firstFrameUrl && { imageUrl: controlPlan.firstFrameUrl }),
            ...(controlPlan.lastFrameUrl && { lastImageUrl: controlPlan.lastFrameUrl }),
            ...(referenceImageUrls.length && { referenceImageUrls }),
            ...(referenceVideoUrls.length && { referenceVideoUrls }),
            ...(referenceAudioUrls.length && { referenceAudioUrls }),
            ...(controlSummary && { controlPlan: controlSummary }),
            // issue #16: identify the task server-side so the paid task ID is persisted
            // against this project/shot and stays recoverable after timeout or restart
            projectId: id,
            scriptId,
            shotId,
            // user-defined video parameters (aspect ratio / resolution / duration / frame rate / motion / seed / negative prompt)
            options: videoOptions,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          // the paid task may already exist in the cloud — surface its ID and the recovery
          // path instead of a bare failure that invites a duplicate (billed) resubmit
          if (data.taskId) {
            await reloadPendingTasks();
            throw new Error(
              t("errorWithTaskId", { msg: data.error || t("errorImageToVideoFailed"), taskId: data.taskId })
            );
          }
          throw new Error(data.error || t("errorImageToVideoFailed"));
        }

        let url: string | undefined = data.videoUrls?.[0];
        const taskId: string | undefined = data.taskId;
        const recoveryRecorded = Boolean(data.recoveryRecorded);
        const resolvedModelId: string = data.modelId || videoModelTarget.model;

        if (data.async && taskId) {
          setMotionProgress((prev) => ({
            ...prev,
            [shotId]: { stage: "generating", startedAt, taskId },
          }));
          const deadline = Date.now() + 10 * 60 * 1000;
          let consecutiveErrors = 0;
          while (!url) {
            if (Date.now() > deadline) {
              await reloadPendingTasks();
              throw new Error(
                t("errorWithTaskId", {
                  msg: locale === "zh" ? "视频生成等待超时，任务仍在云端运行，可在上方恢复结果" : "Video generation timed out; task is still running and recoverable",
                  taskId,
                })
              );
            }
            await new Promise((resolve) => window.setTimeout(resolve, 3000));
            try {
              const pollRes = await fetch("/api/ai/video/task", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  provider: videoModelTarget.provider,
                  apiKey: videoModelTarget.apiKey,
                  baseUrl: videoModelTarget.baseUrl,
                  model: resolvedModelId,
                  taskId,
                  wait: false,
                }),
              });
              const pollData = await pollRes.json().catch(() => ({}));
              if (!pollRes.ok) {
                if (pollRes.status === 500 && pollData.recoverable === false) {
                  throw new Error(pollData.error || t("errorImageToVideoFailed"));
                }
                consecutiveErrors += 1;
                if (consecutiveErrors >= 6) {
                  await reloadPendingTasks();
                  throw new Error(
                    t("errorWithTaskId", { msg: pollData.error || t("errorImageToVideoFailed"), taskId })
                  );
                }
                continue;
              }
              consecutiveErrors = 0;
              if (pollData.status === "failed" || pollData.status === "cancelled") {
                throw new Error(pollData.error || t("errorImageToVideoFailed"));
              }
              if (typeof pollData.progress === "number" && Number.isFinite(pollData.progress)) {
                const pct = Math.min(99, Math.max(0, Math.round(pollData.progress)));
                setMotionProgress((prev) => {
                  const cur = prev[shotId];
                  return cur
                    ? { ...prev, [shotId]: { ...cur, stage: "generating", apiProgress: Math.max(cur.apiProgress ?? 0, pct) } }
                    : prev;
                });
              }
              if (pollData.status === "completed") {
                url = pollData.videoUrls?.[0];
                if (!url) throw new Error(t("errorEmptyResult"));
              }
            } catch (pollErr) {
              if (pollErr instanceof Error && !/Failed to fetch|NetworkError/i.test(pollErr.message)) {
                throw pollErr;
              }
              consecutiveErrors += 1;
              if (consecutiveErrors >= 6) {
                await reloadPendingTasks();
                throw new Error(
                  t("errorWithTaskId", { msg: t("errorImageToVideoFailed"), taskId })
                );
              }
            }
          }
        }

        if (!url) throw new Error(t("errorEmptyResult"));
        setMotionProgress((prev) => ({
          ...prev,
          [shotId]: { ...(prev[shotId] ?? { startedAt }), stage: "saving" },
        }));
        // save as this shot's asset (video will be downloaded locally); compose processes it as a video clip (including native audio track detection).
        // Persist the motion prompt actually sent AND the source keyframe (provenance + re-run/chaining)
        await saveVideoAsset(shotId, url, finalPrompt, videoModelTarget.provider, resolvedModelId, effectiveFirstFrame, controlSummary, taskId && recoveryRecorded ? taskId : undefined);
        window.dispatchEvent(new Event("randian:refresh-quota"));
      } catch (e) {
        setAssets((prev) =>
          prev.map((a) => (a.shotId === shotId ? { ...a, error: e instanceof Error ? e.message : t("errorImageToVideoFailed") } : a))
        );
      } finally {
        setMotionShots((prev) => {
          const next = new Set(prev);
          next.delete(shotId);
          return next;
        });
        setMotionProgress((prev) => {
          if (!(shotId in prev)) return prev;
          const next = { ...prev };
          delete next[shotId];
          return next;
        });
      }
    },
    [assets, videoModelTarget, id, scriptId, videoParams, effectiveVideoResolution, videoModelSpec, motionIntensity, motionRealism, chainMode, projectCategory, projectCreativeIntent, projectVisualBible, visualLook, productSafe, productImages, presenterLib, presenterSheet, saveVideoAsset, reloadPendingTasks, t, locale]
  );

  // actually generate a single asset. Returns the saved static keyframe URL (undefined on failure) so
  // the batch flow can run a second keyframe-chained motion pass without re-reading stale React state.
  const generateOne = useCallback(
    async (shotId: number, opts?: { skipMotion?: boolean; referenceFrame?: string; forceAi?: boolean }): Promise<string | undefined> => {
      const asset = assets.find((a) => a.shotId === shotId);
      if (!asset || asset.referenceCut?.locked || asset.status === "generating") return undefined;
      // A failed retake must leave the saved take usable.
      const fail = (error: string) => {
        if (displayedScript.current !== scriptId) return;
        setAssets(prev => prev.map(row => row.shotId === shotId
          ? { ...asset, status: asset.status === "done" ? "done" : "failed", error }
          : row));
      };
      const assignedProductPhoto = productPhotoForShot(assets, shotId, productImages);
      const productRef = asset.referenceCut?.productImage ?? assignedProductPhoto;

      // product image shot: use the product photo directly unless user explicitly triggers AI scene redraw (forceAi)
      if (asset.visualSource === "product_image" && !opts?.forceAi) {
        const photo = assignedProductPhoto;
        if (!photo) {
          fail(locale === "zh" ? "缺少商品图，请上传素材。" : "Missing product image. Upload media for this shot.");
          return undefined;
        }
        try {
          const response = await fetch(`/api/project/${id}/assets`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ scriptId, shotId, type: "product_image", sourceUrl: photo }),
          });
          if (!response.ok) throw new Error((await response.json()).error || t("taskResumeFailed"));
          if (displayedScript.current !== scriptId) return undefined;
          setAssets(prev => prev.map(row => row.shotId === shotId ? { ...row, status: "done", thumbnailUrl: photo } : row));
          if (!opts?.skipMotion && autoMotion && videoModelTarget) await generateMotion(shotId, photo);
          return photo;
        } catch (error) {
          if (displayedScript.current === scriptId) setAssets(prev => prev.map(row => row.shotId === shotId
            ? { ...row, error: error instanceof Error ? error.message : t("taskResumeFailed") } : row));
          return undefined;
        }
      }

      // AI-generated shot: requires a default image model to be configured
      if (!modelTarget) {
        fail(t("errorNoImageModel"));
        return undefined;
      }

      setAssets((prev) => prev.map((a) => (a.shotId === shotId ? { ...a, status: "generating", error: undefined } : a)));

      // product fidelity: AI shot featuring product (or forced AI scene redraw from product photo) + product image available → redraw with product image (image-to-image, locks in the product subject)
      const useProductSafe =
        Boolean(productRef) && (Boolean(opts?.referenceFrame) || Boolean(opts?.forceAi) || (productSafe && isProductFeaturedShot(asset)));
      const genModel = useProductSafe ? toEditVariant(modelTarget.model) : modelTarget.model;
      const genMode = useProductSafe ? "image-to-image" : "text-to-image";
      if (opts?.referenceFrame && !(modelTarget.provider === "randian" || modelTarget.provider === "atlas-cloud" || modelTarget.provider === "volcengine" ||
          (modelTarget.provider === "openai" && genModel.startsWith("gpt-image")) ||
          (modelTarget.provider === "fal-ai" && (genModel.includes("/edit") || genModel.includes("/image-to-image") || genModel.includes("/flare/"))))) {
        fail(locale === "en" ? "Choose an image model with multi-reference editing." : "请先选择支持多图编辑的图像模型。");
        return undefined;
      }
      const basePrompt = opts?.referenceFrame
        ? `${asset.prompt || asset.description}。图1是要展示的商品，保持外形、包装和文字。图2只参考景别、构图与光位，不复制其中的人物、商品、文字或标识。`
        : asset.prompt || asset.description;
      // cast shots: pin the anti-"AI face" realism constraint onto the keyframe too,
      // so the person is ordinary-looking from the very first frame the i2v runs on
      const castSuffix = asset.characterId ? `。${realFaceLine(basePrompt)}` : "";
      // global look: one lighting/palette block across every keyframe keeps shots in one video
      // from drifting between styles (the LLM improvises style words per shot otherwise)
      const lookText = lookImageSuffix(visualLook, basePrompt);
      const lookSuffix = lookText ? `。${lookText}` : "";
      // frame-position directive: a keyframe is the frozen instant JUST BEFORE the action,
      // holding visible potential energy — gives the i2v pass a beat to play out instead of
      // animating an already-completed pose
      const frameSuffix = `。${keyframeInstantLine(basePrompt)}`;
      const shotPrompt = useProductSafe
        ? `${basePrompt}。仅提取参考图中的商品本体，严格保持商品的外观、包装、颜色、Logo 和产品原有印字完全不变；彻底去除参考图中的电商促销文字、价格标签、边框、店铺名称与水印，只按描述重绘全新的真实拍摄场景、角度、背景与光线。${castSuffix}${lookSuffix}${frameSuffix}`
        : `${basePrompt}${castSuffix}${lookSuffix}${frameSuffix}`;
      const projectDirection = compileCreativePrompt({
        ...projectCreativeIntent,
        continuity: [...(projectCreativeIntent.continuity ?? []), ...projectVisualBible.characterAnchors, ...projectVisualBible.wardrobeAnchors, ...projectVisualBible.environmentAnchors, ...projectVisualBible.lightingAnchors],
        productConstraints: [...(projectCreativeIntent.productConstraints ?? []), ...projectVisualBible.productAnchors],
      });
      const genPrompt = projectDirection.prompt ? `${shotPrompt}. Project direction: ${projectDirection.prompt}` : shotPrompt;
      const consistencyFailure = checkPromptConsistency(genPrompt, projectVisualBible).find((issue) => issue.severity === "fail");
      if (consistencyFailure) {
        fail(t("visualBibleBlocked", { anchor: consistencyFailure.anchor }));
        return undefined;
      }

      try {
        const res = await fetch("/api/ai/image", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId: id, scriptId, shotId,
            provider: modelTarget.provider,
            model: genModel,
            apiKey: modelTarget.apiKey,
            baseUrl: modelTarget.baseUrl,
            mode: genMode,
            prompt: genPrompt,
            ...(opts?.referenceFrame ? { imageUrls: [productRef, opts.referenceFrame] } : useProductSafe ? { imageUrl: productRef } : {}),
            // user-defined image parameters (aspect ratio → dimensions / count / steps / guidance / seed / negative prompt)
            options: (() => {
              const options = buildImageOptions(imageParams);
              if (projectDirection.negativePrompt) options.negativePrompt = [options.negativePrompt, projectDirection.negativePrompt].filter(Boolean).join(", ");
              return options;
            })(),
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || t("errorGenerateFailed"));
        const url = data.imageUrls?.[0];
        if (!url) throw new Error(t("errorEmptyResult"));
        // persist to database (remote images will be downloaded locally) so the composer can read the real AI asset
        let savedUrl = url;
        const saveRes = await fetch(`/api/project/${id}/assets`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            scriptId, shotId, type: "ai_generate", sourceUrl: url,
            prompt: genPrompt, provider: modelTarget.provider, model: genModel,
          }),
        });
        if (saveRes.ok) {
          const saved = await saveRes.json();
          if (saved.filePath) savedUrl = saved.filePath;
        } else throw new Error((await saveRes.json()).error || t("taskResumeFailed"));
        if (displayedScript.current !== scriptId) return;
        setAssets((prev) =>
          prev.map((a) => (a.shotId === shotId ? {
            ...a, status: "done", thumbnailUrl: savedUrl, mediaUrl: savedUrl,
            isVideo: false, keyframeUrl: undefined, lastFrameUrl: undefined,
            assetType: "ai_generated", assetProvider: modelTarget.provider,
          } : a))
        );
        lastFrameByShot.current.delete(shotId);
        // auto motion: use the freshly generated image as the first frame and run image-to-video (real camera moves replace fake Ken-Burns); falls back to static image on failure
        if (!opts?.skipMotion && autoMotion && videoModelTarget) await generateMotion(shotId, savedUrl);
        return savedUrl;
      } catch (e) {
        fail(e instanceof Error ? e.message : t("errorGenerateFailed"));
        return undefined;
      }
    },
    [id, scriptId, assets, modelTarget, productImages, productSafe, imageParams, autoMotion, videoModelTarget, projectCreativeIntent, projectVisualBible, visualLook, generateMotion, locale, t]
  );

  // storyboard grid: ONE image generation renders every shot as a 3x3 grid cell (person /
  // outfit / room / light physically identical), the server crops cells into per-shot
  // keyframes — then the normal per-shot "animate" i2v pass takes over
  const runStoryboardGrid = useCallback(async () => {
    if (!modelTarget || !scriptId || isGridGenerating) return;
    setIsGridGenerating(true);
    setGridNotice(null);
    try {
      // identity/product anchoring: with a presenter sheet or product photo attached the
      // grid runs in edit mode (multi-reference) — field-proven to lock person AND product
      const productRef = productSafe ? productImages[0] : undefined;
      const hasRefs = !!presenterSheet || !!productRef;
      const res = await fetch(`/api/project/${id}/storyboard-grid`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scriptId,
          provider: modelTarget.provider,
          model: hasRefs ? toEditVariant(modelTarget.model) : modelTarget.model,
          apiKey: modelTarget.apiKey,
          baseUrl: modelTarget.baseUrl,
          ...(presenterSheet && { characterSheetUrl: presenterSheet }),
          ...(productRef && { productImageUrl: productRef }),
          // the grid itself is 9:16 so each of the 3x3 cells is exactly 9:16 too
          options: buildImageOptions(imageParams ? { ...imageParams, aspectRatio: "9:16", count: 1 } : undefined),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t("gridFailed"));
      await reloadAssets();
      setGridNotice(t("gridDone").replace("{n}", String(data.count ?? "")));
    } catch (e) {
      setGridNotice(e instanceof Error ? e.message : t("gridFailed"));
    } finally {
      setIsGridGenerating(false);
    }
  }, [id, scriptId, modelTarget, imageParams, isGridGenerating, presenterSheet, productSafe, productImages, reloadAssets, t]);

  // grid→film (field-proven 2026-08): every shot keyframe rides ONE Seedance 2.5
  // reference-to-video call with a timecoded multi-shot prompt — native cuts, dialogue
  // spoken verbatim, continuous audio. Lands in compositions (export page shows it).
  /**
   * Free dryRun: price the run and name the model that will actually bill, so this surface
   * gets the same text-level confirmation the script page has (issue #28).
   */
  const previewStoryboardFilm = useCallback(async () => {
    if (!videoModelTarget || !scriptId || isFilmGenerating) return;
    setIsFilmGenerating(true);
    setFilmNotice(null);
    try {
      const res = await fetch(`/api/project/${id}/storyboard-film`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scriptId, dryRun: true, spendCapCny, ...filmVideoRequest(videoModelTarget, videoParams), characterSheetUrl: presenterSheet }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t("filmFailed"));
      setFilmCapAck(false);
      setFilmPlan(data);
    } catch (e) {
      setFilmNotice({ text: e instanceof Error ? e.message : t("filmFailed") });
    } finally {
      setIsFilmGenerating(false);
    }
  }, [id, scriptId, videoModelTarget, videoParams, presenterSheet, spendCapCny, isFilmGenerating, t]);

  const runStoryboardFilm = useCallback(async () => {
    if (!videoModelTarget || !scriptId || isFilmGenerating || !filmPlan || (filmNeedsCapAck && !filmCapAck)) return;
    setIsFilmGenerating(true);
    setFilmNotice(null);
    try {
      const res = await fetch(`/api/project/${id}/storyboard-film`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scriptId,
          ...filmVideoRequest(videoModelTarget, videoParams),
          apiKey: videoModelTarget.apiKey,
          confirmedPreviewKey: filmPlan.previewKey,
          spendCapCny,
          acknowledgeOverCap: filmCapAck,
          characterSheetUrl: presenterSheet,
        }),
      });
      const data = await res.json();
      if (res.status === 409 && data.code === "FILM_PREVIEW_CHANGED") {
        setFilmPlan(data.preview);
        setFilmCapAck(false);
      }
      if (!res.ok) throw new Error(data.error || t("filmFailed"));
      setFilmPlan(null);
      setFilmNotice({ text: t("filmDone"), url: data.url });
    } catch (e) {
      setFilmNotice({ text: e instanceof Error ? e.message : t("filmFailed") });
    } finally {
      setIsFilmGenerating(false);
    }
  }, [id, scriptId, videoModelTarget, videoParams, isFilmGenerating, presenterSheet, spendCapCny, filmPlan, filmNeedsCapAck, filmCapAck, t]);

  // Generate all shots concurrently (4 parallel for static keyframes, 3 parallel for motion in pin/off
  // mode, sequential only when tail-frame continuity needs the previous shot's real tail frame).
  // Re-reads autoMotionRef before Pass 2 and checks batchStopRef before each shot so the user can
  // cancel remaining queued shots or toggle AI motion off mid-run.
  const stopBatchGenerate = useCallback(() => {
    batchStopRef.current = true;
    setBatchStopping(true);
  }, []);

  const generateAll = useCallback(async () => {
    const pending = assets.filter(a => !a.referenceCut?.locked &&
      (a.status === "pending" || a.status === "failed") && a.visualSource !== "user_upload");
    if (pending.length === 0) return;
    batchStopRef.current = false;
    setBatchStopping(false);
    setIsBatchGenerating(true);
    setBatchProgress({ phase: "image", done: 0, total: pending.length });
    const runPool = async <T,>(items: T[], concurrency: number, worker: (item: T) => Promise<void>) => {
      let cursor = 0;
      const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
        while (true) {
          if (batchStopRef.current) return;
          const idx = cursor++;
          if (idx >= items.length) return;
          await worker(items[idx]);
        }
      });
      await Promise.all(runners);
    };
    try {
      // Pass 1: generate static keyframes in parallel (up to 4 at once).
      // Pass skipMotion:true so Pass 2 can chain keyframes cleanly and respect mid-run autoMotion toggle.
      const savedByShot = new Map<number, string>();
      let imageDone = 0;
      await runPool(pending, 4, async (asset) => {
        const url = await generateOne(asset.shotId, { skipMotion: true });
        if (url) savedByShot.set(asset.shotId, url);
        imageDone += 1;
        setBatchProgress({ phase: "image", done: imageDone, total: pending.length });
      });
      window.dispatchEvent(new Event("randian:refresh-quota"));

      // Pass 2: convert generated keyframes to video ONLY if AI motion is still enabled and not stopped.
      if (!batchStopRef.current && autoMotionRef.current && videoModelTarget && savedByShot.size > 0) {
        const staticFrameOf = (a: AssetItem): string | undefined =>
          savedByShot.get(a.shotId) ?? (a.status === "done" && !a.isVideo ? a.thumbnailUrl : undefined);
        const motionTargets = assets
          .map((row, index) => ({ row, index }))
          .filter(({ row }) => savedByShot.has(row.shotId));
        if (motionTargets.length > 0) {
          let motionDone = 0;
          setBatchProgress({ phase: "motion", done: 0, total: motionTargets.length });
          const concurrency = chainMode === "tail" ? 1 : 3;
          await runPool(motionTargets, concurrency, async ({ row, index }) => {
            if (!autoMotionRef.current) return;
            const tailFrame =
              chainMode === "tail" && index > 0
                ? assets[index - 1].lastFrameUrl ?? lastFrameByShot.current.get(assets[index - 1].shotId)
                : undefined;
            const firstFrame = tailFrame ?? staticFrameOf(row);
            if (!firstFrame) return;
            const next = assets[index + 1];
            const lastFrame =
              chainMode === "pin" && next && chainByDefault(row.type) ? staticFrameOf(next) : undefined;
            await generateMotion(row.shotId, firstFrame, lastFrame ?? null);
            motionDone += 1;
            setBatchProgress({ phase: "motion", done: motionDone, total: motionTargets.length });
          });
          window.dispatchEvent(new Event("randian:refresh-quota"));
        }
      }
    } finally {
      batchStopRef.current = false;
      setBatchStopping(false);
      setBatchProgress(null);
      setIsBatchGenerating(false);
    }
  }, [assets, generateOne, generateMotion, videoModelTarget, chainMode]);

  // Convert all remaining static image shots to motion videos concurrently (3 at a time, or 1 in tail-chain mode).
  const convertAllToMotion = useCallback(async () => {
    if (!videoModelTarget || globalBusy) return;
    const targets = assets
      .map((row, index) => ({ row, index }))
      .filter(({ row }) => !row.referenceCut?.locked && row.status === "done" && Boolean(row.thumbnailUrl) && !row.isVideo && !motionShots.has(row.shotId));
    if (targets.length === 0) return;

    batchStopRef.current = false;
    setBatchStopping(false);
    setIsBatchGenerating(true);
    setBatchProgress({ phase: "motion", done: 0, total: targets.length });
    let cursor = 0;
    let done = 0;
    const concurrency = chainMode === "tail" ? 1 : 3;
    try {
      const runners = Array.from({ length: Math.min(concurrency, targets.length) }, async () => {
        while (true) {
          if (batchStopRef.current) return;
          const i = cursor++;
          if (i >= targets.length) return;
          const { row, index } = targets[i];
          const tailFrame =
            chainMode === "tail" && index > 0
              ? assets[index - 1].lastFrameUrl ?? lastFrameByShot.current.get(assets[index - 1].shotId)
              : undefined;
          const firstFrame = tailFrame ?? row.thumbnailUrl;
          if (firstFrame) {
            const next = assets[index + 1];
            const nextFrame = next && next.status === "done" && !next.isVideo ? next.thumbnailUrl : undefined;
            const lastFrame =
              chainMode === "pin" && next && chainByDefault(row.type) ? nextFrame : undefined;
            await generateMotion(row.shotId, firstFrame, lastFrame ?? null);
          }
          done += 1;
          setBatchProgress({ phase: "motion", done, total: targets.length });
        }
      });
      await Promise.all(runners);
      window.dispatchEvent(new Event("randian:refresh-quota"));
    } finally {
      batchStopRef.current = false;
      setBatchStopping(false);
      setBatchProgress(null);
      setIsBatchGenerating(false);
    }
  }, [assets, videoModelTarget, globalBusy, motionShots, chainMode, generateMotion]);

  return (
    <div className="min-h-screen grid-bg">
      {/* project context strip: name + step navigation (global chrome lives in AppShell) */}
      <ProjectHeader projectName={projectName || t("untitledProject")} />

      {/* single hidden input reused for every per-shot upload; target shot tracked in pendingUploadShot */}
      <input
        ref={uploadInputRef}
        type="file"
        accept={`${MATERIAL_ACCEPT},.gif,.svg,.bmp`}
        className="hidden"
        onChange={onUploadFileChange}
      />

      <main className={isReference ? "mx-auto max-w-7xl px-3 py-4 sm:px-5 xl:px-7" : "mx-auto max-w-7xl px-4 py-6 sm:px-6"}>
            {assets[0]?.referenceCut && referencePath && (
              <ReferenceEditor key={id} projectId={id} scriptId={scriptId} versions={versions} source={referencePath} modelName={modelTarget?.model}
                assets={assets} products={productImages} reload={reloadAssets} busy={isBatchGenerating || isGridGenerating || isFilmGenerating || assets.some((a) => a.status === "generating")}
                generate={async (shotId, referenceFrame) => { const media = await generateOne(shotId, { skipMotion: true, referenceFrame }); if (media) await reloadAssets(); return Boolean(media); }} />
            )}

        <Tools className={isReference ? "mt-5 border-y border-border py-3" : undefined}>
          {isReference && <summary className="cursor-pointer text-sm font-medium">{locale === "en" ? "Media library and batch tools" : "素材库与批量工具"}</summary>}

        {/* Action bar: title + generation ACTIONS only. Creative settings live in the
            director panel below so this row stays a stable, scannable set of verbs. */}
        <div className="flex flex-wrap items-center justify-between gap-y-3 mb-4">
          <div>
            <h2 className="text-xl font-semibold">{locale === "zh" ? "分镜素材" : "Shot media"}</h2>
            <p className="text-sm text-muted-foreground mt-0.5" role="status">
              {loading ? tc("loading") : isReference ? (locale === "en" ? `${assets.filter(a => a.thumbnailUrl || a.referenceCut?.productImage).length} of ${assets.length} shots have media` : `${assets.filter(a => a.thumbnailUrl || a.referenceCut?.productImage).length}/${assets.length} 镜已有可合成画面`) : t("assetsReady", { done: doneCount, total: assets.length })}
              {!loading && !isReference && doneCount > 0 && (
                <span className="ml-3 text-xs tabular-nums">
                  {locale === "zh" ? `${videoCount} 段视频 · ${doneCount - videoCount} 张图片` : `${videoCount} videos · ${doneCount - videoCount} images`}
                </span>
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link href={`/project/${id}/transcript`} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-primary/35 bg-primary/8 px-2.5 text-xs font-medium text-primary transition-colors hover:bg-primary/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
              <LuScissors className="h-3.5 w-3.5" />{t("textEditor")}
            </Link>
            {offerStockFill && (
              <Button
                onClick={() => void fillStock()}
                disabled={busy}
                variant="outline"
                size="sm"
                className="text-xs border-primary/50 text-primary hover:bg-primary/10"
                title={t("stockFillHint")}
              >
                {isFillingStock ? (
                  <>
                    <LuLoaderCircle className="animate-spin w-3.5 h-3.5 mr-1" />
                    {t("stockFilling")}
                  </>
                ) : (
                  <>
                    <LuImage className="w-3.5 h-3.5 mr-1" />
                    {t("stockFill")}
                  </>
                )}
              </Button>
            )}
            {/* Grid & film stay VISIBLE when their prerequisites are unmet (disabled with the
                reason in the tooltip) — hiding them made the features undiscoverable. */}
            {(() => {
              const shotsOk = assets.length >= 2 && assets.length <= 9;
              const gridReady = Boolean(modelTarget) && shotsOk;
              const gridReason = !modelTarget ? t("gridNeedModel") : !shotsOk ? t("gridNeedShots") : t("gridTip");
              const allShotsDone = shotsOk && assets.every((a) => a.status === "done");
              const filmReady = Boolean(videoModelTarget) && allShotsDone;
              const filmReason = !videoModelTarget ? t("filmNeedModel") : !allShotsDone ? t("filmNeedReady") : t("filmTip");
              return (
                <>
                  {uiMode === "pro" && (
                    <>
                      <Button
                        onClick={runStoryboardGrid}
                        disabled={!gridReady || busy}
                        variant="outline"
                        className="text-xs"
                        title={gridReason}
                      >
                        {isGridGenerating ? (
                          <>
                            <LuLoaderCircle className="animate-spin mr-1.5 h-3.5 w-3.5" />
                            {t("gridRunning")}
                          </>
                        ) : (
                          <>{t("gridButton")}</>
                        )}
                      </Button>
                      <Button
                        onClick={previewStoryboardFilm}
                        disabled={!filmReady || busy}
                        variant="outline"
                        className="text-xs border-primary/50 text-primary hover:bg-primary/10 disabled:border-border/60 disabled:text-muted-foreground"
                        title={filmReason}
                      >
                        {isFilmGenerating ? (
                          <>
                            <LuLoaderCircle className="animate-spin mr-1.5 h-3.5 w-3.5" />
                            {t("filmRunning")}
                          </>
                        ) : (
                          <>{t("filmButton")}</>
                        )}
                      </Button>
                    </>
                  )}
                </>
              );
            })()}
            {videoModelTarget && !loading && !loadError && (staticImageShots.length > 0 || (isBatchGenerating && batchProgress?.phase === "motion")) && (
              <div className="inline-flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  onClick={convertAllToMotion}
                  disabled={globalBusy || staticImageShots.length === 0}
                  className="text-xs"
                  title={locale === "zh" ? "并发将所有静态图分镜转为动态视频（最多 3 路同时运行）" : "Convert all static image shots to motion videos concurrently"}
                >
                  {isBatchGenerating && batchProgress?.phase === "motion" ? (
                    <>
                      <LuLoaderCircle className="animate-spin mr-1.5 h-3.5 w-3.5" />
                      {locale === "zh" ? `转动态 ${batchProgress.done}/${batchProgress.total}` : `Motion ${batchProgress.done}/${batchProgress.total}`}
                    </>
                  ) : (
                    <>
                      <LuPlay className="w-3.5 h-3.5 mr-1" />
                      {locale === "zh" ? `一键全部转动态 (${staticImageShots.length})` : `Animate all (${staticImageShots.length})`}
                    </>
                  )}
                </Button>
                {isBatchGenerating && batchProgress?.phase === "motion" && canCompose && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={batchStopping}
                    onClick={stopBatchGenerate}
                    className="h-9 text-xs text-destructive hover:text-destructive"
                  >
                    <LuSquare className="mr-1 h-3 w-3" />
                    {batchStopping
                      ? (locale === "zh" ? "停止中…" : "Stopping…")
                      : (locale === "zh" ? "停止后续" : "Stop")}
                  </Button>
                )}
              </div>
            )}
            {composeLink ?? (!loading && !loadError && (!canCompose || isBatchGenerating) && (
              <div className="inline-flex items-center gap-1.5">
                <Button
                  onClick={generateAll}
                  disabled={busy || !assets.some(a => !a.referenceCut?.locked && a.visualSource !== "user_upload" && (a.status === "pending" || a.status === "failed"))}
                  variant={isReference ? "outline" : "default"}
                  className={isReference ? "text-xs" : "brand-gradient text-white text-xs"}
                >
                  {isBatchGenerating ? (
                    <>
                      <LuLoaderCircle className="animate-spin mr-1.5 h-3.5 w-3.5" />
                      {batchProgress
                        ? batchProgress.phase === "motion"
                          ? (locale === "zh" ? `转动态 ${batchProgress.done}/${batchProgress.total}` : `Motion ${batchProgress.done}/${batchProgress.total}`)
                          : (locale === "zh" ? `生图中 ${batchProgress.done}/${batchProgress.total}` : `Images ${batchProgress.done}/${batchProgress.total}`)
                        : t("generatingAll")}
                    </>
                  ) : (
                    <>
                      <LuZap className="w-3.5 h-3.5 mr-1" />
                      {doneCount ? (locale === "zh" ? "补齐缺失素材" : "Generate missing media") : t("generateAll")}
                    </>
                  )}
                </Button>
                {isBatchGenerating && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={batchStopping}
                    onClick={stopBatchGenerate}
                    className="h-9 text-xs text-destructive hover:text-destructive"
                  >
                    <LuSquare className="mr-1 h-3 w-3" />
                    {batchStopping
                      ? (locale === "zh" ? "停止中…" : "Stopping…")
                      : (locale === "zh" ? "停止后续" : "Stop")}
                  </Button>
                )}
              </div>
            ))}
          </div>
        </div>

        {/* Quick inline image & video model pickers (visible in both basic & director modes) */}
        {(() => {
          const imageChoices = account?.catalog.image?.length
            ? account.catalog.image
            : catalog.models.filter((m) => m.mediaType === "image").map((m) => m.id);
          const videoChoices = account?.catalog.video?.length
            ? account.catalog.video
            : catalog.models.filter((m) => m.mediaType === "video").map((m) => m.id);
          if (!imageChoices.length && !videoChoices.length) return null;
          return (
            <div className="mb-5 flex flex-wrap items-center gap-3 rounded-2xl bg-secondary/60 border border-border/60 p-3 sm:p-4 text-xs [&_label]:min-w-0 [&_select]:min-w-0">
              {imageChoices.length > 0 && (
                <label className="flex items-center gap-2">
                  <span className="shrink-0 font-medium text-muted-foreground">
                    {locale === "zh" ? "生图模型" : "Image model"}
                  </span>
                  <select
                    value={defaultImageModel}
                    disabled={busy}
                    onChange={(e) => setDefaultImageModel(e.target.value)}
                    className="h-9 max-w-[220px] truncate rounded-full border border-border/60 bg-card px-3 text-xs text-foreground shadow-sm transition-colors hover:border-foreground/25 focus:border-primary"
                  >
                    {!imageChoices.includes(defaultImageModel) && defaultImageModel && (
                      <option value={defaultImageModel}>{defaultImageModel}</option>
                    )}
                    {imageChoices.map((id) => (
                      <option key={id} value={id}>{id}</option>
                    ))}
                  </select>
                </label>
              )}
              {videoChoices.length > 0 && (
                <label className="flex items-center gap-2">
                  <span className="shrink-0 font-medium text-muted-foreground">
                    {locale === "zh" ? "视频模型" : "Video model"}
                  </span>
                  <select
                    value={defaultVideoModel}
                    disabled={busy}
                    onChange={(e) => setDefaultVideoModel(e.target.value)}
                    className="h-9 max-w-[220px] truncate rounded-full border border-border/60 bg-card px-3 text-xs text-foreground shadow-sm transition-colors hover:border-foreground/25 focus:border-primary"
                  >
                    {!videoChoices.includes(defaultVideoModel) && defaultVideoModel && (
                      <option value={defaultVideoModel}>{defaultVideoModel}</option>
                    )}
                    {videoChoices.map((id) => (
                      <option key={id} value={id}>{id}</option>
                    ))}
                  </select>
                </label>
              )}
              {videoChoices.length > 0 && videoModelSpec.resolutions.length > 0 && (
                <label className="flex items-center gap-2">
                  <span className="shrink-0 font-medium text-muted-foreground">
                    {locale === "zh" ? "清晰度" : "Resolution"}
                  </span>
                  <select
                    value={effectiveVideoResolution}
                    disabled={busy}
                    onChange={(e) =>
                      setVideoParams({ ...videoParams, resolution: e.target.value as GenResolution })
                    }
                    className="h-9 rounded-full border border-border/60 bg-card px-3 text-xs text-foreground shadow-sm transition-colors hover:border-foreground/25 focus:border-primary"
                  >
                    {videoModelSpec.resolutions.map((res) => (
                      <option key={res} value={res}>{formatResolutionLabel(res)}</option>
                    ))}
                  </select>
                </label>
              )}
              {assets.length > 0 && scriptId && (
                <label className="flex items-center gap-2">
                  <span className="shrink-0 font-medium text-muted-foreground">
                    {locale === "zh" ? "统一单镜时长" : "All shots"}
                  </span>
                  <select
                    value=""
                    disabled={busy || savingDuration}
                    onChange={(e) => {
                      const sec = Number(e.target.value);
                      if (!Number.isFinite(sec) || sec <= 0) return;
                      const unlocked = assets.filter((a) => !a.referenceCut?.locked).map((a) => a.shotId);
                      void updateShotDurations(unlocked, sec);
                    }}
                    className="h-9 max-w-[220px] truncate rounded-full border border-border/60 bg-card px-3 text-xs text-foreground shadow-sm transition-colors hover:border-foreground/25 focus:border-primary"
                  >
                    <option value="">{locale === "zh" ? "批量设时长…" : "Set all…"}</option>
                    {shotDurationOptions.map((sec) => (
                      <option key={sec} value={sec}>{sec}s</option>
                    ))}
                  </select>
                </label>
              )}
              {uiMode !== "pro" && (videoModelTarget || productImages.length > 0) && (
                <div className="ml-auto flex flex-wrap items-center gap-2">
                  {productImages.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setProductSafe((v) => !v)}
                      title={t("productSafeTip")}
                      className={`flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors ${
                        productSafe
                          ? "border-[var(--studio-accent)]/40 bg-[var(--studio-accent)]/10 text-foreground"
                          : "border-border/60 bg-background text-muted-foreground"
                      }`}
                    >
                      <span className={`h-1.5 w-1.5 rounded-full ${productSafe ? "bg-[var(--studio-accent)]" : "bg-muted-foreground/40"}`} />
                      {t("productSafe")}{productSafe ? t("on") : t("off")}
                    </button>
                  )}
                  {videoModelTarget && (
                    <button
                      type="button"
                      onClick={() => setAutoMotion((v) => !v)}
                      title={t("autoMotionTip")}
                      className={`flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors ${
                        autoMotion
                          ? "border-[var(--studio-accent)]/40 bg-[var(--studio-accent)]/10 text-foreground"
                          : "border-border/60 bg-background text-muted-foreground"
                      }`}
                    >
                      <span className={`h-1.5 w-1.5 rounded-full ${autoMotion ? "bg-[var(--studio-accent)]" : "bg-muted-foreground/40"}`} />
                      {t("autoMotion")}{autoMotion ? t("on") : t("off")}
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })()}

        {/* Director panel: global creative settings applied to every generation pass.
            One labeled container instead of loose pills scattered through the action bar.
            Pro mode only — beginners get working defaults without the vocabulary. */}
        {uiMode === "pro" && (
        <div className="mb-5 flex flex-wrap items-center gap-3 rounded-2xl bg-secondary/60 border border-border/60 p-3 sm:p-4 text-xs [&_label]:min-w-0 [&_select]:min-w-0">
          <span className="mr-1 text-xs font-semibold tracking-wide text-muted-foreground">{t("directorPanel")}</span>
          <Link href={`/project/${id}/production`} className="inline-flex h-8 items-center rounded-full border border-primary/30 bg-primary/10 px-3 text-xs font-medium text-primary transition-colors hover:bg-primary/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
            {t("productionConsole")}
          </Link>
          {/* Presenter picker: characters from the library; ones with a multi-view sheet
              anchor the person's identity through the grid and film passes */}
          {presenterLib.length > 0 && (
            <div
              className="flex items-center gap-1 rounded-full border border-border/60 bg-card shadow-sm focus-within:ring-2 focus-within:ring-ring/50 pl-3 pr-1.5 h-8"
              title={t("presenterTip")}
            >
              <span className="text-xs font-medium text-muted-foreground">{t("presenterLabel")}</span>
              <select
                value={presenterId}
                onChange={(e) => setPresenterId(e.target.value)}
                className="bg-transparent text-xs outline-none h-6 max-w-28 text-foreground"
              >
                <option value="">{t("presenterNone")}</option>
                {presenterLib.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {c.referenceImages?.[0] ? ` ${t("presenterSheetBadge")}` : ""}
                  </option>
                ))}
              </select>
            </div>
          )}
          {/* Visual-look picker with enumerated lighting/palette
              panel): applies to keyframe image prompts AND pins lighting through the i2v pass */}
          <div
            className="flex items-center gap-1 rounded-full border border-border/60 bg-card shadow-sm focus-within:ring-2 focus-within:ring-ring/50 pl-3 pr-1.5 h-8"
            title={t("lookTip")}
          >
            <span className="text-xs font-medium text-muted-foreground">{t("lookLabel")}</span>
            <select
              value={visualLook}
              onChange={(e) => setVisualLook(e.target.value)}
              className="bg-transparent text-xs outline-none h-6 max-w-28 text-foreground"
            >
              <option value="none">{t("lookNone")}</option>
              {/* "real" family = raw phone-shot looks (UGC anti-AI-slop path); styled = art-directed */}
              <optgroup label={locale === "zh" ? "实拍感" : "Real-shot"}>
                {LOOK_PRESETS.filter((p) => p.group === "real").map((p) => (
                  <option key={p.id} value={p.id}>
                    {locale === "zh" ? p.name.zh : p.name.en}
                  </option>
                ))}
              </optgroup>
              <optgroup label={locale === "zh" ? "风格化" : "Styled"}>
                {LOOK_PRESETS.filter((p) => p.group !== "real").map((p) => (
                  <option key={p.id} value={p.id}>
                    {locale === "zh" ? p.name.zh : p.name.en}
                  </option>
                ))}
              </optgroup>
            </select>
          </div>
          {videoModelTarget && (
            <div
              className="flex items-center max-w-full flex-wrap gap-0.5 rounded-2xl border border-border/60 bg-card shadow-sm focus-within:ring-2 focus-within:ring-ring/50 pl-3 pr-1 py-1"
              title={t("motionIntensityTip")}
            >
              <span className="text-xs font-medium text-muted-foreground mr-1">{t("motionIntensity")}</span>
              {(["subtle", "normal", "strong"] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setMotionIntensity(v)}
                  className={`rounded-full px-2 h-6 text-xs font-medium transition-colors ${
                    motionIntensity === v
                      ? "bg-foreground text-background shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {t(`motionIntensity_${v}`)}
                </button>
              ))}
            </div>
          )}
          {videoModelTarget && (
            <div
              className="flex items-center max-w-full flex-wrap gap-0.5 rounded-2xl border border-border/60 bg-card shadow-sm focus-within:ring-2 focus-within:ring-ring/50 pl-3 pr-1 py-1"
              title={t("motionRealismTip")}
            >
              <span className="text-xs font-medium text-muted-foreground mr-1">{t("motionRealism")}</span>
              {(["auto", "constraints", "off"] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setMotionRealism(v)}
                  className={`rounded-full px-2 h-6 text-xs font-medium transition-colors ${
                    motionRealism === v
                      ? "bg-foreground text-background shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {t(`motionRealism_${v}`)}
                </button>
              ))}
            </div>
          )}
          {videoModelTarget && modelSupportsLastFrame(videoModelTarget.model) && (
            <div
              className="flex items-center max-w-full flex-wrap gap-0.5 rounded-2xl border border-border/60 bg-card shadow-sm focus-within:ring-2 focus-within:ring-ring/50 pl-3 pr-1 py-1"
              title={t("chainModeTip")}
            >
              <span className="text-xs font-medium text-muted-foreground mr-1">{t("chainMode")}</span>
              {(["pin", "tail", "off"] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setChainMode(v)}
                  className={`rounded-full px-2 h-6 text-xs font-medium transition-colors ${
                    chainMode === v
                      ? "bg-foreground text-background shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {t(`chainMode_${v}`)}
                </button>
              ))}
            </div>
          )}
          {videoModelTarget && (
            <button
              type="button"
              onClick={() => setAutoMotion((v) => !v)}
              title={t("autoMotionTip")}
              className={`flex items-center gap-1.5 rounded-full border px-3 h-8 text-xs font-medium transition-colors ${
                autoMotion
                  ? "border-[var(--studio-accent)]/40 bg-[var(--studio-accent)]/10 text-foreground"
                  : "border-border/60 bg-muted/20 text-muted-foreground"
              }`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${autoMotion ? "bg-[var(--studio-accent)]" : "bg-muted-foreground/40"}`} />
              {t("autoMotion")}{autoMotion ? t("on") : t("off")}
            </button>
          )}
          {productImages.length > 0 && (
            <button
              type="button"
              onClick={() => setProductSafe((v) => !v)}
              title={t("productSafeTip")}
              className={`flex items-center gap-1.5 rounded-full border px-3 h-8 text-xs font-medium transition-colors ${
                productSafe
                  ? "border-[var(--studio-accent)]/40 bg-[var(--studio-accent)]/10 text-foreground"
                  : "border-border/60 bg-muted/20 text-muted-foreground"
              }`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${productSafe ? "bg-[var(--studio-accent)]" : "bg-muted-foreground/40"}`} />
              {t("productSafe")}{productSafe ? t("on") : t("off")}
            </button>
          )}
        </div>
        )}

        {uiMode === "pro" && videoModelTarget && (
          <ModelCapabilityPreflight
            modelId={videoModelTarget.model}
            provider={videoModelTarget.provider}
            supportsAudio={videoModelTarget.supportsAudio}
            duration={videoParams.duration}
            resolution={effectiveVideoResolution}
            aspectRatio={videoParams.aspectRatio}
            chainMode={chainMode}
            audioEnabled={videoModelTarget.supportsAudio === true}
            referenceImageCount={Number(Boolean(presenterSheet)) + Number(Boolean(productSafe && productImages[0]))}
          />
        )}

        {/* storyboard-grid outcome line (success count or error) */}
        {gridNotice && (
          <div className="mb-4 rounded-lg border border-border bg-muted/40 px-4 py-2.5 text-xs text-muted-foreground">
            {gridNotice}
          </div>
        )}

        {/* grid→film outcome: inline preview + export-page pointer, or the error verbatim */}
        {filmPlan && (
          <div className="mt-4 rounded-xl border border-primary/30 bg-primary/5 p-4 text-xs">
            <p className="font-semibold">{t("filmConfirmTitle", { shots: filmPlan.shotCount, seconds: filmPlan.seconds })}</p>
            <p className="mt-1 break-all text-muted-foreground">{filmPlan.platform} · {filmPlan.model} · {filmPlan.width} × {filmPlan.height}</p>
            {filmPlan.segmentCount && filmPlan.segmentCount > 1 && (
              <p className="mt-1 text-foreground">
                {locale === "zh"
                  ? `将自动分 ${filmPlan.segmentCount} 段生成（${(filmPlan.segmentDurations ?? []).map((s) => `${s}s`).join(" + ")}）并无缝拼接，单段 ≤ ${filmPlan.modelMaxSeconds} 秒。`
                  : `Will auto-generate in ${filmPlan.segmentCount} segments (${(filmPlan.segmentDurations ?? []).map((s) => `${s}s`).join(" + ")}) and stitch seamlessly (≤ ${filmPlan.modelMaxSeconds}s each).`}
              </p>
            )}
            {filmPlan.swappedFrom && (
              <p className="mt-1.5 text-amber-600 dark:text-amber-500">
                {t("filmModelSwap", { from: filmPlan.swappedFrom, to: filmPlan.model })}
              </p>
            )}
            <p className="mt-1.5 tabular-nums">
              {t("filmEstimateUnknown", { model: filmPlan.model })}
            </p>
            {filmPlan.durationOverflow && <p>{t("filmDurationWarn", { seconds: filmPlan.scriptSeconds, max: filmPlan.modelMaxSeconds })}</p>}
            {!filmPlan.referenceQuota.ok && <p>{t("filmQuotaWarn", { count: filmPlan.referenceQuota.count, max: filmPlan.referenceQuota.limit ?? 0 })}</p>}
            {filmNeedsCapAck && (
              <label className="mt-2 flex items-center gap-2">
                <input type="checkbox" checked={filmCapAck} onChange={(event) => setFilmCapAck(event.target.checked)} />
                {t("filmCapConfirm", { cap: spendCapCny })}
              </label>
            )}
            <div className="mt-3 flex gap-2">
              <Button size="sm" className="text-xs" onClick={runStoryboardFilm} disabled={isFilmGenerating || filmPlan.durationOverflow || !filmPlan.referenceQuota.ok || (filmNeedsCapAck && !filmCapAck)}>
                {t("filmConfirmGo")}
              </Button>
              <Button size="sm" variant="outline" className="text-xs" onClick={() => setFilmPlan(null)} disabled={isFilmGenerating}>
                {t("filmConfirmCancel")}
              </Button>
            </div>
          </div>
        )}
        {filmNotice && (
          <div className="mb-4 rounded-lg border border-border bg-muted/40 px-4 py-2.5 text-xs text-muted-foreground">
            <div>{filmNotice.text}</div>
            {filmNotice.url && (
              <video src={filmNotice.url} controls className="mt-2 max-h-64 rounded-md" />
            )}
          </div>
        )}

        {/* Show stock-fill / upload status messages only (hide outdated keyless BYOK hint when logged in) */}
        {stockMsg && (
          <div className="mb-4 flex items-center gap-2 rounded-lg bg-primary/5 border border-primary/15 px-3 py-2 text-xs text-muted-foreground">
            <LuImage className="w-3.5 h-3.5 text-primary/70 shrink-0" />
            <span>{stockMsg}</span>
          </div>
        )}

        {uploadingShot !== null && <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-border p-3 text-sm" role="status">
          <span>{tm("shot", { id: uploadingShot })} · {shotUploadProgress?.verifying ? tm("verifying") : tm("uploading", { percent: shotUploadProgress?.percent ?? 0 })}</span>
          <Button variant="outline" className="min-h-11" onClick={() => shotUploadAbort.current?.abort()}>{tm("cancel")}</Button>
        </div>}
        <LocalMaterialLibrary key={id} projectId={id} refreshKey={materialLibraryRevision}
          shots={assets.filter((asset) => asset.visualSource !== "product_image").map((asset) => ({ shotId: asset.shotId, description: asset.description || "" }))}
          canFill={assets.some((asset) => asset.visualSource !== "product_image" && asset.status !== "done")}
          busy={busy}
          onUse={applyLocalMaterial} onFill={() => fillStock(true)} />

        {/* cloud paid-task recovery (issue #16): submitted tasks whose results were never
            retrieved — offer resume instead of a duplicate (billed) resubmit */}
        {reuseRows.length > 0 && scriptId && assets.length > 0 && <details className="my-4">
          <summary>{locale === "zh" ? "复用其他脚本或旧项目素材" : "Reuse a take from another script or a legacy project"}</summary>
          <select aria-label={locale === "zh" ? "来源素材" : "Source take"} value={reuseId} onChange={e => setReuseId(e.target.value)}>
            <option value="">{locale === "zh" ? "选择来源素材" : "Select source"}</option>
            {reuseRows.map(row => <option key={row.id} value={row.id}>{row.scriptTitle || row.scriptId?.slice(0,8) || (locale === "zh" ? "历史素材" : "Legacy")} · #{row.shotId} · {row.filePath.split("/").pop()}</option>)}
          </select>
          <select aria-label={locale === "zh" ? "目标分镜" : "Destination shot"} value={reuseShot} onChange={e => setReuseShot(e.target.value)}>
            <option value="">{locale === "zh" ? "选择目标分镜" : "Select destination"}</option>
            {assets.map(row => <option key={row.shotId} value={row.shotId}>#{row.shotId} {row.description}</option>)}
          </select>
          <button disabled={!reuseId || !reuseShot} onClick={async () => {
            try {
              const response = await fetch(`/api/project/${id}/assets`, { method: "PATCH", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ reuse: true, assetId: reuseId, scriptId, shotId: Number(reuseShot) }) });
              if (!response.ok) throw new Error((await response.json()).error);
              await reloadAssets(); setReuseId(""); setReuseShot(""); setReuseError("");
            } catch (error) { setReuseError(error instanceof Error ? error.message : t("taskResumeFailed")); }
          }}>{locale === "zh" ? "将素材用于选中分镜" : "Use take for this shot"}</button>
          {reuseError && <p role="alert">{reuseError}</p>}
        </details>}
        {pendingTasks.length > 0 && (
          <div className="mb-6 p-4 rounded-xl bg-blue-500/10 border border-blue-500/30">
            <div className="flex items-start gap-3">
              <LuLoaderCircle className="w-5 h-5 text-blue-400 shrink-0 mt-0.5" />
              <div className="flex-1">
                <p className="text-sm font-medium text-blue-800 dark:text-blue-200">
                  {t("pendingTasksTitle", { n: pendingTasks.length })}
                </p>
                <p className="text-xs text-blue-700 dark:text-blue-300 mt-0.5">{t("pendingTasksDesc")}</p>
                <div className="mt-2 space-y-1.5">
                  {pendingTasks.map((task) => (
                    <div key={task.id} className="flex items-center gap-2 text-xs text-blue-800 dark:text-blue-200">
                      <span className="truncate">
                        {t("taskLabel", { shot: task.shotId ?? "-", model: task.model, taskId: task.taskId })}
                      </span>
                      <Button
                        onClick={() => resumeTask(task)}
                        disabled={resumingTasks.has(task.id)}
                        variant="outline"
                        size="sm"
                        className="h-6 px-2 text-xs border-blue-500/40 text-blue-700 dark:text-blue-300 hover:bg-blue-500/15 shrink-0"
                      >
                        {resumingTasks.has(task.id) ? (
                          <>
                            <LuLoaderCircle className="animate-spin w-3 h-3 mr-1" />
                            {t("btnResumingTask")}
                          </>
                        ) : (
                          t("btnResumeTask")
                        )}
                      </Button>
                    </div>
                  ))}
                </div>
                {taskMsg && <p className="text-xs text-blue-700 dark:text-blue-300 mt-2">{taskMsg}</p>}
              </div>
            </div>
          </div>
        )}

        {/* no image model configured warning (only shown when there are still AI shots pending generation) */}
        {showModelWarning && (
          <div className="mb-6 p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-start gap-3">
            <LuTriangleAlert className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-medium text-amber-800 dark:text-amber-200">{t("noModelTitle")}</p>
              <p className="text-xs text-amber-700 dark:text-amber-300 mt-0.5">
                {t("noModelDesc")}
                <Link href="/settings?tab=image" className="underline ml-1">{t("goToSettings")}</Link>
              </p>
            </div>
          </div>
        )}

        {/* loading state / empty state */}
        {loading ? (
          <div className="flex flex-col items-center justify-center py-20 text-muted-foreground">
            <LuLoaderCircle className="w-6 h-6 animate-spin mb-3" />
            <p className="text-sm">{t("loadingShots")}</p>
          </div>
        ) : loadError ? (
          <div className="flex flex-col items-center justify-center py-20 text-center">
            <LuImage className="w-10 h-10 text-muted-foreground/40 mb-3" />
            <p role="alert" className="text-sm text-muted-foreground mb-4">{loadError}</p>
            <Button className="mb-2" onClick={() => window.location.reload()}>{tc("retry")}</Button>
            <Link href={`/project/${id}/script`}>
              <Button variant="outline" size="sm">{t("backToScriptStep")}</Button>
            </Link>
          </div>
        ) : (
          <>
            {/* progress bar */}
            <div className="mb-6">
              <div className="h-2 bg-secondary rounded-full overflow-hidden ring-1 ring-inset ring-border/50">
                <div
                  className="h-full bg-[var(--studio-accent)] rounded-full motion-safe:transition-[width] duration-300"
                  style={{ width: `${assets.length ? (doneCount / assets.length) * 100 : 0}%` }}
                />
              </div>
              {/* real/AI mix meter — Douyin tilts traffic toward hybrid content at ≥50% real (duration-weighted) */}
              {uiMode === "pro" && mix.realRatio != null && (
                <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-muted-foreground" title={t("mixTiltTip")}>
                  <span className="shrink-0">{t("mixLabel")}</span>
                  <div className="h-1.5 w-32 rounded-full overflow-hidden bg-muted/30 flex shrink-0">
                    <div className="h-full bg-emerald-500/80" style={{ width: `${Math.round(mix.realRatio * 100)}%` }} />
                    <div className="h-full bg-violet-500/60" style={{ width: `${100 - Math.round(mix.realRatio * 100)}%` }} />
                  </div>
                  <span className="shrink-0 tabular-nums">
                    {t("mixReal")} {Math.round(mix.realRatio * 100)}% · {t("mixAi")} {100 - Math.round(mix.realRatio * 100)}%
                  </span>
                  {mix.tiltEligible && <span className="text-emerald-500 truncate">✓ {t("mixTiltOk")}</span>}
                </div>
              )}
            </div>

            <div className="mb-4 flex flex-wrap gap-2">
              {filters.map(f => <button key={f.key} type="button" aria-pressed={mediaFilter === f.key}
                onClick={() => setMediaFilter(f.key)} className="rounded-full border px-4 py-2 text-xs font-medium transition-colors hover:bg-muted aria-pressed:bg-primary aria-pressed:text-primary-foreground">
                {f.label} · {f.rows.length}
              </button>)}
            </div>
            {!visibleRows.length && <div className="py-8 text-center text-sm text-muted-foreground">
              {locale === "zh" ? "当前筛选下没有镜头" : "No matching shots"}
              <button className="ml-2 underline" onClick={() => setMediaFilter("all")}>{locale === "zh" ? "查看全部" : "Show all"}</button>
            </div>}
            {/* asset list */}
            <div className="space-y-4">
              {visibleRows.map((asset) => {
                const typeInfo = shotTypeLabels[asset.type];
                const shotBusy =
                  globalBusy ||
                  asset.status === "generating" ||
                  motionShots.has(asset.shotId) ||
                  uploadingShot === asset.shotId;
                const mProg = motionShots.has(asset.shotId) ? motionProgress[asset.shotId] : undefined;
                const motionElapsedSec = mProg ? Math.max(0, Math.floor((motionNowMs - mProg.startedAt) / 1000)) : 0;
                const motionPct = mProg
                  ? mProg.stage === "submitting"
                    ? 8
                    : mProg.stage === "saving"
                      ? 96
                      : Math.min(
                          92,
                          Math.max(
                            mProg.apiProgress ?? 0,
                            Math.round(12 + 78 * (1 - Math.exp(-motionElapsedSec / 32)))
                          )
                        )
                  : 0;
                const motionStageLabel = mProg
                  ? mProg.stage === "submitting"
                    ? (locale === "zh" ? "准备素材中" : "Preparing…")
                    : mProg.stage === "saving"
                      ? (locale === "zh" ? "保存视频中" : "Saving video…")
                      : (locale === "zh" ? "视频生成中" : "Generating video")
                  : "";
                // per-shot real/AI chip (same classification as the mix meter above)
                const reality = shotReality({
                  visualSource: asset.visualSource,
                  assetType: asset.assetType,
                  done: asset.status === "done",
                });
                return (
                  <Card key={asset.shotId} className="rounded-2xl bg-card py-0 border-border/80 shadow-sm transition-[border-color,box-shadow] duration-200 hover:shadow-md">
                    <CardContent className="p-0">
                      <div className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-start gap-x-4 gap-y-3 p-3 sm:grid-cols-[9rem_minmax(0,1fr)] lg:grid-cols-[11rem_minmax(0,1fr)] sm:grid-rows-[auto_1fr_auto] sm:gap-x-6 sm:p-5">
                          {/* thumbnail area (click to open full-size image / video lightbox) */}
                          <div className="relative row-span-2 sm:row-span-3 aspect-[3/4] w-full bg-secondary rounded-xl flex items-center justify-center ring-1 ring-border/70 overflow-hidden transition-shadow hover:shadow-lg focus-within:ring-2 focus-within:ring-ring">
                            {asset.status === "done" && asset.thumbnailUrl ? (
                              <button
                                type="button"
                                onClick={() => setPreviewShotId(asset.shotId)}
                                title={locale === "zh" ? "点击查看大图/视频" : "Click to preview full size"}
                                aria-label={locale === "zh" ? `查看镜头 ${asset.shotId} 大图` : `Preview shot ${asset.shotId}`}
                                className="group relative w-full h-full cursor-zoom-in focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                              >
                                {asset.isVideo && /\.(mp4|webm|mov)(\?|$)/i.test(asset.thumbnailUrl) ? (
                                  <video src={asset.thumbnailUrl} muted playsInline className="w-full h-full object-cover" />
                                ) : (
                                  // eslint-disable-next-line @next/next/no-img-element
                                  <img src={asset.thumbnailUrl} alt={t("assetPreviewAlt")} className="w-full h-full object-cover motion-safe:transition-transform duration-300 motion-safe:group-hover:scale-105" />
                                )}
                                <span className="pointer-events-none absolute inset-0 flex items-center justify-center transition-colors group-hover:bg-black/25">
                                  <span className={`flex size-9 items-center justify-center rounded-full bg-black/60 text-white transition-opacity ${asset.isVideo ? "" : "opacity-0 group-hover:opacity-100"}`}>
                                    {asset.isVideo ? <LuPlay className="w-3.5 h-3.5" /> : <LuMaximize2 className="w-3.5 h-3.5" />}
                                  </span>
                                </span>
                                {mProg && (
                                  <span className="pointer-events-none absolute inset-x-2 bottom-2 flex items-center justify-center gap-1.5 rounded-full bg-black/70 px-2.5 py-1 text-[11px] font-medium tabular-nums text-white backdrop-blur-sm">
                                    <LuLoaderCircle className="h-3 w-3 animate-spin" />
                                    {motionPct}%
                                  </span>
                                )}
                              </button>
                            ) : asset.status === "done" ? (
                              <div className="w-full h-full bg-gradient-to-br from-primary/20 to-primary/5 flex items-center justify-center">
                                <LuCheck className="w-5 h-5 text-primary" />
                              </div>
                            ) : asset.status === "generating" ? (
                              <LuLoaderCircle className="animate-spin h-5 w-5 text-primary" />
                            ) : asset.status === "failed" ? (
                              <LuCircleX className="w-5 h-5 text-destructive" />
                            ) : (
                              <LuImage className="w-4 h-4 text-muted-foreground/40" />
                            )}
                          </div>

                        <fieldset disabled={Boolean(asset.referenceCut?.locked)} className="contents">
                        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          <strong className="inline-flex size-8 shrink-0 items-center justify-center rounded-xl bg-secondary text-sm font-semibold tabular-nums text-foreground">{String(asset.shotId).padStart(2, "0")}</strong>
                          {typeInfo && <Badge className={`${typeInfo.color} h-6 rounded-full border-0 px-2.5 transition-colors text-xs`}>{t(typeInfo.key)}</Badge>}
                          {scriptId && !asset.referenceCut?.locked ? (
                            <select
                              aria-label={locale === "zh" ? `镜头 ${asset.shotId} 时长` : `Shot ${asset.shotId} duration`}
                              title={locale === "zh" ? "设置该镜视频生成时长（按当前视频模型支持档位）" : "Set shot duration"}
                              value={asset.duration}
                              disabled={busy || savingDuration}
                              onChange={(e) => {
                                const sec = Number(e.target.value);
                                if (Number.isFinite(sec) && sec > 0) {
                                  void updateShotDurations([asset.shotId], sec);
                                }
                              }}
                              className="h-6 rounded-md border border-border/60 bg-background px-1.5 text-xs tabular-nums text-foreground outline-none hover:border-primary/60 focus:border-primary"
                            >
                              {!shotDurationOptions.includes(asset.duration) && (
                                <option value={asset.duration}>{asset.duration}s</option>
                              )}
                              {shotDurationOptions.map((sec) => (
                                <option key={sec} value={sec}>{sec}s</option>
                              ))}
                            </select>
                          ) : (
                            <span>{asset.duration}s</span>
                          )}
                          {reality && <span>{reality === "real" ? t("badgeReal") : t("badgeAi")}</span>}
                          {asset.status === "done" && (
                            <span className="ml-auto inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
                              <LuCheck />{asset.isVideo ? (locale === "zh" ? "视频" : "Video") : (locale === "zh" ? "图片" : "Image")}
                            </span>
                          )}
                        </div>

                        {/* center content */}
                        <div className="min-w-0 [overflow-wrap:anywhere]">
                          {asset.voiceover && <p className="mb-1 text-base leading-relaxed font-medium">{asset.voiceover}</p>}
                          <p className="mb-2 text-[13px] leading-relaxed text-muted-foreground">{asset.description}</p>
                          {/* per-shot camera move: named-preset picker + inline free-text edit
                              (curated moves instead of prompt guessing).
                              Edits persist into the script and apply on the next motion generation */}
                          {uiMode === "pro" && (
                          <div className="flex flex-wrap items-center gap-1.5 mb-2 text-xs min-w-0">
                            <span className="shrink-0 text-muted-foreground/70">🎥</span>
                            {editingCameraShot === asset.shotId ? (
                              <input
                                autoFocus
                                value={cameraDraft}
                                onChange={(e) => setCameraDraft(e.target.value)}
                                onBlur={() => saveCamera(asset.shotId, cameraDraft)}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") saveCamera(asset.shotId, cameraDraft);
                                  if (e.key === "Escape") setEditingCameraShot(null);
                                }}
                                maxLength={200}
                                className="flex-1 min-w-0 bg-muted/20 border border-border/60 rounded px-2 py-0.5 text-xs outline-none focus:border-primary"
                              />
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingCameraShot(asset.shotId);
                                  setCameraDraft(asset.camera ?? "");
                                }}
                                title={t("cameraEditTip")}
                                className="min-w-0 truncate text-left text-muted-foreground hover:text-foreground underline decoration-dotted underline-offset-2"
                              >
                                {asset.camera || t("cameraUnset")}
                              </button>
                            )}
                            {savingCameraShot === asset.shotId ? (
                              <LuLoaderCircle className="w-3 h-3 animate-spin shrink-0 text-muted-foreground" />
                            ) : (
                              <select
                                value=""
                                onChange={(e) => e.target.value && applyCameraPreset(asset.shotId, e.target.value)}
                                title={t("cameraPresetTip")}
                                className="shrink-0 bg-muted/20 border border-border/60 rounded px-1 h-5 text-xs text-muted-foreground outline-none max-w-24"
                              >
                                <option value="">{t("cameraPresetPick")}</option>
                                <optgroup label={t("cameraRecommendGroup")}>
                                  {recommendedPresets(asset.type).map((p) => (
                                    <option key={`rec-${p.id}`} value={p.id}>
                                      {locale === "zh" ? p.name.zh : p.name.en}
                                    </option>
                                  ))}
                                </optgroup>
                                {(Object.keys(CAMERA_PRESET_CATEGORIES) as CameraPresetCategory[]).map((cat) => (
                                  <optgroup key={cat} label={locale === "zh" ? CAMERA_PRESET_CATEGORIES[cat].zh : CAMERA_PRESET_CATEGORIES[cat].en}>
                                    {CAMERA_PRESETS.filter((p) => p.category === cat).map((p) => (
                                      <option key={p.id} value={p.id}>
                                        {locale === "zh" ? p.name.zh : p.name.en}
                                      </option>
                                    ))}
                                  </optgroup>
                                ))}
                              </select>
                            )}
                            {/* Mix overlay: only while the text is a preset sentence. */}
                            {savingCameraShot !== asset.shotId && editingCameraShot !== asset.shotId && (() => {
                              const base = findPresetByPrompt(asset.camera);
                              if (!base) return null;
                              const sample = `${asset.camera ?? ""}${asset.description ?? ""}`;
                              const candidates = mixablePresets(base, sample);
                              if (candidates.length === 0) return null;
                              return (
                                <select
                                  value=""
                                  onChange={(e) => e.target.value && applyCameraMix(asset.shotId, base.id, e.target.value)}
                                  title={t("cameraMixTip")}
                                  className="shrink-0 bg-muted/20 border border-border/60 rounded px-1 h-5 text-xs text-muted-foreground outline-none max-w-20"
                                >
                                  <option value="">{t("cameraMixPick")}</option>
                                  {candidates.map((p) => (
                                    <option key={p.id} value={p.id}>
                                      {locale === "zh" ? p.name.zh : p.name.en}
                                    </option>
                                  ))}
                                </select>
                              );
                            })()}
                          </div>
                          )}
                          {asset.prompt && (
                            <details className="mb-2 text-xs leading-relaxed text-muted-foreground">
                              <summary className="w-fit cursor-pointer hover:text-foreground">{locale === "zh" ? "画面提示词" : "Visual prompt"}</summary>
                              <p className="mt-1 select-text">{asset.prompt}</p>
                            </details>
                          )}
                          {uiMode === "pro" && <div className="text-xs text-muted-foreground">
                            <span>
                              {asset.assetProvider === "local"
                                ? tm("title")
                                : asset.assetType === "stock_footage"
                                ? t("sourceStock")
                                : asset.assetType === "user_upload"
                                ? t("sourceUserUpload")
                                : asset.visualSource === "product_image"
                                ? t("sourceProductImage")
                                : asset.visualSource === "ai_generate"
                                ? t("sourceAiGenerate")
                                : t("sourceUserUpload")}
                            </span>
                          </div>}
                          {/* single error slot for the whole card: generation failures AND
                              non-fatal errors (camera save / i2v) that keep status "done" */}
                          {uiMode === "pro" && !asset.isVideo && keyframeStaticWarnings(asset.prompt || asset.description).length > 0 && (
                            <p className="text-xs text-amber-600 dark:text-amber-500 mt-2">
                              {t("keyframeStaticWarn", { words: keyframeStaticWarnings(asset.prompt || asset.description).join("、") })}
                            </p>
                          )}
                          {mProg && (
                            <div className="mt-3 space-y-1.5 rounded-xl border border-border/70 bg-secondary/45 px-3 py-2.5">
                              <div className="flex items-center justify-between gap-2 text-xs">
                                <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                                  <LuLoaderCircle className="h-3.5 w-3.5 animate-spin text-[var(--studio-accent)]" />
                                  {motionStageLabel}
                                </span>
                                <span className="tabular-nums text-muted-foreground">
                                  {motionPct}%{motionElapsedSec > 0 ? ` · ${motionElapsedSec}s` : ""}
                                </span>
                              </div>
                              <div className="h-1.5 w-full overflow-hidden rounded-full bg-secondary">
                                <div
                                  className="h-full rounded-full bg-gradient-to-r from-[#f05a24] to-[#ff8552] transition-[width] duration-700 ease-out"
                                  style={{ width: `${motionPct}%` }}
                                />
                              </div>
                            </div>
                          )}
                          {asset.error && (
                            <p className="text-xs text-destructive mt-2">⚠ {asset.error}</p>
                          )}
                        </div>

                        <div className="col-span-2 flex flex-wrap items-center gap-2 border-t border-border/60 pt-3 [&_button]:rounded-xl sm:col-span-1 sm:col-start-2">
                          {/* action buttons: AI shots can generate/regenerate; product_image shots can also trigger AI scene redraw from the product reference */}
                          {(asset.visualSource === "ai_generate" || asset.visualSource === "product_image") && (
                            <Button
                              variant="outline"
                              size="sm"
                              className="text-xs"
                              disabled={shotBusy}
                              onClick={() => generateOne(asset.shotId, asset.visualSource === "product_image" ? { forceAi: true } : undefined)}
                            >
                              {asset.status === "generating"
                                ? t("btnGenerating")
                                : asset.visualSource === "product_image" && asset.assetType !== "ai_generated"
                                ? t("btnAiRedraw")
                                : asset.status === "done"
                                ? t("btnRegenerate")
                                : asset.status === "failed"
                                ? tc("retry")
                                : t("btnGenerate")}
                            </Button>
                          )}
                          {/* Upload/replace the creator's own image or video for any unlocked shot. */}
                          <Button
                            variant={asset.visualSource === "user_upload" && asset.status !== "done" ? "outline" : "ghost"}
                            size="sm"
                            className="text-xs text-muted-foreground hover:text-primary"
                            disabled={shotBusy}
                            onClick={() => openUploadFor(asset.shotId)}
                          >
                            {uploadingShot === asset.shotId ? (
                              <LuLoaderCircle className="animate-spin h-3.5 w-3.5" />
                            ) : (
                              <><LuUpload className="w-3 h-3 mr-1" />{asset.status === "done" ? t("btnReplaceUpload") : t("btnUpload")}</>
                            )}
                          </Button>
                          {/* convert to motion shot: existing image asset → image-to-video (real camera moves). Product close-up shots are best kept static to avoid distortion */}
                          {asset.status === "done" && asset.thumbnailUrl && !asset.isVideo && (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="text-xs text-muted-foreground hover:text-primary"
                              disabled={shotBusy}
                              onClick={() => generateMotion(asset.shotId)}
                              // pre-call transparency (issue #16): show which provider/model this
                              // paid call actually uses, so a t2v/i2v mix-up is visible up front
                              title={
                                videoModelTarget
                                  ? `${t("motionTip")}\n${videoModelTarget.provider} · ${videoModelTarget.model}`
                                  : t("motionTip")
                              }
                            >
                              {motionShots.has(asset.shotId) ? t("btnConvertingMotion") : t("btnConvertMotion")}
                            </Button>
                          )}

                          {/* per-shot fallback (commercial "regenerate one shot" mechanism): re-run ONLY
                              the i2v from the preserved keyframe — never throws away the whole batch.
                              Full keyframe+motion redo stays available via the regenerate button above */}
                          {asset.isVideo && asset.keyframeUrl && videoModelTarget && (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="text-xs text-muted-foreground hover:text-primary"
                              disabled={shotBusy}
                              onClick={() => generateMotion(asset.shotId, asset.keyframeUrl)}
                              title={`${t("redoMotionTip")}\n${videoModelTarget.provider} · ${videoModelTarget.model}`}
                            >
                              {motionShots.has(asset.shotId) ? t("btnConvertingMotion") : t("btnRedoMotion")}
                            </Button>
                          )}
                          {/* diagnosis retake: pick ONE symptom → resubmit with exactly ONE prompt patch
                              (user-initiated paid call; the notice states what the retake changed) */}
                          {asset.isVideo && asset.keyframeUrl && videoModelTarget && (
                            <select
                              className="h-7 w-24 rounded-md border border-border/60 bg-background px-1 text-xs text-muted-foreground"
                              disabled={shotBusy}
                              value=""
                              title={t("retakeDiagTip")}
                              onChange={(e) => {
                                const v = e.target.value as RetakeSymptom | "";
                                if (v) void generateMotion(asset.shotId, asset.keyframeUrl, undefined, v);
                              }}
                            >
                              <option value="">{t("retakeDiag")}</option>
                              {RETAKE_SYMPTOMS.map((sym) => (
                                <option key={sym.id} value={sym.id}>
                                  {locale === "zh" ? sym.label.zh : sym.label.en}
                                </option>
                              ))}
                            </select>
                          )}
                          {/* error text lives in the middle column next to the shot content; not repeated here */}
                        </div>
                        </fieldset>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>

            {composeLink && <div className="mt-6 flex justify-end">{composeLink}</div>}
          </>
        )}
        </Tools>
      </main>

      {/* Full-size asset image / video lightbox */}
      {(() => {
        if (previewShotId === null) return null;
        const previewable = assets.filter((a) => a.status === "done" && Boolean(a.thumbnailUrl));
        const currentIndex = previewable.findIndex((a) => a.shotId === previewShotId);
        const current = currentIndex >= 0 ? previewable[currentIndex] : assets.find((a) => a.shotId === previewShotId);
        if (!current || !current.thumbnailUrl) return null;
        const mediaUrl = current.mediaUrl || current.thumbnailUrl;
        const isVideoAsset = current.isVideo;
        const hasPrev = currentIndex > 0;
        const hasNext = currentIndex >= 0 && currentIndex < previewable.length - 1;
        return (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm"
            role="dialog"
            aria-modal="true"
            aria-label={locale === "zh" ? `镜头 ${current.shotId} 大图预览` : `Shot ${current.shotId} preview`}
            onClick={() => setPreviewShotId(null)}
          >
            <div
              className="relative flex max-h-[92vh] w-full max-w-4xl flex-col items-center gap-3"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex w-full items-center justify-between gap-3 text-white">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-sm font-semibold">
                    <span>#{String(current.shotId).padStart(2, "0")}</span>
                    <span className="truncate font-normal text-white/85">{current.description}</span>
                  </div>
                  {current.prompt && (
                    <p className="mt-0.5 truncate text-xs text-white/60">{current.prompt}</p>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <a
                    href={mediaUrl}
                    download
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-white/15 px-3 text-xs font-medium text-white hover:bg-white/25"
                  >
                    <LuDownload className="w-3.5 h-3.5" />
                    {locale === "zh" ? "下载" : "Download"}
                  </a>
                  <button
                    type="button"
                    onClick={() => setPreviewShotId(null)}
                    aria-label={locale === "zh" ? "关闭预览" : "Close preview"}
                    className="flex h-8 w-8 items-center justify-center rounded-full bg-white/15 text-white hover:bg-white/25"
                  >
                    <LuX className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="relative flex w-full items-center justify-center">
                {hasPrev && (
                  <button
                    type="button"
                    onClick={() => setPreviewShotId(previewable[currentIndex - 1].shotId)}
                    aria-label={locale === "zh" ? "上一镜" : "Previous shot"}
                    className="absolute left-0 z-10 flex h-10 w-10 items-center justify-center rounded-full bg-white/15 text-white hover:bg-white/30"
                  >
                    <LuChevronLeft className="w-5 h-5" />
                  </button>
                )}

                {isVideoAsset ? (
                  <video
                    key={mediaUrl}
                    src={mediaUrl}
                    controls
                    autoPlay
                    playsInline
                    className="max-h-[78vh] max-w-full rounded-xl bg-black shadow-2xl"
                  />
                ) : (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={mediaUrl}
                    alt={current.description || t("assetPreviewAlt")}
                    className="max-h-[78vh] max-w-full rounded-xl object-contain shadow-2xl"
                  />
                )}

                {hasNext && (
                  <button
                    type="button"
                    onClick={() => setPreviewShotId(previewable[currentIndex + 1].shotId)}
                    aria-label={locale === "zh" ? "下一镜" : "Next shot"}
                    className="absolute right-0 z-10 flex h-10 w-10 items-center justify-center rounded-full bg-white/15 text-white hover:bg-white/30"
                  >
                    <LuChevronRight className="w-5 h-5" />
                  </button>
                )}
              </div>

              {previewable.length > 1 && (
                <div className="text-xs text-white/65 tabular-nums">
                  {currentIndex + 1} / {previewable.length}
                </div>
              )}
            </div>
          </div>
        );
      })()}
    </div>
  );
}
