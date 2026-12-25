"use client";

/* eslint-disable @next/next/no-img-element */
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Coins,
  Download,
  ExternalLink,
  Film,
  ImagePlus,
  Loader2,
  RefreshCw,
  Settings,
  Upload,
  Wand2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { TemplatePoster } from "@/components/templates/template-poster";
import {
  compileTemplatePrompt,
  estimateTemplateCost,
  isR2VCapableModel,
  resolutionDimensions,
  scoreR2VModel,
  type InspirationTemplate,
  type TemplateResolution,
} from "@/lib/inspiration-templates";
import { referenceModelFor } from "@/lib/replicate-plan";
import { mergeCustomModels } from "@/lib/gen-params";
import { isProviderReady, useSettingsStore } from "@/lib/stores/settings-store";
import { useProductLibraryStore } from "@/lib/stores/product-library-store";
import { useCharacterStore } from "@/lib/stores/project-store";
import { useLocale, useT } from "@/lib/i18n";
import styles from "@/app/templates/templates-plaza.module.css";

interface SlotState {
  previewUrl?: string;
  file?: File;
  remoteUrl?: string;
}

interface VideoModelOption {
  provider: string;
  model: string;
  label: string;
  apiKey: string;
  baseUrl?: string;
}

interface TemplateRemixStudioProps {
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
  template,
  onBack,
  onSwitchTemplate,
}: TemplateRemixStudioProps) {
  const t = useT("templates");
  const locale = useLocale();
  const router = useRouter();
  const { providers, defaultVideoModel, customModels, account } = useSettingsStore();
  const { products } = useProductLibraryStore();
  const { characters } = useCharacterStore();

  // Per-slot image state initialized from template defaults
  const [slotStates, setSlotStates] = useState<Record<string, SlotState>>(() => {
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
  });

  const [resolution, setResolution] = useState<TemplateResolution>(template.defaultResolution);
  const [durationSec, setDurationSec] = useState<number>(template.durationSec);
  const [productName, setProductName] = useState("");
  const [sellingPoints, setSellingPoints] = useState("");
  const [customPrompt, setCustomPrompt] = useState("");
  const [customRefVideoUrl, setCustomRefVideoUrl] = useState(template.previewVideoUrl ?? "");
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [modelOptions, setModelOptions] = useState<VideoModelOption[]>([]);
  const [selectedModelKey, setSelectedModelKey] = useState("");
  const [loadingModels, setLoadingModels] = useState(true);

  const [isGenerating, setIsGenerating] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ url: string; projectId: string } | null>(null);
  const [uploadingRefVideo, setUploadingRefVideo] = useState(false);

  const fileInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const refVideoInputRef = useRef<HTMLInputElement>(null);

  // Discover available R2V-capable models across configured providers
  useEffect(() => {
    let cancelled = false;
    const enabled = Object.entries(providers)
      .filter(([name, p]) => isProviderReady(name, p))
      .map(([name, p]) => ({ name, apiKey: p.apiKey, baseUrl: p.baseUrl }));

    (async () => {
      if (enabled.length === 0) {
        if (!cancelled) {
          setModelOptions([]);
          setSelectedModelKey("");
          setLoadingModels(false);
        }
        return;
      }
      if (!cancelled) setLoadingModels(true);
      try {
        const res = await fetch("/api/ai/models", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ providers: enabled, mediaType: "video" }),
        });
        const data = res.ok ? await res.json().catch(() => ({})) : {};
        const merged = mergeCustomModels(
          data.models ?? [],
          customModels,
          "video",
          new Set(enabled.map((e) => e.name)),
        );

        const options: VideoModelOption[] = [];
        const seen = new Set<string>();
        const pushOpt = (providerName: string, rawModelId: string, displayName?: string) => {
          const prov = enabled.find((e) => e.name === providerName);
          if (!prov) return;
          const mapped = referenceModelFor(rawModelId) ?? rawModelId;
          if (!isR2VCapableModel(mapped)) return;
          const key = `${providerName}::${mapped}`;
          if (seen.has(key)) return;
          seen.add(key);
          options.push({
            provider: providerName,
            model: mapped,
            label: displayName ? `${displayName} (${providerName})` : `${mapped} (${providerName})`,
            apiKey: prov.apiKey,
            baseUrl: prov.baseUrl,
          });
        };

        for (const m of merged) {
          pushOpt(m.provider, m.id, m.name);
        }
        // Fallback: include randian catalog video models if API discovery returned subset
        if (account?.catalog?.video && enabled.some((e) => e.name === "randian")) {
          for (const id of account.catalog.video) {
            pushOpt("randian", id, id);
          }
        }
        // Also ensure defaultVideoModel is included if R2V capable
        if (defaultVideoModel) {
          const match = merged.find((m) => m.id === defaultVideoModel);
          if (match) pushOpt(match.provider, match.id, match.name);
        }

        options.sort((a, b) => scoreR2VModel(b.model) - scoreR2VModel(a.model));
        if (cancelled) return;
        setModelOptions(options);
        setSelectedModelKey((prev) => {
          if (prev && options.some((o) => `${o.provider}::${o.model}` === prev)) return prev;
          return options[0] ? `${options[0].provider}::${options[0].model}` : "";
        });
      } catch {
        if (!cancelled) setModelOptions([]);
      } finally {
        if (!cancelled) setLoadingModels(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [providers, customModels, defaultVideoModel, account]);

  const activeModel = useMemo(
    () => modelOptions.find((o) => `${o.provider}::${o.model}` === selectedModelKey) ?? null,
    [modelOptions, selectedModelKey],
  );

  const canAttachRefVideo = useMemo(() => {
    const url = customRefVideoUrl.trim();
    if (!url) return false;
    if (/^https?:\/\//i.test(url)) return true;
    // Local /api/files/... reference videos can be auto-uploaded by providers implementing uploadLocalMedia (Atlas)
    if (url.startsWith("/api/files/") && activeModel?.provider === "atlas") return true;
    return false;
  }, [customRefVideoUrl, activeModel]);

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

  const cost = useMemo(
    () => estimateTemplateCost(durationSec, resolution),
    [durationSec, resolution],
  );

  const missingRequiredSlots = useMemo(
    () =>
      template.slots.filter((slot) => {
        if (!slot.required) return false;
        const s = slotStates[slot.key];
        return !s?.previewUrl && !s?.remoteUrl;
      }),
    [template.slots, slotStates],
  );

  const setSlotFile = (slotKey: string, file: File) => {
    const url = URL.createObjectURL(file);
    setSlotStates((prev) => {
      const old = prev[slotKey];
      if (old?.previewUrl?.startsWith("blob:")) URL.revokeObjectURL(old.previewUrl);
      return { ...prev, [slotKey]: { file, previewUrl: url } };
    });
  };

  const setSlotPresetImage = (slotKey: string, url: string, autoName?: string) => {
    setSlotStates((prev) => {
      const old = prev[slotKey];
      if (old?.previewUrl?.startsWith("blob:")) URL.revokeObjectURL(old.previewUrl);
      return { ...prev, [slotKey]: { previewUrl: url, remoteUrl: url } };
    });
    if (autoName && !productName.trim()) {
      setProductName(autoName);
    }
  };

  const clearSlot = (slotKey: string) => {
    setSlotStates((prev) => {
      const old = prev[slotKey];
      if (old?.previewUrl?.startsWith("blob:")) URL.revokeObjectURL(old.previewUrl);
      const next = { ...prev };
      delete next[slotKey];
      return next;
    });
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
      if (!imgRes.ok) continue;
      const blob = await imgRes.blob();
      const ext = blob.type.includes("png") ? "png" : blob.type.includes("webp") ? "webp" : "jpg";
      const file = new File([blob], `${slot.key}.${ext}`, { type: blob.type || "image/png" });
      const fd = new FormData();
      fd.append("projectId", projectId);
      fd.append("files", file);
      const up = await fetch("/api/upload", { method: "POST", body: fd });
      const upData = await up.json().catch(() => ({}));
      if (up.ok && upData.paths?.[0]) {
        resolved[slot.key] = upData.paths[0];
      }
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

    try {
      const displayProduct = productName.trim() || (locale === "en" ? template.titleEn : template.title);
      const projRes = await fetch("/api/project", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: `${locale === "en" ? template.titleEn : template.title} · ${displayProduct}`,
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
      const dims = resolutionDimensions(resolution, template.aspectRatio);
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
            duration: durationSec,
            audioEnabled: true,
          },
        }),
      });
      const genData = await genRes.json().catch(() => ({}));
      if (!genRes.ok) {
        throw new Error(genData.error || t("generateFailed"));
      }

      const finalUrl = genData.url || genData.videoUrls?.[0];
      if (!finalUrl) {
        throw new Error(t("generateNoVideo"));
      }
      setResult({ url: finalUrl, projectId: project.id });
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
    <div>
      {/* Header matching Screenshot 3 */}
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
        <Button type="button" variant="secondary" size="sm" onClick={onSwitchTemplate}>
          <RefreshCw size={14} className="mr-1.5" />
          {t("switchTemplate")}
        </Button>
      </div>

      <div className={styles.remixLayout}>
        {/* Left: Reference Video Template Preview + Advanced Prompt */}
        <div className="space-y-4">
          <div className={styles.remixVideoBox}>
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <span className="text-sm font-semibold flex items-center gap-1.5">
                <Film size={15} />
                {t("videoTemplateLabel")}
              </span>
              <span className="font-mono text-xs text-muted-foreground">
                00:00 / {formatClock(durationSec)}
              </span>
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

            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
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

            {customRefVideoUrl && !canAttachRefVideo && (
              <p className="mt-2 text-[11px] text-muted-foreground leading-relaxed">
                {t("localVideoFallbackNote")}
              </p>
            )}
          </div>

          {/* Product Info & Prompt Fine-tuning */}
          <div className="rounded-2xl border border-border bg-card p-4">
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className="flex w-full items-center justify-between text-left text-sm font-semibold"
            >
              <span>{t("advancedSettings")}</span>
              {showAdvanced ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
            </button>

            <div className="mt-3 space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-muted-foreground">
                  {t("productNameLabel")}
                </label>
                <Input
                  value={productName}
                  onChange={(e) => setProductName(e.target.value)}
                  placeholder={t("productNamePlaceholder")}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-muted-foreground">
                  {t("sellingPointsLabel")}
                </label>
                <Input
                  value={sellingPoints}
                  onChange={(e) => setSellingPoints(e.target.value)}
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
                      onChange={(e) => setCustomPrompt(e.target.value)}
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
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-bold">{t("slotsSectionTitle")}</h2>
            <span className="text-xs text-muted-foreground">{t("slotsSectionHint")}</span>
          </div>

          {template.slots.map((slot) => {
            const state = slotStates[slot.key];
            const isActor = slot.role === "actor_identity" || slot.role === "actor_secondary";
            const isProduct = slot.role === "product_hero";

            return (
              <div key={slot.key} className={styles.slotCard}>
                <div className={styles.slotHeader}>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold">
                      {locale === "en" ? slot.labelEn : slot.label}
                    </span>
                    <Badge
                      variant={slot.required ? "default" : "secondary"}
                      className="text-[10px]"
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
                        className="h-7 rounded-md border border-border bg-background px-2 text-[11px] text-muted-foreground"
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
                        className="h-7 rounded-md border border-border bg-background px-2 text-[11px] text-muted-foreground"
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
                  className={styles.slotDrop}
                  onClick={() => fileInputRefs.current[slot.key]?.click()}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    const f = e.dataTransfer.files?.[0];
                    if (f && f.type.startsWith("image/")) setSlotFile(slot.key, f);
                  }}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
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
                        onClick={() => fileInputRefs.current[slot.key]?.click()}
                        className="cursor-pointer"
                      />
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
                    <div className="flex flex-col items-center gap-1.5 text-center">
                      <ImagePlus size={24} className="text-muted-foreground" />
                      <span className="text-xs font-medium">{t("clickOrDropImage")}</span>
                      <span className="text-[11px] text-muted-foreground">
                        {locale === "en" ? slot.hintEn : slot.hint}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            );
          })}

          {/* Model Selection & Status */}
          <div className="rounded-xl border border-border bg-card p-3.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-foreground">{t("videoModelLabel")}</span>
              {loadingModels ? (
                <span className="text-muted-foreground">{t("loadingModels")}</span>
              ) : modelOptions.length > 0 ? (
                <select
                  value={selectedModelKey}
                  onChange={(e) => setSelectedModelKey(e.target.value)}
                  className="h-8 max-w-full rounded-lg border border-input bg-background px-2.5 text-xs font-medium"
                >
                  {modelOptions.map((opt) => (
                    <option key={`${opt.provider}::${opt.model}`} value={`${opt.provider}::${opt.model}`}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              ) : (
                <Link
                  href="/settings"
                  className="inline-flex items-center gap-1 font-medium text-amber-600 underline dark:text-amber-400"
                >
                  <Settings size={13} />
                  {t("configureModelLink")}
                </Link>
              )}
            </div>
          </div>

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
                  <a
                    href={result.url}
                    download={`${template.id}.mp4`}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-background px-3 text-xs font-medium hover:bg-muted"
                  >
                    <Download size={13} />
                    {t("downloadVideo")}
                  </a>
                  <Link
                    href={`/project/${result.projectId}/export`}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground"
                  >
                    <ExternalLink size={13} />
                    {t("openExportPage")}
                  </Link>
                </div>
              </div>
              <video
                src={result.url}
                controls
                playsInline
                className="mx-auto max-h-[440px] rounded-xl bg-black"
              />
            </div>
          )}

          {/* Sticky Bottom Generation Bar (Screenshot 3 style: 480P + Credits Generate) */}
          <div className={styles.remixFooterBar}>
            <select
              aria-label={t("resolutionLabel")}
              value={resolution}
              onChange={(e) => setResolution(e.target.value as TemplateResolution)}
              className={styles.selectPill}
            >
              <option value="480p">480P</option>
              <option value="720p">720P</option>
              <option value="1080p">1080P</option>
            </select>

            <select
              aria-label={t("durationLabel")}
              value={durationSec}
              onChange={(e) => setDurationSec(Number(e.target.value))}
              className={styles.selectPill}
            >
              {[8, 10, 12, 15].map((sec) => (
                <option key={sec} value={sec}>
                  {sec}s
                </option>
              ))}
            </select>

            <button
              type="button"
              disabled={isGenerating || !activeModel}
              onClick={handleGenerate}
              className={styles.generateBtn}
            >
              {isGenerating ? (
                <>
                  <Loader2 size={16} className="animate-spin" />
                  {t("generatingBtn")}
                </>
              ) : (
                <>
                  <Coins size={16} className="text-emerald-300" />
                  <span>
                    {cost.credits} · ¥{cost.cny.toFixed(2)} {t("generateNow")}
                  </span>
                </>
              )}
            </button>

            <Button
              type="button"
              variant="outline"
              onClick={handleOpenStoryboard}
              disabled={isGenerating}
              title={t("handoffStoryboardTip")}
              className="h-11 rounded-xl"
            >
              <Wand2 size={15} className="mr-1.5" />
              {t("handoffStoryboard")}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
