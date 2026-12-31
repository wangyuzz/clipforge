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
  formatDurationSummary,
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
import { friendlyError } from "@/lib/friendly-error";
import { readSseJsonStream } from "@/lib/sse-client";
import { ThinkingProgress } from "@/components/thinking-progress";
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

function getCurrentTimestampMs(): number {
  return Date.now();
}

class TerminalRemixError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TerminalRemixError";
  }
}

async function pollRemixVideoTask(params: {
  provider: string;
  apiKey: string;
  baseUrl?: string;
  taskId: string;
  fallbackError: string;
  isMounted: () => boolean;
  onProgress: (pct: number) => void;
  onSaving: () => void;
}): Promise<string | undefined> {
  const pollDeadline = getCurrentTimestampMs() + 15 * 60 * 1000;
  let transientErrors = 0;
  while (getCurrentTimestampMs() < pollDeadline) {
    await new Promise((r) => window.setTimeout(r, 3000));
    if (!params.isMounted()) return undefined;
    try {
      const pollRes = await fetch("/api/ai/video/task", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: params.provider,
          apiKey: params.apiKey,
          baseUrl: params.baseUrl,
          taskId: params.taskId,
          wait: false,
          pollOnly: true,
        }),
      });
      const pollData = await pollRes.json().catch(() => ({}));
      if (!pollRes.ok) {
        if ((pollRes.status >= 400 && pollRes.status < 500) || pollData.recoverable === false) {
          throw new TerminalRemixError(pollData.error || params.fallbackError);
        }
        transientErrors++;
        if (transientErrors >= 8) {
          throw new Error(pollData.error || params.fallbackError);
        }
        continue;
      }
      transientErrors = 0;
      if (pollData.status === "failed" || pollData.status === "cancelled") {
        throw new TerminalRemixError(pollData.error || params.fallbackError);
      }
      if (pollData.status === "completed") {
        params.onSaving();
        return pollData.url || pollData.videoUrls?.[0];
      }
      if (typeof pollData.progress === "number" && Number.isFinite(pollData.progress)) {
        params.onProgress(Math.min(99, Math.max(0, Math.round(pollData.progress))));
      }
    } catch (pollErr) {
      if (pollErr instanceof TerminalRemixError) throw pollErr;
      transientErrors++;
      if (transientErrors >= 8) throw pollErr;
    }
  }
  return undefined;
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
  const { providers, defaultVideoModel, setDefaultVideoModel, account, llm } = useSettingsStore();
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
      // Optional portrait/actor slots stay empty by default so we never feed photorealistic stock faces
      // into Seedance's content[0] slot (which triggers upstream portrait/copyright 400 rejections).
      const isOptionalActor =
        !slot.required && (slot.role === "actor_identity" || slot.role === "actor_secondary");
      if (slot.defaultImageUrl && !isOptionalActor) {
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
        const isOptionalActor =
          !slot.required && (slot.role === "actor_identity" || slot.role === "actor_secondary");
        if (val === null) {
          delete init[slot.key];
        } else if (typeof val === "string" && val.trim()) {
          // Drop legacy persisted stock portrait defaults on optional actor slots so old drafts
          // never silently re-introduce Seedance portrait/copyright 400 rejections.
          if (isOptionalActor && slot.defaultImageUrl && val === slot.defaultImageUrl) continue;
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

  const [isGenerating, setIsGenerating] = useState(
    () => Boolean(useDraftStore.getState().remixDrafts[template.id]?.activeJob),
  );
  const [scriptDuration, setScriptDuration] = useState<number>(45);
  const [scriptBusy, setScriptBusy] = useState(false);
  const [scriptStage, setScriptStage] = useState(0);
  const [scriptThinking, setScriptThinking] = useState("");
  const [scriptChars, setScriptChars] = useState(0);
  const anyBusy = isGenerating || scriptBusy;
  const llmReady = Boolean(llm.baseUrl && llm.apiKey && llm.model);
  const [statusMessage, setStatusMessage] = useState("");
  const [genProgress, setGenProgress] = useState<{
    stage: "preparing" | "uploading" | "submitting" | "generating" | "saving";
    apiProgress?: number;
    startedAt: number;
    taskId?: string;
    model?: string;
  } | null>(() => {
    const job = useDraftStore.getState().remixDrafts[template.id]?.activeJob;
    return job
      ? { stage: "generating", startedAt: job.startedAt, taskId: job.taskId, model: job.model }
      : null;
  });
  const [genNowMs, setGenNowMs] = useState<number>(() => Date.now());
  const mountedRef = useRef(true);
  const resumingTaskRef = useRef<string | null>(null);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  useEffect(() => {
    if (!isGenerating) return;
    const timer = window.setInterval(() => setGenNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [isGenerating]);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ url: string; projectId: string } | null>(() => {
    const d = useDraftStore.getState().remixDrafts[template.id];
    return d?.activeJob ? null : (d?.result ?? null);
  });

  // Verify persisted result still exists on disk (clears stale 404 cards when a project was deleted).
  useEffect(() => {
    if (!result?.url || isGenerating) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(result.url, { method: "HEAD" });
        if (!cancelled && res.status === 404) {
          setResult(null);
          patchRemixDraft(template.id, { result: null });
        }
      } catch {
        // ignore transient network glitches
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [result?.url, isGenerating, template.id, patchRemixDraft]);

  // Auto-resume an in-flight remix task when returning to this template or reopening the app.
  const persistedJob = savedDraft?.activeJob ?? null;
  useEffect(() => {
    if (!persistedJob) return;
    if (resumingTaskRef.current === persistedJob.taskId) return;
    const apiKey = providers.randian?.apiKey;
    const baseUrl = providers.randian?.baseUrl;
    if (!apiKey) return;
    resumingTaskRef.current = persistedJob.taskId;
    (async () => {
      await Promise.resolve();
      if (!mountedRef.current) return;
      setIsGenerating(true);
      setError("");
      setResult(null);
      setGenProgress({
        stage: "generating",
        startedAt: persistedJob.startedAt,
        taskId: persistedJob.taskId,
        model: persistedJob.model,
      });
      try {
        const finalUrl = await pollRemixVideoTask({
          provider: persistedJob.provider || "randian",
          apiKey,
          baseUrl,
          taskId: persistedJob.taskId,
          fallbackError: t("generateFailed"),
          isMounted: () => mountedRef.current,
          onProgress: (pct) => {
            setGenProgress((prev) =>
              prev
                ? { ...prev, stage: "generating", apiProgress: Math.max(prev.apiProgress ?? 0, pct) }
                : prev,
            );
          },
          onSaving: () => {
            setGenProgress((prev) => (prev ? { ...prev, stage: "saving", apiProgress: 96 } : prev));
          },
        });
        if (!mountedRef.current) return;
        if (!finalUrl) throw new Error(t("generateNoVideo"));
        const nextResult = { url: finalUrl, projectId: persistedJob.projectId };
        setResult(nextResult);
        patchRemixDraft(template.id, { result: nextResult, activeJob: null });
        refreshProjects();
        window.dispatchEvent(new Event("randian:refresh-quota"));
      } catch (err) {
        if (!mountedRef.current) return;
        const msg = friendlyError(err, locale);
        if (err instanceof TerminalRemixError) {
          setError(msg);
          patchRemixDraft(template.id, { activeJob: null });
        } else {
          // Transient network/timeout error: preserve activeJob so paid cloud task is never lost!
          setError(
            locale === "zh"
              ? `暂时无法获取云端进度（${msg}），已保留任务记录，稍后重进本页或前往「最近项目」自动继续取回，请勿重复提交。`
              : `Temporarily unable to poll cloud status (${msg}). Your paid task is preserved; reopen this page or Recent Projects to retrieve it.`,
          );
        }
        refreshProjects();
      } finally {
        resumingTaskRef.current = null;
        if (mountedRef.current) {
          setIsGenerating(false);
          setGenProgress(null);
        }
      }
    })();
  }, [persistedJob, providers.randian?.apiKey, providers.randian?.baseUrl, template.id, patchRemixDraft, refreshProjects, locale, t]);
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
  const trimmedRefVideo = customRefVideoUrl.trim();
  const canAttachRefVideo =
    Boolean(activeModel && /^doubao-seedance/i.test(activeModel.model)) &&
    /^(?:https?:\/\/|\/(?:api\/files|templates|examples)\/)/i.test(trimmedRefVideo);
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
      targetDurationSec: effectiveDuration,
    });
  }, [template, slotStates, productName, sellingPoints, customPrompt, customRefVideoUrl, canAttachRefVideo, effectiveDuration]);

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
  const resolveSlotUploads = async (
    projectId: string,
    onlyKeys?: Set<string>,
  ): Promise<Record<string, string | undefined>> => {
    const resolved: Record<string, string | undefined> = {};
    for (const slot of template.slots) {
      if (onlyKeys && onlyKeys.size > 0 && !onlyKeys.has(slot.key)) continue;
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

    const startedAt = getCurrentTimestampMs();
    setGenNowMs(startedAt);
    setIsGenerating(true);
    setError("");
    setResult(null);
    setStatusMessage("");
    setGenProgress({ stage: "preparing", startedAt, model: activeModel.model });
    patchRemixDraft(template.id, { result: null, activeJob: null });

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
      refreshProjects();

      setGenProgress({ stage: "uploading", startedAt });
      const uploadedMap = await resolveSlotUploads(project.id);
      const finalCompiled = compileTemplatePrompt(template, uploadedMap, {
        productName: displayProduct,
        sellingPoints,
        customPrompt,
        referenceVideoUrl: customRefVideoUrl,
        includeReferenceVideo: canAttachRefVideo,
        targetDurationSec: effectiveDuration,
      });

      if (finalCompiled.referenceImageUrls.length > 0) {
        await fetch(`/api/project/${project.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ productImages: finalCompiled.referenceImageUrls }),
        });
      }

      setGenProgress({ stage: "submitting", startedAt });
      const dims = resolutionDimensions(effectiveResolution, template.aspectRatio);
      const isUserUploadedRefVideo =
        Boolean(customRefVideoUrl.trim()) &&
        customRefVideoUrl.trim() !== (template.previewVideoUrl ?? "").trim();
      const genRes = await fetch("/api/ai/video", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: activeModel.provider,
          model: activeModel.model,
          apiKey: activeModel.apiKey,
          baseUrl: activeModel.baseUrl,
          purpose: "replicate",
          async: true,
          mode:
            finalCompiled.referenceVideoUrls.length > 0
              ? "video-to-video"
              : finalCompiled.referenceImageUrls.length > 0
                ? "image-to-video"
                : "text-to-video",
          prompt: finalCompiled.prompt,
          ...(finalCompiled.referenceVideoUrls.length > 0 && {
            referenceVideoUrls: finalCompiled.referenceVideoUrls,
            referenceVideoPolicy: isUserUploadedRefVideo ? "required" : "optional",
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
        throw new TerminalRemixError(genData.error || t("generateFailed"));
      }

      let finalUrl: string | undefined = genData.url || genData.videoUrls?.[0];
      if (!finalUrl && genData.async && typeof genData.taskId === "string" && genData.taskId) {
        const taskId = genData.taskId;
        resumingTaskRef.current = taskId;
        patchRemixDraft(template.id, {
          result: null,
          activeJob: {
            taskId,
            projectId: project.id,
            model: activeModel.model,
            provider: activeModel.provider,
            startedAt,
          },
        });
        refreshProjects();
        setGenProgress({ stage: "generating", startedAt, taskId, model: activeModel.model });
        finalUrl = await pollRemixVideoTask({
          provider: activeModel.provider,
          apiKey: activeModel.apiKey,
          baseUrl: activeModel.baseUrl,
          taskId,
          fallbackError: t("generateFailed"),
          isMounted: () => mountedRef.current,
          onProgress: (pct) => {
            setGenProgress((prev) =>
              prev
                ? { ...prev, stage: "generating", apiProgress: Math.max(prev.apiProgress ?? 0, pct) }
                : prev,
            );
          },
          onSaving: () => {
            setGenProgress((prev) => (prev ? { ...prev, stage: "saving", apiProgress: 96 } : prev));
          },
        });
        if (!mountedRef.current) return;
      }

      if (!finalUrl) {
        throw new Error(t("generateNoVideo"));
      }
      if (!mountedRef.current) return;
      const nextResult = { url: finalUrl, projectId: project.id };
      setResult(nextResult);
      patchRemixDraft(template.id, { result: nextResult, activeJob: null });
      refreshProjects();
      window.dispatchEvent(new Event("randian:refresh-quota"));
    } catch (err) {
      if (mountedRef.current) {
        const msg = friendlyError(err, locale);
        if (err instanceof TerminalRemixError || !resumingTaskRef.current) {
          setError(msg);
          patchRemixDraft(template.id, { activeJob: null });
        } else {
          setError(
            locale === "zh"
              ? `暂时无法获取云端进度（${msg}），已保留任务记录，稍后重进本页或前往「最近项目」自动继续取回，请勿重复提交。`
              : `Temporarily unable to poll cloud status (${msg}). Your paid task is preserved; reopen this page or Recent Projects to retrieve it.`,
          );
        }
        refreshProjects();
      }
    } finally {
      resumingTaskRef.current = null;
      if (mountedRef.current) {
        setIsGenerating(false);
        setGenProgress(null);
        setStatusMessage("");
      }
    }
  };

  /**
   * Primary commerce workflow (Plan A): hand off the selected template's viral structure,
   * persona, beat outline, and user's product photos straight into /api/llm/script to generate
   * a full 20-45s spoken-dialogue script, ready for multi-scene continuous film + auto subtitles.
   */
  const handleOpenStoryboard = async () => {
    if (anyBusy) return;
    if (!llmReady) {
      setAccessOpen(true);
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
    setScriptBusy(true);
    setError("");
    setScriptStage(0);
    setScriptThinking("");
    setScriptChars(0);
    setStatusMessage("");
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
        headers: { "Content-Type": "application/json", "Accept-Language": locale },
        body: JSON.stringify({
          name: projectTitle,
          productName: displayProduct,
          productDescription: [sellingPoints.trim(), template.subtitle].filter(Boolean).join("；"),
          productImages: [],
          sourceType: "upload",
        }),
      });
      if (!projRes.ok) {
        const d = await projRes.json().catch(() => ({}));
        throw new Error(d.error || t("createProjectFailed"));
      }
      const project = await projRes.json();
      createdProjectId = project.id;

      // Upload product slot images only (never upload or pollute productImages with optional actor/background photos)
      const productSlotKeys = new Set(
        template.slots.filter((s) => s.role === "product_hero").map((s) => s.key),
      );
      const uploadedMap = await resolveSlotUploads(
        project.id,
        productSlotKeys.size > 0 ? productSlotKeys : undefined,
      );
      const productImgs = Object.values(uploadedMap).filter((url): url is string => Boolean(url));
      if (productImgs.length > 0) {
        await fetch(`/api/project/${project.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", "Accept-Language": locale },
          body: JSON.stringify({ productImages: productImgs }),
        });
      }

      setScriptStage(1);
      const readablePrompt = template.promptTemplate.replace(/\{\{(\w+)\}\}/g, (_m, key: string) => {
        const slot = template.slots.find((s) => s.key === key);
        if (slot?.role === "product_hero") return `「${displayProduct}」`;
        return slot?.label ?? key;
      });
      const templateBrief = [
        `【必须按此灵感模板的爆款人设与核心钩子，拓展为 ${scriptDuration} 秒电影级多场景带货脚本】`,
        `- 模板玩法：${template.title}（${template.subtitle}）`,
        `- 主场景人设与核心钩子参考（仅用于主场景 s1_main 与主角设定，严禁整条 ${scriptDuration} 秒全死锁在这一个房间/一张桌子上！）：${readablePrompt}`,
        template.beatOutline.length > 0
          ? `- 核心剧情主线参考（请按 ${scriptDuration} 秒扩写为多场景跳切结构）：\n  ${template.beatOutline.join("\n  ")}`
          : "",
        `- 【强制多场景跳切结构（必须满足，否则脚本不合格）】：`,
        `  1. 全片至少设计 ${scriptDuration >= 60 ? 4 : scriptDuration >= 30 ? 3 : 2} 个截然不同的 sceneId 场景空间，绝不连续超过 2 镜停留在同一张桌子上！`,
        `  2. 主线推进（sceneId: "s1_main", sceneRole: "main"）：保留模板的爆款主角人设与互动张力（如外星人/餐桌反转/闺蜜惊呼等），用冷暖对比电影光影；若模板含科幻/外星人等非人类角色，必须保留其鲜明银蓝/珠光科幻外貌特征，绝不改写成普通人类长相。`,
        `  3. 至少安排 ${scriptDuration >= 60 ? 2 : 1} 个跨地点反差案例/踩坑现场插播（sceneId: "s2_cutaway_...", sceneRole: "cutaway", continuity: "hard_cut"）：例如切到普通门店/网购踩雷现场/别人吐槽/源头仓库发货/深夜真实痛点，由主角画外音连贯解说。`,
        `  4. 至少安排 1–2 个高冲击商品实证/微距/特效可视化镜（sceneId: "s3_macro_...", sceneRole: "visualization" 或 "product", continuity: "hard_cut"）：用极具冲击力的微距质地/对比实测/全息扫描特写把卖点可视化，再切回主场景真香反转与促单。`,
        customPrompt.trim() ? `- 用户额外画面/剧情要求：${customPrompt.trim()}` : "",
        `- 转化要求：每个分镜必须写自然口语化的中文口播台词（供后续原生语音与同步字幕使用），前3秒商品入画抓人停留，结尾自然合规促单。`,
      ]
        .filter(Boolean)
        .join("\n");

      const hasActorSlot = template.slots.some(
        (s) => s.role === "actor_identity" || s.role === "actor_secondary",
      );
      const matchedLibProduct = products.find((p) => p.name === displayProduct);
      const scriptRes = await fetch("/api/llm/script", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept-Language": locale },
        body: JSON.stringify({
          projectId: project.id,
          stream: true,
          productName: displayProduct,
          productDescription: sellingPoints.trim() || template.subtitle,
          category: matchedLibProduct?.category ?? "other",
          targetDuration: scriptDuration,
          styleType: template.fallbackStyleType || "pain_point",
          videoMode: hasActorSlot ? "scene_demo" : "product_closeup",
          productImages: productImgs,
          llmConfig: llm,
          customRequirements: templateBrief,
        }),
      });
      await readSseJsonStream(
        scriptRes,
        (evt) => {
          if (evt.type === "status") {
            if (evt.stage === "saving") setScriptStage(3);
            else if (["thinking", "writing", "retrying"].includes(String(evt.stage))) setScriptStage(2);
          } else if (evt.type === "reasoning" && typeof evt.delta === "string") {
            const delta = evt.delta;
            setScriptThinking((prev) => prev + delta);
          } else if (evt.type === "progress" && typeof evt.chars === "number") {
            setScriptChars(evt.chars);
          }
        },
        locale === "en" ? "Failed to generate script from template" : "按模板生成带货脚本失败，请重试",
      );
      refreshProjects();
      router.push(`/project/${project.id}/script`);
    } catch (err) {
      if (createdProjectId) {
        await fetch(`/api/project/${createdProjectId}`, { method: "DELETE" }).catch(() => {});
      }
      if (mountedRef.current) {
        setError(friendlyError(err, locale));
        setScriptBusy(false);
      }
    } finally {
      if (mountedRef.current) {
        setStatusMessage("");
      }
    }
  };

  const genElapsedSec = genProgress ? Math.max(0, Math.floor((genNowMs - genProgress.startedAt) / 1000)) : 0;
  const genPct = genProgress
    ? genProgress.stage === "preparing"
      ? 4
      : genProgress.stage === "uploading"
        ? 8
        : genProgress.stage === "submitting"
          ? 12
          : genProgress.stage === "saving"
            ? 96
            : Math.min(
                92,
                Math.max(
                  genProgress.apiProgress ?? 0,
                  Math.round(14 + 76 * (1 - Math.exp(-genElapsedSec / 38))),
                ),
              )
    : 0;
  const genStageLabel = genProgress
    ? genProgress.stage === "preparing"
      ? (locale === "zh" ? "准备项目中" : "Preparing project")
      : genProgress.stage === "uploading"
        ? (locale === "zh" ? "上传参考素材中" : "Uploading assets")
        : genProgress.stage === "submitting"
          ? (locale === "zh" ? "提交生成任务中" : "Submitting task")
          : genProgress.stage === "saving"
            ? (locale === "zh" ? "保存成片中" : "Saving video")
            : locale === "zh"
              ? `视频生成中 · ${genProgress.model ?? activeModel?.model ?? ""}`
              : `Generating video · ${genProgress.model ?? activeModel?.model ?? ""}`
    : "";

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
                  {formatDurationSummary(modelSpec.durations)}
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

          {scriptBusy ? (
            <ThinkingProgress
              active
              locale={locale}
              className="mt-3"
              steps={[
                { id: "prepare", label: locale === "en" ? "Prepare product" : "准备商品图" },
                { id: "analyze", label: locale === "en" ? "Analyze product" : "分析商品卖点" },
                { id: "write", label: locale === "en" ? "Write script" : "按模板撰写口播脚本" },
                { id: "save", label: locale === "en" ? "Save" : "保存并跳转" },
              ]}
              activeStepIndex={scriptStage}
              stageLabel={
                scriptStage === 0
                  ? (locale === "en" ? "Preparing product assets…" : "正在创建项目并准备商品图…")
                  : scriptStage === 1
                    ? (locale === "en" ? "Analyzing product selling points…" : "正在识别商品卖点与特征…")
                    : scriptStage === 2
                      ? (locale === "en" ? "Writing full spoken script from template…" : `正在按「${template.title}」玩法撰写 ${scriptDuration}s 带口播带货脚本…`)
                      : (locale === "en" ? "Saving script…" : "正在保存脚本并进入分镜页…")
              }
              thinkingText={scriptThinking}
              writtenChars={scriptChars}
            />
          ) : genProgress ? (
            <div className="mt-3 rounded-xl border border-border/80 bg-card px-4 py-3 shadow-sm">
              <div className="mb-2 flex items-center justify-between gap-2 text-xs">
                <span className="inline-flex min-w-0 items-center gap-2 font-medium text-foreground">
                  <Loader2 size={14} className="shrink-0 animate-spin text-[var(--studio-accent)]" />
                  <span className="truncate">{genStageLabel}</span>
                </span>
                <span className="shrink-0 font-mono text-[11px] font-semibold tabular-nums text-muted-foreground">
                  {genPct}% · {genElapsedSec}s
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-[var(--studio-accent)] to-amber-500 transition-[width] duration-500 ease-out"
                  style={{ width: `${genPct}%` }}
                />
              </div>
            </div>
          ) : statusMessage ? (
            <div className="mt-3 flex items-center gap-2 rounded-xl border border-border bg-muted/60 px-3.5 py-2.5 text-xs text-foreground">
              <Loader2 size={14} className="animate-spin" />
              <span>{statusMessage}</span>
            </div>
          ) : null}

          <div className={styles.remixFooterBar}>
            <select
              aria-label={locale === "en" ? "Commerce video duration" : "带货成片时长"}
              value={scriptDuration}
              disabled={anyBusy}
              onChange={(e) => setScriptDuration(Number(e.target.value))}
              className={styles.selectPill}
            >
              {[25, 30, 45, 60, 90].map((sec) => (
                <option key={sec} value={sec}>
                  {sec === 45
                    ? (locale === "en" ? "45s (Recommended)" : "45s 推荐")
                    : sec === 60
                      ? (locale === "en" ? "60s Deep Pitch" : "60s 深度带货")
                      : sec === 90
                        ? (locale === "en" ? "90s Full Drama" : "90s 完整剧情")
                        : `${sec}s`}
                </option>
              ))}
            </select>

            <button
              type="button"
              disabled={anyBusy || uploadingRefVideo}
              onClick={() => void handleOpenStoryboard()}
              className={styles.generateBtn}
            >
              {scriptBusy ? (
                <>
                  <Loader2 size={16} className="animate-spin" />
                  <span>{locale === "en" ? "Writing script…" : "正在生成带货脚本…"}</span>
                </>
              ) : (
                <>
                  <Wand2 size={16} />
                  <span>
                    {llmReady
                      ? locale === "en"
                        ? `Create ${scriptDuration}s Sales Script (Voice + Captions)`
                        : `生成带货脚本（${scriptDuration}s · 含口播与字幕）`
                      : account
                        ? (locale === "en" ? "Configure text model" : "配置脚本模型")
                        : t("loginToCreate")}
                  </span>
                </>
              )}
            </button>

            {!mobile && (
              <div className="flex items-center gap-1.5">
                <select
                  aria-label={t("resolutionLabel")}
                  value={effectiveResolution}
                  disabled={anyBusy}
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
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    if (!activeModel) chooseModel();
                    else void handleGenerate();
                  }}
                  disabled={anyBusy || uploadingRefVideo}
                  title={locale === "en" ? "Generate a quick 10-15s visual-only B-roll clip without voiceover or captions" : "直接出一条 10-15s 无口播纯视觉片段（适合做开场素材/B-roll）"}
                  className="h-11 rounded-xl whitespace-nowrap"
                >
                  {isGenerating ? (
                    <>
                      <Loader2 size={14} className="mr-1.5 animate-spin" />
                      <span className="tabular-nums">{genProgress ? `${genPct}%` : t("generatingBtn")}</span>
                    </>
                  ) : result && activeModel ? (
                    <>
                      <RefreshCw size={14} className="mr-1.5" />
                      {locale === "zh" ? `再出纯画面 (${effectiveDuration}s)` : `Re-roll clip (${effectiveDuration}s)`}
                    </>
                  ) : (
                    <>
                      <Sparkles size={14} className="mr-1.5" />
                      {locale === "zh" ? `快出纯画面 (${effectiveDuration}s)` : `Quick clip (${effectiveDuration}s)`}
                    </>
                  )}
                </Button>
              </div>
            )}
          </div>
          {mobile && (
            <Button
              variant="outline"
              className="mt-2.5 w-full"
              disabled={anyBusy || uploadingRefVideo}
              onClick={() => {
                if (!activeModel) chooseModel();
                else void handleGenerate();
              }}
            >
              <Sparkles size={15} className="mr-1.5" />
              {locale === "zh" ? `快出纯画面 (${effectiveDuration}s)` : `Quick visual clip (${effectiveDuration}s)`}
            </Button>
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
