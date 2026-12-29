"use client";

/* eslint-disable @next/next/no-img-element */
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  ChevronLeft,
  CircleHelp,
  ChevronDown,
  ChevronUp,
  Sparkles,
  ExternalLink,
  Film,
  ImagePlus,
  Loader2,
  Maximize2,
  RefreshCw,
  Settings2,
  Upload,
  Wand2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { TemplatePoster } from "@/components/templates/template-poster";
import { DownloadProgressButton } from "@/components/download-progress-button";
import {
  compileTemplatePrompt,
  isR2VCapableModel,
  resolutionDimensions,
  type InspirationTemplate,
  type TemplateResolution,
} from "@/lib/inspiration-templates";
import { ModelAccessDialog } from "@/components/creation-models";
import {
  formatQuotaYuan,
  formatResolutionLabel,
  getVideoModelSpec,
  pickSupportedDuration,
  pickSupportedResolution,
} from "@/lib/randian";
import { isProviderReady, useSettingsStore } from "@/lib/stores/settings-store";
import { useDraftStore } from "@/lib/stores/draft-store";
import { useProductLibraryStore } from "@/lib/stores/product-library-store";
import { useCharacterStore } from "@/lib/stores/project-store";
import { useRecentProjects } from "@/components/recent-projects";
import { useLocale, useT } from "@/lib/i18n";
import styles from "@/app/templates/templates-plaza.module.css";

interface SlotState {
  previewUrl?: string;
  file?: File;
  remoteUrl?: string;
}

interface TemplateRemixStudioProps {
  mobile?: boolean;
  template: InspirationTemplate;
  onBack: () => void;
  onSwitchTemplate: () => void;
}

