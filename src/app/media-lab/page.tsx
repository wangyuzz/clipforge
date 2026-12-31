"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useDraftStore } from "@/lib/stores/draft-store";
import { useProductLibraryStore } from "@/lib/stores/product-library-store";
import Link from "next/link";
import {
  LuCheck,
  LuClipboard,
  LuFileVideo,
  LuImage,
  LuLoaderCircle,
  LuArrowUpRight,
  LuChevronDown,
  LuRotateCcw,
  LuX,
  LuScanSearch,
  LuUpload,
} from "react-icons/lu";
import { Button } from "@/components/ui/button";
import { useLocale, useT } from "@/lib/i18n";
import type { MediaAnalysisResult } from "@/lib/media-analysis";
import { useSettingsStore } from "@/lib/stores/settings-store";
import { readSseJsonStream } from "@/lib/sse-client";
import { ThinkingProgress } from "@/components/thinking-progress";

interface AnalysisResponse extends MediaAnalysisResult {
  metadata: {
    width: number;
    height: number;
    size: number;
    duration?: number;
    hasAudio?: boolean;
    shotCount?: number;
    frameTimes?: number[];
    contactSheetUrl?: string;
  };
}

const imageTypes = ["image/jpeg", "image/png", "image/webp", "image/gif", "image/bmp"];
const mediaTypes = [...imageTypes.slice(0, 3), "video/mp4", "video/webm", "video/quicktime"];
const field = "mt-1.5 block w-full min-w-0 rounded-xl border border-border/70 bg-background px-3 py-2.5 text-sm font-normal outline-none focus:border-primary focus:ring-2 focus:ring-primary/15 motion-safe:transition-colors";
const action = "h-auto min-h-11 whitespace-normal rounded-xl px-3 py-2 motion-safe:hover:-translate-y-0.5 motion-reduce:transition-none motion-reduce:active:translate-y-0";

// React 19 releases the object URL when the preview changes or unmounts.
function previewRef(source: File | string) {
  return (node: HTMLImageElement | HTMLVideoElement | null) => {
    if (!node) return;
    if (typeof source === "string") {
      node.src = source;
      return;
    }
    const url = URL.createObjectURL(source);
    node.src = url;
    return () => URL.revokeObjectURL(url);
  };
}

function styleBrief(result: AnalysisResponse, prompt: string, en: boolean) {
  const { lighting, palette, composition, camera } = result.visualStyle;
  const { motion, negativePrompt } = result;
  const reference = [
    en ? "Adapt the reference style to the supplied product. Keep its appearance and claims accurate." : "将参考风格用于当前商品，保持商品外观和卖点真实。",
    [lighting, palette, composition, camera].map(value => value.slice(0, 120)).join(" · "),
    motion && [motion.pacing, motion.sceneRhythm, motion.cameraMoves.join(" · ")].map(value => value.slice(0, 100)).join(" · "),
    negativePrompt && (en ? "Avoid: " : "避免：") + negativePrompt.slice(0, 300),
  ].filter(Boolean).join("\n");
  return reference + "\n" + prompt.slice(0, 1999 - reference.length);
}

async function checkedFetch(url: string, init: RequestInit, fallback: string) {
  const response = await fetch(url, init);
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new Error(typeof data?.error === "string" ? data.error : fallback);
  }
  return response;
}

