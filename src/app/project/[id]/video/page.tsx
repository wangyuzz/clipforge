"use client";

import { useRecentProjects } from "@/components/recent-projects";
import { DownloadProgressButton } from "@/components/download-progress-button";
import { formatVersion } from "@/lib/script-version-label";
import { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { useParams, useSearchParams } from "next/navigation";
import { LuArrowLeft, LuPlay, LuArrowRight, LuLoaderCircle, LuPlus, LuX, LuMaximize2 } from "react-icons/lu";
import { useSettingsStore } from "@/lib/stores/settings-store";
import { PODCAST_TEMPLATE_ID, SAAS_TEMPLATE_ID } from "@/lib/examples";
import Link from "next/link";
import { Card, CardContent } from "@/components/ui/card";
import { Button, buttonVariants } from "@/components/ui/button";
import { readRenderDraft, saveRenderDraft, type ComposeConfig, type Cut } from "@/lib/render-draft";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { useT, useLocale } from "@/lib/i18n";
import { RENDER_PRESETS, DEFAULT_RENDER_PRESET } from "@/lib/compose-presets";
import { BUILTIN_STYLE_PACKS, parseStylePack, serializeStylePack, STYLE_PACK_FORMAT, type StylePack } from "@/lib/style-packs";
import { decodeStoredAdTemplate, adTemplateStorageKey, adTemplateAppliedKey } from "@/lib/ad-templates";
import { buildHookVariants } from "@/lib/script-engine/hook-variants";
import type { ProductCategory } from "@/lib/script-engine/templates";
import { CAPTION_PRESET_IDS } from "@/lib/caption-presets";
import { ProjectHeader } from "@/components/project-header";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { Shot } from "@/lib/db/schema";

// 视频片段
interface VideoClipItem {
  shotId: number;
  type: Shot["type"];
  duration: number;
  voiceover: string;
  transition: Cut;
}

// 背景音乐选项（label 改为 i18n key）
const bgmOptions = [
  { value: "none", labelKey: "bgmNone" },
  { value: "upbeat", labelKey: "bgmUpbeat" },
  { value: "chill", labelKey: "bgmChill" },
  { value: "energetic", labelKey: "bgmEnergetic" },
  { value: "emotional", labelKey: "bgmEmotional" },
];

// 镜头类型标签（labelKey 为 i18n key）
const shotTypeLabels: Record<Shot["type"], { labelKey: string; color: string }> = {
  hook: { labelKey: "shotHook", color: "bg-rose-500/12 text-rose-700 dark:text-rose-300" },
  pain_point: { labelKey: "shotPainPoint", color: "bg-orange-500/12 text-orange-700 dark:text-orange-300" },
  product_reveal: { labelKey: "shotProductReveal", color: "bg-sky-500/12 text-sky-700 dark:text-sky-300" },
  demo: { labelKey: "shotDemo", color: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300" },
  social_proof: { labelKey: "shotSocialProof", color: "bg-violet-500/12 text-violet-700 dark:text-violet-300" },
  cta: { labelKey: "shotCta", color: "bg-amber-500/12 text-amber-700 dark:text-amber-300" },
};

interface DbShot {
  shotId: number;
  type: VideoClipItem["type"];
  duration: number;
  voiceover: string;
  transition: VideoClipItem["transition"];
}

// 分镜素材（仅取缩略图所需字段）
interface DbAsset {
  scriptId: string | null;
  selected: boolean;
  shotId: number;
  filePath: string | null;
  status: string;
}

// 判断素材是图还是视频（视频用 <video> 当封面，图用 <img>）
const isVideoPath = (p: string) => /\.(mp4|webm|mov|m4v)(\?|$)/i.test(p);

export default function VideoPage() {
  const { id } = useParams<{ id: string }>();
  const query = useSearchParams();
  return <VideoEditor key={id + ":" + query.toString()} />;
}

function VideoEditor() {
  const t = useT("video");
  const locale = useLocale();
  const { id } = useParams<{ id: string }>();
  const { defaultResolution, defaultAspectRatio } = useSettingsStore();
  const [scriptId, setScriptId] = useState("");
  const [scriptShots, setScriptShots] = useState<Shot[]>([]);
  const [projectCategory, setProjectCategory] = useState("");
  const [clips, setClips] = useState<VideoClipItem[]>([]);
  // 分镜缩略图：shotId → 素材文件路径（在时间线里直接预览每段画面）
  const [thumbs, setThumbs] = useState<Record<number, string>>({});
  const [projectName, setProjectName] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [config, setConfig] = useState<ComposeConfig>({
    bgm: "upbeat",
    subtitlePosition: "bottom",
    aspectRatio: defaultAspectRatio,
    resolution: defaultResolution,
    renderPreset: DEFAULT_RENDER_PRESET,
    ctaEnabled: false,
    ctaText: "", // 默认空，开启时按当前语言用 ctaPlaceholder 预填（避免英文用户拿到中文默认 CTA）
    productCard: false,
    captionPreset: "standard",
    bgmDuck: true,
    bgmVolume: 0.18,
    voiceGround: true,
  });

  // 合成状态
  const { refreshProjects } = useRecentProjects();
  const [submitting, setSubmitting] = useState(false);
  const [renderId, setRenderId] = useState("");
  const isComposing = submitting || Boolean(renderId);
  const [composeDone, setComposeDone] = useState(false);
  const [composeError, setComposeError] = useState<string | null>(null);
  const [outputId, setOutputId] = useState("");
  const [sourceFilmId, setSourceFilmId] = useState("");
  const [outputLabel, setOutputLabel] = useState("");
  const [versionLabel, setVersionLabel] = useState("");
  const [outputUrl, setOutputUrl] = useState<string | null>(null);
  const [lastPackagedSig, setLastPackagedSig] = useState("");
  // 背景音乐
  const [bgm, setBgm] = useState<{ path: string; name: string } | null>(null);
  const [draftError, setDraftError] = useState(false);
  const [projectProductImages, setProjectProductImages] = useState<string[]>([]);
  const [cardUploading, setCardUploading] = useState(false);
  const [cardUploadError, setCardUploadError] = useState("");
  const cardImgInputRef = useRef<HTMLInputElement>(null);
  const [uploadError, setUploadError] = useState("");
  const [panel, setPanel] = useState("sound");
  const [selectedShot, setSelectedShot] = useState<number | null>(null);
  const zh = locale === "zh";
  const [bgmUploading, setBgmUploading] = useState(false);
  const uploadBgm = async (file: File) => {
    setUploadError("");
    setBgmUploading(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch(`/api/project/${id}/bgm`, { method: "POST", body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t("errorUploadFailed"));
      setBgm({ path: data.path, name: data.name });
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : t("errorUploadFailed"));
    } finally {
      setBgmUploading(false);
    }
  };

  const productCardImages = useMemo(
    () => (Array.isArray(config.productCardImages) ? config.productCardImages.slice(0, 3) : []),
    [config.productCardImages]
  );

  const uploadProductCardImages = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const remaining = 3 - productCardImages.length;
    if (remaining <= 0) return;
    const picked = Array.from(fileList)
      .filter((f) => f.type.startsWith("image/"))
      .slice(0, remaining);
    if (picked.length === 0) return;
    setCardUploadError("");
    setCardUploading(true);
    try {
      const fd = new FormData();
      for (const f of picked) fd.append("files", f);
      fd.append("projectId", id);
      const res = await fetch("/api/upload", { method: "POST", body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !Array.isArray(data.paths) || data.paths.length === 0) {
        throw new Error(data.error || t("errorUploadFailed"));
      }
      setConfig((c) => {
        const cur = Array.isArray(c.productCardImages) ? c.productCardImages : [];
        return {
          ...c,
          productCard: true,
          productCardImages: [...cur, ...data.paths].slice(0, 3),
        };
      });
    } catch (error) {
      setCardUploadError(error instanceof Error ? error.message : t("errorUploadFailed"));
    } finally {
      setCardUploading(false);
    }
  };

  const [packNotice, setPackNotice] = useState<string | null>(null);
  const videoPreviewRef = useRef<HTMLVideoElement | null>(null);
  const applyStylePack = useCallback((pack: StylePack) => {
    const p = pack.compose;
    if (p.bgm) setBgm(null);
    setConfig((c) => ({
      ...c,
      ...(p.captionPreset && { captionPreset: p.captionPreset }),
      ...(p.bgm && { bgm: p.bgm }),
      ...(p.bgmVolume !== undefined && { bgmVolume: p.bgmVolume }),
      ...(p.bgmDuck !== undefined && { bgmDuck: p.bgmDuck }),
      ...(p.quality && { renderPreset: p.quality }),
      ...(p.aspectRatio && { aspectRatio: p.aspectRatio }),
      ...(p.ctaText ? { ctaEnabled: true, ctaText: p.ctaText } : {}),
      ...(p.productCard !== undefined && { productCard: p.productCard }),
    }));
    setPackNotice(t("stylePackApplied").replace("{name}", pack.name));
  }, [t]);

  // 载入真实分镜（已选脚本）+ 项目名 + 默认画面设置
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setLoadError(null);
      try {
        const [projectRes, scriptsRes, assetsRes] = await Promise.all([
          fetch(`/api/project/${id}`),
          fetch(`/api/project/${id}/scripts`),
          fetch(`/api/project/${id}/assets?allScripts=1`),
        ]);
        if (!projectRes.ok || !scriptsRes.ok || !assetsRes.ok) throw new Error(t("errorLoadFailed"));
        const project = await projectRes.json();
        const scripts = await scriptsRes.json();
        const assets = await assetsRes.json();
        if (cancelled) return;
        if (project) {
          if (project.templateId === PODCAST_TEMPLATE_ID || project.templateId === SAAS_TEMPLATE_ID) {
            const wide = project.templateId === SAAS_TEMPLATE_ID;
            setConfig((current) => ({
              ...current,
              ttsEnabled: false,
              bgm: "none",
              resolution: "720p",
              aspectRatio: wide ? "16:9" : "9:16",
              captionPreset: wide ? "minimal" : "bold",
            }));
          }
          const projImgs = Array.isArray(project.productImages)
            ? project.productImages.filter((u: unknown): u is string => typeof u === "string" && u.trim().length > 0).slice(0, 3)
            : [];
          setProjectProductImages(projImgs);
          setConfig((current) => ({
            ...current,
            ...(current.productCardImages === undefined && projImgs.length > 0 ? { productCardImages: projImgs } : {}),
          }));
          setProjectName(project.name ?? project.productName ?? "");
          setProjectCategory(typeof project.productCategory === "string" ? project.productCategory : "");
          if (Array.isArray(project.productionWorkflow)) {
            const voiceStage = project.productionWorkflow.find((stage: { id?: unknown }) => stage.id === "voice");
            if (voiceStage?.enabled === false) setConfig(current => ({ ...current, ttsEnabled: false }));
          }
        }
        // 收集每个分镜已生成的画面，作时间线缩略图（已完成且有文件的才算）
        const requested = new URLSearchParams(window.location.search).get("scriptId");
        const selected = Array.isArray(scripts)
          ? requested ? scripts.find((s: {id: string}) => s.id === requested) : scripts.find((s: { selected?: boolean }) => s.selected) ?? scripts[0]
          : null;
        const thumbMap: Record<number, string> = {};
        for (const a of (Array.isArray(assets) ? assets : []) as DbAsset[]) {
          if (a && a.selected && selected && a.scriptId === selected.id && typeof a.shotId === "number" && a.filePath && a.status === "done" && thumbMap[a.shotId] == null) {
            thumbMap[a.shotId] = a.filePath;
          }
        }
        for (const shot of (selected?.shots ?? []) as Shot[]) {
          const fallback = shot.referenceCut?.productImage || (shot.visualSource === "product_image" && project.productImages?.[0]);
          if (!thumbMap[shot.shotId] && fallback) thumbMap[shot.shotId] = fallback;
        }
        setThumbs(thumbMap);
        if (!selected || !Array.isArray(selected.shots) || selected.shots.length === 0) {
          setLoadError(t("errorNoScript"));
          setClips([]);
        } else {
          // raw shots feed the variant matrix (hook rewrites need full Shot objects)
          {
            const [response, historyRes] = await Promise.all([
              fetch(`/api/project/${id}/compose?scriptId=${encodeURIComponent(selected.id)}`),
              fetch(`/api/project/${id}/compositions`).catch(() => null),
            ]);
            if (!response.ok) throw new Error(t("errorLoadFailed"));
            const { composition } = await response.json();
            const historyRows: Array<{ id: string; scriptId?: string | null; label?: string | null; url?: string | null }> =
              historyRes?.ok ? ((await historyRes.json().catch(() => ({}))).compositions ?? []) : [];
            if (cancelled) return;
            // Always identify the ORIGINAL un-packaged continuous film as sourceFilmId so re-packaging
            // never stacks BGM / product cards / CTA twice on top of an already-packaged output!
            const rawFilmRow = historyRows.find(
              (row) =>
                row.scriptId === selected.id &&
                typeof row.label === "string" &&
                /^(?:九宫格整片|短剧整片)/.test(row.label) &&
                !/·\s*后期包装$/.test(row.label) &&
                Boolean(row.url),
            );
            if (rawFilmRow) {
              setSourceFilmId(rawFilmRow.id);
            }
            if (composition?.scriptId === selected.id) {
              if (composition.status === "composing") setRenderId(composition.id);
              if (composition.status === "done" && composition.url) {
                setOutputId(composition.id);
                setOutputLabel(typeof composition.label === "string" ? composition.label : "");
                setOutputUrl(composition.url);
                if (
                  !rawFilmRow &&
                  typeof composition.label === "string" &&
                  /^(?:九宫格整片|短剧整片)/.test(composition.label) &&
                  !/·\s*后期包装$/.test(composition.label)
                ) {
                  setSourceFilmId(composition.id);
                }
                setComposeDone(true);
              }
              if (composition.status === "failed") setComposeError(composition.failureReason || t("errorComposeAssets"));
              if (composition.status !== "done") {
                const last = historyRows.find((row) => row.scriptId === selected.id && Boolean(row.url));
                if (last?.url) {
                  setOutputId(last.id);
                  setOutputLabel(typeof last.label === "string" ? last.label : "");
                  setOutputUrl(last.url);
                  if (
                    !rawFilmRow &&
                    typeof last.label === "string" &&
                    /^(?:九宫格整片|短剧整片)/.test(last.label) &&
                    !/·\s*后期包装$/.test(last.label)
                  ) {
                    setSourceFilmId(last.id);
                  }
                  setComposeDone(true);
                }
              }
            }
          }
          let draft = null;
          try { draft = readRenderDraft(id, selected.id); } catch { setDraftError(true); }
          const edits = draft?.transitions;
          if (!draft) {
            try {
              const stored = localStorage.getItem(adTemplateStorageKey(id));
              const tpl = stored && !localStorage.getItem(adTemplateAppliedKey(id)) && decodeStoredAdTemplate(stored);
              if (tpl) {
                applyStylePack({ format: STYLE_PACK_FORMAT, name: locale === "zh" ? tpl.name.zh : tpl.name.en, compose: tpl.compose });
                localStorage.setItem(adTemplateAppliedKey(id), "1");
              }
            } catch { /* Optional template storage may be unavailable. */ }
          }
          if (draft) {
            const { settings, music } = draft;
            setConfig(current => ({ ...current, ...settings }));
            setBgm(music);
          }
          if (new URLSearchParams(window.location.search).get("renderPreset") === "fast") {
            setConfig(current => ({ ...current, renderPreset: "fast", resolution: RENDER_PRESETS.fast.resolution }));
          }
          setScriptId(selected.id);
          setVersionLabel(selected.shots[0]?.referenceCut ? formatVersion(selected.version, locale) : "");
          setScriptShots(selected.shots as Shot[]);
          setClips(
            (selected.shots as DbShot[]).map((s) => ({
              shotId: s.shotId,
              type: s.type,
              duration: s.duration,
              voiceover: s.voiceover ?? "",
              transition: edits?.[s.shotId] ?? (s.transition === "ffmpeg_fade" ? "ffmpeg_fade" : "auto"),
            }))
          );
        }
      } catch (e) {
        if (!cancelled) setLoadError(e instanceof Error ? e.message : t("errorLoadFailed"));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id, locale, t, applyStylePack]);

  const pendingSave = useRef<(() => void) | null>(null);
  useEffect(() => () => { pendingSave.current?.(); }, []);
  const transitions = useMemo(() => {
    const overrides: Record<number, Exclude<Cut, "auto">> = {};
    for (const c of clips.slice(1)) {
      if (c.transition === "direct_concat" || c.transition === "ffmpeg_fade") {
        overrides[c.shotId] = c.transition;
      }
    }
    return overrides;
  }, [clips]);
  useEffect(() => {
    if (loading || loadError || !scriptId || draftError) return;
    // Defer disk writes while dragging sliders. Flush the latest edit on navigation.
    const persist = () => {
      pendingSave.current = null;
      try { saveRenderDraft(scriptId, config, transitions, bgm); } catch { setDraftError(true); }
    };
    pendingSave.current = persist;
    const timer = setTimeout(persist, 180);
    window.addEventListener("pagehide", persist);
    return () => { clearTimeout(timer); window.removeEventListener("pagehide", persist); };
  }, [scriptId, config, transitions, bgm, loading, loadError, draftError]);

  const timelineOptions = { transitions, subtitlePosition: config.subtitlePosition, bgmDuck: config.bgmDuck };
  const isDirectFilm = Boolean(sourceFilmId);
  const [composeSourceMode, setComposeSourceMode] = useState<"film" | "timeline">("film");
  const effectiveSourceFilmId = sourceFilmId;
  const packagingDirectFilm = Boolean(isDirectFilm && effectiveSourceFilmId && outputUrl && composeSourceMode === "film");
  const currentPackSig = useMemo(
    () =>
      JSON.stringify({
        bgm: bgm?.path || config.bgm,
        bgmVolume: config.bgmVolume,
        bgmDuck: config.bgmDuck,
        ctaEnabled: config.ctaEnabled,
        ctaText: config.ctaText,
        productCard: config.productCard,
        productCardImages,
        resolution: config.resolution,
        aspectRatio: config.aspectRatio,
      }),
    [bgm?.path, config.bgm, config.bgmVolume, config.bgmDuck, config.ctaEnabled, config.ctaText, config.productCard, productCardImages, config.resolution, config.aspectRatio],
  );
  const currentPackSigRef = useRef(currentPackSig);
  useEffect(() => {
    currentPackSigRef.current = currentPackSig;
  }, [currentPackSig]);
  const packagingDirty = Boolean(lastPackagedSig && lastPackagedSig !== currentPackSig);
  const allStaticThumbnails = clips.length > 0 && clips.every((c) => !thumbs[c.shotId] || !isVideoPath(thumbs[c.shotId]));
  const missing = clips.filter(c => !thumbs[c.shotId]);
  const active = clips.find(c => c.shotId === selectedShot) ?? clips[0];
  const showResult = (selectedShot === null && !!outputUrl) || packagingDirectFilm;
  const media = showResult ? outputUrl : active && thumbs[active.shotId];
  const ready = (packagingDirectFilm || (clips.length > 0 && missing.length === 0)) && !bgmUploading && !cardUploading;
  const exportHref = `/project/${id}/export?compositionId=${encodeURIComponent(outputId)}`;
  const totalDuration = clips.reduce((sum, c) => sum + c.duration, 0);

  // 更新片段转场
  const updateTransition = (shotId: number, transition: string) => {
    setClips((prev) =>
      prev.map((c) =>
        c.shotId === shotId ? { ...c, transition: transition as VideoClipItem["transition"] } : c
      )
    );
  };

  // style packs: declarative JSON recipes (caption preset / BGM / quality / CTA / product card).
  // Novice-safe "external skill": pure data validated against a whitelist — nothing executable.
  const packFileRef = useRef<HTMLInputElement>(null);

  const importStylePack = async (file: File) => {
    const pack = parseStylePack(await file.text());
    if (!pack) {
      setPackNotice(t("stylePackInvalid"));
      return;
    }
    applyStylePack(pack);
  };

  const exportStylePack = () => {
    const json = serializeStylePack({
      name: projectName || "my-style",
      compose: {
        captionPreset: config.captionPreset,
        bgm: config.bgm as StylePack["compose"]["bgm"],
        bgmVolume: config.bgmVolume,
        bgmDuck: config.bgmDuck,
        quality: config.renderPreset,
        aspectRatio: config.aspectRatio,
        ...(config.ctaEnabled && config.ctaText.trim() ? { ctaText: config.ctaText.trim() } : {}),
        productCard: config.productCard,
      },
    });
    const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "clipforge-style-pack.json";
    a.click();
    URL.revokeObjectURL(url);
  };

  // —— Variant matrix: same assets,
  // hook copy × caption preset × BGM mood combos rendered as separate labeled outputs
  // for A/B testing. Zero extra AI-generation cost — only compose (FFmpeg + TTS) reruns. ——
  const [matrixOpen, setMatrixOpen] = useState(false);
  const [matrixHooks, setMatrixHooks] = useState<Set<string>>(new Set(["base"]));
  const [matrixCaptions, setMatrixCaptions] = useState<Set<string>>(new Set());
  const [matrixBgms, setMatrixBgms] = useState<Set<string>>(new Set());
  const [matrixRunning, setMatrixRunning] = useState(false);
  const [matrixResults, setMatrixResults] = useState<Array<{ label: string; status: "composing" | "done" | "failed"; url?: string }>>([]);

  /** Hard cap on one batch (compose is FFmpeg-heavy and runs sequentially). */
  const MATRIX_MAX = 6;
  const MATRIX_BGM_MOODS = ["upbeat", "chill", "energetic", "emotional"] as const;

  // hook-pattern categories use the script-engine vocabulary; map the project's UI category in
  const matrixCategory = (
    ["beauty", "food", "home", "fashion", "tech"].includes(projectCategory)
      ? projectCategory
      : projectCategory === "digital"
        ? "tech"
        : "home"
  ) as ProductCategory;

  // zero-LLM hook rewrites from the validated pattern library (base + 2 alternatives)
  const hookVariants = useMemo(
    () => (scriptShots.length > 0 ? buildHookVariants({ shots: scriptShots }, matrixCategory, 2) : []),
    [scriptShots, matrixCategory]
  );

  const matrixCombos = useMemo(() => {
    const hooks = [...matrixHooks];
    const captions = [...matrixCaptions];
    const bgms = [...matrixBgms];
    const combos: Array<{ hookKey: string; hookLabel: string; caption: string; bgm: string; label: string }> = [];
    for (const h of hooks) {
      const hookLabel = h === "base" ? t("matrixBaseHook") : hookVariants.find((v) => v.hookId === h)?.hookName ?? h;
      for (const c of captions) {
        for (const b of bgms) {
          combos.push({ hookKey: h, hookLabel, caption: c, bgm: b, label: `${hookLabel}×${c}×${b}` });
        }
      }
    }
    return combos.slice(0, MATRIX_MAX);
  }, [matrixHooks, matrixCaptions, matrixBgms, hookVariants, t]);

  const toggleMatrixOpen = () => {
    setMatrixOpen((open) => {
      // seed caption/BGM dimensions from the current config on first open
      if (!open) {
        setMatrixCaptions((s) => (s.size === 0 ? new Set([config.captionPreset]) : s));
        setMatrixBgms((s) => (s.size === 0 ? new Set([config.bgm !== "none" ? config.bgm : "upbeat"]) : s));
      }
      return !open;
    });
  };

  const toggleInSet = (setter: React.Dispatch<React.SetStateAction<Set<string>>>, value: string) => {
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(value)) next.delete(value);
      else next.add(value);
      return next;
    });
  };

  /** Run the matrix: sequential compose per combo, each polled by its own compositionId. */
  const runMatrix = async () => {
    if (!ready || matrixRunning || matrixCombos.length === 0) return;
    setMatrixRunning(true);
    setMatrixResults(matrixCombos.map((c) => ({ label: c.label, status: "composing" as const })));
    for (let i = 0; i < matrixCombos.length; i++) {
      const combo = matrixCombos[i];
      try {
        // hook variant: in-memory voiceover override for shot 1 (the stored script stays untouched)
        const variant = combo.hookKey === "base" ? undefined : hookVariants.find((v) => v.hookId === combo.hookKey);
        const hookShot = variant?.script.shots[0];
        const res = await fetch(`/api/project/${id}/compose`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            scriptId,
            ...(packagingDirectFilm && effectiveSourceFilmId ? { sourceCompositionId: effectiveSourceFilmId } : {}),
            resolution: config.resolution,
            renderPreset: config.renderPreset,
            aspectRatio: config.aspectRatio,
            label: combo.label,
            ...(!packagingDirectFilm && hookShot ? { voiceoverOverrides: [{ shotId: hookShot.shotId, voiceover: hookShot.voiceover ?? "" }] } : {}),
            ...(config.ctaEnabled && config.ctaText.trim() && { ctaText: config.ctaText.trim() }),
            ...(config.productCard && productCardImages.length > 0 && { productCard: true, productCardImages }),
            captionPreset: combo.caption,
            bgmVolume: config.bgmVolume,
            ...timelineOptions,
            ...(packagingDirectFilm ? { subtitlePosition: "none" } : {}),
            // uploaded BGM stays fixed across combos; otherwise the mood dimension picks the free track
            ...(bgm?.path ? { bgmPath: bgm.path } : { freeBgm: true, bgmMood: combo.bgm }),
          }),
        });
        const data = await res.json();
        if (!res.ok || !data.compositionId) throw new Error(data.error || "compose failed");
        // poll THIS composition by id (avoids the latest-row race across sequential renders)
        const url: string = await new Promise((resolve, reject) => {
          const poll = setInterval(async () => {
            try {
              const r = await fetch(`/api/project/${id}/compose?compositionId=${data.compositionId}`);
              const d = await r.json();
              const c = d.composition;
              if (!c) return;
              if (c.status === "done" && c.url) {
                clearInterval(poll);
                resolve(c.url);
              } else if (c.status === "failed") {
                clearInterval(poll);
                reject(new Error("failed"));
              }
            } catch {
              // transient poll failure — keep trying until the outer timeout
            }
          }, 3000);
          setTimeout(() => {
            clearInterval(poll);
            reject(new Error("timeout"));
          }, 300000);
        });
        setMatrixResults((prev) => prev.map((r, idx) => (idx === i ? { ...r, status: "done", url } : r)));
      } catch {
        setMatrixResults((prev) => prev.map((r, idx) => (idx === i ? { ...r, status: "failed" } : r)));
      }
    }
    setMatrixRunning(false);
  };

  // Reattach to a render after navigation. Poll only the exact job, never submit again.
  useEffect(() => {
    if (!renderId) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const response = await fetch(`/api/project/${id}/compose?compositionId=${encodeURIComponent(renderId)}`, { signal });
        if (!response.ok) throw new Error();
        const { composition } = await response.json();
        if (signal.aborted) return;
        if (composition?.status === "composing" || composition?.status === "pending") {
          timer = setTimeout(poll, 2500);
          return;
        }
        if (composition?.status === "done" && composition.url) {
          setSelectedShot(null);
          setOutputId(renderId);
          setOutputLabel(typeof composition.label === "string" ? composition.label : "");
          setOutputUrl(composition.url);
          setComposeDone(true);
          setLastPackagedSig(currentPackSigRef.current);
        } else {
          setComposeError(composition?.failureReason || t("errorComposeAssets"));
        }
        setRenderId("");
        refreshProjects();
      } catch {
        if (!signal.aborted) timer = setTimeout(poll, 4000);
      }
    };
    void poll();
    const timeout = setTimeout(() => {
      controller.abort();
      clearTimeout(timer);
      setComposeError(t("errorComposeTimeout"));
      setRenderId("");
      refreshProjects();
    }, 600000);
    return () => {
      controller.abort();
      clearTimeout(timer);
      clearTimeout(timeout);
    };
  }, [id, renderId, refreshProjects, t]);

  const startCompose = async () => {
    if (!ready || isComposing || matrixRunning) return;
    setSubmitting(true);
    setComposeError(null);
    // Keep the previous successful output available during a retry.

    try {
      // 提交合成任务（后台异步），随后轮询状态
      const res = await fetch(`/api/project/${id}/compose`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scriptId,
          ...(packagingDirectFilm && effectiveSourceFilmId ? { sourceCompositionId: effectiveSourceFilmId } : {}),
          resolution: config.resolution,
          renderPreset: config.renderPreset,
          aspectRatio: config.aspectRatio,
          ...(config.ctaEnabled && config.ctaText.trim() && { ctaText: config.ctaText.trim() }),
          ...(config.productCard && productCardImages.length > 0 && { productCard: true, productCardImages }),
          ...(config.captionPreset !== "standard" && { captionPreset: config.captionPreset }),
          bgmVolume: config.bgmVolume,
          ...timelineOptions,
          ...(packagingDirectFilm ? { subtitlePosition: "none" } : {}),
          ...(bgm?.path && { bgmPath: bgm.path }),
          // 没上传 BGM 且选了非 none 的配乐情绪 → 自动取一条该情绪的免费 CC 配乐（之前这里漏发，下拉形同虚设）
          ...(!bgm?.path && config.bgm !== "none" && { freeBgm: true, bgmMood: config.bgm }),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.compositionId) throw new Error(data.error || t("errorComposeFailed"));

      setRenderId(data.compositionId);
      refreshProjects();
    } catch (e) {
      setComposeError(e instanceof Error ? e.message : t("errorComposeFailed"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen grid-bg">
      {/* project context strip: name + CLICKABLE step navigation — replaces the legacy
          inline non-clickable stepper this page carried while owned by a parallel session */}
      <ProjectHeader projectName={[projectName || t("defaultProjectName"), versionLabel].filter(Boolean).join(" · ")} />

      <main className="mx-auto max-w-7xl px-4 py-5 sm:px-6">
        {/* page-level load feedback: these states existed but were never rendered,
            leaving an empty timeline with no explanation */}
        {loading && (
          <div className="flex items-center justify-center gap-2 py-20 text-sm text-muted-foreground">
            <LuLoaderCircle className="h-4 w-4 animate-spin" />
            {t("stateLoading")}
          </div>
        )}
        {!loading && loadError && (
          <div className="flex flex-col items-center justify-center gap-3 py-20 text-center">
            <p className="text-sm text-muted-foreground">{loadError}</p>
            <Link href={`/project/${id}/assets`}>
              <Button variant="outline" size="sm">{t("backToAssets")}</Button>
            </Link>
          </div>
        )}
        {!loading && !loadError && (
          <>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-3">
                <Link href={`/project/${id}/assets`} aria-label={t("backToAssets")} title={t("backToAssets")} className={buttonVariants({variant:"outline",size:"icon"})}><LuArrowLeft /></Link>
                <div>
                  <h1 className="text-lg font-semibold">
                    {packagingDirectFilm ? (zh ? "整片后期包装" : "Film post-production") : (zh ? "视频合成" : "Compose video")}
                  </h1>
                  <p className="text-xs text-muted-foreground">
                    {packagingDirectFilm
                      ? (zh ? `基于已生成的连贯整片 · 加配乐 / 商品卡 / 片尾 CTA · ${config.aspectRatio} · ${config.resolution}` : `Packaging continuous film · BGM / overlays / CTA · ${config.aspectRatio} · ${config.resolution}`)
                      : `${t("timelineMeta", { count: clips.length, duration: totalDuration })} · ${zh ? "下次输出" : "Output"} ${config.aspectRatio} · ${config.resolution}`}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {composeDone && outputUrl && <>
                  <DownloadProgressButton
                    url={outputUrl}
                    label={packagingDirty ? (zh ? "下载上一版" : "Download previous") : t("downloadVideo")}
                    locale={locale}
                  />
                  <Link className={buttonVariants({variant:"outline"})} href={exportHref}>{zh ? "导出成片" : "Export"}<LuArrowRight /></Link>
                </>}
                <Button onClick={startCompose} disabled={isComposing || matrixRunning || !ready} className={packagingDirty ? "brand-gradient text-white" : undefined}>
                  {isComposing ? <LuLoaderCircle className="animate-spin"/> : <LuPlay/>}
                  {isComposing
                    ? t("composing")
                    : packagingDirectFilm
                      ? (packagingDirty ? (zh ? "应用新设置生成新版" : "Render updated version") : (zh ? "应用包装生成新版" : "Apply packaging"))
                      : composeDone
                        ? t("composeRedo")
                        : t("composeStart")}
                </Button>
              </div>
            </div>
            {packagingDirty && composeDone && !isComposing && (
              <p role="status" className="mb-3 rounded-xl border border-amber-500/35 bg-amber-500/[0.08] px-3.5 py-2 text-xs text-amber-800 dark:text-amber-200">
                {zh ? "右侧包装设置已修改，点击右上角「应用新设置生成新版」后生效（当前预览与下载为上一版本）。" : "Settings modified — click Render updated version to apply (current preview/download is the previous render)."}
              </p>
            )}
            {missing.length > 0 && <p role="alert" className="mb-3 rounded-lg bg-amber-500/10 p-3 text-sm">
              {zh ? "以下镜头缺少素材，请先补齐" : "Missing media for shots"} · {missing.map(c => c.shotId).join("、")}
              <Link href={`/project/${id}/assets`} className="ml-3 underline">{t("backToAssets")}</Link>
            </p>}
            {draftError && <p role="alert" className="mb-3 text-sm text-destructive">{zh ? "本地草稿不可用，离开页面后设置可能丢失。" : "Draft storage unavailable. Edits may be lost on leaving."}</p>}
            {composeError && <p role="alert" className="mb-3 rounded-lg bg-destructive/10 p-3 text-sm text-destructive">{composeError}</p>}
            {isComposing && <p role="status" className="mb-3 text-sm">{zh ? "正在合成，可离开此页，稍后从最近项目查看进度。" : "Rendering. Return from Recent projects to check progress."}</p>}
            <div className="grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(330px,34%)]">
              <section className="min-w-0 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <h2 className="text-sm font-semibold">
                      {showResult
                        ? (isDirectFilm ? (zh ? "短剧连贯整片预览" : "Continuous film preview") : (zh ? "已合成版本" : "Rendered video"))
                        : (zh ? "原素材预览" : "Source preview") + " · " + active?.shotId}
                    </h2>
                    {showResult && isDirectFilm && (
                      <Badge variant="outline" className="border-emerald-500/40 bg-emerald-500/10 text-xs font-normal text-emerald-700 dark:text-emerald-300">
                        {zh ? "短剧连贯整片" : "Continuous film"}
                      </Badge>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {media && isVideoPath(media) && (
                      <button
                        type="button"
                        onClick={() => {
                          const el = videoPreviewRef.current;
                          if (el && typeof el.requestFullscreen === "function") {
                            void el.requestFullscreen().catch(() => {});
                          }
                        }}
                        className="inline-flex h-7 items-center gap-1 rounded-full border border-border/70 bg-card px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-secondary"
                      >
                        <LuMaximize2 className="h-3 w-3" />
                        {zh ? "全屏观看" : "Fullscreen"}
                      </button>
                    )}
                    {outputUrl && !packagingDirectFilm && <button type="button" className="text-xs underline underline-offset-4" onClick={() => setSelectedShot(showResult ? active.shotId : null)}>
                      {showResult ? zh ? "查看原素材" : "View source" : zh ? "查看成片" : "View render"}
                    </button>}
                  </div>
                </div>
                {packagingDirectFilm && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/[0.06] px-3.5 py-2.5 text-xs text-emerald-800 dark:text-emerald-200">
                    <span>
                      {zh
                        ? "当前为「整片后期包装模式」：右侧可直接给这条连贯整片加背景音乐、商品卡或片尾 CTA，不会覆盖为静态图拼接。如无需加配乐，点右上角「导出成片」即可直接下载。"
                        : "Packaging mode: add BGM, product cards, or a CTA onto your continuous film using the right panel, or click Export to download as-is."}
                    </span>
                  </div>
                )}
                {!packagingDirectFilm && allStaticThumbnails && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/35 bg-amber-500/[0.07] px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-200">
                    <span>
                      {zh
                        ? "当前分镜都是静态关键帧图片，直接在这里合成会变成静态幻灯片。建议先返回「2 素材」点击「一键直出连贯整片」生成动态视频。"
                        : "All shots are currently static images. Return to Assets and click One-click continuous film for real motion video."}
                    </span>
                    <Link href={`/project/${id}/assets`} className="shrink-0 font-medium underline underline-offset-2">
                      {zh ? "返回生成连贯整片 →" : "Back to Assets →"}
                    </Link>
                  </div>
                )}
                <div className="grid h-[clamp(340px,56dvh,640px)] place-items-center overflow-hidden rounded-2xl bg-[#101012] ring-1 ring-black/10 dark:ring-white/10 shadow-xl">
                  {media ? isVideoPath(media) ? <video ref={videoPreviewRef} key={media} controls playsInline preload="auto" src={media} className="size-full min-h-0 object-contain" /> :
                    /* eslint-disable-next-line @next/next/no-img-element -- local source */
                    <img src={media} alt={active.voiceover} className="size-full min-h-0 object-contain" />
                    : <Link href={`/project/${id}/assets`} className="text-sm text-white underline">{t("backToAssets")}</Link>}
                </div>
                <p className="break-words text-sm leading-6 text-muted-foreground">{showResult
                  ? (packagingDirectFilm
                      ? (zh ? "右侧调整配乐或商品卡后，点击右上角「应用包装生成新版」即可叠加上去。" : "Adjust BGM or overlays on the right, then click Apply packaging.")
                      : (zh ? "当前播放已生成的成片，修改设置后需重新合成。" : "Recompose to apply edits to this render."))
                  : active?.voiceover || (zh ? "此镜头没有旁白" : "No narration for this shot")}</p>
                {packagingDirectFilm ? (
                  <details className="rounded-2xl border border-border/70 bg-card/70 px-4 py-3 text-xs">
                    <summary className="cursor-pointer select-none font-medium text-muted-foreground hover:text-foreground">
                      {zh ? `高级：切换回逐镜拼接时间线（${clips.length} 镜，仅实拍混剪或逐镜精修时使用）` : `Advanced: switch to per-shot timeline (${clips.length} shots)`}
                    </summary>
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3">
                      <span className="text-muted-foreground">
                        {zh ? "如果你要放弃整片、改用逐镜分镜素材和转场重新拼接，可切换到逐镜拼接模式。" : "Switch to timeline mode only if you want to re-compose from individual shot assets."}
                      </span>
                      <Button type="button" variant="outline" size="sm" className="text-xs" onClick={() => setComposeSourceMode("timeline")}>
                        {zh ? "切换到逐镜拼接模式" : "Use per-shot timeline"}
                      </Button>
                    </div>
                  </details>
                ) : (
                <>
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold">{t("timelineTitle")}</h2>
                  {isDirectFilm && outputUrl && (
                    <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={() => { setComposeSourceMode("film"); setSelectedShot(null); }}>
                      {zh ? "切回整片后期包装模式" : "Back to whole-film packaging"}
                    </Button>
                  )}
                </div>
                <div className="rounded-2xl border border-border/70 bg-card p-2 shadow-sm space-y-1">
                  {clips.map((clip, index) => {
                    const typeInfo = shotTypeLabels[clip.type];
                    const next = clips[index + 1];
                    return <div key={clip.shotId}>
                      <button type="button" aria-pressed={!showResult && active.shotId === clip.shotId}
                        onClick={() => setSelectedShot(clip.shotId)} className="flex w-full items-center gap-3 rounded-xl border border-transparent p-2 sm:p-3 transition-colors hover:bg-secondary/70 aria-pressed:border-[var(--studio-accent)]/40 aria-pressed:bg-[var(--studio-accent)]/10">
                        <span className="text-xs tabular-nums text-muted-foreground">{String(index + 1).padStart(2,"0")}</span>
                          {/* 缩略图：有已生成的画面就直接预览，否则回退占位图 */}
                          <div className="w-16 sm:w-24 aspect-video bg-secondary rounded-xl shrink-0 overflow-hidden border border-border/30 relative">
                            <div className="absolute inset-0 bg-gradient-to-br from-primary/20 to-primary/5 flex items-center justify-center">
                              <LuPlay className="w-4 h-4 text-primary/60" />
                            </div>
                            {thumbs[clip.shotId] &&
                              (isVideoPath(thumbs[clip.shotId]) ? (
                                <video
                                  src={thumbs[clip.shotId]}
                                  muted
                                  playsInline
                                  preload="metadata"
                                  className="absolute inset-0 w-full h-full object-cover"
                                />
                              ) : (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                  src={thumbs[clip.shotId]}
                                  alt=""
                                  className="absolute inset-0 w-full h-full object-cover"
                                />
                              ))}
                          </div>

                          {/* 信息 */}
                          <div className="flex-1 min-w-0 text-left">
                            <div className="flex flex-wrap items-center gap-2 mb-1">
                              {typeInfo?.labelKey && <Badge className={`${typeInfo.color} h-6 rounded-full border-0 px-2.5 transition-colors text-xs`}>
                                {t(typeInfo.labelKey)}
                              </Badge>}
                              <span className="text-xs text-muted-foreground">{clip.duration}s</span>
                            </div>
                            <p className="text-sm text-foreground truncate">
                              {!thumbs[clip.shotId] ? <span className="text-amber-600">{zh ? "缺少素材" : "Missing media"}</span> : clip.voiceover || (zh ? "无旁白" : "No narration")}
                            </p>
                          </div>


                      </button>
                      {next && !scriptShots[index + 1]?.referenceCut && <label className="flex items-center justify-center gap-2 py-2 text-xs text-muted-foreground">
                        {zh ? "转场" : "Transition"}
                        <select aria-label={(zh ? "转入镜头 " : "Transition into shot ") + next.shotId} className="min-w-0 rounded-full border border-border/70 bg-secondary/60 px-3 py-1.5 font-medium text-foreground transition-colors hover:bg-secondary"
                          value={next.transition} onChange={e => updateTransition(next.shotId, e.target.value)}>
                          <option value="auto">{zh ? "智能衔接" : "Auto continuity"}</option>
                          <option value="direct_concat">{t("transitionDirectConcat")}</option>
                          <option value="ffmpeg_fade">{t("transitionFfmpegFade")}</option>
                        </select>
                      </label>}
                    </div>;
                  })}
                </div>
                </>
                )}
              </section>
              <aside className="min-w-0 space-y-3 lg:sticky lg:top-16 lg:max-h-[calc(100dvh-5rem)] lg:overflow-y-auto lg:pr-1">
                <nav aria-label={t("composeSettings")} className="sticky top-0 z-10 grid grid-cols-4 gap-1 rounded-2xl border border-border/60 bg-secondary p-1">
                  {([["sound",zh ? "声音" : "Audio"],["frame",zh ? "画面" : "Video"],["caption",zh ? "字幕" : "Text"],["more",zh ? "更多" : "More"]] as const).map(([key, title]) =>
                    <button type="button" key={key} aria-pressed={key === panel} onClick={event => { setPanel(key); event.currentTarget.closest("aside")?.scrollTo(0,0); }}
                      className="h-9 rounded-xl text-sm font-medium text-muted-foreground transition-colors hover:text-foreground aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-sm">{title}</button>)}
                </nav>
                <div hidden={panel !== "sound"} className="space-y-3">
            {/* 背景音乐 */}
            <Card className="rounded-xl bg-card py-0 border-border/80">
              <CardContent className="p-4 space-y-4">
                <Label className="text-sm font-medium">{t("bgmSectionLabel")}</Label>
                {!bgm && <Select value={config.bgm} onValueChange={(v) => setConfig((c) => ({ ...c, bgm: v ?? c.bgm }))}>
                  <SelectTrigger className="bg-muted/30 border-border/50 text-xs">
                    {/* Base UI 的 Select.Value 默认显示原始 value，用函数子节点映射为中文标签 */}
                    <SelectValue>
                      {(value: string) => {
                        const o = bgmOptions.find((o) => o.value === value);
                        return o ? t(o.labelKey) : value;
                      }}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {bgmOptions.map((o) => (
                      <SelectItem key={o.value} value={o.value}>
                        {t(o.labelKey)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>}
              {/* 背景音乐（可选，合成时混入并自动压低让位配音） */}
              <div className="flex items-center justify-between p-3 rounded-xl border border-border/40 bg-muted/10">
                <div className="min-w-0">
                  <p className="text-xs font-medium">{t("bgmOptionalTitle")}</p>
                  <p className="text-sm text-foreground truncate">{bgm ? t("bgmSelected", { name: bgm.name }) : t("bgmUploadHint")}</p>
                </div>
                <label className="shrink-0">
                  <input type="file" accept="audio/*" className="hidden" disabled={isComposing || bgmUploading}
                    onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadBgm(f); e.target.value = ""; }} />
                  <span className={`inline-flex items-center h-8 px-3 rounded-xl border border-border/60 text-xs cursor-pointer hover:border-primary/50 ${(isComposing || bgmUploading) ? "opacity-50 pointer-events-none" : ""}`}>
                    {bgmUploading ? t("bgmUploading") : bgm ? t("bgmReplace") : t("bgmUploadCta")}
                  </span>
                </label>
              </div>


                {bgm && <div className="flex items-center gap-2">
                  <audio src={bgm.path} controls preload="metadata" className="h-9 min-w-0 flex-1" />
                  <button type="button" className="text-xs underline" disabled={bgmUploading} onClick={() => { setBgm(null); setConfig(c => ({ ...c, bgm: "none" })); }}>{zh ? "移除" : "Remove"}</button>
                </div>}
                {uploadError && <p role="alert" className="text-xs text-destructive">{uploadError}</p>}
                {(bgm || config.bgm !== "none") && <>
                <div className="space-y-1.5 pt-1">
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>{t("bgmVolumeLabel")}</span>
                    <span className="tabular-nums">{Math.round(config.bgmVolume * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={5}
                    max={40}
                    step={1}
                    value={Math.round(config.bgmVolume * 100)}
                    onChange={(event) => setConfig((c) => ({ ...c, bgmVolume: Number(event.target.value) / 100 }))}
                    className="h-5 w-full cursor-pointer rounded-full accent-[var(--studio-accent)]"
                    aria-label={t("bgmVolumeLabel")}
                  />
                </div>
                {/* 旁白闪避：旁白一响压低 BGM、停顿回升，旁白更清晰 */}
                <div className="flex items-center justify-between pt-1">
                  <span className="text-xs text-muted-foreground">{t("bgmDuckLabel")}</span>
                  <button role="switch" aria-label={t("bgmDuckLabel")} aria-checked={config.bgmDuck}
                    onClick={() => setConfig((c) => ({ ...c, bgmDuck: !c.bgmDuck }))}
                    className={`relative w-10 h-5 rounded-full transition-colors ${config.bgmDuck ? "bg-[var(--studio-accent)]" : "bg-border"}`}
                  >
                    <div className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-transform ${config.bgmDuck ? "translate-x-5" : "translate-x-0.5"}`} />
                  </button>
                </div>
                </>}
              </CardContent>
            </Card>

                </div>
                <div hidden={panel !== "frame"} className="space-y-3">
            {/* 画面设置 */}
            <Card className="rounded-xl bg-card py-0 border-border/80">
              <CardContent className="p-4 space-y-4">
                <Label className="text-sm font-medium">{t("canvasLabel")}</Label>
                {/* Encoding and frame dimensions are independent. */}
                <div className="space-y-2">
                  <span className="text-xs text-muted-foreground">{t("renderQualityLabel")}</span>
                  <div className="grid grid-cols-3 gap-2">
                    {(["fast", "standard", "hd"] as const).map((preset) => (
                      <button
                        key={preset}
                        aria-pressed={config.renderPreset === preset}
                        onClick={() =>
                          setConfig((c) => ({ ...c, renderPreset: preset }))
                        }
                        className={`flex flex-col items-center gap-0.5 rounded-xl py-1.5 text-xs border transition-colors ${
                          config.renderPreset === preset
                            ? "border-[var(--studio-accent)]/50 bg-[var(--studio-accent)]/10 text-foreground"
                            : "border-border/50 bg-muted/20 text-muted-foreground hover:border-primary/40"
                        }`}
                      >
                        <span className="font-medium">{t(`renderPreset_${preset}`)}</span>
                      </button>
                    ))}
                  </div>
                  <p className="text-xs text-muted-foreground">{t(`renderPresetDesc_${config.renderPreset}`)}</p>
                </div>
                {/* 比例 */}
                <div className="space-y-2">
                  <span className="text-xs text-muted-foreground">{t("aspectRatioLabel")}</span>
                  <div className="grid grid-cols-3 gap-2">
                    {(["9:16", "16:9", "1:1"] as const).map((ratio) => (
                      <button
                        key={ratio} aria-pressed={config.aspectRatio === ratio}
                        onClick={() => setConfig((c) => ({ ...c, aspectRatio: ratio }))}
                        className={`h-9 rounded-xl text-xs border transition-colors ${
                          config.aspectRatio === ratio
                            ? "border-[var(--studio-accent)]/50 bg-[var(--studio-accent)]/10 text-foreground"
                            : "border-border/50 bg-muted/20 text-muted-foreground hover:border-primary/40"
                        }`}
                      >
                        {ratio === "9:16" ? t("aspectVertical") : ratio === "16:9" ? t("aspectHorizontal") : t("aspectSquare")}
                      </button>
                    ))}
                  </div>
                </div>
                {/* 分辨率 */}
                <div className="space-y-2">
                  <span className="text-xs text-muted-foreground">{t("resolutionLabel")}</span>
                  <div className="grid grid-cols-2 gap-2">
                    {(["720p", "1080p"] as const).map((res) => (
                      <button
                        key={res}
                        aria-pressed={config.resolution === res}
                        onClick={() => setConfig((c) => ({ ...c, resolution: res }))}
                        className={`h-9 rounded-xl text-xs border transition-colors ${
                          config.resolution === res
                            ? "border-[var(--studio-accent)]/50 bg-[var(--studio-accent)]/10 text-foreground"
                            : "border-border/50 bg-muted/20 text-muted-foreground hover:border-primary/40"
                        }`}
                      >
                        {res}
                      </button>
                    ))}
                  </div>
                </div>
              </CardContent>
            </Card>


                </div>
                <div hidden={panel !== "caption"} className="space-y-3">
            {/* 字幕设置 */}
            <Card className="rounded-xl bg-card py-0 border-border/80">
              <CardContent className="p-4 space-y-4">
                <Label className="text-sm font-medium">{t("subtitleLabel")}</Label>
                {packagingDirectFilm ? (
                  <p className="rounded-xl border border-border/60 bg-secondary/40 px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
                    {zh
                      ? "当前为「整片后期包装模式」：同步中文字幕已在「2 素材」生成连贯整片时直接烧录，避免此处重复叠加双层字幕。如需关闭或重调字幕，请返回素材页重新生成或到导出页使用字幕修订。"
                      : "Subtitles are already burned into your continuous film during Step 2 (Assets) to avoid double-layer text. Return to Assets or use Export Caption Revision to change them."}
                  </p>
                ) : (
                <>
                <div className="grid grid-cols-4 gap-1.5">
                  {(["none", "bottom", "center", "top"] as const).map((pos) => (
                    <button
                      key={pos} aria-pressed={config.subtitlePosition === pos}
                      onClick={() => setConfig((c) => ({ ...c, subtitlePosition: pos }))}
                      className={`h-9 rounded-xl text-xs border transition-colors ${
                        config.subtitlePosition === pos
                          ? "border-[var(--studio-accent)]/50 bg-[var(--studio-accent)]/10 text-foreground"
                          : "border-border/50 bg-muted/20 text-muted-foreground hover:border-primary/40"
                      }`}
                    >
                      {pos === "none" ? (zh ? "无字幕" : "Off") : pos === "bottom" ? t("subtitleBottom") : pos === "center" ? t("subtitleCenter") : t("subtitleTop")}
                    </button>
                  ))}
                </div>
                {config.subtitlePosition !== "none" && (
                <div className="space-y-1.5 pt-1">
                  <span className="text-xs text-muted-foreground">{t("captionStyleLabel")}</span>
                  <div className="grid grid-cols-2 gap-2">
                    {(["standard", "bold", "minimal", "karaoke"] as const).map((preset) => (
                      <button
                        key={preset}
                        aria-pressed={config.captionPreset === preset}
                        onClick={() => setConfig((c) => ({ ...c, captionPreset: preset }))}
                        className={`h-9 rounded-xl text-xs border transition-colors ${
                          config.captionPreset === preset
                            ? "border-[var(--studio-accent)]/50 bg-[var(--studio-accent)]/10 text-foreground"
                            : "border-border/50 bg-muted/20 text-muted-foreground hover:border-primary/40"
                        }`}
                      >
                        {t(`captionPreset_${preset}`)}
                      </button>
                    ))}
                  </div>
                  <p className="text-xs text-muted-foreground">{t(`captionPresetDesc_${config.captionPreset}`)}</p>
                </div>
                )}
                </>
                )}
              </CardContent>
            </Card>

            {/* 带货转化：购买 CTA 片尾 */}
            <Card className="rounded-xl bg-card py-0 border-border/80">
              <CardContent className="p-4 space-y-4">
                <Label className="text-sm font-medium">{t("complianceLabel")}</Label>
                <div className="flex items-center justify-between">
                  <span className="text-xs text-muted-foreground">{t("ctaLabel")}</span>
                  <button role="switch" aria-label={t("ctaLabel")} aria-checked={config.ctaEnabled}
                    onClick={() =>
                      setConfig((c) => {
                        const enabling = !c.ctaEnabled;
                        // 开启且文案为空时，用当前语言的 placeholder 预填，保留一键便利又随语言走
                        return { ...c, ctaEnabled: enabling, ctaText: enabling && !c.ctaText.trim() ? t("ctaPlaceholder") : c.ctaText };
                      })
                    }
                    className={`relative w-10 h-5 rounded-full transition-colors ${config.ctaEnabled ? "bg-[var(--studio-accent)]" : "bg-border"}`}
                  >
                    <div className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-transform ${config.ctaEnabled ? "translate-x-5" : "translate-x-0.5"}`} />
                  </button>
                </div>
                {config.ctaEnabled && (
                  <Input
                    value={config.ctaText}
                    onChange={(e) => setConfig((c) => ({ ...c, ctaText: e.target.value }))}
                    placeholder={t("ctaPlaceholder")}
                    className="bg-muted/30 border-border/50 text-xs"
                  />
                )}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-muted-foreground">
                      {zh ? "商品卡贴片（最多 3 张图）" : "Product card overlay (up to 3 images)"}
                    </span>
                    <button
                      type="button"
                      aria-checked={config.productCard}
                      role="switch"
                      aria-label={t("productCardLabel")}
                      onClick={() =>
                        setConfig((c) => {
                          const nextOn = !c.productCard;
                          const existing = Array.isArray(c.productCardImages) ? c.productCardImages : [];
                          return {
                            ...c,
                            productCard: nextOn,
                            ...(nextOn && existing.length === 0 && projectProductImages.length > 0
                              ? { productCardImages: projectProductImages.slice(0, 3) }
                              : {}),
                          };
                        })
                      }
                      className={`relative w-10 h-5 rounded-full transition-colors ${config.productCard ? "bg-[var(--studio-accent)]" : "bg-border"}`}
                    >
                      <div className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-transform ${config.productCard ? "translate-x-5" : "translate-x-0.5"}`} />
                    </button>
                  </div>
                  {config.productCard && (
                    <div className="space-y-2 rounded-xl border border-border/50 bg-muted/20 p-2.5">
                      <input
                        ref={cardImgInputRef}
                        type="file"
                        accept="image/*"
                        multiple
                        hidden
                        onChange={(e) => {
                          void uploadProductCardImages(e.target.files);
                          e.target.value = "";
                        }}
                      />
                      <div className="grid grid-cols-3 gap-2">
                        {productCardImages.map((src, idx) => (
                          <div key={`${src}-${idx}`} className="group relative aspect-square overflow-hidden rounded-xl border border-border/60 bg-background">
                            {/* eslint-disable-next-line @next/next/no-img-element -- local uploaded product card image */}
                            <img src={src} alt="" className="h-full w-full object-cover" />
                            <button
                              type="button"
                              aria-label={zh ? "移除此图" : "Remove image"}
                              onClick={() =>
                                setConfig((c) => ({
                                  ...c,
                                  productCardImages: (c.productCardImages ?? []).filter((_, i) => i !== idx),
                                }))
                              }
                              className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-black/65 text-white transition hover:bg-destructive"
                            >
                              <LuX className="h-3 w-3" />
                            </button>
                          </div>
                        ))}
                        {productCardImages.length < 3 && (
                          <button
                            type="button"
                            disabled={cardUploading}
                            onClick={() => cardImgInputRef.current?.click()}
                            className="flex aspect-square flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-border/80 bg-background/60 text-muted-foreground transition hover:border-primary/60 hover:text-primary disabled:opacity-50"
                          >
                            {cardUploading ? (
                              <LuLoaderCircle className="h-4 w-4 animate-spin" />
                            ) : (
                              <LuPlus className="h-4 w-4" />
                            )}
                            <span className="text-xs">
                              {cardUploading
                                ? (zh ? "上传中…" : "Uploading…")
                                : (zh ? `放图 (${productCardImages.length}/3)` : `Add (${productCardImages.length}/3)`)}
                            </span>
                          </button>
                        )}
                      </div>
                      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                        <span>
                          {productCardImages.length === 0
                            ? (zh ? "请放入 1–3 张商品/贴片图，合成时展示在左下角" : "Add 1–3 images to show on the bottom-left card")
                            : (zh ? `已选 ${productCardImages.length}/3 张，合成时将并排展示在左下角` : `${productCardImages.length}/3 images will show on the card`)}
                        </span>
                        {projectProductImages.length > 0 && productCardImages.length === 0 && (
                          <button
                            type="button"
                            onClick={() => setConfig((c) => ({ ...c, productCardImages: projectProductImages.slice(0, 3) }))}
                            className="shrink-0 text-primary underline underline-offset-2"
                          >
                            {zh ? "用项目商品图" : "Use project photos"}
                          </button>
                        )}
                      </div>
                      {cardUploadError && <p className="text-xs text-destructive">{cardUploadError}</p>}
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>


                </div>
                <div hidden={panel !== "more"} className="space-y-3">
            {/* style packs: apply a whole look at once; import shared packs / export the current settings */}
            <Card className="rounded-xl bg-card py-0 border-border/80">
              <CardContent className="p-4 space-y-4">
                <Label className="text-sm font-medium">{t("stylePackLabel")}</Label>
                <div className="grid grid-cols-2 gap-2">
                  {BUILTIN_STYLE_PACKS.map((p) => (
                    <button
                      key={p.name}
                      onClick={() => applyStylePack(p)}
                      title={p.description}
                      className="h-9 rounded-xl text-xs border border-border/50 bg-muted/20 text-muted-foreground hover:border-primary/40 hover:text-primary transition-colors px-1 truncate"
                    >
                      {p.name.split(" / ")[0]}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    onClick={() => packFileRef.current?.click()}
                    className="h-8 rounded-xl text-xs border border-border/50 bg-muted/20 text-muted-foreground hover:border-primary/40 transition-colors"
                  >
                    {t("stylePackImport")}
                  </button>
                  <button
                    onClick={exportStylePack}
                    className="h-8 rounded-xl text-xs border border-border/50 bg-muted/20 text-muted-foreground hover:border-primary/40 transition-colors"
                  >
                    {t("stylePackExport")}
                  </button>
                </div>
                <input
                  ref={packFileRef}
                  type="file"
                  accept="application/json,.json"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void importStylePack(f);
                    e.target.value = ""; // allow re-importing the same file
                  }}
                />
                {packNotice && <p className="text-xs text-primary">{packNotice}</p>}
                <p className="text-xs text-muted-foreground">{t("stylePackHint")}</p>
              </CardContent>
            </Card>

              {/* Variant matrix: hook × caption × BGM combos as
                  labeled outputs — same assets, compose-only reruns, zero AI-gen cost */}
              {clips.length > 0 && (
                <div className="rounded-xl border border-border/50 bg-muted/10 p-3 space-y-2">
                  <button
                    type="button"
                    onClick={toggleMatrixOpen}
                    className="w-full flex items-center justify-between text-sm font-medium"
                  >
                    <span>🧪 {t("matrixTitle")}</span>
                    <span className="text-xs text-muted-foreground">{matrixOpen ? "−" : "+"}</span>
                  </button>
                  {matrixOpen && (
                    <div className="space-y-3 text-xs pt-1">
                      <p className="text-muted-foreground leading-relaxed">{t("matrixDesc")}</p>
                      <div>
                        <p className="font-medium mb-1.5">{t("matrixHooks")}</p>
                        <div className="flex flex-wrap gap-1.5">
                          {[{ key: "base", name: t("matrixBaseHook") }, ...hookVariants.map((v) => ({ key: v.hookId, name: v.hookName }))].map((h) => (
                            <button
                              key={h.key}
                              type="button"
                              onClick={() => toggleInSet(setMatrixHooks, h.key)}
                              className={`rounded-full border px-2 py-0.5 transition-colors ${
                                matrixHooks.has(h.key)
                                  ? "border-[var(--studio-accent)]/50 bg-[var(--studio-accent)]/10 text-foreground"
                                  : "border-border/60 text-muted-foreground hover:border-primary/40"
                              }`}
                            >
                              {h.name}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div>
                        <p className="font-medium mb-1.5">{t("matrixCaptions")}</p>
                        <div className="flex flex-wrap gap-1.5">
                          {CAPTION_PRESET_IDS.map((c) => (
                            <button
                              key={c}
                              type="button"
                              onClick={() => toggleInSet(setMatrixCaptions, c)}
                              className={`rounded-full border px-2 py-0.5 transition-colors ${
                                matrixCaptions.has(c)
                                  ? "border-[var(--studio-accent)]/50 bg-[var(--studio-accent)]/10 text-foreground"
                                  : "border-border/60 text-muted-foreground hover:border-primary/40"
                              }`}
                            >
                              {c}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div>
                        <p className="font-medium mb-1.5">{t("matrixBgms")}</p>
                        <div className="flex flex-wrap gap-1.5">
                          {MATRIX_BGM_MOODS.map((b) => (
                            <button
                              key={b}
                              type="button"
                              onClick={() => toggleInSet(setMatrixBgms, b)}
                              className={`rounded-full border px-2 py-0.5 transition-colors ${
                                matrixBgms.has(b)
                                  ? "border-[var(--studio-accent)]/50 bg-[var(--studio-accent)]/10 text-foreground"
                                  : "border-border/60 text-muted-foreground hover:border-primary/40"
                              }`}
                            >
                              {b}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-muted-foreground">{t("matrixCount", { n: matrixCombos.length, max: MATRIX_MAX })}</span>
                        <Button
                          size="sm"
                          className="text-xs"
                          disabled={!ready || matrixRunning || matrixCombos.length === 0 || isComposing}
                          onClick={runMatrix}
                        >
                          {matrixRunning ? (
                            <>
                              <LuLoaderCircle className="animate-spin mr-1 h-3 w-3" />
                              {t("matrixRunning", {
                                done: matrixResults.filter((r) => r.status !== "composing").length,
                                total: matrixResults.length,
                              })}
                            </>
                          ) : (
                            t("matrixRun", { n: matrixCombos.length })
                          )}
                        </Button>
                      </div>
                      {matrixResults.length > 0 && (
                        <div className="space-y-1">
                          {matrixResults.map((r) => (
                            <div key={r.label} className="flex items-center gap-2 truncate">
                              {r.status === "composing" ? (
                                <LuLoaderCircle className="animate-spin h-3 w-3 shrink-0 text-muted-foreground" />
                              ) : r.status === "done" ? (
                                <span className="text-emerald-500 shrink-0">✓</span>
                              ) : (
                                <span className="text-destructive shrink-0">✗</span>
                              )}
                              <span className="truncate text-muted-foreground">{r.label}</span>
                              {r.url && (
                                <a href={r.url} target="_blank" rel="noreferrer" className="text-primary underline shrink-0">
                                  {t("matrixView")}
                                </a>
                              )}
                            </div>
                          ))}
                          <p className="text-xs text-muted-foreground pt-1">{t("matrixExportHint")}</p>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

                </div>
              </aside>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
