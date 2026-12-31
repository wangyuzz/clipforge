"use client";

import "./workstation.css";
import { useMobileStudio } from "./use-mobile-studio";
import { LaunchpadWave } from "./launchpad-wave";
import { TemplatesPlaza } from "@/components/templates/templates-plaza";
import { TemplateRemixStudio } from "@/components/templates/template-remix-studio";
import { BUILTIN_INSPIRATION_TEMPLATES, type InspirationTemplate } from "@/lib/inspiration-templates";
import { useDraftStore, type StartDraftDuration } from "@/lib/stores/draft-store";
import { formatQuotaYuan } from "@/lib/randian";
import { Settings2, ChevronLeft, Sparkles, ImagePlus, ChevronDown, ArrowRight, FileVideo, FolderOpen, Type, ImageIcon, Plus, X } from "lucide-react";
import { useRecentProjects, stepFor, stageKeyFor } from "@/components/recent-projects";
import { randomUUID } from "@/lib/uuid";
import { useState, useRef, useEffect } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { CreationModels, ModelAccessDialog } from "@/components/creation-models";
import { useSettingsStore } from "@/lib/stores/settings-store";
import { ProductionProfilePicker } from "@/components/production-profile-picker";
import { useProductLibraryStore } from "@/lib/stores/product-library-store";
import { useCharacterStore } from "@/lib/stores/project-store";
import { getExampleProducts, type ExampleProduct } from "@/lib/examples";
import { useT, useLocale } from "@/lib/i18n";
import { formatRelativeTime } from "@/lib/relative-time";
import { classifyTrendTitle, pickDailyTrend, TREND_CATEGORY_IDS } from "@/lib/trends";
import type { TrendTopic, TrendCategoryId } from "@/lib/trends";

/** How many trend chips are shown at once; "shuffle" pages through the full board. */
const TRENDS_PAGE_SIZE = 8;

/** localStorage keys for the daily-persona picker (device-local, no account concept) */
const DAILY_PERSONA_KEY = "clipforge_daily_persona";
const DAILY_LAST_KEY = "clipforge_daily_last";