function NextStepStudio({ result, editablePrompt, generating, setGenerating, configured }: {
  result: AnalysisResponse;
  editablePrompt: string;
  generating: boolean;
  setGenerating: (busy: boolean) => void;
  configured: boolean;
}) {
  const router = useRouter();
  const locale = useLocale();
  const en = locale === "en";
  const llm = useSettingsStore(state => state.llm);
  const products = useProductLibraryStore(state => state.products);
  const [open, setOpen] = useState(false);
  const [productId, setProductId] = useState("");
  const [productName, setProductName] = useState("");
  const [sellingPoints, setSellingPoints] = useState("");
  const [images, setImages] = useState<(string | File)[]>([]);
  const thumbnails = useMemo(() => images.map(previewRef), [images]);
  const [error, setError] = useState("");
  const [stage, setStage] = useState(0);
  const [thinkingText, setThinkingText] = useState("");
  const [writtenChars, setWrittenChars] = useState(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const project = useRef<string | null>(null);
  const [targetDuration, setTargetDuration] = useState<number>(() =>
    (result.metadata.duration || 0) >= 40 ? 45 : 30,
  );
  const steps = [
    { id: "prepare", label: en ? "Prepare images" : "准备商品图" },
    { id: "analyze", label: en ? "Analyze product" : "分析商品" },
    { id: "write", label: en ? "Write script" : "撰写脚本" },
    { id: "save", label: en ? "Save" : "保存" },
  ];

  function selectProduct(id: string) {
    const item = products.find(product => product.id === id);
    setProductId(id);
    setProductName(item?.name ?? "");
    setSellingPoints(item?.description ?? "");
    setImages(item?.images.slice(0, 5) ?? []);
    setError("");
  }

  function addImages(files: File[]) {
    if (images.length + files.length > 5) {
      setError(en ? "Choose up to five images in total." : "最多可添加 5 张商品图。");
    } else if (files.some(file => !imageTypes.includes(file.type) || file.size > 20 * 1024 * 1024)) {
      setError(en ? "Use JPG, PNG, WebP, GIF or BMP up to 20 MB each." : "请选择 JPG、PNG、WebP、GIF 或 BMP，每张不超过 20 MB。");
    } else {
      setImages([...images, ...files]);
      setError("");
    }
  }

  async function generate() {
    if (generating || !configured || !productName.trim() || !images.length) return;
    setGenerating(true);
    setError("");
    setStage(0);
    setThinkingText("");
    setWrittenChars(0);
    const headers = { "Content-Type": "application/json", "Accept-Language": locale };
    const uploadError = en ? "Could not load product images. Replace them and retry." : "商品图加载失败，请更换后重试。";
    const failed = en ? "Could not generate the script. Please retry." : "生成脚本失败，请重试。";
    const product = {
      name: productName.trim(),
      productName: productName.trim(),
      productCategory: products.find(item => item.id === productId)?.category ?? "other",
      productDescription: sellingPoints.trim(),
    };
    try {
      const sources = await Promise.all(images.map(async (image, index) => {
        if (typeof image !== "string" || image.startsWith("/api/files/")) return image;
        const blob = await (await checkedFetch(image, {}, uploadError)).blob();
        if (!imageTypes.includes(blob.type)) throw new Error(uploadError);
        return new File([blob], `product-${index}.${blob.type.split("/")[1]}`, { type: blob.type });
      }));
      // Reuse the unfinished project if an upload or script request is retried.
      if (!project.current) {
        const response = await checkedFetch("/api/project", {
          method: "POST", headers, body: JSON.stringify({ ...product, productImages: [] }),
        }, en ? "Could not create the project." : "创建项目失败。");
        const { id } = await response.json();
        if (typeof id !== "string" || !id) throw new Error(failed);
        project.current = id;
      }
      const projectId = project.current;
      const files = sources.filter((image): image is File => typeof image !== "string");
      const uploaded: string[] = [];
      if (files.length) {
        const body = new FormData();
        body.append("projectId", projectId);
        files.forEach(file => body.append("files", file));
        const response = await checkedFetch("/api/upload", {
          method: "POST", headers: { "Accept-Language": locale }, body,
        }, uploadError);
        const { paths } = await response.json();
        if (!Array.isArray(paths) || paths.length !== files.length || !paths.every(path => typeof path === "string")) {
          throw new Error(uploadError);
        }
        uploaded.push(...paths);
      }
      let index = 0;
      const productImages = sources.map(source => typeof source === "string" ? source : uploaded[index++]);
      setImages(productImages);
      await checkedFetch(`/api/project/${projectId}`, {
        method: "PATCH", headers, body: JSON.stringify({ ...product, productImages }),
      }, uploadError);
      setStage(1);
      const stream = await fetch("/api/llm/script", {
        method: "POST", headers,
        body: JSON.stringify({
          projectId, stream: true, productName: product.productName, productDescription: product.productDescription,
          category: product.productCategory, targetDuration, styleType: "auto", videoMode: "product_closeup",
          productImages, llmConfig: llm, customRequirements: styleBrief(result, editablePrompt, en),
        }),
      });
      await readSseJsonStream(stream, event => {
        if (event.type === "status") {
          if (event.stage === "saving") setStage(3);
          else if (["thinking", "writing", "retrying"].includes(String(event.stage))) setStage(2);
        } else if (event.type === "reasoning" && typeof event.delta === "string") {
          const delta = event.delta;
          setThinkingText(text => text + delta);
        } else if (event.type === "progress" && typeof event.chars === "number") {
          setWrittenChars(event.chars);
        }
      }, failed);
      router.push(`/project/${projectId}/script`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : failed);
      setGenerating(false);
    }
  }

  return (
    <section className="rounded-2xl border border-primary/20 bg-primary/5 p-4 sm:p-5">
      <h3 className="mb-3.5 text-sm font-semibold">{en ? "Next step: Create with this style" : "下一步：直接用它创作"}</h3>
      <div className="grid gap-2">
        <Button className={action + " w-full"} disabled={generating || !editablePrompt.trim()} onClick={() => {
          useDraftStore.getState().setActiveRemixTemplateId(null);
          useDraftStore.getState().patchStartDraft({ mode: "topic", topic: editablePrompt });
          router.push("/start?from=media-lab");
        }}>
          {en ? "Use prompt on Home" : "带入首页继续创作"}<LuArrowUpRight />
        </Button>
        <Button variant="outline" className={action + " w-full"} aria-expanded={open} aria-controls="product-drawer"
          disabled={generating} onClick={() => setOpen(!open)}>
          {en ? "Apply style to my product" : "套用此风格拍我的商品"}
          <LuChevronDown className={`motion-safe:transition-transform ${open ? "rotate-180" : ""}`} />
        </Button>
      </div>
      <div id="product-drawer" hidden={!open}>
        <fieldset disabled={generating} className="mt-4 min-w-0 space-y-4 border-t border-primary/15 pt-4 text-sm font-medium">
          {products.length > 0 && (
            <label className="block">{en ? "Product library" : "商品库"}
              <select value={productId} onChange={event => selectProduct(event.target.value)} className={field}>
                <option value="">{en ? "New product" : "上传新商品"}</option>
                {products.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
            </label>
          )}
          <div>
            <p>{en ? "Product images" : "商品图"} <span className="text-xs text-muted-foreground">{images.length} / 5</span></p>
            <div className="mt-2 flex flex-wrap gap-2">
              {thumbnails.map((thumbnail, index) => (
                <div key={index} className="relative size-16 overflow-hidden rounded-xl border bg-background sm:size-20">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img ref={thumbnail} alt={en ? `Product ${index + 1}` : `商品图 ${index + 1}`} className="size-full object-contain" />
                  <button type="button" aria-label={en ? `Remove image ${index + 1}` : `移除图片 ${index + 1}`}
                    className="absolute top-0 right-0 grid size-7 place-items-center rounded-bl-xl bg-black/65 text-white hover:bg-black"
                    onClick={() => { setImages(images.filter((_, i) => i !== index)); setError(""); }}>
                    <LuX />
                  </button>
                </div>
              ))}
              <input ref={fileInput} hidden multiple type="file" accept={imageTypes.join(",")} onChange={event => {
                addImages(Array.from(event.target.files ?? []));
                event.target.value = "";
              }} />
              {images.length < 5 && <Button variant="outline" className="h-16 rounded-xl border-dashed sm:h-20" onClick={() => fileInput.current?.click()}>
                <LuUpload />{en ? "Add images" : "添加图片"}
              </Button>}
            </div>
          </div>
          <label className="block">{en ? "Product name" : "商品名称"}
            <input className={field} value={productName} onChange={event => setProductName(event.target.value)} />
          </label>
          <label className="block">{en ? "Selling points" : "商品卖点"}
            <textarea rows={3} className={field} value={sellingPoints} onChange={event => setSellingPoints(event.target.value)}
              placeholder={en ? "What makes this product stand out?" : "介绍商品的特点、使用场景或优势"} />
          </label>
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-muted-foreground">
              {en ? "Target duration (30–45s recommended)" : "目标时长（推荐 30–45s）"}
            </p>
            <div className="grid grid-cols-5 gap-1.5">
              {([15, 30, 45, 60, 90] as const).map((sec) => (
                <button
                  key={sec}
                  type="button"
                  onClick={() => setTargetDuration(sec)}
                  className={`h-8 rounded-lg border text-xs font-medium transition-colors ${
                    targetDuration === sec
                      ? "border-primary bg-primary/10 text-primary"
                      : "border-border/60 bg-background text-muted-foreground hover:border-primary/40 hover:text-foreground"
                  }`}
                >
                  {sec}s
                </button>
              ))}
            </div>
          </div>
          <Button className={action + " w-full"} onClick={generate}
            disabled={generating || !configured || !productName.trim() || !images.length}>
            <LuFileVideo />{en ? "Generate matching sales script" : "生成同款带货脚本"} · {targetDuration}s
          </Button>
        </fieldset>
        {error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
        {generating && <ThinkingProgress active locale={locale} className="mt-4" steps={steps}
          activeStepIndex={stage} stageLabel={steps[stage].label} thinkingText={thinkingText} writtenChars={writtenChars} />}
      </div>
    </section>
  );
}

function InfoCell({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-border/50 bg-muted/20 p-3.5">
      <div className="mb-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{label}</div>
      <p className="text-sm leading-6 text-foreground">{value || "—"}</p>
    </div>
  );
}

export default function MediaLabPage() {
  const t = useT("mediaLab");
  const locale = useLocale();
  const llm = useSettingsStore((state) => state.llm);
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const preview = useMemo(() => file ? previewRef(file) : undefined, [file]);
  const [result, setResult] = useState<AnalysisResponse | null>(null);
  const [analysisSeq, setAnalysisSeq] = useState(0);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [stageIndex, setStageIndex] = useState(0);
  const [thinkingText, setThinkingText] = useState("");
  const [writtenChars, setWrittenChars] = useState(0);
  const [contactSheetUrl, setContactSheetUrl] = useState("");
  const [sheetCaption, setSheetCaption] = useState("");
  const [dragging, setDragging] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [editablePrompt, setEditablePrompt] = useState("");
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const busy = loading || generating;
  const en = locale === "en";
  const configured = Boolean(llm.baseUrl && llm.apiKey && llm.model);
  const isVideo = file?.type.startsWith("video/") ?? false;

  const fileMeta = useMemo(() => {
    if (!file) return "";
    const mb = file.size / 1024 / 1024;
    return `${file.name} · ${mb < 1 ? `${Math.round(file.size / 1024)} KB` : `${mb.toFixed(1)} MB`}`;
  }, [file]);

  const chooseFile = (next: File | null) => {
    if (busy || !next) return;
    if (!mediaTypes.includes(next.type)) {
      setError(t("dropHint"));
      return;
    }
    setFile(next);
    setResult(null);
    setEditablePrompt("");
    setCopyState("idle");
    setError("");
    setThinkingText("");
    setWrittenChars(0);
    setContactSheetUrl("");
    setSheetCaption("");
    setStageIndex(0);
  };

  const analyze = async () => {
    if (!file || !configured || busy) return;
    setLoading(true);
    setError("");
    setResult(null);
    setEditablePrompt("");
    setCopyState("idle");
    setThinkingText("");
    setWrittenChars(0);
    setContactSheetUrl("");
    setSheetCaption("");
    setStageIndex(0);
    try {
      const body = new FormData();
      body.append("file", file);
      body.append("llmConfig", JSON.stringify(llm));
      body.append("stream", "1");
      const response = await fetch("/api/media/analyze", {
        method: "POST",
        headers: { "Accept-Language": locale },
        body,
      });
      const done = await readSseJsonStream<{ result?: AnalysisResponse } & Partial<AnalysisResponse>>(
        response,
        (evt) => {
          if (evt.type === "status") {
            if (evt.stage === "sample") setStageIndex(0);
            else if (evt.stage === "vision") setStageIndex(1);
            else if (evt.stage === "prompt") setStageIndex(2);
          } else if (evt.type === "contact_sheet" && typeof evt.dataUrl === "string") {
            setContactSheetUrl(evt.dataUrl);
            const shots = typeof evt.shotCount === "number" ? evt.shotCount : 1;
            const w = typeof evt.width === "number" ? evt.width : 0;
            const h = typeof evt.height === "number" ? evt.height : 0;
            const dur = typeof evt.duration === "number" ? evt.duration.toFixed(1) : "";
            setSheetCaption(
              locale === "en"
                ? `Extracted keyframes · ${w}×${h}${dur ? ` · ${dur}s` : ""} · ${shots} detected shot(s)`
                : `已提取关键帧与波形 · ${w}×${h}${dur ? ` · ${dur}s` : ""} · 检测到 ${shots} 个镜头`,
            );
          } else if (evt.type === "reasoning" && typeof evt.delta === "string") {
            setThinkingText((prev) => prev + evt.delta);
          } else if (evt.type === "progress" && typeof evt.chars === "number") {
            setWrittenChars(evt.chars);
          }
        },
        t("failed"),
      );
      const finalResult = (done.result ?? done) as AnalysisResponse;
      if (finalResult.metadata?.contactSheetUrl) {
        const url = finalResult.metadata.contactSheetUrl;
        setContactSheetUrl(current => current || url);
      }
      setAnalysisSeq((seq) => seq + 1);
      setResult(finalResult);
      setEditablePrompt(finalResult.reusablePrompt);
      setCopyState("idle");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("failed"));
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="mx-auto w-full max-w-7xl px-4 py-7 sm:px-6 lg:px-8 lg:py-10">
      <header className="mb-7 max-w-3xl">
        <div className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.2em] text-primary">
          <LuScanSearch className="h-4 w-4" aria-hidden="true" />
          {t("eyebrow")}
        </div>
        <h1 className="text-balance text-2xl font-bold tracking-tight sm:text-3xl">{t("title")}</h1>
        <p className="mt-3 text-sm leading-6 text-muted-foreground sm:text-base">{t("subtitle")}</p>
      </header>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(300px,0.8fr)_minmax(0,1.2fr)]">
        <section aria-label={t("choose")} className="min-w-0 space-y-4 lg:sticky lg:top-6">
          <div
            onDragOver={event => {
              event.preventDefault();
              if (!busy) setDragging(true);
            }}
            onDragLeave={event => {
              if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDragging(false);
            }}
            onDrop={event => {
              event.preventDefault();
              setDragging(false);
              if (busy) return;
              if (event.dataTransfer.files.length !== 1) {
                setError(locale === "en" ? "Drop one image or video at a time." : "请一次拖入一张图片或一个视频。");
                return;
              }
              chooseFile(event.dataTransfer.files[0]);
            }}
            className={`overflow-hidden rounded-2xl border bg-card/60 shadow-sm motion-safe:transition-colors ${dragging ? "border-primary ring-2 ring-primary/40" : "border-border/60 hover:border-primary/50"}`}
          >
            <input
              ref={inputRef}
              type="file"
              accept={mediaTypes.join(",")}
              disabled={busy}
              onChange={event => {
                chooseFile(event.target.files?.[0] ?? null);
                event.target.value = "";
              }}
              hidden
            />
            {file ? (
              <div className="relative flex aspect-[4/3] items-center justify-center bg-black/45">
                {isVideo ? (
                  <video ref={preview} controls preload="metadata" className="h-full w-full object-contain" />
                ) : (
                  // Blob previews cannot be optimized by next/image and are revoked on replacement.
                  // eslint-disable-next-line @next/next/no-img-element
                  <img ref={preview} alt="" className="h-full w-full object-contain" />
                )}
              </div>
            ) : (
              <button
                type="button"
                disabled={busy} onClick={() => inputRef.current?.click()}
                className="flex aspect-[4/3] w-full cursor-pointer flex-col items-center justify-center px-6 text-center outline-none motion-safe:transition-colors hover:bg-muted/20 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset"
              >
                <span className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
                  <LuUpload className="h-5 w-5" aria-hidden="true" />
                </span>
                <span className="font-semibold">{locale === "en" ? "Drop an image or video, or click to browse" : "拖入图片或视频，或点击上传"}</span>
                <span className="mt-2 max-w-sm text-xs leading-5 text-muted-foreground">{t("dropHint")}</span>
              </button>
            )}
            {file && (
              <div className="flex items-center justify-between gap-3 border-t border-border/50 px-4 py-3">
                <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                  {isVideo ? <LuFileVideo className="h-4 w-4 shrink-0" /> : <LuImage className="h-4 w-4 shrink-0" />}
                  <span className="truncate">{fileMeta}</span>
                </div>
                <button type="button" disabled={busy} onClick={() => inputRef.current?.click()} className="min-h-8 shrink-0 text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
                  {t("replace")}
                </button>
              </div>
            )}
          </div>

          {!configured && (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-800 dark:text-amber-200">
              <p>{t("needVision")}</p>
              <Link href="/settings" className="mt-2 inline-flex min-h-8 items-center font-medium underline underline-offset-4">{t("configure")}</Link>
            </div>
          )}
          {error && <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive">{error}</div>}

          <Button onClick={analyze} disabled={!file || !configured || loading} className={action + " w-full brand-gradient text-white"}>
            {loading ? <LuLoaderCircle className="mr-2 h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <LuScanSearch className="mr-2 h-4 w-4" aria-hidden="true" />}
            {loading ? t("analyzing") : t("analyze")}
          </Button>
          <ThinkingProgress
            active={loading}
            keepAfterDone
            locale={locale}
            stageLabel={
              stageIndex === 0
                ? (locale === "en" ? "Extracting keyframes & audio waveform…" : "正在提取关键帧与镜头切点…")
                : stageIndex === 1
                  ? (locale === "en" ? "Vision model analyzing composition & motion…" : "AI 视觉模型正在分析画面、光线与节奏…")
                  : (locale === "en" ? "Writing structured creative breakdown…" : "正在生成结构化拆解与复用提示词…")
            }
            steps={[
              { id: "sample", label: t("stageSample") },
              { id: "vision", label: t("stageVision") },
              { id: "prompt", label: t("stagePrompt") },
            ]}
            activeStepIndex={stageIndex}
            thinkingText={thinkingText}
            writtenChars={writtenChars}
            previewImageUrl={contactSheetUrl || undefined}
            previewCaption={sheetCaption || undefined}
          />
          {result && (
            <NextStepStudio
              key={analysisSeq}
              result={result}
              editablePrompt={editablePrompt}
              generating={generating}
              setGenerating={setGenerating}
              configured={configured}
            />
          )}
        </section>

        <section aria-labelledby="analysis-heading" className="min-w-0 [overflow-wrap:anywhere] rounded-2xl border border-border/60 bg-card/45 p-4 sm:p-6">
          <div className="mb-5 flex items-center justify-between gap-3">
            <h2 id="analysis-heading" className="text-lg font-semibold">{t("resultTitle")}</h2>
            {result && (
              <div className="text-xs text-muted-foreground">
                {result.metadata.width}×{result.metadata.height}
                {result.metadata.duration ? ` · ${result.metadata.duration.toFixed(1)}s` : ""}
              </div>
            )}
          </div>

          {!result ? (
            <div className="flex min-h-44 lg:min-h-[360px] flex-col items-center justify-center rounded-xl border border-dashed border-border/60 px-8 text-center text-sm text-muted-foreground">
              <LuScanSearch className="mb-4 h-8 w-8 opacity-40" aria-hidden="true" />
              {t("empty")}
            </div>
          ) : (
            <div className="space-y-5">
              <div>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">{t("summary")}</h3>
                <p className="text-sm leading-6">{result.summary}</p>
                {result.subjects.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-2" aria-label={t("subjects")}>
                    {result.subjects.map((subject) => <span key={subject} className="rounded-full border border-primary/20 bg-primary/8 px-2.5 py-1 text-xs text-primary">{subject}</span>)}
                  </div>
                )}
              </div>

              <div>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">{t("visualStyle")}</h3>
                <div className="grid gap-2 sm:grid-cols-2">
                  <InfoCell label={t("lighting")} value={result.visualStyle.lighting} />
                  <InfoCell label={t("palette")} value={result.visualStyle.palette} />
                  <InfoCell label={t("composition")} value={result.visualStyle.composition} />
                  <InfoCell label={t("camera")} value={result.visualStyle.camera} />
                </div>
              </div>

              {result.motion && (
                <div>
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">{t("motion")}</h3>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <InfoCell label={t("pacing")} value={result.motion.pacing} />
                    <InfoCell label={t("sceneRhythm")} value={result.motion.sceneRhythm} />
                  </div>
                  {result.motion.cameraMoves.length > 0 && <p className="mt-2 text-xs leading-5 text-muted-foreground"><span className="font-medium text-foreground">{t("cameraMoves")}{locale === "en" ? ": " : "："}</span>{result.motion.cameraMoves.join(" · ")}</p>}
                </div>
              )}

              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label htmlFor="reuse-prompt" className="text-sm font-semibold">{t("prompt")}</label>
                  <div className="flex gap-1">
                    <Button variant="ghost" size="sm" disabled={generating || editablePrompt === result.reusablePrompt}
                      onClick={() => { setEditablePrompt(result.reusablePrompt); setCopyState("idle"); }}>
                      <LuRotateCcw />{en ? "Reset" : "重置"}
                    </Button>
                    <Button variant="secondary" size="sm" disabled={!editablePrompt.trim()} onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(editablePrompt);
                        setCopyState("copied");
                      } catch {
                        setCopyState("failed");
                      }
                    }}>
                      {copyState === "copied" ? <LuCheck /> : <LuClipboard />}
                      {t(copyState === "copied" ? "copied" : "copy")}
                    </Button>
                  </div>
                </div>
                <textarea id="reuse-prompt" rows={6} className={field + " resize-y leading-6"} value={editablePrompt}
                  disabled={generating} onChange={event => { setEditablePrompt(event.target.value); setCopyState("idle"); }} />
                {copyState === "failed" && <p role="alert" className="text-xs text-destructive">{en ? "Select the prompt and copy it manually." : "请选中提示词手动复制。"}</p>}
                {result.negativePrompt && <p className="mt-2 text-xs leading-5 text-muted-foreground">
                  <span className="mr-2 font-medium text-foreground">{t("negativePrompt")}</span>{result.negativePrompt}
                </p>}
              </div>

              {result.suggestedUses.length > 0 && (
                <div>
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">{t("uses")}</h3>
                  <ul className="grid gap-2 sm:grid-cols-2">
                    {result.suggestedUses.map((use) => <li key={use} className="flex gap-2 rounded-lg bg-muted/20 px-3 py-2 text-xs leading-5"><LuCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />{use}</li>)}
                  </ul>
                </div>
              )}

              {result.metadata.shotCount != null && (
                <div className="flex flex-wrap gap-2 text-[11px] text-muted-foreground">
                  <span className="rounded-full border border-border/60 px-2.5 py-1">{t("shots", { n: result.metadata.shotCount })}</span>
                  <span className="rounded-full border border-border/60 px-2.5 py-1">{t(result.metadata.hasAudio ? "audio" : "silent")}</span>
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
