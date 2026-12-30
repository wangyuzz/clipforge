"use client";

import { DUB_LANGUAGES } from "@/lib/tts-voices";
import { formatVersion } from "@/lib/script-version-label";
import { useState, useEffect, useRef } from "react";
import { useParams, useSearchParams } from "next/navigation";
import { LuCheck, LuCircleCheck, LuFilm, LuDownload, LuLink2, LuFileText, LuPlus, LuHouse, LuShuffle, LuLoaderCircle, LuSparkles, LuImage, LuLayoutGrid, LuQrCode, LuScanLine, LuLanguages, LuShieldCheck, LuTriangleAlert, LuCircleX, LuClipboardCheck } from "react-icons/lu";
import Link from "next/link";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { narrationSettings, useSettingsStore } from "@/lib/stores/settings-store";
import { useRecentProjects } from "@/components/recent-projects";
import { buildPublishPack, buildAiDeclaration, type CommentKit } from "@/lib/publish-pack";
import { readSseJsonStream } from "@/lib/sse-client";
import { ThinkingProgress } from "@/components/thinking-progress";
import { DownloadProgressButton } from "@/components/download-progress-button";
import { buildShopLink } from "@/lib/shop-link";
import { useT, useLocale } from "@/lib/i18n";
import { ProjectHeader } from "@/components/project-header";
import { ReviewDelivery } from "@/components/review-delivery";
import { CaptionRevision } from "@/components/caption-revision";
import { PerformanceFeedback } from "@/components/performance-feedback";

import { PlatformExportPanel } from "@/components/platform-export-panel";
import { VideoQcPanel } from "@/components/video-qc-panel";

// A/B variant presets: re-render one video per preset using existing params (subtitle style + BGM mood) to compare which converts better in ads (no key required throughout)
const AB_PRESETS: { key: string; labelKey: string; compose: Record<string, unknown> }[] = [
  { key: "karaoke", labelKey: "abVariantKaraoke", compose: { karaoke: true, bgmMood: "upbeat" } },
  { key: "rapid", labelKey: "abVariantRapid", compose: { bgmMood: "energetic" } },
];

// script style → i18n key (resolved to translated text at render time)
const styleLabelKeys: Record<string, string> = {
  pain_point: "stylePainPoint",
  scene: "styleScene",
  comparison: "styleComparison",
  story: "styleStory",
  drama: "styleDrama",
  reversal: "styleReversal",
  interview: "styleInterview",
  unboxing: "styleUnboxing",
  product_pov: "styleProductPov",
  talking_head: "styleTalkingHead",
  auto: "styleAuto",
};

interface Composition {
  id: string;
  scriptId?: string | null;
  label?: string | null;
  url: string | null;
  fileName: string;
  duration?: number | null;
  resolution: string | null;
  aspectRatio: string | null;
  status: string;
  createdAt: string | null;
}

interface ScriptInfo {
  styleType: string;
  totalDuration: number;
  shotCount: number;
}

export default function ExportPage() {
  const requested = useSearchParams().get("compositionId");
  return <ExportVersion key={requested} requested={requested} />;
}