function formatClock(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

export function TemplateRemixStudio({
  mobile = false,
  template,
  onBack,
  onSwitchTemplate,
}: TemplateRemixStudioProps) {
  const t = useT("templates");
  const locale = useLocale();
  const common = useT("common");
  const [help, setHelp] = useState(false);
  const router = useRouter();
  const { providers, defaultVideoModel, setDefaultVideoModel, account } = useSettingsStore();
  const [accessOpen, setAccessOpen] = useState(false);
  const start = useT("start");
  const token = account?.tokens.find(item => item.id === account.selected);
  const { products } = useProductLibraryStore();
  const { characters } = useCharacterStore();
  const { refreshProjects } = useRecentProjects();
  const savedDraft = useDraftStore((s) => s.remixDrafts[template.id]);
  const patchRemixDraft = useDraftStore((s) => s.patchRemixDraft);
  const resetRemixDraft = useDraftStore((s) => s.resetRemixDraft);

  const buildDefaultSlots = (): Record<string, SlotState> => {
    const init: Record<string, SlotState> = {};
    for (const slot of template.slots) {
      if (slot.defaultImageUrl) {
        init[slot.key] = {
          previewUrl: slot.defaultImageUrl,
          remoteUrl: slot.defaultImageUrl,
        };
      }
    }
    return init;
  };

  // Per-slot image state initialized from saved draft (falling back to template defaults)
  const [slotStates, setSlotStates] = useState<Record<string, SlotState>>(() => {
    const init = buildDefaultSlots();
    const persisted = useDraftStore.getState().remixDrafts[template.id];
    if (persisted?.slotImages) {
      for (const slot of template.slots) {
        if (!(slot.key in persisted.slotImages)) continue;
        const val = persisted.slotImages[slot.key];
        if (val === null) {
          delete init[slot.key];
        } else if (typeof val === "string" && val.trim()) {
          init[slot.key] = { previewUrl: val, remoteUrl: val };
        }
      }
    }
    return init;
  });

  const [resolution, setResolution] = useState<TemplateResolution>(
    () => useDraftStore.getState().remixDrafts[template.id]?.resolution ?? template.defaultResolution,
  );
  const [durationSec, setDurationSec] = useState<number>(
    () => useDraftStore.getState().remixDrafts[template.id]?.durationSec ?? template.durationSec,
  );
  const [productName, setProductName] = useState(
    () => useDraftStore.getState().remixDrafts[template.id]?.productName ?? "",
  );
  const [sellingPoints, setSellingPoints] = useState(
    () => useDraftStore.getState().remixDrafts[template.id]?.sellingPoints ?? "",
  );
  const [customPrompt, setCustomPrompt] = useState(
    () => useDraftStore.getState().remixDrafts[template.id]?.customPrompt ?? "",
  );
  const [customRefVideoUrl, setCustomRefVideoUrl] = useState(
    () => useDraftStore.getState().remixDrafts[template.id]?.customRefVideoUrl ?? template.previewVideoUrl ?? "",
  );
  const [showAdvanced, setShowAdvanced] = useState(() => {
    const d = useDraftStore.getState().remixDrafts[template.id];
    return Boolean(d?.productName || d?.sellingPoints || d?.customPrompt);
  });

  const [isGenerating, setIsGenerating] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ url: string; projectId: string } | null>(
    () => useDraftStore.getState().remixDrafts[template.id]?.result ?? null,
  );
  const [uploadingRefVideo, setUploadingRefVideo] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<{ url: string; label: string } | null>(null);

  const fileInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const refVideoInputRef = useRef<HTMLInputElement>(null);
  const pendingSlotUploads = useRef<Record<string, Promise<string | undefined>>>({});
  const slotUploadVersion = useRef<Record<string, number>>({});

  // /api/ai/video authorizes exact IDs against the selected Randian token.
  // Never synthesize a sibling endpoint or substitute a different paid model.
  const modelOptions = account?.selected ? account.catalog.video.filter(isR2VCapableModel) : [];
  const activeModel = modelOptions.includes(defaultVideoModel) && isProviderReady("randian", providers.randian)
    ? { provider: "randian", model: defaultVideoModel, apiKey: providers.randian.apiKey, baseUrl: providers.randian.baseUrl }
    : null;
  const modelSpec = useMemo(
    () => getVideoModelSpec(activeModel?.model ?? "", account?.videoSpecs),
    [activeModel?.model, account?.videoSpecs],
  );
  const effectiveResolution = pickSupportedResolution(resolution, modelSpec) as TemplateResolution;
  const effectiveDuration = pickSupportedDuration(durationSec, modelSpec);
  const canAttachRefVideo =
    Boolean(activeModel && /^doubao-seedance/i.test(activeModel.model)) &&
    /^https?:\/\//i.test(customRefVideoUrl.trim());
  const chooseModel = () => {
    if (!modelOptions.length) setAccessOpen(true);
    else {
      const picker = videoSelect.current;
      picker?.scrollIntoView({ block: "center" });
      picker?.focus();
    }
  };
  const videoSelect = useRef<HTMLSelectElement>(null);

  const compiled = useMemo(() => {
    const map: Record<string, string | undefined> = {};
    for (const slot of template.slots) {
      const s = slotStates[slot.key];
      map[slot.key] = s?.remoteUrl || s?.previewUrl;
    }
    return compileTemplatePrompt(template, map, {
      productName,
      sellingPoints,
      customPrompt,
      referenceVideoUrl: customRefVideoUrl,
      includeReferenceVideo: canAttachRefVideo,
    });
  }, [template, slotStates, productName, sellingPoints, customPrompt, customRefVideoUrl, canAttachRefVideo]);

  const missingRequiredSlots = useMemo(
    () =>
      template.slots.filter((slot) => {
        if (!slot.required) return false;
        const s = slotStates[slot.key];
        return !s?.previewUrl && !s?.remoteUrl;
      }),
    [template.slots, slotStates],
  );

  // Large camera uploads should be released when a slot is replaced or the editor closes.
  const previews = useRef(new Map<string, string>());
  useEffect(() => {
    const urls = previews.current;
    return () => urls.forEach((url) => URL.revokeObjectURL(url));
  }, []);

  useEffect(() => {
    if (!lightboxImage) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLightboxImage(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightboxImage]);

  const releasePreview = (key: string) => {
    const url = previews.current.get(key);
    if (url) URL.revokeObjectURL(url);
    previews.current.delete(key);
  };

  const setSlotFile = (slotKey: string, file: File) => {
    releasePreview(slotKey);
    const url = URL.createObjectURL(file);
    previews.current.set(slotKey, url);
    const version = (slotUploadVersion.current[slotKey] ?? 0) + 1;
    slotUploadVersion.current[slotKey] = version;
    setSlotStates((prev) => ({ ...prev, [slotKey]: { file, previewUrl: url } }));

    // Upload immediately to durable template storage so leaving/re-entering never loses the photo.
    const uploadPromise = (async () => {
      try {
        const fd = new FormData();
        fd.append("file", file);
        const res = await fetch("/api/templates/upload", { method: "POST", body: fd });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || typeof data.path !== "string") return undefined;
        if (slotUploadVersion.current[slotKey] !== version) return undefined;
        patchRemixDraft(template.id, { slotImages: { [slotKey]: data.path } });
        setSlotStates((prev) => {
          const cur = prev[slotKey];
          if (!cur || cur.file !== file) return prev;
          return { ...prev, [slotKey]: { previewUrl: data.path, remoteUrl: data.path } };
        });
        releasePreview(slotKey);
        return data.path as string;
      } catch {
        return undefined;
      } finally {
        if (slotUploadVersion.current[slotKey] === version) {
          delete pendingSlotUploads.current[slotKey];
        }
      }
    })();
    pendingSlotUploads.current[slotKey] = uploadPromise;
  };

  const setSlotPresetImage = (slotKey: string, url: string, autoName?: string) => {
    slotUploadVersion.current[slotKey] = (slotUploadVersion.current[slotKey] ?? 0) + 1;
    delete pendingSlotUploads.current[slotKey];
    releasePreview(slotKey);
    setSlotStates((prev) => ({ ...prev, [slotKey]: { previewUrl: url, remoteUrl: url } }));
    patchRemixDraft(template.id, {
      slotImages: { [slotKey]: url },
      ...(autoName && !productName.trim() ? { productName: autoName } : {}),
    });
    if (autoName && !productName.trim()) {
      setProductName(autoName);
    }
  };

  const clearSlot = (slotKey: string) => {
    slotUploadVersion.current[slotKey] = (slotUploadVersion.current[slotKey] ?? 0) + 1;
    delete pendingSlotUploads.current[slotKey];
    releasePreview(slotKey);
    setSlotStates((prev) => {
      const next = { ...prev };
      delete next[slotKey];
      return next;
    });
    patchRemixDraft(template.id, { slotImages: { [slotKey]: null } });
  };

  const handleResetDraft = () => {
    for (const slot of template.slots) {
      slotUploadVersion.current[slot.key] = (slotUploadVersion.current[slot.key] ?? 0) + 1;
      delete pendingSlotUploads.current[slot.key];
      releasePreview(slot.key);
    }
    resetRemixDraft(template.id);
    setSlotStates(buildDefaultSlots());
    setResolution(template.defaultResolution);
    setDurationSec(template.durationSec);
    setProductName("");
    setSellingPoints("");
    setCustomPrompt("");
    setCustomRefVideoUrl(template.previewVideoUrl ?? "");
    setResult(null);
    setError("");
  };

  const handleUploadCustomRefVideo = async (file: File) => {
    setUploadingRefVideo(true);
    setError("");
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/templates/upload", { method: "POST", body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || t("uploadFailed"));
      setCustomRefVideoUrl(data.path);
      patchRemixDraft(template.id, { customRefVideoUrl: data.path });
    } catch (err) {
      setError(err instanceof Error ? err.message : t("uploadFailed"));
    } finally {
      setUploadingRefVideo(false);
    }
  };

  /** Upload any local/blob/example slot image into project storage so remote providers can consume it. */
  const resolveSlotUploads = async (projectId: string): Promise<Record<string, string | undefined>> => {
    const resolved: Record<string, string | undefined> = {};
    for (const slot of template.slots) {
      const pending = pendingSlotUploads.current[slot.key];
      if (pending) {
        const persistedPath = await pending;
        if (persistedPath) {
          resolved[slot.key] = persistedPath;
          continue;
        }
      }
      const state = slotStates[slot.key];
      if (!state) continue;

      if (state.file) {
        const fd = new FormData();
        fd.append("projectId", projectId);
        fd.append("files", state.file);
        const up = await fetch("/api/upload", { method: "POST", body: fd });
        const upData = await up.json().catch(() => ({}));
        if (!up.ok || !upData.paths?.[0]) {
          throw new Error(upData.error || t("uploadFailed"));
        }
        resolved[slot.key] = upData.paths[0];
        continue;
      }

      const rawUrl = state.remoteUrl || state.previewUrl;
      if (!rawUrl) continue;
      if (/^(https?:\/\/|data:|\/api\/files\/)/i.test(rawUrl)) {
        resolved[slot.key] = rawUrl;
        continue;
      }

      // Local static asset (e.g. /examples/tissue.png) or blob URL -> fetch & upload into project folder
      const imgRes = await fetch(rawUrl);
      if (!imgRes.ok) throw new Error(t("uploadFailed"));
      const blob = await imgRes.blob();
      const ext = blob.type.includes("png") ? "png" : blob.type.includes("webp") ? "webp" : "jpg";
      const file = new File([blob], `${slot.key}.${ext}`, { type: blob.type || "image/png" });
      const fd = new FormData();
      fd.append("projectId", projectId);
      fd.append("files", file);
      const up = await fetch("/api/upload", { method: "POST", body: fd });
      const upData = await up.json().catch(() => ({}));
      if (!up.ok || !upData.paths?.[0]) throw new Error(upData.error || t("uploadFailed"));
      resolved[slot.key] = upData.paths[0];
    }
    return resolved;
  };

  const handleGenerate = async () => {
    if (isGenerating) return;
    if (!activeModel) {
      setError(t("noR2VModel"));
      return;
    }
    if (missingRequiredSlots.length > 0) {
      setError(
        t("missingRequiredSlots", {
          slots: missingRequiredSlots.map((s) => (locale === "en" ? s.labelEn : s.label)).join("、"),
        }),
      );
      return;
    }

    setIsGenerating(true);
    setError("");
    setResult(null);
    setStatusMessage(t("stageCreateProject"));

    let createdProjectId: string | null = null;
    try {
      const templateTitle = locale === "en" ? template.titleEn : template.title;
      const customProduct = productName.trim();
      const displayProduct = customProduct || templateTitle;
      const projectTitle = customProduct && customProduct !== templateTitle
        ? `${templateTitle} · ${customProduct}`
        : templateTitle;
      const projRes = await fetch("/api/project", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: projectTitle,
          productName: displayProduct,
          productDescription: sellingPoints.trim() || template.subtitle,
          productImages: [],
          sourceType: "clone",
          ...(customRefVideoUrl ? { sourceVideoUrl: customRefVideoUrl } : {}),
        }),
      });
      if (!projRes.ok) {
        const d = await projRes.json().catch(() => ({}));
        throw new Error(d.error || t("createProjectFailed"));
      }
      const project = await projRes.json();
      createdProjectId = project.id;

      setStatusMessage(t("stageUploadSlots"));
      const uploadedMap = await resolveSlotUploads(project.id);
      const finalCompiled = compileTemplatePrompt(template, uploadedMap, {
        productName: displayProduct,
        sellingPoints,
        customPrompt,
        referenceVideoUrl: customRefVideoUrl,
        includeReferenceVideo: canAttachRefVideo,
      });

      if (finalCompiled.referenceImageUrls.length > 0) {
        await fetch(`/api/project/${project.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ productImages: finalCompiled.referenceImageUrls }),
        });
      }

      setStatusMessage(t("stageGeneratingVideo", { model: activeModel.model }));
      const dims = resolutionDimensions(effectiveResolution, template.aspectRatio);
      const genRes = await fetch("/api/ai/video", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: activeModel.provider,
          model: activeModel.model,
          apiKey: activeModel.apiKey,
          baseUrl: activeModel.baseUrl,
          purpose: "replicate",
          mode:
            finalCompiled.referenceVideoUrls.length > 0
              ? "video-to-video"
              : finalCompiled.referenceImageUrls.length > 0
                ? "image-to-video"
                : "text-to-video",
          prompt: finalCompiled.prompt,
          ...(finalCompiled.referenceVideoUrls.length > 0 && {
            referenceVideoUrls: finalCompiled.referenceVideoUrls,
          }),
          ...(finalCompiled.referenceImageUrls.length > 0 && {
            referenceImageUrls: finalCompiled.referenceImageUrls,
          }),
          projectId: project.id,
          options: {
            width: dims.width,
            height: dims.height,
            resolution: effectiveResolution,
            duration: effectiveDuration,
            audioEnabled: true,
          },
        }),
      });
      const genData = await genRes.json().catch(() => ({}));
      if (!genRes.ok) {
        // Clean up empty orphan project when the request was terminally rejected before billing/running
        if (createdProjectId && (genData.terminal === true || [400, 401, 402, 403, 422].includes(genRes.status))) {
          await fetch(`/api/project/${createdProjectId}`, { method: "DELETE" }).catch(() => {});
          createdProjectId = null;
          refreshProjects();
        }
        throw new Error(genData.error || t("generateFailed"));
      }

      const finalUrl = genData.url || genData.videoUrls?.[0];
      if (!finalUrl) {
        throw new Error(t("generateNoVideo"));
      }
      const nextResult = { url: finalUrl, projectId: project.id };
      setResult(nextResult);
      patchRemixDraft(template.id, { result: nextResult });
      refreshProjects();
      window.dispatchEvent(new Event("randian:refresh-quota"));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("generateFailed"));
    } finally {
      setIsGenerating(false);
      setStatusMessage("");
    }
  };

  /** Hand off to full storyboard workflow (/project/[id]/script) for users wanting TTS + captions + multi-shot editing */
  const handleOpenStoryboard = async () => {
    try {
      setStatusMessage(t("stageCreateProject"));
      const displayProduct = productName.trim() || (locale === "en" ? template.titleEn : template.title);
      const projRes = await fetch("/api/project", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: `${locale === "en" ? template.titleEn : template.title} · ${displayProduct}`,
          productName: displayProduct,
          productDescription: [template.subtitle, sellingPoints.trim()].filter(Boolean).join("；"),
          productImages: [],
          sourceType: "upload",
        }),
      });
      if (!projRes.ok) throw new Error(t("createProjectFailed"));
      const project = await projRes.json();
      const uploadedMap = await resolveSlotUploads(project.id);
      const imgs = Object.values(uploadedMap).filter((u): u is string => Boolean(u));
      if (imgs.length > 0) {
        await fetch(`/api/project/${project.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ productImages: imgs }),
        });
      }
      router.push(`/project/${project.id}/script`);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("createProjectFailed"));
    } finally {
      setStatusMessage("");
    }
  };

  return (
    <div className={mobile ? styles.mobileStudio : undefined}>
      <ModelAccessDialog open={accessOpen} onClose={() => setAccessOpen(false)} />
      {mobile ? (
        <header className={styles.mobileHeader}>
          <button aria-label={common("back")} onClick={onBack}><ChevronLeft /></button>
          <h1>{t("remixHeaderTitle")}</h1>
          <button aria-label={t("templateInfo")} aria-expanded={help} onClick={() => setHelp(!help)}>
            <CircleHelp size={19} />
          </button>
        </header>
      ) : (
      <div className={styles.remixHeader}>
        <div className="flex items-center gap-3">
          <Button type="button" variant="outline" size="sm" onClick={onBack}>
            <ArrowLeft size={15} className="mr-1" />
            {t("backToPlaza")}
          </Button>
          <div>
            <h1 className="text-base font-bold leading-tight">
              {t("remixHeaderTitle")} · {locale === "en" ? template.titleEn : template.title}
            </h1>
            <p className="text-xs text-muted-foreground">
              {locale === "en" ? template.subtitleEn : template.subtitle}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {savedDraft && (
            <Button type="button" variant="ghost" size="sm" disabled={isGenerating} onClick={handleResetDraft}>
              {t("resetDraft")}
            </Button>
          )}
          <Button type="button" variant="secondary" size="sm" onClick={onSwitchTemplate}>
            <RefreshCw size={14} className="mr-1.5" />
            {t("switchTemplate")}
          </Button>
        </div>
      </div>
      )}
      {help && <p className="mb-3 rounded-xl bg-muted p-3 text-sm">{t("remixHelp")}</p>}
      <section className={styles.modelControl}>
        <div>
          <label htmlFor="remix-video-model">{t("videoModelLabel")}</label>
          <button disabled={isGenerating} onClick={() => setAccessOpen(true)}>
            <Settings2 size={14} />{token?.name || (account ? start("accountModels") : t("signInRandian"))}
            {formatQuotaYuan(account?.quota) && <strong>{formatQuotaYuan(account?.quota)}</strong>}
          </button>
        </div>
        {modelOptions.length ? (
          <>
            <select id="remix-video-model" ref={videoSelect} disabled={isGenerating}
              value={activeModel?.model ?? ""} onChange={e => setDefaultVideoModel(e.target.value)}>
              {!activeModel && <option value="" disabled>{t("chooseVideo")}</option>}
              {modelOptions.map(id => <option key={id} value={id}>{id}</option>)}
            </select>
            <p>
              {activeModel && (
                <>
                  {locale === "zh" ? "支持分辨率：" : "Resolutions: "}
                  {modelSpec.resolutions.map(formatResolutionLabel).join(" / ")}
                  {" · "}
                  {locale === "zh" ? "时长：" : "Durations: "}
                  {modelSpec.durations.length > 1
                    ? `${modelSpec.durations[0]}–${modelSpec.durations[modelSpec.durations.length - 1]}s`
                    : `${modelSpec.durations[0]}s`}
                  {" · "}
                </>
              )}
              {account?.fallback ? start("fallbackCatalog") : start("modelCharge")}
            </p>
          </>
        ) : <p>{account ? t("tokenNoVideo") : t("connectVideo")}</p>}
      </section>
      <div className={styles.remixLayout}>
        {/* Left: Reference Video Template Preview + Advanced Prompt */}
        <div className="space-y-4">
          <div className={styles.remixVideoBox}>
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <span className="text-sm font-semibold flex items-center gap-1.5">
                <Film size={15} />
                {t("videoTemplateLabel")}
              </span>
              {mobile ? (
                <button className={styles.changeTemplate} onClick={onSwitchTemplate}>{t("switchTemplate")}</button>
              ) : (
                <span className="font-mono text-xs text-muted-foreground">{t("durationLabel")} · {formatClock(effectiveDuration)}</span>
              )}
            </div>

            <div className={styles.remixVideoFrame}>
              <TemplatePoster
                template={{
                  ...template,
                  previewVideoUrl: customRefVideoUrl || template.previewVideoUrl,
                }}
                locale={locale}
                playVideo={Boolean(customRefVideoUrl || template.previewVideoUrl)}
                controls
              />
            </div>

            <div className={mobile ? styles.mobileVideoOptions : "mt-3 flex flex-wrap items-center justify-between gap-2"}>
              <div className="flex flex-wrap gap-1.5">
                {(locale === "en" ? template.tagsEn : template.tags).slice(0, 4).map((tag) => (
                  <Badge key={tag} variant="secondary" className="text-[11px]">
                    {tag}
                  </Badge>
                ))}
              </div>
              <input
                ref={refVideoInputRef}
                type="file"
                accept="video/mp4,video/webm,video/quicktime"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleUploadCustomRefVideo(f);
                  e.target.value = "";
                }}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={uploadingRefVideo}
                onClick={() => refVideoInputRef.current?.click()}
              >
                <Upload size={13} className="mr-1" />
                {uploadingRefVideo ? t("uploading") : t("replaceRefVideo")}
              </Button>
            </div>

            {(!mobile || showAdvanced) && customRefVideoUrl && !canAttachRefVideo && (
              <p className="mt-2 text-[11px] text-muted-foreground leading-relaxed">
                {t("localVideoFallbackNote")}
              </p>
            )}
          </div>

          {/* Product Info & Prompt Fine-tuning */}
          <div className={`${styles.fineTune} rounded-2xl border border-border bg-card p-4`}>
            <button
              type="button"
              aria-expanded={showAdvanced}
              onClick={() => setShowAdvanced((v) => !v)}
              className="flex w-full items-center justify-between text-left text-sm font-semibold"
            >
              <span>{t("advancedSettings")}</span>
              {showAdvanced ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
            </button>

            <div hidden={mobile && !showAdvanced} className="mt-3 space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-muted-foreground">
                  {t("productNameLabel")}
                </label>
                <Input
                  value={productName}
                  onChange={(e) => {
                    const v = e.target.value;
                    setProductName(v);
                    patchRemixDraft(template.id, { productName: v });
                  }}
                  placeholder={t("productNamePlaceholder")}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-muted-foreground">
                  {t("sellingPointsLabel")}
                </label>
                <Input
                  value={sellingPoints}
                  onChange={(e) => {
                    const v = e.target.value;
                    setSellingPoints(v);
                    patchRemixDraft(template.id, { sellingPoints: v });
                  }}
                  placeholder={t("sellingPointsPlaceholder")}
                />
              </div>

              {showAdvanced && (
                <>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-muted-foreground">
                      {t("customPromptLabel")}
                    </label>
                    <Textarea
                      rows={4}
                      value={customPrompt || template.promptTemplate}
                      onChange={(e) => {
                        const v = e.target.value;
                        setCustomPrompt(v);
                        patchRemixDraft(template.id, { customPrompt: v });
                      }}
                      className="text-xs leading-relaxed"
                    />
                  </div>
                  <div className="rounded-lg bg-muted/60 p-2.5">
                    <div className="mb-1 text-[11px] font-semibold text-muted-foreground">
                      {t("compiledPromptPreview")}
                    </div>
                    <p className="text-[11px] leading-relaxed text-foreground/90">
                      {compiled.prompt}
                    </p>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Right: Named Replaceable Asset Slots (Screenshot 3 core interaction) */}
        <div>
          <div hidden={mobile} className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <h2 className="shrink-0 whitespace-nowrap text-sm font-bold">{t("slotsSectionTitle")}</h2>
            <span className="text-xs text-muted-foreground">{t("slotsSectionHint")}</span>
          </div>

          <div className={styles.slotGrid} data-single={template.slots.length === 1 || undefined}>
          {template.slots.map((slot) => {
            const state = slotStates[slot.key];
            const isActor = slot.role === "actor_identity" || slot.role === "actor_secondary";
            const isProduct = slot.role === "product_hero";

            return (
              <div key={slot.key} className={styles.slotCard}>
                <div className={styles.slotHeader}>
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate text-sm font-semibold">
                      {locale === "en" ? slot.labelEn : slot.label}
                    </span>
                    <Badge
                      variant={slot.required ? "default" : "secondary"}
                      className="shrink-0 text-[10px]"
                    >
                      {slot.required ? t("slotRequired") : t("slotOptional")}
                    </Badge>
                  </div>

                  {/* Quick pickers from existing Product Library / Presenter Library */}
                  <div className="flex flex-wrap gap-1.5">
                    {isProduct && products.length > 0 && (
                      <select
                        aria-label={t("pickFromProducts")}
                        defaultValue=""
                        onChange={(e) => {
                          const p = products.find((item) => item.id === e.target.value);
                          if (p?.images?.[0]) setSlotPresetImage(slot.key, p.images[0], p.name);
                          e.target.value = "";
                        }}
                        className="h-7 max-w-[132px] truncate rounded-md border border-border bg-background px-2 text-[11px] text-muted-foreground"
                      >
                        <option value="" disabled>
                          {t("pickFromProducts")}
                        </option>
                        {products.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    )}

                    {isActor && characters.length > 0 && (
                      <select
                        aria-label={t("pickFromPresenters")}
                        defaultValue=""
                        onChange={(e) => {
                          const c = characters.find((item) => item.id === e.target.value);
                          if (c?.referenceImages?.[0]) {
                            setSlotPresetImage(slot.key, c.referenceImages[0]);
                          }
                          e.target.value = "";
                        }}
                        className="h-7 max-w-[132px] truncate rounded-md border border-border bg-background px-2 text-[11px] text-muted-foreground"
                      >
                        <option value="" disabled>
                          {t("pickFromPresenters")}
                        </option>
                        {characters.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                </div>

                <input
                  ref={(el) => {
                    fileInputRefs.current[slot.key] = el;
                  }}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif,image/bmp"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) setSlotFile(slot.key, f);
                    e.target.value = "";
                  }}
                />

                <div
                  className={`${styles.slotDrop}${state?.previewUrl ? ` ${styles.slotDropFilled}` : ""}`}
                  onClick={() => fileInputRefs.current[slot.key]?.click()}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    const f = e.dataTransfer.files?.[0];
                    if (f && f.type.startsWith("image/")) setSlotFile(slot.key, f);
                  }}
                  role="button"
                  aria-label={locale === "en" ? slot.labelEn : slot.label}
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
                      e.preventDefault();
                      fileInputRefs.current[slot.key]?.click();
                    }
                  }}
                >
                  {state?.previewUrl ? (
                    <div
                      className={styles.slotPreviewBox}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <img
                        src={state.previewUrl}
                        alt={locale === "en" ? slot.labelEn : slot.label}
                        onClick={() =>
                          setLightboxImage({
                            url: state.previewUrl!,
                            label: locale === "en" ? slot.labelEn : slot.label,
                          })
                        }
                        className="cursor-zoom-in"
                      />
                      <div className={styles.slotOverlayBar}>
                        <button
                          type="button"
                          onClick={() => fileInputRefs.current[slot.key]?.click()}
                          className={styles.slotOverlayBtn}
                        >
                          <Upload size={12} />
                          <span>{locale === "zh" ? "更换" : "Replace"}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setLightboxImage({
                              url: state.previewUrl!,
                              label: locale === "en" ? slot.labelEn : slot.label,
                            })
                          }
                          aria-label={locale === "zh" ? "查看大图" : "Preview image"}
                          title={locale === "zh" ? "查看大图" : "Preview image"}
                          className={styles.slotOverlayIconBtn}
                        >
                          <Maximize2 size={12} />
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() => clearSlot(slot.key)}
                        aria-label={t("removeImage")}
                        className={styles.slotClearBtn}
                      >
                        <X size={13} />
                      </button>
                    </div>
                  ) : (
                    <div className="flex flex-col items-center gap-1.5 px-3 text-center">
                      <ImagePlus size={22} className="text-muted-foreground" />
                      <span className="text-xs font-medium">{t("clickOrDropImage")}</span>
                      <span className="line-clamp-2 text-[11px] text-muted-foreground">
                        {locale === "en" ? slot.hintEn : slot.hint}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
          </div>

          {mobile && (
            <div className={styles.mobileOptions}>
              <label>{t("durationLabel")}
                <select value={effectiveDuration} onChange={e => {
                  const v = Number(e.target.value);
                  setDurationSec(v);
                  patchRemixDraft(template.id, { durationSec: v });
                }}>
                  {modelSpec.durations.map(sec => (
                    <option key={sec} value={sec}>{sec}s</option>
                  ))}
                </select>
              </label>
              <button onClick={() => refVideoInputRef.current?.click()} disabled={uploadingRefVideo}>
                <Upload size={14} />{uploadingRefVideo ? t("uploading") : t("replaceRefVideo")}
              </button>
              {savedDraft && (
                <button type="button" disabled={isGenerating} onClick={handleResetDraft}>
                  {t("resetDraft")}
                </button>
              )}
            </div>
          )}
          {error && (
            <div className="mt-3 rounded-xl border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive">
              {error}
            </div>
          )}

          {statusMessage && (
            <div className="mt-3 flex items-center gap-2 rounded-xl border border-border bg-muted/60 px-3.5 py-2.5 text-xs text-foreground">
              <Loader2 size={14} className="animate-spin" />
              <span>{statusMessage}</span>
            </div>
          )}

          {/* Result Preview Card */}
          {result && (
            <div className="mt-4 rounded-2xl border border-emerald-500/40 bg-card p-4">
              <div className="mb-3 flex items-center justify-between gap-2">
                <span className="text-sm font-bold text-emerald-600 dark:text-emerald-400">
                  {t("generateSuccessTitle")}
                </span>
                <div className="flex items-center gap-2">
                  <DownloadProgressButton
                    url={result.url}
                    fileName={`${template.id}.mp4`}
                    label={t("downloadVideo")}
                    locale={locale}
                    size="sm"
                  />
                  <Link
                    href={`/project/${result.projectId}/export`}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground"
                  >
                    <ExternalLink size={13} />
                    {t("openExportPage")}
                  </Link>
                </div>
              </div>
              <div className="flex justify-center rounded-xl bg-zinc-950/90 p-2">
                <video
                  src={result.url}
                  controls
                  playsInline
                  className="max-h-[460px] w-auto max-w-full rounded-lg bg-black"
                />
              </div>
            </div>
          )}

          {mobile && (
            <Button variant="outline" className="mt-3 w-full" disabled={isGenerating} onClick={handleOpenStoryboard}>
              <Wand2 size={15} />{t("handoffStoryboard")}
            </Button>
          )}
          <div className={styles.remixFooterBar}>
            <select
              aria-label={t("resolutionLabel")}
              value={effectiveResolution}
              onChange={(e) => {
                const v = e.target.value as TemplateResolution;
                setResolution(v);
                patchRemixDraft(template.id, { resolution: v });
              }}
              className={styles.selectPill}
            >
              {modelSpec.resolutions.map((res) => (
                <option key={res} value={res}>
                  {formatResolutionLabel(res)}
                </option>
              ))}
            </select>

            {!mobile && <select
              aria-label={t("durationLabel")}
              value={effectiveDuration}
              onChange={(e) => {
                const v = Number(e.target.value);
                setDurationSec(v);
                patchRemixDraft(template.id, { durationSec: v });
              }}
              className={styles.selectPill}
            >
              {modelSpec.durations.map((sec) => (
                <option key={sec} value={sec}>
                  {sec}s
                </option>
              ))}
            </select>}

            <button
              type="button"
              disabled={isGenerating || uploadingRefVideo}
              onClick={() => {
                if (!activeModel) chooseModel();
                else void handleGenerate();
              }}
              className={result && activeModel ? styles.regenerateBtn : styles.generateBtn}
            >
              {isGenerating ? (
                <>
                  <Loader2 size={16} className="animate-spin" />
                  {t("generatingBtn")}
                </>
              ) : result && activeModel ? (
                <>
                  <RefreshCw size={15} />
                  {locale === "zh" ? "再生成一条" : "Generate another"}
                </>
              ) : (
                <>
                  <Sparkles size={17} />
                  {activeModel ? t("generateNow") : account ? t("chooseVideo") : t("loginToCreate")}
                </>
              )}
            </button>

            {!mobile && <Button
              type="button"
              variant="outline"
              onClick={handleOpenStoryboard}
              disabled={isGenerating}
              title={t("handoffStoryboardTip")}
              className="h-11 rounded-xl"
            >
              <Wand2 size={15} className="mr-1.5" />
              {t("handoffStoryboard")}
            </Button>}
          </div>
        </div>
      </div>

      {lightboxImage && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label={lightboxImage.label}
          onClick={() => setLightboxImage(null)}
        >
          <div
            className="relative flex max-h-[90vh] max-w-[92vw] flex-col items-center gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex w-full items-center justify-between gap-4 text-white">
              <span className="truncate text-sm font-medium">{lightboxImage.label}</span>
              <button
                type="button"
                onClick={() => setLightboxImage(null)}
                aria-label={common("close")}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-white/15 text-white hover:bg-white/25"
              >
                <X size={16} />
              </button>
            </div>
            <img
              src={lightboxImage.url}
              alt={lightboxImage.label}
              className="max-h-[82vh] max-w-[90vw] rounded-xl object-contain shadow-2xl"
            />
          </div>
        </div>
      )}
    </div>
  );
}