/** Local calendar date (YYYY-MM-DD) — "today" for the daily-pick marker follows the user's clock. */
function localDateStamp(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

type Mode = "upload" | "topic" | "link";

/** AI-mode commerce form → engine vocab: beginner-facing words map onto script style + video mode */
const FORM_PRESETS = {
  auto: { styleType: "auto", videoMode: "product_closeup" },
  presenter: { styleType: "talking_head", videoMode: "live_presenter" },
  drama: { styleType: "drama", videoMode: "live_presenter" },
  montage: { styleType: "auto", videoMode: "graphic_montage" },
} as const;
type FormId = keyof typeof FORM_PRESETS;

interface PickedImage {
  id: string;
  file?: File;
  persistedUrl?: string;
}

function ProductThumbnail({ image, alt, className }: { image: PickedImage; alt: string; className?: string }) {
  const ref = useRef<HTMLImageElement>(null);
  useEffect(() => {
    if (image.persistedUrl) {
      if (ref.current) ref.current.src = image.persistedUrl;
      return;
    }
    if (!image.file) return;
    const url = URL.createObjectURL(image.file);
    if (ref.current) ref.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [image.file, image.persistedUrl]);
  // eslint-disable-next-line @next/next/no-img-element -- ephemeral or persisted local file
  return <img ref={ref} src={image.persistedUrl} alt={alt} className={className} />;
}

export default function StartPage() {
  const router = useRouter();
  const mobile = useMobileStudio();
  const common = useT("common");
  const t = useT("start");
  const locale = useLocale();
  const { llm, account } = useSettingsStore();
  const balance = formatQuotaYuan(account?.quota);
  const token = account?.tokens.find(item => item.id === account.selected);
  const patchStartDraft = useDraftStore((s) => s.patchStartDraft);
  const resetStartDraft = useDraftStore((s) => s.resetStartDraft);
  const activeRemixTemplateId = useDraftStore((s) => s.activeRemixTemplateId);
  const setActiveRemixTemplateId = useDraftStore((s) => s.setActiveRemixTemplateId);
  // example products follow the UI language
  const examples = getExampleProducts(locale);

  const [mode, setModeState] = useState<Mode>("topic");
  // commerce form (AI mode only): what the finished video looks like
  const [form, setFormState] = useState<FormId>("auto");
  const [targetDuration, setTargetDurationState] = useState<StartDraftDuration>("auto");
  const { characters } = useCharacterStore();
  const [presenterId, setPresenterIdState] = useState("");
  const [images, setImages] = useState<PickedImage[]>([]);
  const [previewImageId, setPreviewImageId] = useState<string | null>(null);
  const [analyzingImages, setAnalyzingImages] = useState(false);
  const [analyzeImgErr, setAnalyzeImgErr] = useState("");
  const [productName, setProductNameState] = useState("");
  const [sellingPoints, setSellingPointsState] = useState("");
  const [topic, setTopicState] = useState("");
  const [link, setLinkState] = useState("");
  const [remix, setRemix] = useState<InspirationTemplate | null>(null);

  const setMode = (v: Mode) => {
    setModeState(v);
    patchStartDraft({ mode: v });
  };
  const setForm = (v: FormId) => {
    setFormState(v);
    patchStartDraft({ form: v });
  };
  const setTargetDuration = (v: StartDraftDuration) => {
    setTargetDurationState(v);
    patchStartDraft({ targetDuration: v });
  };
  const setPresenterId = (v: string) => {
    setPresenterIdState(v);
    patchStartDraft({ presenterId: v });
  };
  const setProductName = (v: string) => {
    setProductNameState(v);
    patchStartDraft({ productName: v });
  };
  const setSellingPoints = (v: string) => {
    setSellingPointsState(v);
    patchStartDraft({ sellingPoints: v });
  };
  const setTopic = (v: string) => {
    setTopicState(v);
    patchStartDraft({ topic: v });
  };
  const setLink = (v: string) => {
    setLinkState(v);
    patchStartDraft({ link: v });
  };

  // Restore persisted start draft + active desktop remix template after mount (keeps SSR markup deterministic)
  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      const params = new URLSearchParams(window.location.search);
      const incomingProduct = params.has("productId");
      const incomingMediaLab = params.get("from") === "media-lab";
      const { startDraft, activeRemixTemplateId } = useDraftStore.getState();
      if (!incomingProduct) {
        setModeState(startDraft.mode === "link" ? "topic" : startDraft.mode);
        setFormState(startDraft.form);
        setTargetDurationState(startDraft.targetDuration ?? "auto");
        setPresenterIdState(startDraft.presenterId);
        setProductNameState(startDraft.productName);
        setSellingPointsState(startDraft.sellingPoints);
        setTopicState(startDraft.topic);
        setLinkState(startDraft.link);
        if (startDraft.imageUrls.length > 0) {
          setImages(startDraft.imageUrls.map((url) => ({ id: randomUUID(), persistedUrl: url })));
        }
      }
      if (incomingProduct || incomingMediaLab) {
        setRemix(null);
        useDraftStore.getState().setActiveRemixTemplateId(null);
      } else if (activeRemixTemplateId && window.matchMedia("(width >= 48rem)").matches) {
        const builtin = BUILTIN_INSPIRATION_TEMPLATES.find((tpl) => tpl.id === activeRemixTemplateId);
        if (builtin) {
          setRemix(builtin);
        } else {
          void fetch("/api/templates", { cache: "no-store" })
            .then((r) => (r.ok ? r.json() : null))
            .then((data) => {
              if (cancelled || !Array.isArray(data?.templates)) return;
              const match = (data.templates as InspirationTemplate[]).find(
                (tpl) => tpl.id === activeRemixTemplateId,
              );
              if (match) setRemix(match);
            })
            .catch(() => {});
        }
      }
    });
    return () => { cancelled = true; };
  }, []);
  const [isDragging, setIsDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  // which step of the busy takeover is running (index into busySteps)
  const [stageIdx, setStageIdx] = useState(0);
  const [thinkingText, setThinkingText] = useState("");
  const [thinkingExpanded, setThinkingExpanded] = useState(false);
  const [scriptPhase, setScriptPhase] = useState<"analyzing" | "searching" | "thinking" | "writing" | "retrying" | "saving" | "">("");
  const [searchInfo, setSearchInfo] = useState<{ count: number; titles: string[] } | null>(null);
  const [writtenChars, setWrittenChars] = useState(0);
  const [writtenShots, setWrittenShots] = useState(0);
  const [elapsedSec, setElapsedSec] = useState(0);
  const thinkingBoxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!busy) return;
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [busy]);

  useEffect(() => {
    const el = thinkingBoxRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [thinkingText, thinkingExpanded]);
  const [retryProject, setRetryProject] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [accessOpen, setAccessOpen] = useState(false);
  const { recent, recentStatus, inProgress, refreshProjects } = useRecentProjects();
  const [trends, setTrends] = useState<TrendTopic[]>([]);
  const [trendsSource, setTrendsSource] = useState<string>("");
  const [trendsPage, setTrendsPage] = useState(0);
  const [trendsCat, setTrendsCat] = useState<"all" | TrendCategoryId>("all");
  // daily-persona picker state (persisted per device)
  const [dailyPersona, setDailyPersona] = useState("");
  const [dailyLast, setDailyLast] = useState<{ date: string; topic: string } | null>(null);
  const [dailyMsg, setDailyMsg] = useState<string>("");
  const scrollBeforeRemix = useRef(0);
  const openRemix = (template: InspirationTemplate) => {
    scrollBeforeRemix.current = window.scrollY;
    setRemix(template);
    setActiveRemixTemplateId(template.id);
    requestAnimationFrame(() => window.scrollTo(0, 0));
  };
  const closeRemix = () => {
    setRemix(null);
    setActiveRemixTemplateId(null);
    requestAnimationFrame(() => window.scrollTo(0, scrollBeforeRemix.current));
  };
  const switchMode = (next: Mode) => {
    setError(null);
    setMode(next);
  };

  const fileRef = useRef<HTMLInputElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);

  // product-library hand-off: /start?productId=x pre-fills the upload tab, so the
  // library's "make video" button lands beginners on the same single creation path
  const { products: libraryProducts } = useProductLibraryStore();
  const imageRevision = useRef(0);
  const prefilledRef = useRef(false);
  useEffect(() => {
    if (prefilledRef.current) return;
    const productId = new URLSearchParams(window.location.search).get("productId");
    if (!productId) return;
    const product = libraryProducts.find((p) => p.id === productId);
    if (!product) return; // store not hydrated yet (effect re-runs) or stale id
    prefilledRef.current = true;
    const revision = ++imageRevision.current;
    queueMicrotask(() => {
      setModeState("upload");
      setProductNameState(product.name);
      if (product.description) setSellingPointsState(product.description);
      useDraftStore.getState().patchStartDraft({
        mode: "upload",
        productName: product.name,
        ...(product.description ? { sellingPoints: product.description } : {}),
      });
    });
    // fetch library images into File objects; local blob URLs from other pages may be dead — text stays filled either way
    (async () => {
      const files: PickedImage[] = [];
      for (const [i, src] of product.images.slice(0, 5).entries()) {
        try {
          const res = await fetch(src);
          if (!res.ok) continue;
          const blob = await res.blob();
          if (!blob.type.startsWith("image/")) continue;
          const file = new File([blob], `product-${i}.png`, { type: blob.type || "image/png" });
          files.push({ id: randomUUID(), file });
        } catch {
          /* non-fatal per image */
        }
      }
      if (files.length && revision === imageRevision.current) setImages(files);
    })();
  }, [libraryProducts]);

  // trend radar ("what to post today"): Chinese UI reads domestic boards, English UI reads Google Trends.
  // Failure or an empty board silently hides the section — the landing page must never block on it.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(locale === "zh" ? "/api/trends?source=cn&limit=48" : "/api/trends?geo=US&limit=48");
        if (!res.ok) return;
        const data = await res.json();
        if (cancelled || !Array.isArray(data.topics)) return;
        // Curate for sellable content: keep only topics that classify into a creator
        // category, and drop "society" (news/incidents/politics) — raw boards lead with
        // headlines that make no sense as commerce videos and are a compliance risk for
        // AI-generated content.
        setTrends(
          data.topics.filter((tp: TrendTopic) => {
            if (typeof tp?.title !== "string" || !tp.title.trim()) return false;
            const cat = classifyTrendTitle(tp.title);
            return cat !== null && cat !== "society";
          })
        );
        setTrendsSource(typeof data.source === "string" ? data.source : "");
        setTrendsPage(0);
        setTrendsCat("all");
      } catch {
        /* keyless free endpoint — silent degradation */
      }
    })();
    return () => { cancelled = true; };
  }, [locale]);

  // load the persisted daily persona + today's marker once on mount
  // (deferred to a microtask: hydrating from localStorage after paint keeps SSR markup stable
  // and satisfies the no-sync-setState-in-effect rule)
  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      try {
        setDailyPersona(localStorage.getItem(DAILY_PERSONA_KEY) || "");
        const last = JSON.parse(localStorage.getItem(DAILY_LAST_KEY) || "null");
        if (last && typeof last.date === "string" && typeof last.topic === "string") setDailyLast(last);
      } catch {
        /* corrupted storage → start fresh */
      }
    });
    return () => { cancelled = true; };
  }, []);

  // categories present on the current board (chips render only for non-empty ones; hidden entirely when nothing classifies)
  const trendsCats = TREND_CATEGORY_IDS.filter((id) => trends.some((tp) => classifyTrendTitle(tp.title) === id));
  const catFiltered = trendsCat === "all" ? trends : trends.filter((tp) => classifyTrendTitle(tp.title) === trendsCat);

  // current slice of the filtered board; "shuffle" cycles through pages
  const trendsPageCount = Math.max(1, Math.ceil(catFiltered.length / TRENDS_PAGE_SIZE));
  const trendsShown = catFiltered.slice(
    (trendsPage % trendsPageCount) * TRENDS_PAGE_SIZE,
    (trendsPage % trendsPageCount) * TRENDS_PAGE_SIZE + TRENDS_PAGE_SIZE
  );
  const trendsSourceLabel =
    trendsSource === "douyin" ? t("trendsSourceDouyin") : trendsSource === "toutiao" ? t("trendsSourceToutiao") : "Google Trends";

  // tap a trend → prefill it as a one-sentence topic and bring the action card into view
  const pickTrend = (tp: TrendTopic) => {
    mobile?.go("create");
    switchMode("topic");
    setTopic(tp.title);
    requestAnimationFrame(() => cardRef.current?.scrollIntoView({ block: "center", behavior: "smooth" }));
  };

  // daily pick: score the full board against the persona keywords, prefill the winner, remember today's pick
  const runDailyPick = () => {
    const pick = pickDailyTrend(trends, dailyPersona);
    if (!pick) return;
    pickTrend(pick.topic);
    setDailyMsg(t(pick.matched ? "dailyPickedMatched" : "dailyPickedFallback").replace("{topic}", pick.topic.title));
    const last = { date: localDateStamp(), topic: pick.topic.title };
    setDailyLast(last);
    try {
      localStorage.setItem(DAILY_LAST_KEY, JSON.stringify(last));
    } catch {
      /* storage full/blocked — the marker is a convenience, not a requirement */
    }
  };

  const onPersonaChange = (v: string) => {
    setDailyPersona(v);
    try {
      localStorage.setItem(DAILY_PERSONA_KEY, v);
    } catch {
      /* ignore */
    }
  };

  const persistImageList = (next: PickedImage[]) => {
    patchStartDraft({
      imageUrls: next.map((img) => img.persistedUrl).filter((u): u is string => Boolean(u)),
    });
  };

  const analyzeReqIdRef = useRef(0);

  const analyzeUploadedImages = async (targetImages: PickedImage[], forceOverwrite: boolean) => {
    if (!targetImages.length || !account?.selected || !llm.apiKey) return;
    const reqId = ++analyzeReqIdRef.current;
    setAnalyzingImages(true);
    setAnalyzeImgErr("");
    try {
      const toDataUrl = (file: File) =>
        new Promise<string>((resolve, reject) => {
          const r = new FileReader();
          r.onload = () => resolve(String(r.result || ""));
          r.onerror = () => reject(new Error("read failed"));
          r.readAsDataURL(file);
        });
      const urls = (
        await Promise.all(
          targetImages.slice(0, 2).map((img) =>
            img.persistedUrl ? Promise.resolve(img.persistedUrl) : img.file ? toDataUrl(img.file) : Promise.resolve(""),
          ),
        )
      ).filter(Boolean);
      if (!urls.length) return;
      const res = await fetch("/api/llm/analyze-product", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          imageUrls: urls,
          llmConfig: {
            baseUrl: llm.baseUrl,
            apiKey: llm.apiKey,
            model: llm.model,
            visionModel: llm.visionModel,
          },
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (reqId !== analyzeReqIdRef.current) return;
      if (!res.ok || !data.analysis) {
        throw new Error(data.error || (locale === "zh" ? "AI 识图失败" : "Vision analysis failed"));
      }
      const a = data.analysis as { productName?: string; sellingPoints?: string[] };
      const latestDraft = useDraftStore.getState().startDraft;
      if (a.productName && (forceOverwrite || !latestDraft.productName.trim())) {
        setProductName(a.productName);
      }
      if (Array.isArray(a.sellingPoints) && a.sellingPoints.length > 0 && (forceOverwrite || !latestDraft.sellingPoints.trim())) {
        setSellingPoints(a.sellingPoints.join("；"));
      }
    } catch (e) {
      if (reqId === analyzeReqIdRef.current && forceOverwrite) {
        setAnalyzeImgErr(e instanceof Error ? e.message : locale === "zh" ? "AI 识图失败" : "Vision analysis failed");
      }
    } finally {
      if (reqId === analyzeReqIdRef.current) setAnalyzingImages(false);
    }
  };

  const addFiles = (files: FileList | null) => {
    const picked = Array.from(files ?? [])
      .filter((file) => file.type.startsWith("image/"))
      .slice(0, 5)
      .map((file) => ({ id: randomUUID(), file }));
    if (!picked.length) return;
    setImages((prev) => [...prev, ...picked].slice(0, 5));
    if (account?.selected && llm.apiKey && !productName.trim()) {
      void analyzeUploadedImages(picked, false);
    }

    // Persist uploaded product photos in background by stable item.id so consecutive multi-adds
    // never discard earlier uploads; removed/reset items are naturally ignored when absent from prev.
    for (const item of picked) {
      if (!item.file) continue;
      const fd = new FormData();
      fd.append("file", item.file);
      void fetch("/api/templates/upload", { method: "POST", body: fd })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (typeof data?.path !== "string") return;
          setImages((prev) => {
            if (!prev.some((img) => img.id === item.id)) return prev;
            const next = prev.map((img) =>
              img.id === item.id ? { id: img.id, persistedUrl: data.path as string } : img,
            );
            persistImageList(next);
            return next;
          });
        })
        .catch(() => {});
    }
  };

  const fillExample = async (ex: ExampleProduct) => {
    ++imageRevision.current;
    setProductName(ex.name);
    setSellingPoints(ex.sellingPoints);
    const next: PickedImage[] = [{ id: randomUUID(), persistedUrl: ex.image }];
    setImages(next);
    persistImageList(next);
  };

  const fillFromLibraryProduct = async (product: (typeof libraryProducts)[number]) => {
    const revision = ++imageRevision.current;
    setProductName(product.name);
    setSellingPoints(product.description || "");
    const next: PickedImage[] = [];
    for (const [i, src] of product.images.slice(0, 5).entries()) {
      if (src.startsWith("/api/files/") || src.startsWith("/examples/")) {
        next.push({ id: randomUUID(), persistedUrl: src });
        continue;
      }
      if (src.startsWith("data:image/")) {
        try {
          const comma = src.indexOf(",");
          const mime = src.slice(5, comma).split(";")[0] || "image/png";
          const bin = atob(src.slice(comma + 1));
          const bytes = new Uint8Array(bin.length);
          for (let k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k);
          const file = new File([bytes], `product-${i}.png`, { type: mime });
          next.push({ id: randomUUID(), file });
        } catch {
          /* non-fatal per image */
        }
        continue;
      }
      try {
        const res = await fetch(src);
        if (!res.ok) continue;
        const blob = await res.blob();
        if (!blob.type.startsWith("image/")) continue;
        const file = new File([blob], `product-${i}.png`, { type: blob.type || "image/png" });
        next.push({ id: randomUUID(), file });
      } catch {
        /* non-fatal per image */
      }
    }
    if (revision !== imageRevision.current) return;
    if (next.length > 0) {
      setImages(next);
      persistImageList(next);
    }
  };

  const previewImage = previewImageId ? images.find((img) => img.id === previewImageId) ?? null : null;
  useEffect(() => {
    if (!previewImageId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPreviewImageId(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [previewImageId]);

  const canStart =
    mode === "topic"
      ? topic.trim().length >= 2
      : mode === "link"
      ? /^https?:\/\/.+/i.test(link.trim())
      : images.length >= 1 && productName.trim().length > 0;

  const startHint = mode === "topic" ? (locale === "zh" ? "请输入至少两个字的主题" : "Enter a topic of at least two characters")
    : mode === "link" ? (locale === "zh" ? "粘贴以 http 或 https 开头的商品链接" : "Paste a product URL starting with http or https")
    : !images.length ? (locale === "zh" ? "请添加至少一张商品图" : "Add a product image")
    : (locale === "zh" ? "请填写商品名称" : "Enter a product name");

  // read LLM config live from the store: after one-click setup the newly written Key is immediately available in the same tick, avoiding stale closure values
  const llmConfig = () => {
    const l = useSettingsStore.getState().llm;
    return { baseUrl: l.baseUrl, apiKey: l.apiKey, model: l.model, visionModel: l.visionModel };
  };

  // creation-time choices flow into script generation and the script page's finishing gate
  const creationPreset = () => FORM_PRESETS[form];
  const genQuery = () => {
    const p =
      (form === "presenter" || form === "drama") && presenterId
        ? `&presenter=${encodeURIComponent(presenterId)}`
        : "";
    return `&gen=ai${p}`;
  };
  const creationCharacter = () => {
    if ((form !== "presenter" && form !== "drama") || !presenterId) return null;
    const c = characters.find((x) => x.id === presenterId);
    return c ? { id: c.id, name: c.name, appearance: c.appearance || "", voiceStyle: c.voiceProfile?.style } : null;
  };

  // step labels for the busy takeover, per entry mode (rendered as a live checklist)
  const busySteps =
    mode === "upload"
      ? [t("stageCreate"), t("stageUpload"), t("stageScript")]
      : mode === "link"
      ? [t("stageIngest"), t("stageScript")]
      : [t("stageScript")];

  const postScriptStream = async (
    url: string,
    payload: Record<string, unknown>,
    fallbackError: string,
  ): Promise<Record<string, unknown>> => {
    setThinkingText("");
    setSearchInfo(null);
    setScriptPhase("searching");
    setWrittenChars(0);
    setWrittenShots(0);

    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, stream: true }),
    });
    const contentType = res.headers.get("content-type") || "";
    if (!contentType.includes("text/event-stream") || !res.body) {
      const data = await res.json().catch(() => ({}));
      if (data.projectId) setRetryProject(String(data.projectId));
      if (!res.ok) throw new Error(data.error || fallbackError);
      return data;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let donePayload: Record<string, unknown> | null = null;

    let notifiedProject = false;
    const handleEvent = (raw: string) => {
      const line = raw
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trimStart())
        .join("\n");
      if (!line) return;
      let evt: Record<string, unknown>;
      try {
        evt = JSON.parse(line);
      } catch {
        return;
      }
      if (typeof evt.projectId === "string" && evt.projectId) {
        setRetryProject(evt.projectId);
        if (!notifiedProject) {
          notifiedProject = true;
          refreshProjects();
        }
      }
      if (evt.type === "status" && typeof evt.stage === "string") {
        setScriptPhase(evt.stage as "analyzing" | "searching" | "thinking" | "writing" | "retrying" | "saving");
      } else if (evt.type === "search_done" && typeof evt.count === "number") {
        setSearchInfo({
          count: evt.count,
          titles: Array.isArray(evt.titles) ? evt.titles.filter((v): v is string => typeof v === "string") : [],
        });
      } else if (evt.type === "reasoning" && typeof evt.delta === "string") {
        setScriptPhase("thinking");
        setThinkingText((prev) => (prev + evt.delta).slice(-12000));
      } else if (evt.type === "progress") {
        setScriptPhase("writing");
        if (typeof evt.chars === "number") setWrittenChars(evt.chars);
        if (typeof evt.shots === "number") setWrittenShots(evt.shots);
      } else if (evt.type === "error") {
        throw new Error(typeof evt.error === "string" && evt.error ? evt.error : fallbackError);
      } else if (evt.type === "done") {
        donePayload = evt;
      }
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let sepIdx = buffer.indexOf("\n\n");
        while (sepIdx !== -1) {
          const chunk = buffer.slice(0, sepIdx);
          buffer = buffer.slice(sepIdx + 2);
          handleEvent(chunk);
          sepIdx = buffer.indexOf("\n\n");
        }
      }
      if (buffer.trim()) handleEvent(buffer);
    } finally {
      reader.releaseLock();
    }

    if (!donePayload) throw new Error(fallbackError);
    return donePayload;
  };

  const resolveTargetDuration = () => {
    if (typeof targetDuration === "number") return targetDuration;
    // Smart default (30–45s commerce sweet spot): gives room for full spoken pitch + multi-scene continuity
    if (form === "drama") return 45;
    if (form === "montage") return 30;
    return 40;
  };

  const startTopic = async () => {
    setStageIdx(0);
    const data = await postScriptStream(
      "/api/topic/script",
      { topic: topic.trim(), narrationStyle: "knowledge", targetDuration: resolveTargetDuration(), llmConfig: llmConfig() },
      t("errTopicScript"),
    );
    if (!data.projectId) {
      throw new Error(typeof data.error === "string" ? data.error : t("errTopicScript"));
    }
    refreshProjects();
    resetStartDraft();
    router.push(`/project/${data.projectId}/script?auto=1${genQuery()}`);
  };

  const startUpload = async () => {
    setStageIdx(0);
    const projectRes = await fetch("/api/project", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: t("projectName", { name: productName }), productName, productCategory: "other", productDescription: sellingPoints, productImages: [] }),
    });
    if (!projectRes.ok) {
      const errData = await projectRes.json().catch(() => ({}));
      throw new Error(errData.error ? `${t("errProjectCreate")}: ${errData.error}` : t("errProjectCreate"));
    }
    const project = await projectRes.json();
    refreshProjects();

    setStageIdx(1);
    // Preserve exact UI slot order so productImages[0] is always the user's first chosen photo.
    const orderedSlots: Array<string | null> = images.map(() => null);
    const filesToUpload: Array<{ slotIdx: number; file: File }> = [];
    for (const [idx, img] of images.entries()) {
      if (img.file) {
        filesToUpload.push({ slotIdx: idx, file: img.file });
      } else if (img.persistedUrl) {
        if (/^\/api\/files\//.test(img.persistedUrl)) {
          orderedSlots[idx] = img.persistedUrl;
        } else {
          const res = await fetch(img.persistedUrl);
          if (!res.ok) throw new Error(t("errUpload"));
          const blob = await res.blob();
          filesToUpload.push({ slotIdx: idx, file: new File([blob], `product-${idx}.png`, { type: blob.type || "image/png" }) });
        }
      }
    }
    if (filesToUpload.length > 0) {
      const fd = new FormData();
      filesToUpload.forEach(({ file }) => fd.append("files", file));
      fd.append("projectId", project.id);
      const uploadRes = await fetch("/api/upload", { method: "POST", body: fd });
      if (!uploadRes.ok) throw new Error(t("errUpload"));
      const data = await uploadRes.json();
      const uploadedPaths: string[] = Array.isArray(data.paths) ? data.paths : [];
      filesToUpload.forEach(({ slotIdx }, i) => {
        if (uploadedPaths[i]) orderedSlots[slotIdx] = uploadedPaths[i];
      });
    }
    const paths = orderedSlots.filter((p): p is string => Boolean(p));
    const updateRes = await fetch(`/api/project/${project.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ productImages: paths }),
    });

    if (!updateRes.ok) throw new Error(t("errUpload"));

    setStageIdx(2);
    setRetryProject(project.id);
    await postScriptStream(
      "/api/llm/script",
      {
        projectId: project.id,
        productName,
        category: "other",
        productDescription: sellingPoints,
        targetDuration: resolveTargetDuration(),
        styleType: creationPreset().styleType,
        videoMode: creationPreset().videoMode,
        productImages: paths,
        llmConfig: llmConfig(),
        ...(creationCharacter() && { character: creationCharacter() }),
      },
      t("errScript"),
    );
    refreshProjects();
    resetStartDraft();
    router.push(`/project/${project.id}/script?auto=1${genQuery()}`);
  };

  // paste a product URL → ingest (fetch page, parse title/price/images, create project) → auto-generate script → script page
  const startLink = async () => {
    setStageIdx(0);
    const ingestRes = await fetch("/api/ingest/product", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: link.trim(), createProject: true }),
    });
    const data = await ingestRes.json().catch(() => ({}));
    if (!ingestRes.ok || !data.projectId) throw new Error(data.error || t("errIngest"));
    const p = data.product || {};
    setStageIdx(1);
    setRetryProject(data.projectId);
    await postScriptStream(
      "/api/llm/script",
      {
        projectId: data.projectId,
        productName: p.title || t("linkProductFallback"),
        category: "other",
        productDescription: p.description || "",
        targetDuration: resolveTargetDuration(),
        styleType: creationPreset().styleType,
        videoMode: creationPreset().videoMode,
        productImages: data.productImages || [],
        llmConfig: llmConfig(),
        ...(creationCharacter() && { character: creationCharacter() }),
      },
      t("errScript"),
    );
    resetStartDraft();
    router.push(`/project/${data.projectId}/script?auto=1${genQuery()}`);
  };

  // actually run generation (shared by all modes); restore busy/stage on failure
  const runGeneration = async () => {
    setBusy(true);
    setRetryProject("");
    setError(null);
    setThinkingText("");
    setThinkingExpanded(false);
    setSearchInfo(null);
    setScriptPhase("");
    setWrittenChars(0);
    setWrittenShots(0);
    setElapsedSec(0);
    try {
      if (mode === "topic") await startTopic();
      else if (mode === "link") await startLink();
      else await startUpload();
    } catch (e) {
      refreshProjects();
      setError(e instanceof Error ? e.message : t("errGeneric"));
      setBusy(false);
      setStageIdx(0);
      setScriptPhase("");
    }
  };

  const onStart = () => {
    if (!canStart || busy) return;
    if (!account?.selected || !llm.apiKey || !account.catalog.text.includes(llm.model)) {
      setAccessOpen(true);
      return;
    }
    runGeneration();
  };


  return (
    <main className="cf-root" data-composing={busy || mobile?.section === "create"}>
      <ModelAccessDialog open={accessOpen} onClose={() => setAccessOpen(false)} />
      {activeRemixTemplateId && remix && (
        <div className="cf-studio">
          <TemplateRemixStudio key={remix.id} template={remix} onBack={closeRemix} onSwitchTemplate={closeRemix} />
        </div>
      )}
      <div hidden={Boolean(activeRemixTemplateId && remix)}>
        <div className="cf-hero">
        <LaunchpadWave />
        <header className="cf-pagehead">
          {mobile && !busy && <button className="cf-mobile-back" onClick={mobile.back} aria-label={common("back")}><ChevronLeft /></button>}
          {inProgress > 0 && <Link href="/projects" className="rc-progress"><i />{inProgress} {locale === "zh" ? "个项目进行中" : "projects in progress"}</Link>}
          <button className="rc-account" onClick={() => setAccessOpen(true)}>
            {/* eslint-disable-next-line @next/next/no-img-element -- local application mark */}
            <img src="/randian-logo.png" width="19" height="19" alt="" />
            <span>{account?.name || (locale === "zh" ? "登录燃点 AI" : "Sign in to Randian AI")}</span>
            {balance && <strong>{balance}</strong>}
          </button>
        </header>

        <section id="work-create" aria-labelledby="work-create-title" className="cf-create">
          <h1 id="work-create-title">
            {t("createTitle")}
            <svg aria-hidden="true" width="30" height="30" viewBox="0 0 30 30" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round">
              <path d="M4 11 7 3M12 16 23 7M17 24 27 23" />
            </svg>
          </h1>
          <div className="cf-card" data-mode={mode} ref={cardRef}>
            {busy ? (
              /* busy takeover: the whole card becomes a live checklist so the 20–60s
                 creation wait reads as progress, not a frozen button */
              <div className="cf-prog">
                <div className="cf-prog-title">
                  <span className="cf-spin" />
                  {t("progTitle")}
                </div>
                <div className="cf-prog-steps">
                  {busySteps.map((label, i) => (
                    <div key={label} className={`cf-prog-step${i < stageIdx ? " done" : i === stageIdx ? " on" : ""}`}>
                      <span className="ic">
                        {i < stageIdx ? (
                          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M5 13l5 5L20 6" /></svg>
                        ) : i === stageIdx ? (
                          <span className="cf-spin sm" />
                        ) : (
                          i + 1
                        )}
                      </span>
                      {label}
                    </div>
                  ))}
                </div>
                <div className="cf-prog-hint">
                  {scriptPhase === "analyzing"
                    ? (locale === "zh" ? "正在识别商品图卖点…" : "Analyzing product photos…")
                    : scriptPhase === "searching"
                    ? (locale === "zh" ? `正在联网检索最新资料…（已用 ${elapsedSec}s）` : `Searching live web info… (${elapsedSec}s)`)
                    : scriptPhase === "thinking"
                    ? (locale === "zh" ? `模型正在深度思考脚本结构…（已用 ${elapsedSec}s）` : `Model is thinking through the script… (${elapsedSec}s)`)
                    : scriptPhase === "writing"
                    ? (locale === "zh"
                        ? `正在撰写分镜脚本${writtenShots > 0 ? `（已写出 ${writtenShots} 镜` : "（"}${writtenChars > 0 ? `${writtenShots > 0 ? " · " : ""}${writtenChars} 字` : ""} · 已用 ${elapsedSec}s）`
                        : `Writing shots (${writtenShots} shots · ${writtenChars} chars · ${elapsedSec}s)`)
                    : scriptPhase === "retrying"
                    ? (locale === "zh" ? `正在校准脚本格式…（已用 ${elapsedSec}s）` : `Refining script format… (${elapsedSec}s)`)
                    : scriptPhase === "saving"
                    ? (locale === "zh" ? "脚本已生成，正在进入分镜页…" : "Script ready, opening storyboard…")
                    : `${t("progHint")}${elapsedSec > 0 ? ` · ${elapsedSec}s` : ""}`}
                </div>
                {searchInfo && searchInfo.count > 0 && (
                  <div className="mt-2 inline-flex max-w-full items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs text-emerald-700 dark:text-emerald-400">
                    <span>🌐</span>
                    <span className="truncate">
                      {locale === "zh"
                        ? `已联网参考 ${searchInfo.count} 条最新资料${searchInfo.titles[0] ? `（${searchInfo.titles[0]} 等）` : ""}`
                        : `Grounded with ${searchInfo.count} live web results`}
                    </span>
                  </div>
                )}
                {thinkingText && (
                  <div className="mt-3 rounded-xl border border-border/70 bg-muted/40 p-3 text-left">
                    <div className="mb-1.5 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                      <span className="font-medium">
                        {locale === "zh" ? "AI 思考过程（思维链）" : "AI Thinking Process"}
                      </span>
                      <button
                        type="button"
                        onClick={() => setThinkingExpanded((v) => !v)}
                        className="text-[11px] text-primary hover:underline"
                      >
                        {thinkingExpanded
                          ? (locale === "zh" ? "收起" : "Collapse")
                          : (locale === "zh" ? "展开完整思考" : "Expand")}
                      </button>
                    </div>
                    <div
                      ref={thinkingBoxRef}
                      className={`overflow-y-auto whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-muted-foreground ${
                        thinkingExpanded ? "max-h-72" : "max-h-24"
                      }`}
                    >
                      {thinkingText}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <>
            <div className="cf-tabs" role="group" aria-label={t("newProject")}>
              <button aria-pressed={mode === "topic"} onClick={() => switchMode("topic")}><Type />{t("tabTopic")}</button>
              <button aria-pressed={mode === "upload"} onClick={() => switchMode("upload")}><ImageIcon />{t("tabUpload")}</button>
            </div>

            {mode === "upload" ? (
              <>
                <div
                  className={`cf-drop${isDragging ? " drag" : ""}${images.length > 0 ? " has-images" : ""}`}
                  role={images.length === 0 ? "button" : undefined}
                  tabIndex={images.length === 0 ? 0 : undefined}
                  aria-label={images.length === 0 ? t("dropTitle") : undefined}
                  onKeyDown={images.length === 0 ? (e) => { if (e.key === " " || e.key === "Enter") { e.preventDefault(); fileRef.current?.click(); } } : undefined}
                  onClick={images.length === 0 ? () => fileRef.current?.click() : undefined}
                  onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
                  onDragLeave={(e) => { e.preventDefault(); setIsDragging(false); }}
                  onDrop={(e) => { e.preventDefault(); setIsDragging(false); addFiles(e.dataTransfer.files); }}
                >
                  {images.length === 0 ? (
                    <>
                      <div className="cf-dic"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="M17 8l-5-5-5 5" /><path d="M12 3v12" /></svg></div>
                      <div className="cf-dt">{t("dropTitle")}</div>
                      <div className="cf-ds">{t("dropSub")}</div>
                    </>
                  ) : (
                    <div className="cf-thumb-grid">
                      {images.map((img, idx) => (
                        <div key={img.id} className="cf-thumb" onClick={() => setPreviewImageId(img.id)} title={locale === "zh" ? "点击查看大图" : "Click to preview"}>
                          <ProductThumbnail image={img} alt={t("imgAlt")} />
                          {idx === 0 && (
                            <span className="cf-thumb-badge">{locale === "zh" ? "主参考" : "Main"}</span>
                          )}
                          <button
                            type="button"
                            className="cf-thumb-rm"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (previewImageId === img.id) setPreviewImageId(null);
                              setImages((prev) => {
                                const next = prev.filter((item) => item.id !== img.id);
                                persistImageList(next);
                                return next;
                              });
                            }}
                            aria-label={t("removeAria")}
                          >
                            <X size={13} />
                          </button>
                        </div>
                      ))}
                      {images.length < 5 && (
                        <button
                          type="button"
                          className="cf-thumb-add"
                          onClick={() => fileRef.current?.click()}
                        >
                          <Plus size={18} />
                          <span>{locale === "zh" ? `添加 (${images.length}/5)` : `Add (${images.length}/5)`}</span>
                        </button>
                      )}
                    </div>
                  )}
                  <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} />
                </div>
                {previewImage && (
                  <div className="cf-lightbox" role="dialog" aria-modal="true" onClick={() => setPreviewImageId(null)}>
                    <div className="cf-lightbox-inner" onClick={(e) => e.stopPropagation()}>
                      <ProductThumbnail image={previewImage} alt={t("imgAlt")} className="cf-lightbox-img" />
                      <button type="button" className="cf-lightbox-close" onClick={() => setPreviewImageId(null)} aria-label={common("close")}>
                        <X size={18} />
                      </button>
                    </div>
                  </div>
                )}
                {libraryProducts.length > 0 && (
                  <div className="cf-examples cf-library-row">
                    <span>{locale === "zh" ? "商品库" : "Library"}</span>
                    {libraryProducts.slice(0, 5).map((p) => (
                      <button key={p.id} type="button" className="cf-chip" title={p.description || p.name} onClick={() => void fillFromLibraryProduct(p)}>
                        {p.images[0] && (
                          // eslint-disable-next-line @next/next/no-img-element -- local product library image
                          <img src={p.images[0]} width={36} height={36} alt="" />
                        )}
                        {p.name}
                      </button>
                    ))}
                  </div>
                )}
                <div className="cf-examples">
                  <span>{t("examplesLabel")}</span>
                  {examples.slice(0, 3).map(ex => <button key={ex.id} type="button" className="cf-chip" title={`${ex.name} · ¥${ex.price}`} onClick={() => fillExample(ex)}>
                    {/* eslint-disable-next-line @next/next/no-img-element -- packaged sample image */}
                    <img src={ex.image} width={36} height={36} alt="" />{ex.name}
                  </button>)}
                  <Link href="/examples/showcase" className="cf-chip cf-chip-text">{locale === "zh" ? "离线样片试改" : "Try offline demos"}<ArrowRight size={14} /></Link>
                </div>
                <div className="cf-fields">
                <label className="cf-field">
                  <span className="flex items-center justify-between gap-2">
                    <span>{t("productField")}</span>
                    {images.length > 0 && account?.selected && llm.apiKey && (
                      <button
                        type="button"
                        disabled={analyzingImages}
                        onClick={(e) => {
                          e.preventDefault();
                          void analyzeUploadedImages(images, true);
                        }}
                        className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-0.5 text-[11px] font-medium text-primary hover:bg-muted disabled:opacity-50"
                      >
                        <Sparkles size={11} />
                        {analyzingImages
                          ? (locale === "zh" ? "AI 识图中…" : "Analyzing…")
                          : (locale === "zh" ? "AI 识图填充" : "AI Auto-fill")}
                      </button>
                    )}
                  </span>
                  <input className="cf-input" required value={productName} onChange={(e) => setProductName(e.target.value)} placeholder={t("productNamePlaceholder")} />
                </label>
                <label className="cf-field"><span>{t("pointsField")} <small>{t("optional")}</small></span>
                  <textarea className="cf-area" value={sellingPoints} onChange={(e) => setSellingPoints(e.target.value)} placeholder={t("sellingPointsPlaceholder")} />
                </label></div>
                {analyzeImgErr && <p className="cf-err">{analyzeImgErr}</p>}
              </>
            ) : mode === "link" ? (
              <div className="cf-field" style={{ marginTop: 0 }}>
                <input
                  aria-label={t("tabLink")} className="cf-input"
                  value={link}
                  onChange={(e) => setLink(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") onStart(); }}
                  placeholder={t("linkPlaceholder")}
                />
                <div className="cf-ds" style={{ marginTop: 8 }}>{t("linkHint")}</div>
              </div>
            ) : (
              <div className="cf-field" style={{ marginTop: 0 }}>
                <textarea rows={3} className="cf-area rc-prompt" aria-label={t("tabTopic")} onKeyDown={e => { if (!e.nativeEvent.isComposing && e.key === "Enter" && (e.ctrlKey || e.metaKey)) onStart(); }} value={topic} onChange={(e) => setTopic(e.target.value)} placeholder={t("topicPlaceholder")} />
              </div>
            )}

            {/* commerce form: what the finished AI video looks like */}
            {mode !== "topic" && (
              <div className="cf-formrow">
                <span className="cf-form-lbl">{t("formLabel")}</span>
                {(Object.keys(FORM_PRESETS) as FormId[]).map((f) => (
                  <button
                    key={f}
                    type="button"
                    className={`cf-fchip${form === f ? " on" : ""}`}
                    title={t(`form_${f}_tip`)}
                    onClick={() => setForm(f)}
                  >
                    {t(`form_${f}`)}
                  </button>
                ))}
              </div>
            )}
            {/* target duration: flexible shot pacing (never hardcoded to 3×5s) */}
            <div className="cf-formrow">
              <span className="cf-form-lbl">{locale === "zh" ? "目标时长" : "Duration"}</span>
              {(["auto", 15, 20, 30, 45, 60, 90] as const).map((dur) => (
                <button
                  key={String(dur)}
                  type="button"
                  className={`cf-fchip${targetDuration === dur ? " on" : ""}`}
                  onClick={() => setTargetDuration(dur)}
                >
                  {dur === "auto" ? (locale === "zh" ? "智能（30-45s）" : "Auto (30-45s)") : `${dur}s`}
                </button>
              ))}
            </div>
            {/* presenter picking follows the domestic digital-human convention: face → lines → voice */}
            {mode !== "topic" && (form === "presenter" || form === "drama") && characters.length > 0 && (
              <div className="cf-formrow">
                <span className="cf-form-lbl">{t("presenterLabel")}</span>
                <select className="cf-form-select" value={presenterId} onChange={(e) => setPresenterId(e.target.value)}>
                  <option value="">{t("presenterAuto")}</option>
                  {characters.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>
            )}
            {account?.selected ? (
              <div className="cf-models">
                <button className="cf-token" onClick={() => setAccessOpen(true)}>
                  <Settings2 size={15} />{t("modelDefaults")} · {token?.name || "#" + account.selected}<ChevronDown size={14} />
                </button>
                <CreationModels visuals />
                {!account.catalog.text.length && <p className="cf-err">{t("noTextModel")}</p>}
              </div>
            ) : null}
            <details className="cf-options">
              <summary>{t("moreOptions")}</summary>
              <ProductionProfilePicker />
            </details>
            <div className="cf-cta-row">
              {(!mobile || mode !== "upload") && <button type="button" aria-label={t("dropTitle")} title={t("dropTitle")} className="rc-add" onClick={() => {
                switchMode("upload");
                requestAnimationFrame(() => fileRef.current?.click());
              }}><ImagePlus size={17} />{mobile && t("tabUpload")}</button>}
              {!account?.selected && (
                <button className="cf-pick-models" onClick={() => setAccessOpen(true)}>
                  <Settings2 size={15} />{t("selectModels")}
                </button>
              )}
              <span className="rc-mode-note" aria-live="polite">{canStart ? t("genAiDesc") : startHint}</span>
              <button className="cf-cta" aria-label={t("ctaStart")} title={t("ctaStart")} onClick={onStart} disabled={!canStart || busy}>
                <Sparkles size={16} />{t("ctaStart")}
              </button>
            </div>
            {error && <div role="alert" className="cf-err">{error}
              {retryProject && <Link className="ml-2 underline" href={`/project/${retryProject}/script`}>
                {locale === "zh" ? "项目已保存，打开项目重试脚本" : "Project saved. Retry the script in this project."}
              </Link>}
            </div>}
              </>
            )}
          </div>

        </section>
        </div>

        <div hidden={busy || mobile?.section === "create"}>
          <TemplatesPlaza
            hasRecent={recent.length > 0}
            mobile={mobile}
            openAccess={() => setAccessOpen(true)}
            onRemix={openRemix}
            recentProjects={
            <section id="work-recent" className="cf-recent">
              <div className="cf-sectionhead"><h2>{t("recentLabel")}</h2><Link href="/projects">{t("recentAll")} <ArrowRight size={14}/></Link></div>
              {recent.length ? <div className="cf-project-list">
                <div className="cf-project-columns" aria-hidden="true">
                  <span>{t("projectColumn")}</span><span>{t("stageColumn")}</span><span>{t("updatedColumn")}</span>
                </div>
                {recent.map(project => {
                  const thumbnail = Array.isArray(project.productImages) && project.productImages.find(url => typeof url === "string" && (url.startsWith("/api/files/") || url.startsWith("/examples/")));
                  return <div key={project.id} className="group flex items-center gap-1">
                    <Link href={`/project/${project.id}/${stepFor(project.status, project.sourceType, project.totalShots)}`} className="cf-project flex-1 min-w-0">
                      <span className="cf-project-name">
                        {thumbnail ? <span className="cf-project-poster">
                          {/* eslint-disable-next-line @next/next/no-img-element -- user's local project photo */}
                          <img src={thumbnail} alt="" width={36} height={30}/>
                        </span> : <span className="cf-project-poster"><FileVideo size={16}/></span>}
                        <span className="cf-project-title">{project.name || project.productName || t("untitledProject")}</span>
                      </span>
                      <span className="cf-stage">{t(stageKeyFor(project.status))}{project.status === "assets" && project.totalShots > 0 ? " " + project.savedShots + "/" + project.totalShots : ""}</span>
                      <time>{formatRelativeTime(project.updatedAt, locale)}</time>
                    </Link>
                    <button
                      type="button"
                      title={locale === "zh" ? "删除项目" : "Delete project"}
                      aria-label={locale === "zh" ? "删除项目" : "Delete project"}
                      onClick={async () => {
                        const res = await fetch(`/api/project/${encodeURIComponent(project.id)}`, { method: "DELETE" });
                        if (res.ok) refreshProjects();
                      }}
                      className="shrink-0 rounded-md px-2 py-1 text-xs text-muted-foreground opacity-0 transition-opacity hover:bg-destructive/10 hover:text-destructive group-hover:opacity-100 focus-visible:opacity-100"
                    >
                      {locale === "zh" ? "删除" : "Delete"}
                    </button>
                  </div>;
                })}
              </div> : <p className="cf-empty"><FolderOpen size={17} />{t(recentStatus === "error" ? "recentError" : recentStatus === "loading" ? "recentLoading" : "recentEmpty")}</p>}
            </section>
            }
            trends={trends.length > 0 && (
            <div className="cf-trends">
              <div className="cf-trends-head">
                <span className="cf-trends-lbl">{t("trendsLabel")}</span>
                <button type="button" className="cf-trends-more" onClick={() => setTrendsPage((p) => p + 1)}>
                  {t("trendsRefresh")}
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"><path d="M21 12a9 9 0 1 1-2.64-6.36" /><path d="M21 3v6h-6" /></svg>
                </button>
              </div>
              {trendsCats.length > 1 && (
                <div className="cf-trends-cats">
                  {(["all", ...trendsCats] as const).map((id) => (
                    <button
                      key={id}
                      type="button"
                      className={`cf-cat${trendsCat === id ? " on" : ""}`}
                      onClick={() => { setTrendsCat(id); setTrendsPage(0); }}
                    >
                      {id === "all" ? t("trendCatAll") : t(`trendCat_${id}`)}
                    </button>
                  ))}
                </div>
              )}
              {/* ranked list rows: scan-friendly, one action per row (was a wall of glued pills) */}
              <div className="cf-trend-list">
                {trendsShown.map((tp, i) => (
                  <div key={`${tp.source || "t"}-${tp.rank ?? tp.title}`} className="cf-trow">
                    <b className={`trk${typeof tp.rank === "number" && tp.rank <= 3 ? " hot" : ""}`}>
                      {typeof tp.rank === "number" ? tp.rank : i + 1}
                    </b>
                    <button
                      type="button"
                      className="ttl"
                      title={tp.context || tp.title}
                      onClick={() => pickTrend(tp)}
                    >
                      {tp.title}
                    </button>
                    {tp.traffic && <span className="tv">{tp.traffic}</span>}
                    <Link
                      href={`/project/clone?trend=${encodeURIComponent(tp.title)}`}
                      className="tclone"
                      title={t("trendCloneAria")}
                      aria-label={t("trendCloneAria")}
                    >
                      {t("trendCloneLabel")}
                    </Link>
                  </div>
                ))}
              </div>
              <div className="cf-trends-src">{t("trendsSourceNote", { source: trendsSourceLabel })}</div>

              <div className="cf-daily">
                <span className="cf-daily-lbl">{t("dailyLabel")}</span>
                <input
                  className="cf-daily-input"
                  value={dailyPersona}
                  onChange={(e) => onPersonaChange(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") runDailyPick(); }}
                  placeholder={t("dailyPersonaPlaceholder")}
                />
                <button type="button" className="cf-daily-btn" onClick={runDailyPick}>{t("dailyPick")}</button>
              </div>
              {(dailyMsg || (dailyLast && dailyLast.date === localDateStamp())) && (
                <div className="cf-daily-msg">
                  {dailyMsg || t("dailyDoneHint").replace("{topic}", dailyLast?.topic ?? "")}
                </div>
              )}
            </div>
            )}
          />
        </div>
      </div>
    </main>
  );
}