function ExportVersion({ requested }: { requested: string | null }) {
  const t = useT("exportPage");
  const locale = useLocale();
  const { id } = useParams<{ id: string }>();
  const [toast, setToast] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const player = useRef<HTMLVideoElement>(null);
  const [projectName, setProjectName] = useState("");
  const [sourceType, setSourceType] = useState<string | null>(null);
  const [replicaTask, setReplicaTask] = useState<{
    taskId: string;
    provider: string;
    model: string;
    status: string;
    error?: string | null;
    startedAt: number;
    apiProgress?: number;
  } | null>(null);
  const [replicaNowMs, setReplicaNowMs] = useState<number>(() => Date.now());
  const [composition, setComposition] = useState<Composition | null>(null);
  // full output history (variant-matrix renders carry a label) — the latest-only view hid variants
  const [history, setHistory] = useState<Array<{ id: string; scriptId?: string | null; url: string | null; label?: string | null; createdAt?: string | number | null }>>([]);
  const [scriptInfo, setScriptInfo] = useState<ScriptInfo | null>(null);
  const [fileSize, setFileSize] = useState<string>("");
  // publish copy
  const { llm, providers } = useSettingsStore();
  const { refreshProjects } = useRecentProjects();
  const [productMeta, setProductMeta] = useState<{ productName: string; category: string; description: string; shopUrl?: string; affiliateCode?: string } | null>(null);
  const [publish, setPublish] = useState<{ loading: boolean; titles: string[]; hashtags: string[]; caption: string; commentKit?: CommentKit; shopLink?: string; error?: string; template?: boolean }>({ loading: false, titles: [], hashtags: [], caption: "" });
  const [publishThinking, setPublishThinking] = useState("");
  const [publishStage, setPublishStage] = useState("");
  const [publishChars, setPublishChars] = useState(0);
  // A/B variant generation (re-render with different subtitle styles and BGM, one each, for ad comparison)
  const [abVariants, setAbVariants] = useState<{ key: string; labelKey: string; status: "running" | "done" | "error"; url?: string }[]>([]);
  const [abRunning, setAbRunning] = useState(false);

  const showToast = (message: string) => {
    setToast(message);
    setTimeout(() => setToast(null), 3000);
  };

  const copyText = async (text: string) => {
    try { await navigator.clipboard.writeText(text); showToast(t("copied")); } catch { showToast(t("copyFailed")); }
  };

  // sequentially re-render each A/B variant (different subtitle style + BGM); produce a download link as each one completes; no key required throughout
  const generateAbVariants = async () => {
    if (abRunning) return;
    setAbRunning(true);
    setAbVariants(AB_PRESETS.map((p) => ({ key: p.key, labelKey: p.labelKey, status: "running" as const })));
    const rawDirectFilm =
      history.find(
        (c) =>
          (!composition?.scriptId || c.scriptId === composition.scriptId) &&
          typeof c.label === "string" &&
          /^(?:九宫格整片|短剧整片)/.test(c.label) &&
          !/·\s*后期包装$/.test(c.label) &&
          Boolean(c.url),
      ) ??
      (composition?.id &&
      typeof composition.label === "string" &&
      /^(?:九宫格整片|短剧整片)/.test(composition.label) &&
      !/·\s*后期包装$/.test(composition.label)
        ? composition
        : null);
    const isDirectFilmComp = Boolean(rawDirectFilm?.id);
    for (const p of AB_PRESETS) {
      try {
        const res = await fetch(`/api/project/${id}/compose`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...(composition?.scriptId ? { scriptId: composition.scriptId } : {}),
            ...(isDirectFilmComp && rawDirectFilm ? { sourceCompositionId: rawDirectFilm.id, subtitlePosition: "none" } : {}),
            resolution: composition?.resolution === "720p" ? "720p" : "1080p",
            aspectRatio: composition?.aspectRatio || "9:16",
            ...narrationSettings(),
            freeBgm: true,
            ...p.compose,
            ...(isDirectFilmComp ? { subtitlePosition: "none" } : {}),
          }),
        });
        if (!res.ok) throw new Error("compose failed");
        // poll by the compositionId from this render (avoids GET latest aliasing multiple same-second variants to the same file)
        const { compositionId } = await res.json();
        const url = await new Promise<string>((resolve, reject) => {
          const poll = setInterval(async () => {
            try {
              const r = await fetch(`/api/project/${id}/compose?compositionId=${compositionId}`);
              const d = await r.json();
              const c = d.composition;
              if (c?.status === "done" && c.url) { clearInterval(poll); resolve(c.url); }
              else if (c?.status === "failed") { clearInterval(poll); reject(new Error("failed")); }
            } catch { /* ignore single poll failure */ }
          }, 3000);
          setTimeout(() => { clearInterval(poll); reject(new Error("timeout")); }, 300000);
        });
        setAbVariants((prev) => prev.map((x) => (x.key === p.key ? { ...x, status: "done", url } : x)));
      } catch {
        setAbVariants((prev) => prev.map((x) => (x.key === p.key ? { ...x, status: "error" } : x)));
      }
    }
    setAbRunning(false);
  };

  // ---- "More outputs": surface the monetization/localization tools that were previously CLI/MCP-only
  // (cover / Xiaohongshu carousel / shop QR / scan-to-buy end-card / script translation). Each calls an
  // existing route and shows its artifact; no new backend. ----
  type ToolState = { loading?: boolean; error?: string; images?: string[]; video?: string; note?: string; shopLink?: string; warning?: string };
  const [more, setMore] = useState<Record<string, ToolState>>({});
  const setTool = (k: string, v: ToolState) => setMore((m) => ({ ...m, [k]: { ...m[k], ...v } }));
  const [coverTitle, setCoverTitle] = useState("");
  const [dubLang, setDubLang] = useState("en");
  const hasShopUrl = !!productMeta?.shopUrl;

  const genCover = async () => {
    const title = (coverTitle || productMeta?.productName || projectName).trim();
    if (!title) { setTool("cover", { error: t("moreCoverNeedTitle") }); return; }
    setTool("cover", { loading: true, error: undefined, images: undefined });
    try {
      const r = await fetch(`/api/project/${id}/cover`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, ...(composition?.id && { compositionId: composition.id }) }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || t("moreFailed"));
      setTool("cover", { loading: false, images: [d.cover] });
    } catch (e) { setTool("cover", { loading: false, error: e instanceof Error ? e.message : t("moreFailed") }); }
  };
  const genCarousel = async () => {
    setTool("carousel", { loading: true, error: undefined, images: undefined });
    try {
      const r = await fetch(`/api/project/${id}/carousel`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ theme: "night" }) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || t("moreFailed"));
      setTool("carousel", { loading: false, images: Array.isArray(d.cards) ? d.cards : [] });
    } catch (e) { setTool("carousel", { loading: false, error: e instanceof Error ? e.message : t("moreFailed") }); }
  };
  const genQr = async () => {
    setTool("qr", { loading: true, error: undefined, images: undefined });
    try {
      const r = await fetch(`/api/project/${id}/shop-qr`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || t("moreFailed"));
      setTool("qr", { loading: false, images: [d.qr], shopLink: d.shopLink, warning: d.warning ? (locale === "en" ? d.warning.en : d.warning.zh) : undefined });
    } catch (e) { setTool("qr", { loading: false, error: e instanceof Error ? e.message : t("moreFailed") }); }
  };
  const genEndCard = async () => {
    if (!composition) return;
    setTool("endcard", { loading: true, error: undefined, video: undefined });
    try {
      const r = await fetch(`/api/project/${id}/end-card`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ compositionId: composition.id }) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || t("moreFailed"));
      setTool("endcard", { loading: false, video: d.video, shopLink: d.shopLink, warning: d.warning ? (locale === "en" ? d.warning.en : d.warning.zh) : undefined });
    } catch (e) { setTool("endcard", { loading: false, error: e instanceof Error ? e.message : t("moreFailed") }); }
  };
  // composed-video quality check: black frames / silence / loudness / streams (bilingual report from the route)
  type QcUiCheck = { id: string; level: "ok" | "warn" | "fail"; message: { zh: string; en: string } };
  const [qc, setQc] = useState<{ loading?: boolean; error?: string; status?: "ok" | "warn" | "fail"; checks?: QcUiCheck[] }>({});
  const runQualityCheck = async () => {
    if (!composition) return;
    setQc({ loading: true });
    try {
      const r = await fetch(`/api/project/${id}/qc`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ compositionId: composition.id }) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || t("moreFailed"));
      setQc({ loading: false, status: d.status, checks: Array.isArray(d.checks) ? d.checks : [] });
    } catch (e) { setQc({ loading: false, error: e instanceof Error ? e.message : t("moreFailed") }); }
  };

  // release gate: one aggregated pre-publish verdict (script readiness + video QC + asset licenses)
  type GateUiItem = { id: string; status: "pass" | "warn" | "fail"; message: { zh: string; en: string }; problems: { zh: string; en: string }[] };
  type GateUi = { loading?: boolean; error?: string; status?: "pass" | "warn" | "fail"; verdict?: { zh: string; en: string }; items?: GateUiItem[] };
  const [gate, setGate] = useState<GateUi>({});
  const runGate = async () => {
    if (!composition) return;
    setGate({ loading: true });
    try {
      const r = await fetch(`/api/project/${id}/gate`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ compositionId: composition.id }) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || t("moreFailed"));
      setGate({ loading: false, status: d.report?.status, verdict: d.report?.verdict, items: Array.isArray(d.report?.items) ? d.report.items : [] });
    } catch (e) { setGate({ loading: false, error: e instanceof Error ? e.message : t("moreFailed") }); }
  };

  // contact sheet: one-image eyeball overview of the composed video. Smart mode samples real
  // scene cuts (red-outlined thumbs + waveform ticks); optional review proxy burns a timecode.
  const [sheet, setSheet] = useState<{ loading?: boolean; error?: string; url?: string; cuts?: number; proxy?: string }>({});
  const [wantProxy, setWantProxy] = useState(false);
  const runContactSheet = async () => {
    if (!composition) return;
    setSheet({ loading: true });
    try {
      const r = await fetch(`/api/project/${id}/contact-sheet`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ compositionId: composition.id, proxy: wantProxy }) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || t("moreFailed"));
      setSheet({ loading: false, url: d.sheet, cuts: Array.isArray(d.cuts) ? d.cuts.length : 0, proxy: d.proxy });
    } catch (e) { setSheet({ loading: false, error: e instanceof Error ? e.message : t("moreFailed") }); }
  };

  // asset license manifest: per-shot provenance + commercial-risk flags + attribution lines
  type CreditsUi = {
    loading?: boolean;
    error?: string;
    summary?: { total: number; needsAttribution: number; needsReview: number; commercialSafe: boolean };
    attributions?: string[];
    copiedIdx?: number;
  };
  const [credits, setCredits] = useState<CreditsUi>({});
  const runCredits = async () => {
    setCredits({ loading: true });
    try {
      const r = await fetch(`/api/project/${id}/credits`);
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || t("moreFailed"));
      const all = [...(Array.isArray(d.items) ? d.items : []), ...(d.bgm ? [d.bgm] : [])];
      setCredits({
        loading: false,
        summary: d.summary,
        attributions: all.filter((i) => i.attributionLine).map((i) => i.attributionLine as string),
      });
    } catch (e) { setCredits({ loading: false, error: e instanceof Error ? e.message : t("moreFailed") }); }
  };
  const copyAttribution = async (line: string, idx: number) => {
    try {
      await navigator.clipboard.writeText(line);
      setCredits((c) => ({ ...c, copiedIdx: idx }));
      setTimeout(() => setCredits((c) => ({ ...c, copiedIdx: undefined })), 1500);
    } catch { /* clipboard unavailable (non-secure context) — the text stays selectable */ }
  };

  // native feel: hand-shot look post-process (handheld jitter + grain + de-polish),
  // plus opt-in halation (lens glow) and phone-compress (platform-transcode look) layers
  const [feelStrength, setFeelStrength] = useState<"subtle" | "medium" | "strong">("subtle");
  const [feelHalation, setFeelHalation] = useState(false);
  const [feelPhoneCompress, setFeelPhoneCompress] = useState(false);
  const genNativeFeel = async () => {
    if (!composition) return;
    setTool("feel", { loading: true, error: undefined, video: undefined });
    try {
      const r = await fetch(`/api/project/${id}/native-feel`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ compositionId: composition.id, strength: feelStrength, halation: feelHalation, phoneCompress: feelPhoneCompress }) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || t("moreFailed"));
      setTool("feel", { loading: false, video: d.video, note: t("feelDone") });
    } catch (e) { setTool("feel", { loading: false, error: e instanceof Error ? e.message : t("moreFailed") }); }
  };

  const genDub = async () => {
    if (!llm.apiKey) { setTool("dub", { error: t("moreDubNeedLlm") }); return; }
    setTool("dub", { loading: true, error: undefined, note: undefined });
    try {
      const r = await fetch(`/api/project/${id}/dub`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetLang: dubLang, llmConfig: { baseUrl: llm.baseUrl, apiKey: llm.apiKey, model: llm.model } }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || t("moreFailed"));
      setTool("dub", { loading: false, note: t("moreDubDone") });
    } catch (e) { setTool("dub", { loading: false, error: e instanceof Error ? e.message : t("moreFailed") }); }
  };

  // platform AI-disclosure kit (static, path-independent: shown with both the template pack and LLM copy)
  const aiDecl = buildAiDeclaration(locale === "en" ? "en" : "zh");

  const generatePublish = async () => {
    // UTM-tagged shop link (only when the project has a shopUrl) — surfaced alongside the copy so the
    // creator can paste a trackable link wherever the platform allows (bio / cart / description)
    const shopLink = buildShopLink(productMeta?.shopUrl, { affiliateCode: productMeta?.affiliateCode });
    // LLM not configured: fall back to the key-free template copy pack so users can still "copy and publish" (with LLM configured, the AI path below produces better copy)
    if (!llm.apiKey) {
      const pack = buildPublishPack({
        productName: productMeta?.productName || projectName,
        category: productMeta?.category,
        sellingPoints: productMeta?.description,
        locale: locale === "en" ? "en" : "zh", // follow the UI language: English users receive English copy
      });
      setPublish({ loading: false, titles: pack.titles, hashtags: pack.hashtags, caption: pack.caption, commentKit: pack.commentKit, template: true, ...(shopLink && { shopLink }) });
      return;
    }
    setPublish((p) => ({ ...p, loading: true, error: undefined, template: false }));
    setPublishThinking("");
    setPublishStage(locale === "en" ? "AI thinking about publish copy…" : "AI 正在构思标题、标签与评论区话术…");
    setPublishChars(0);
    try {
      const res = await fetch("/api/llm/publish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          productName: productMeta?.productName || projectName,
          category: productMeta?.category,
          productDescription: productMeta?.description,
          locale: locale === "en" ? "en" : "zh", // follow the UI language: English users' LLM also outputs English copy
          stream: true,
          llmConfig: { baseUrl: llm.baseUrl, apiKey: llm.apiKey, model: llm.model },
        }),
      });
      const data = await readSseJsonStream<{
        titles?: string[];
        hashtags?: string[];
        caption?: string;
        commentKit?: CommentKit;
      }>(
        res,
        (evt) => {
          if (evt.type === "status") {
            const st = String(evt.stage || "");
            if (st === "thinking") setPublishStage(locale === "en" ? "AI thinking…" : "AI 正在构思发布文案…");
            else if (st === "writing") setPublishStage(locale === "en" ? "Writing titles & hashtags…" : "正在生成标题、话题与置顶评论…");
          } else if (evt.type === "reasoning" && typeof evt.delta === "string") {
            setPublishThinking((prev) => prev + evt.delta);
          } else if (evt.type === "progress" && typeof evt.chars === "number") {
            setPublishChars(evt.chars);
          }
        },
        t("publishFailed"),
      );
      setPublish({ loading: false, titles: data.titles ?? [], hashtags: data.hashtags ?? [], caption: data.caption ?? "", commentKit: data.commentKit, ...(shopLink && { shopLink }) });
    } catch (e) {
      setPublish((p) => ({ ...p, loading: false, error: e instanceof Error ? e.message : t("publishFailed") }));
    }
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        // list *successful* compositions (a failed retry on top must not blank this page)
        const [compRes, projRes, scriptsRes, tasksRes] = await Promise.all([
          fetch(`/api/project/${id}/compositions`),
          fetch(`/api/project/${id}`),
          fetch(`/api/project/${id}/scripts`),
          fetch(`/api/ai/tasks?projectId=${encodeURIComponent(id)}`),
        ]);
        if (projRes.ok) {
          const proj = await projRes.json();
          if (!cancelled) {
            setProjectName(proj.name ?? proj.productName ?? "");
            setSourceType(typeof proj.sourceType === "string" ? proj.sourceType : null);
            setProductMeta({
              productName: proj.productName ?? proj.name ?? "",
              category: proj.productCategory ?? "",
              description: proj.productDescription ?? "",
              shopUrl: proj.shopUrl ?? undefined,
              affiliateCode: proj.affiliateCode ?? undefined,
            });
          }
        }
        if (tasksRes.ok) {
          const taskRows = await tasksRes.json().catch(() => []);
          if (!cancelled && Array.isArray(taskRows)) {
            const rep = taskRows.find(
              (r: { purpose?: string | null; taskId?: string }) =>
                r?.purpose === "replicate" && typeof r.taskId === "string" && r.taskId.length > 0,
            );
            if (rep && rep.status !== "completed") {
              const createdMs = rep.createdAt ? new Date(rep.createdAt).getTime() : Date.now();
              setReplicaTask({
                taskId: rep.taskId,
                provider: rep.provider || "randian",
                model: rep.model || "",
                status: rep.status || "processing",
                error: rep.error ?? null,
                startedAt: Number.isFinite(createdMs) ? createdMs : Date.now(),
              });
            } else {
              setReplicaTask(null);
            }
          }
        }
        const scriptRows = scriptsRes.ok ? await scriptsRes.json() : [];
        const arr = Array.isArray(scriptRows) ? scriptRows : [];
        let chosen: Composition | null = null;
        if (!compRes.ok) throw new Error("Failed to load compositions");
        {
          const data = await compRes.json();
          const name = (c: Composition): Composition => {
            const s = arr.find((row: {id: string}) => row.id === c.scriptId);
            return s?.shots?.[0]?.referenceCut ? { ...c, label: [formatVersion(s.version, locale), c.label].filter(Boolean).join(" · ") } : c;
          };
          const rows: Composition[] = Array.isArray(data.compositions) ? data.compositions.map(name) : [];
          chosen = requested ? rows.find(c => c.id === requested) ?? null : rows[0] ?? null;
          if (requested && !chosen) {
            const exact = await fetch(`/api/project/${id}/compose?compositionId=${encodeURIComponent(requested)}`);
            const result = exact.ok ? (await exact.json()).composition : null;
            if (result?.status === "done" && result.url) { chosen = name(result); rows.unshift(chosen); }
          }
          if (!cancelled) { setComposition(chosen); setHistory(rows); }
        }
        if (arr.length) {
          const sel = (chosen?.scriptId && arr.find((s: {id: string}) => s.id === chosen?.scriptId)) || arr.find((s: {selected?: boolean}) => s.selected) || arr[0];
          if (!cancelled && sel) {
            setScriptInfo({
              styleType: sel.styleType,
              totalDuration: sel.totalDuration ?? 0,
              shotCount: Array.isArray(sel.shots) ? sel.shots.length : 0,
            });
          }
        }
      } catch {
        if (!cancelled) setLoadFailed(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id, locale, requested]);

  // once the real composed video is available, HEAD-probe for the file size
  useEffect(() => {
    if (!composition?.url) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(composition.url!, { method: "HEAD" });
        const len = res.headers.get("content-length");
        if (len && !cancelled) {
          const mb = Number(len) / 1024 / 1024;
          setFileSize(mb >= 1 ? `${mb.toFixed(1)} MB` : `${(Number(len) / 1024).toFixed(0)} KB`);
        }
      } catch {
        // ignore
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [composition?.url]);

  const handleCopyLink = async () => {
    if (!composition?.url) return;
    const full = `${window.location.origin}${composition.url}`;
    try {
      await navigator.clipboard.writeText(full);
      showToast(t("linkCopied"));
    } catch {
      showToast(t("copyLinkFailed"));
    }
  };

  const dateStr = composition?.createdAt
    ? new Date(composition.createdAt).toLocaleDateString("zh-CN")
    : "";

  // Auto-poll an in-flight template-remix task when the user opens a generating clone project.
  const replicaTaskId = replicaTask?.taskId ?? "";
  const replicaProvider = replicaTask?.provider ?? "randian";
  const replicaStatus = replicaTask?.status ?? "";
  const isReplicaRunning =
    !composition?.url &&
    Boolean(replicaTaskId) &&
    replicaStatus !== "failed" &&
    replicaStatus !== "completed";

  const hasRandianKey = Boolean(providers.randian?.apiKey);
  useEffect(() => {
    if (!isReplicaRunning || !hasRandianKey) return;
    const tick = window.setInterval(() => setReplicaNowMs(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, [isReplicaRunning, hasRandianKey]);

  useEffect(() => {
    if (!isReplicaRunning) return;
    const apiKey = providers.randian?.apiKey;
    const baseUrl = providers.randian?.baseUrl;
    if (!apiKey) return;
    let cancelled = false;
    const pollOnce = async () => {
      try {
        const res = await fetch("/api/ai/video/task", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            provider: replicaProvider,
            apiKey,
            baseUrl,
            taskId: replicaTaskId,
            wait: false,
            pollOnly: true,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) {
          if (res.status >= 400 && res.status < 500) {
            setReplicaTask((prev) => (prev ? { ...prev, status: "failed", error: data.error || "生成失败" } : prev));
            refreshProjects();
          }
          return;
        }
        if (data.status === "failed" || data.status === "cancelled") {
          setReplicaTask((prev) => (prev ? { ...prev, status: "failed", error: data.error || "生成失败" } : prev));
          refreshProjects();
          return;
        }
        if (data.status === "completed" && data.url) {
          const compRes = await fetch(`/api/project/${id}/compositions`);
          if (!cancelled && compRes.ok) {
            const compData = await compRes.json().catch(() => ({}));
            const rows: Composition[] = Array.isArray(compData.compositions) ? compData.compositions : [];
            if (rows[0]) {
              setComposition(rows[0]);
              setHistory(rows);
              setReplicaTask(null);
              refreshProjects();
              window.dispatchEvent(new Event("randian:refresh-quota"));
            }
          }
          return;
        }
        if (typeof data.progress === "number" && Number.isFinite(data.progress)) {
          const pct = Math.min(99, Math.max(0, Math.round(data.progress)));
          setReplicaTask((prev) =>
            prev ? { ...prev, apiProgress: Math.max(prev.apiProgress ?? 0, pct) } : prev,
          );
        }
      } catch {
        // ignore transient network error; next interval retries
      }
    };
    void pollOnce();
    const timer = window.setInterval(() => {
      void pollOnce();
    }, 3500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [isReplicaRunning, replicaTaskId, replicaProvider, providers.randian?.apiKey, providers.randian?.baseUrl, id, refreshProjects]);

  const isDirectRemix = sourceType === "clone" && !scriptInfo;

  // slim context strip (shared by loading, empty and normal states); global chrome lives in AppShell
  const headerBar = (
    <ProjectHeader projectName={projectName || t("projectFallback")} directMode={isDirectRemix} />
  );

  if (loading) {
    return (
      <div className="min-h-screen grid-bg">
        {headerBar}
        <div className="flex flex-col items-center justify-center py-32 text-muted-foreground">
          <LuLoaderCircle className="w-8 h-8 animate-spin mb-3" />
          <p className="text-sm">{t("loadingComposition")}</p>
        </div>
      </div>
    );
  }

  // empty state: no composed video yet (or direct template-remix task still generating)
  if (!composition || !composition.url) {
    if (isReplicaRunning && replicaTask) {
      const elapsedSec = Math.max(0, Math.floor((replicaNowMs - replicaTask.startedAt) / 1000));
      const pct = Math.min(
        92,
        Math.max(
          replicaTask.apiProgress ?? 0,
          Math.round(14 + 76 * (1 - Math.exp(-elapsedSec / 38))),
        ),
      );
      return (
        <div className="min-h-screen grid-bg">
          {headerBar}
          <div className="mx-auto max-w-lg flex flex-col items-center justify-center py-24 px-6 text-center">
            <div className="mb-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--studio-accent)]/10 text-[var(--studio-accent)]">
              <LuLoaderCircle className="h-7 w-7 animate-spin" />
            </div>
            <h2 className="text-lg font-semibold mb-1.5">
              {locale === "zh" ? "同款带货视频生成中" : "Generating remix video"}
            </h2>
            <p className="text-xs text-muted-foreground mb-5">
              {replicaTask.model
                ? (locale === "zh" ? `模型：${replicaTask.model} · 生成完成后会自动展示成片` : `Model: ${replicaTask.model} · Video will appear automatically when ready`)
                : (locale === "zh" ? "生成完成后会自动展示成片" : "Video will appear automatically when ready")}
            </p>
            <div className="w-full rounded-2xl border border-border/80 bg-card p-4 text-left shadow-sm">
              {!hasRandianKey ? (
                <div className="space-y-2.5 text-xs">
                  <p className="font-semibold text-amber-700 dark:text-amber-300">
                    {locale === "zh" ? "需要重新连接燃点账号以继续查询" : "Reconnect Randian account to resume polling"}
                  </p>
                  <p className="text-muted-foreground leading-relaxed">
                    {locale === "zh"
                      ? `云端任务（${replicaTask.taskId}）已保留在本地记录中，不会重复扣费。请先登录或恢复燃点令牌，回到本页将自动继续取回成片。`
                      : `Cloud task (${replicaTask.taskId}) is saved locally and will not be billed again. Sign in to Randian in Settings to resume retrieval.`}
                  </p>
                  <Link href="/settings">
                    <Button size="sm" className="brand-gradient text-white text-xs">
                      {locale === "zh" ? "前往设置连接燃点账号" : "Connect Randian in Settings"}
                    </Button>
                  </Link>
                </div>
              ) : (
                <>
                  <div className="mb-2 flex items-center justify-between text-xs">
                    <span className="font-medium text-foreground">
                      {locale === "zh" ? "视频生成中" : "Generating video"}
                    </span>
                    <span className="font-mono font-semibold tabular-nums text-muted-foreground">
                      {pct}% · {elapsedSec}s
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-[var(--studio-accent)] to-amber-500 transition-[width] duration-500 ease-out"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </>
              )}
            </div>
            <div className="mt-6 flex items-center gap-3">
              <Link href="/start">
                <Button variant="outline">{locale === "zh" ? "返回灵感模板" : "Back to templates"}</Button>
              </Link>
              <Link href="/projects">
                <Button variant="ghost">{t("backToProjects")}</Button>
              </Link>
            </div>
          </div>
        </div>
      );
    }

    if (isDirectRemix && replicaTask?.status === "failed") {
      return (
        <div className="min-h-screen grid-bg">
          {headerBar}
          <div className="mx-auto max-w-md flex flex-col items-center justify-center py-28 px-6 text-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-destructive/10 text-destructive mb-5">
              <LuCircleX className="w-8 h-8" />
            </div>
            <h2 className="text-lg font-semibold mb-2">
              {locale === "zh" ? "同款视频生成失败" : "Remix video generation failed"}
            </h2>
            <p className="text-sm text-muted-foreground mb-6">
              {replicaTask.error || (locale === "zh" ? "请返回模板页重新提交生成" : "Return to templates and try again")}
            </p>
            <div className="flex items-center gap-3">
              <Link href="/start">
                <Button className="brand-gradient text-white">
                  {locale === "zh" ? "返回灵感模板" : "Back to templates"}
                </Button>
              </Link>
              <Link href="/projects">
                <Button variant="outline">{t("backToProjects")}</Button>
              </Link>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="min-h-screen grid-bg">
        {headerBar}
        <div className="mx-auto max-w-md flex flex-col items-center justify-center py-28 px-6 text-center">
          <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-muted/40 mb-5">
            <LuFilm className="w-8 h-8 text-muted-foreground" />
          </div>
          {(loadFailed || requested) ? <>
            <p role="alert" className="mb-4">{locale === "zh" ? "无法加载此成片版本" : "Unable to load this render"}</p>
            <Button className="mb-3" onClick={() => window.location.reload()}>{locale === "zh" ? "重试" : "Retry"}</Button>
            {requested && <Link href={`/project/${id}/export`} className="mb-4 underline">{locale === "zh" ? "查看最新成片" : "Open latest render"}</Link>}
          </> : <>
          <h2 className="text-lg font-semibold mb-2">{t("emptyTitle")}</h2>
          <p className="text-sm text-muted-foreground mb-6">
            {t("emptyDesc", { name: projectName || t("emptyProjectFallback") })}
          </p>
          </>}
          <div className="flex items-center gap-3">
            <Link href={isDirectRemix ? "/start" : `/project/${id}/video`}>
              <Button className="brand-gradient text-white">
                {isDirectRemix ? (locale === "zh" ? "返回灵感模板" : "Back to templates") : t("goCompose")}
              </Button>
            </Link>
            <Link href="/projects">
              <Button variant="outline">{t("backToProjects")}</Button>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen grid-bg">
      {/* toast notification */}
      {toast && (
        <div className="fixed top-20 left-1/2 -translate-x-1/2 z-[100] animate-in fade-in slide-in-from-top-2">
          <div className="flex items-center gap-2 px-4 py-2.5 rounded-lg bg-emerald-600 text-white text-sm shadow-xl">
            <LuCheck className="w-4 h-4" />
            {toast}
          </div>
        </div>
      )}

      {headerBar}

      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
        <div className="mb-7 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">{locale === "zh" ? "成片导出" : "Export video"}</h1>
            <p className="mt-1.5 text-sm tabular-nums text-muted-foreground">{[composition.resolution, composition.aspectRatio, "MP4", fileSize, dateStr].filter(Boolean).join(" · ")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" onClick={handleCopyLink}><LuLink2/>{t("copyShareLink")}</Button>
            <DownloadProgressButton
              url={composition.url}
              fileName={composition.fileName}
              label={locale === "zh" ? "下载原成片" : "Download original"}
              locale={locale}
              variant="primary"
              className="min-h-11 rounded-xl px-5 text-sm font-semibold shadow-sm"
            />
          </div>
        </div>
        <div className="[&_h3]:text-base [&_select]:rounded-xl [&_button]:rounded-xl
          [&_:is(video,.bg-zinc-900)]:rounded-2xl [&_:is(video,.bg-zinc-900)]:bg-[#101012]
          [&_:is(video,.bg-zinc-900)]:shadow-xl [&_:is(video,.bg-zinc-900)]:ring-1
          [&_:is(video,.bg-zinc-900)]:ring-black/10 dark:[&_:is(video,.bg-zinc-900)]:ring-white/10">
          <PlatformExportPanel projectId={id} compositions={history} compositionId={composition.id} video={player} />
        </div>

        <VideoQcPanel key={"vqc-" + composition.id} projectId={id} compositionId={composition.id} disabled={!composition.url} />

        {composition.scriptId && <CaptionRevision key={"captions-" + composition.id} projectId={id} compositionId={composition.id} />}
        <ReviewDelivery key={composition.id} projectId={id} compositionId={composition.id}
          onSeek={time => {
            if (!player.current) return;
            player.current.pause();
            player.current.currentTime = time;
            player.current.scrollIntoView({ block: "center", behavior: "smooth" });
          }} />

        {/* publish copy (AI-generated title / hashtags / promotional caption) */}
        <Card className="rounded-2xl bg-card py-0 border-border/80 shadow-sm mb-6">
          <CardContent className="p-5">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-2">
                <LuFileText className="w-4 h-4 text-primary" />
                <h3 className="text-base font-semibold">{t("publishTitle")}</h3>
              </div>
              <Button size="sm" variant="outline" className="text-xs" disabled={publish.loading} onClick={generatePublish}>
                {publish.loading ? t("publishGenerating") : publish.titles.length ? t("publishRegenerate") : t("publishGenerate")}
              </Button>
            </div>
            {publish.error && <p className="text-xs text-destructive mb-2">{publish.error}</p>}
            <ThinkingProgress
              active={publish.loading}
              keepAfterDone={publish.titles.length > 0}
              locale={locale}
              stageLabel={publishStage}
              thinkingText={publishThinking}
              writtenChars={publishChars}
              className="mb-3"
            />
            {publish.titles.length === 0 && !publish.loading && !publish.error && (
              <p className="text-xs text-muted-foreground">{t("publishHint")}</p>
            )}
            {publish.titles.length > 0 && (
              <div className="space-y-3">
                {publish.template && (
                  <p className="text-xs leading-5 text-muted-foreground">{t("publishTemplateNote")}</p>
                )}
                <div>
                  <p className="text-xs text-muted-foreground mb-1.5">{t("publishTitlesLabel")}</p>
                  <div className="space-y-1.5">
                    {publish.titles.map((t, i) => (
                      <button key={i} onClick={() => copyText(t)} className="w-full text-left text-sm px-3 py-2 rounded-xl border border-transparent bg-secondary/60 hover:border-foreground/20 transition-colors">
                        {t}
                      </button>
                    ))}
                  </div>
                </div>
                {publish.hashtags.length > 0 && (
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                      <p className="text-xs text-muted-foreground">{t("publishHashtagsLabel")}</p>
                      <button onClick={() => copyText(publish.hashtags.join(" "))} className="text-xs text-primary">{t("publishCopyAll")}</button>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {publish.hashtags.map((h, i) => (
                        <Badge key={i} variant="secondary" className="text-xs">{h}</Badge>
                      ))}
                    </div>
                  </div>
                )}
                {publish.caption && (
                  <div>
                    <p className="text-xs text-muted-foreground mb-1.5">{t("publishCaptionLabel")}</p>
                    <button onClick={() => copyText(publish.caption)} className="w-full text-left text-sm px-3 py-2 rounded-xl border border-transparent bg-secondary/60 hover:border-foreground/20 transition-colors">
                      {publish.caption}
                    </button>
                  </div>
                )}
                {publish.shopLink && (
                  <div>
                    <p className="text-xs text-muted-foreground mb-1.5">{t("publishShopLinkLabel")}</p>
                    <button onClick={() => copyText(publish.shopLink!)} className="w-full text-left text-xs px-3 py-2 rounded-xl border border-transparent bg-secondary/60 hover:border-foreground/20 transition-colors break-all">
                      {publish.shopLink}
                    </button>
                  </div>
                )}
                {/* comment-section ops kit: the video's second landing page — a pinned self-Q&A
                    plus objection reply templates (deliberately NO seeded fake comments) */}
                {publish.commentKit && (
                  <div>
                    <p className="text-xs text-muted-foreground mb-1.5">{t("publishCommentKitLabel")}</p>
                    <p className="text-xs leading-5 text-muted-foreground mb-1">{t("publishCommentPinned")}</p>
                    <button onClick={() => copyText(publish.commentKit!.pinned)} className="w-full text-left text-sm px-3 py-2 rounded-xl border border-transparent bg-secondary/60 hover:border-foreground/20 transition-colors mb-2">
                      {publish.commentKit.pinned}
                    </button>
                    <p className="text-xs leading-5 text-muted-foreground mb-1">{t("publishCommentObjections")}</p>
                    <div className="space-y-1.5">
                      {publish.commentKit.objections.map((o, i) => (
                        <button key={i} onClick={() => copyText(o.a)} className="w-full text-left px-3 py-2 rounded-xl border border-transparent bg-secondary/60 hover:border-foreground/20 transition-colors">
                          <span className="block text-xs leading-5 text-muted-foreground">{o.q}</span>
                          <span className="block text-sm">{o.a}</span>
                        </button>
                      ))}
                    </div>
                    <p className="text-xs leading-5 text-amber-700 dark:text-amber-300 mt-1.5">{publish.commentKit.notice}</p>
                  </div>
                )}
                {/* platform AI-disclosure kit: toggle reminder + paste-ready caption line (undeclared AI content gets auto-flagged and throttled) */}
                <div>
                  <p className="text-xs text-muted-foreground mb-1.5">{t("publishAiDeclLabel")}</p>
                  <p className="text-xs leading-5 text-amber-700 dark:text-amber-300 mb-1.5">{aiDecl.notice}</p>
                  <button onClick={() => copyText(aiDecl.line)} className="text-left text-xs px-3 py-2 rounded-xl border border-transparent bg-secondary/60 hover:border-foreground/20 transition-colors">
                    {aiDecl.line}
                  </button>
                </div>
              </div>
            )}
          </CardContent>
        </Card>



        {/* advanced tools (collapsed by default): feedback / A/B testing / QC & compliance — keeps the primary download action prominent for casual users */}
        <details className="group rounded-2xl border border-border/70 bg-secondary/40 mb-6">
          <summary className="flex items-center justify-between cursor-pointer list-none select-none px-5 py-3.5 text-muted-foreground hover:text-foreground">
            <div className="min-w-0">
              <span className="block text-sm font-medium text-foreground">{t("advancedTitle")}</span>
              <span className="block text-xs text-muted-foreground mt-0.5">{t("advancedHint")}</span>
            </div>
            <svg className="size-4 shrink-0 transition-transform group-open:rotate-180" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="m6 9 6 6 6-6" /></svg>
          </summary>
          <div className="px-3 pb-4 space-y-5 sm:px-5 sm:pb-5">
            {/* performance feedback: backfill data after publishing → learn which style sells better */}
            <PerformanceFeedback projectId={id} />

            {/* A/B variants: re-render one video per subtitle style + BGM combo (multi-shot projects only) */}
            {!isDirectRemix && (
            <Card className="rounded-2xl bg-card py-0 border-border/80 shadow-sm">
              <CardContent className="p-5">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                  <div className="flex items-center gap-2">
                    <LuShuffle className="w-4 h-4 text-primary" />
                    <h3 className="text-sm font-semibold">{t("abTitle")}</h3>
                  </div>
                  <Button size="sm" variant="outline" className="text-xs" disabled={abRunning || !composition?.url} onClick={generateAbVariants}>
                    {abRunning ? t("abRunning") : t("abGenerate")}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground mb-3">{t("abDesc")}</p>
                {abVariants.length > 0 && (
                  <div className="space-y-2">
                    {abVariants.map((v) => (
                      <div key={v.key} className="flex items-center justify-between rounded-md border border-border/40 bg-muted/10 px-3 py-2">
                        <span className="text-xs">{t(v.labelKey)}</span>
                        {v.status === "running" && <LuLoaderCircle className="w-3.5 h-3.5 animate-spin text-muted-foreground" />}
                        {v.status === "done" && v.url && (
                          <a href={`${v.url}?download=1`} download>
                            <Button size="sm" variant="outline" className="text-xs h-8 rounded-xl">{t("abDownload")}</Button>
                          </a>
                        )}
                        {v.status === "error" && <span className="text-xs text-destructive">{t("abFailed")}</span>}
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
            )}

            {/* release gate: aggregated pre-publish verdict (script readiness + video QC + asset licenses) */}
            <div className="min-w-0 rounded-2xl border border-border/70 bg-card p-4 sm:p-5 shadow-sm [overflow-wrap:anywhere]">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                <div className="flex items-center gap-2"><LuClipboardCheck className="w-3.5 h-3.5 text-primary" /><span className="text-sm font-semibold">{t("gateTitle")}</span></div>
                <Button size="sm" variant="outline" className="text-xs h-8 rounded-xl" disabled={gate.loading} onClick={runGate}>
                  {gate.loading ? <LuLoaderCircle className="w-3.5 h-3.5 animate-spin" /> : t("gateRun")}
                </Button>
              </div>
              <p className="text-xs leading-5 text-muted-foreground">{t("gateHint")}</p>
              {gate.error && <p className="text-xs leading-5 text-destructive mt-1">{gate.error}</p>}
              {gate.status && gate.verdict && (
                <p className={`text-xs leading-5 mt-2 font-medium ${gate.status === "pass" ? "text-emerald-700 dark:text-emerald-300" : gate.status === "warn" ? "text-amber-700 dark:text-amber-300" : "text-destructive"}`}>
                  {locale === "en" ? gate.verdict.en : gate.verdict.zh}
                </p>
              )}
              {gate.items && gate.items.length > 0 && (
                <ul className="mt-1.5 space-y-1">
                  {gate.items.map((item) => (
                    <li key={item.id} className="text-xs leading-5 text-muted-foreground">
                      <div className="flex items-start gap-1.5">
                        {item.status === "pass" ? <LuCircleCheck className="w-3 h-3 mt-0.5 shrink-0 text-emerald-500" /> : item.status === "warn" ? <LuTriangleAlert className="w-3 h-3 mt-0.5 shrink-0 text-amber-500" /> : <LuCircleX className="w-3 h-3 mt-0.5 shrink-0 text-destructive" />}
                        <span>{locale === "en" ? item.message.en : item.message.zh}</span>
                      </div>
                      {item.problems.length > 0 && (
                        <ul className="mt-0.5 ml-4 space-y-0.5">
                          {item.problems.map((p, i) => (
                            <li key={i} className="text-xs leading-5 text-muted-foreground/80">· {locale === "en" ? p.en : p.zh}</li>
                          ))}
                        </ul>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {/* composed-video quality check */}
            <div className="min-w-0 rounded-2xl border border-border/70 bg-card p-4 sm:p-5 shadow-sm [overflow-wrap:anywhere]">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                <div className="flex items-center gap-2"><LuShieldCheck className="w-3.5 h-3.5 text-primary" /><span className="text-sm font-semibold">{t("qcTitle")}</span></div>
                <Button size="sm" variant="outline" className="text-xs h-8 rounded-xl" disabled={qc.loading || !composition?.url} onClick={runQualityCheck}>
                  {qc.loading ? <LuLoaderCircle className="w-3.5 h-3.5 animate-spin" /> : t("qcRun")}
                </Button>
              </div>
              <p className="text-xs leading-5 text-muted-foreground">{t("qcHint")}</p>
              {qc.error && <p className="text-xs leading-5 text-destructive mt-1">{qc.error}</p>}
              {qc.status && (
                <p className={`text-xs leading-5 mt-2 font-medium ${qc.status === "ok" ? "text-emerald-700 dark:text-emerald-300" : qc.status === "warn" ? "text-amber-700 dark:text-amber-300" : "text-destructive"}`}>
                  {qc.status === "ok" ? t("qcPass") : qc.status === "warn" ? t("qcWarn") : t("qcFail")}
                </p>
              )}
              {qc.checks && qc.checks.length > 0 && (
                <ul className="mt-1.5 space-y-1">
                  {qc.checks.map((c) => (
                    <li key={c.id} className="flex items-start gap-1.5 text-xs leading-5 text-muted-foreground">
                      {c.level === "ok" ? <LuCircleCheck className="w-3 h-3 mt-0.5 shrink-0 text-emerald-500" /> : c.level === "warn" ? <LuTriangleAlert className="w-3 h-3 mt-0.5 shrink-0 text-amber-500" /> : <LuCircleX className="w-3 h-3 mt-0.5 shrink-0 text-destructive" />}
                      <span>{locale === "en" ? c.message.en : c.message.zh}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {/* contact sheet: eyeball overview (filmstrip + waveform) */}
            <div className="min-w-0 rounded-2xl border border-border/70 bg-card p-4 sm:p-5 shadow-sm [overflow-wrap:anywhere]">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                <div className="flex items-center gap-2"><LuFilm className="w-3.5 h-3.5 text-primary" /><span className="text-sm font-semibold">{t("sheetTitle")}</span></div>
                <Button size="sm" variant="outline" className="text-xs h-8 rounded-xl" disabled={sheet.loading || !composition?.url} onClick={runContactSheet}>
                  {sheet.loading ? <LuLoaderCircle className="w-3.5 h-3.5 animate-spin" /> : t("sheetRun")}
                </Button>
              </div>
              <p className="text-xs leading-5 text-muted-foreground">{t("sheetHint")}</p>
              <label className="flex items-center gap-1.5 mt-1.5 text-xs leading-5 text-muted-foreground cursor-pointer select-none">
                <input type="checkbox" className="w-3 h-3 accent-primary" checked={wantProxy} onChange={(e) => setWantProxy(e.target.checked)} />
                {t("sheetProxyOpt")}
              </label>
              {sheet.error && <p className="text-xs leading-5 text-destructive mt-1">{sheet.error}</p>}
              {sheet.url && (
                <a href={sheet.url} target="_blank" rel="noreferrer" className="block mt-2">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={sheet.url} alt={t("sheetTitle")} className="w-full rounded-md border border-border/50" />
                </a>
              )}
              {sheet.url && typeof sheet.cuts === "number" && (
                <p className="text-xs leading-5 text-muted-foreground mt-1">{t("sheetCuts").replace("{n}", String(sheet.cuts))}</p>
              )}
              {sheet.proxy && (
                <a href={sheet.proxy} target="_blank" rel="noreferrer" className="inline-block mt-1 text-xs leading-5 text-primary underline underline-offset-2">
                  {t("sheetProxyLink")}
                </a>
              )}
            </div>
            {/* asset license manifest */}
            <div className="min-w-0 rounded-2xl border border-border/70 bg-card p-4 sm:p-5 shadow-sm [overflow-wrap:anywhere]">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                <div className="flex items-center gap-2"><LuFileText className="w-3.5 h-3.5 text-primary" /><span className="text-sm font-semibold">{t("creditsTitle")}</span></div>
                <Button size="sm" variant="outline" className="text-xs h-8 rounded-xl" disabled={credits.loading} onClick={runCredits}>
                  {credits.loading ? <LuLoaderCircle className="w-3.5 h-3.5 animate-spin" /> : t("creditsRun")}
                </Button>
              </div>
              <p className="text-xs leading-5 text-muted-foreground">{t("creditsHint")}</p>
              {credits.error && <p className="text-xs leading-5 text-destructive mt-1">{credits.error}</p>}
              {credits.summary && (
                <>
                  <p className={`text-xs leading-5 mt-2 font-medium ${credits.summary.commercialSafe ? "text-emerald-700 dark:text-emerald-300" : "text-amber-700 dark:text-amber-300"}`}>
                    {credits.summary.commercialSafe ? t("creditsSafe") : t("creditsUnsafe", { n: credits.summary.needsReview })}
                    {" · "}
                    <span className="text-muted-foreground font-normal">{t("creditsSummary", { total: credits.summary.total, attr: credits.summary.needsAttribution })}</span>
                  </p>
                  {credits.attributions && credits.attributions.length > 0 && (
                    <div className="mt-1.5">
                      <p className="text-xs leading-5 text-muted-foreground mb-1">{t("creditsAttrLabel")}</p>
                      <ul className="space-y-1">
                        {credits.attributions.map((line, i) => (
                          <li key={i}>
                            <button
                              className="text-left text-xs leading-5 text-foreground/80 hover:text-primary break-all"
                              onClick={() => copyAttribution(line, i)}
                            >
                              {line}{credits.copiedIdx === i && <span className="ml-1.5 text-emerald-500">{t("creditsCopied")}</span>}
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  <a href={`/api/project/${id}/credits?format=md&lang=${locale === "en" ? "en" : "zh"}`} download>
                    <Button size="sm" variant="outline" className="text-xs h-8 rounded-xl mt-2"><LuDownload className="w-3 h-3 mr-1" />{t("creditsDownloadMd")}</Button>
                  </a>
                </>
              )}
            </div>
            {/* native feel (hand-shot look) */}
            <div className="min-w-0 rounded-2xl border border-border/70 bg-card p-4 sm:p-5 shadow-sm [overflow-wrap:anywhere]">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                <div className="flex items-center gap-2"><LuFilm className="w-3.5 h-3.5 text-primary" /><span className="text-sm font-semibold">{t("feelTitle")}</span></div>
                <div className="flex flex-wrap items-center gap-2">
                  <select className="max-w-full rounded-full border border-border/70 bg-secondary/60 px-3 py-1.5 text-xs" value={feelStrength} onChange={(e) => setFeelStrength(e.target.value === "medium" || e.target.value === "strong" ? (e.target.value as "medium" | "strong") : "subtle")}>
                    <option value="subtle">{t("feelStrengthSubtle")}</option>
                    <option value="medium">{t("feelStrengthMedium")}</option>
                    <option value="strong">{t("feelStrengthStrong")}</option>
                  </select>
                  <label className="flex items-center gap-1 text-xs leading-5 text-muted-foreground cursor-pointer">
                    <input type="checkbox" className="accent-primary" checked={feelHalation} onChange={(e) => setFeelHalation(e.target.checked)} />
                    {t("feelHalation")}
                  </label>
                  <label className="flex items-center gap-1 text-xs leading-5 text-muted-foreground cursor-pointer">
                    <input type="checkbox" className="accent-primary" checked={feelPhoneCompress} onChange={(e) => setFeelPhoneCompress(e.target.checked)} />
                    {t("feelPhoneCompress")}
                  </label>
                  <Button size="sm" variant="outline" className="text-xs h-8 rounded-xl" disabled={more.feel?.loading || !composition?.url} onClick={genNativeFeel}>
                    {more.feel?.loading ? <LuLoaderCircle className="w-3.5 h-3.5 animate-spin" /> : t("moreGenerate")}
                  </Button>
                </div>
              </div>
              <p className="text-xs leading-5 text-muted-foreground">{t("feelHint")}</p>
              {more.feel?.error && <p className="text-xs leading-5 text-destructive mt-1">{more.feel.error}</p>}
              {more.feel?.video && (
                <a href={`${more.feel.video}?download=1`} download>
                  <Button size="sm" variant="outline" className="text-xs h-8 rounded-xl mt-1"><LuDownload className="w-3 h-3 mr-1" />{t("feelDownload")}</Button>
                </a>
              )}
            </div>
            {/* script translation (only for projects with a script) */}
            {!isDirectRemix && (
            <div className="min-w-0 rounded-2xl border border-border/70 bg-card p-4 sm:p-5 shadow-sm [overflow-wrap:anywhere]">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                <div className="flex items-center gap-2"><LuLanguages className="w-3.5 h-3.5 text-primary" /><span className="text-sm font-semibold">{t("moreDub")}</span></div>
                <div className="flex flex-wrap items-center gap-2">
                  <select className="max-w-full rounded-full border border-border/70 bg-secondary/60 px-3 py-1.5 text-xs" value={dubLang} onChange={(e) => setDubLang(e.target.value)}>
                    {DUB_LANGUAGES.map((code) => (
                      <option key={code} value={code}>{new Intl.DisplayNames([code], { type: "language" }).of(code)}</option>
                    ))}
                  </select>
                  <Button size="sm" variant="outline" className="text-xs h-8 rounded-xl" disabled={more.dub?.loading} onClick={genDub}>
                    {more.dub?.loading ? <LuLoaderCircle className="w-3.5 h-3.5 animate-spin" /> : t("moreGenerate")}
                  </Button>
                </div>
              </div>
              <p className="text-xs leading-5 text-muted-foreground">{t("moreDubHint")}</p>
              {more.dub?.error && <p className="text-xs leading-5 text-destructive mt-1">{more.dub.error}</p>}
              {more.dub?.note && <p className="text-xs leading-5 text-emerald-500 mt-1">{more.dub.note}</p>}
            </div>
            )}
          </div>
        </details>

        {/* more outputs: monetization + localization tools (cover / carousel / shop QR / end-card / translation) */}
        <Card className="rounded-2xl bg-card py-0 border-border/80 shadow-sm mb-6">
          <CardContent className="p-5">
            <div className="flex items-center gap-2 mb-1">
              <LuSparkles className="w-4 h-4 text-primary" />
              <h3 className="text-sm font-semibold">{t("moreTitle")}</h3>
            </div>
            <p className="text-xs text-muted-foreground mb-4">{t("moreDesc")}</p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              {/* cover */}
              <div className="min-w-0 rounded-2xl border border-border/70 bg-card p-4 sm:p-5 shadow-sm [overflow-wrap:anywhere]">
                <div className="flex items-center gap-2 mb-2"><LuImage className="w-3.5 h-3.5 text-primary" /><span className="text-sm font-semibold">{t("moreCover")}</span></div>
                <div className="flex gap-2">
                  <input
                    className="flex-1 min-w-0 max-w-full rounded-full border border-border/70 bg-secondary/60 px-3 py-1.5 text-xs"
                    placeholder={productMeta?.productName || projectName || t("moreCoverTitlePlaceholder")}
                    value={coverTitle}
                    onChange={(e) => setCoverTitle(e.target.value)}
                  />
                  <Button size="sm" variant="outline" className="text-xs h-8 rounded-xl shrink-0" disabled={more.cover?.loading || !composition?.url} onClick={genCover}>
                    {more.cover?.loading ? <LuLoaderCircle className="w-3.5 h-3.5 animate-spin" /> : t("moreGenerate")}
                  </Button>
                </div>
                {more.cover?.error && <p className="mt-1.5 text-xs leading-5 text-destructive">{more.cover.error}</p>}
                {more.cover?.images?.[0] && (
                  <a href={`${more.cover.images[0]}?download=1`} download className="mt-2 block">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={more.cover.images[0]} alt="cover" className="w-24 rounded-md border border-border/30" />
                  </a>
                )}
              </div>
              {/* xiaohongshu carousel */}
              <div className="min-w-0 rounded-2xl border border-border/70 bg-card p-4 sm:p-5 shadow-sm [overflow-wrap:anywhere]">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                  <div className="flex items-center gap-2"><LuLayoutGrid className="w-3.5 h-3.5 text-primary" /><span className="text-sm font-semibold">{t("moreCarousel")}</span></div>
                  <Button size="sm" variant="outline" className="text-xs h-8 rounded-xl" disabled={more.carousel?.loading} onClick={genCarousel}>
                    {more.carousel?.loading ? <LuLoaderCircle className="w-3.5 h-3.5 animate-spin" /> : t("moreGenerate")}
                  </Button>
                </div>
                {more.carousel?.error && <p className="text-xs leading-5 text-destructive">{more.carousel.error}</p>}
                {more.carousel?.images && more.carousel.images.length > 0 && (
                  <div className="flex gap-1.5 overflow-x-auto pb-1">
                    {more.carousel.images.map((img, i) => (
                      <a key={i} href={`${img}?download=1`} download className="shrink-0">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={img} alt={`card ${i}`} className="h-20 rounded-md border border-border/30" />
                      </a>
                    ))}
                  </div>
                )}
              </div>
              {/* shop QR */}
              <div className="min-w-0 rounded-2xl border border-border/70 bg-card p-4 sm:p-5 shadow-sm [overflow-wrap:anywhere]">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                  <div className="flex items-center gap-2"><LuQrCode className="w-3.5 h-3.5 text-primary" /><span className="text-sm font-semibold">{t("moreQr")}</span></div>
                  <Button size="sm" variant="outline" className="text-xs h-8 rounded-xl" disabled={more.qr?.loading || !hasShopUrl} onClick={genQr}>
                    {more.qr?.loading ? <LuLoaderCircle className="w-3.5 h-3.5 animate-spin" /> : t("moreGenerate")}
                  </Button>
                </div>
                {!hasShopUrl && <p className="text-xs leading-5 text-muted-foreground">{t("moreNeedShopUrl")}</p>}
                {more.qr?.error && <p className="text-xs leading-5 text-destructive">{more.qr.error}</p>}
                {more.qr?.warning && <p className="text-xs leading-5 text-amber-600 dark:text-amber-400">⚠️ {more.qr.warning}</p>}
                {more.qr?.images?.[0] && (
                  <a href={`${more.qr.images[0]}?download=1`} download className="mt-1 block">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={more.qr.images[0]} alt="qr" className="w-20 rounded-md border border-border/30 bg-white" />
                  </a>
                )}
              </div>
              {/* scan-to-buy end-card */}
              <div className="min-w-0 rounded-2xl border border-border/70 bg-card p-4 sm:p-5 shadow-sm [overflow-wrap:anywhere]">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                  <div className="flex items-center gap-2"><LuScanLine className="w-3.5 h-3.5 text-primary" /><span className="text-sm font-semibold">{t("moreEndCard")}</span></div>
                  <Button size="sm" variant="outline" className="text-xs h-8 rounded-xl" disabled={more.endcard?.loading || !hasShopUrl || !composition?.url} onClick={genEndCard}>
                    {more.endcard?.loading ? <LuLoaderCircle className="w-3.5 h-3.5 animate-spin" /> : t("moreGenerate")}
                  </Button>
                </div>
                {!hasShopUrl && <p className="text-xs leading-5 text-muted-foreground">{t("moreNeedShopUrl")}</p>}
                {more.endcard?.error && <p className="text-xs leading-5 text-destructive">{more.endcard.error}</p>}
                {more.endcard?.warning && <p className="text-xs leading-5 text-amber-600 dark:text-amber-400">⚠️ {more.endcard.warning}</p>}
                {more.endcard?.video && (
                  <a href={`${more.endcard.video}?download=1`} download>
                    <Button size="sm" variant="outline" className="text-xs h-8 rounded-xl mt-1"><LuDownload className="w-3 h-3 mr-1" />{t("moreEndCardDownload")}</Button>
                  </a>
                )}
              </div>
            </div>
          </CardContent>
        </Card>

        {/* video details */}
        <Card className="rounded-2xl bg-card py-0 border-border/80 shadow-sm">
          <CardContent className="p-5">
            <h3 className="text-sm font-semibold mb-4">{t("detailTitle")}</h3>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-3">
                <div>
                  <p className="text-xs text-muted-foreground mb-0.5">{t("detailStyle")}</p>
                  <p className="text-sm">
                    {scriptInfo
                      ? (styleLabelKeys[scriptInfo.styleType] ? t(styleLabelKeys[scriptInfo.styleType]) : scriptInfo.styleType)
                      : isDirectRemix
                        ? (locale === "zh" ? "带货模板直出" : "Template Remix")
                        : t("emptyValue")}
                  </p>
                </div>
                {!isDirectRemix && (
                  <div>
                    <p className="text-xs text-muted-foreground mb-0.5">{t("detailShots")}</p>
                    <p className="text-sm">{scriptInfo ? t("shotCount", { n: scriptInfo.shotCount }) : t("emptyValue")}</p>
                  </div>
                )}
              </div>
              <div className="space-y-3">
                <div>
                  <p className="text-xs text-muted-foreground mb-0.5">{t("detailDuration")}</p>
                  <p className="text-sm">
                    {scriptInfo?.totalDuration
                      ? t("durationSeconds", { n: scriptInfo.totalDuration })
                      : composition.duration
                        ? t("durationSeconds", { n: Math.round(composition.duration / 1000) })
                        : t("emptyValue")}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground mb-0.5">{t("detailResolution")}</p>
                  <p className="text-sm">{composition.resolution ?? "1080p"} · {composition.aspectRatio ?? "9:16"}</p>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* bottom navigation */}
        <div className="mt-8 flex flex-wrap items-center justify-center gap-4">
          <Link href={isDirectRemix ? "/start" : "/project/new"}>
            <Button className="brand-gradient text-white">
              <LuPlus className="w-4 h-4 mr-1.5" />
              {t("makeAnother")}
            </Button>
          </Link>
          <Link href="/projects">
            <Button variant="outline">
              <LuHouse className="w-4 h-4 mr-1.5" />
              {t("backToProjects")}
            </Button>
          </Link>
        </div>
      </main>
    </div>
  );
}
