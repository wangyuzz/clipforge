import type OpenAI from "openai";
import type { LLMConfig, ScriptStreamProgress } from "@/lib/script-engine/generator";
import { collectStreamCompletion, extractJSON, reasoningParams } from "@/lib/script-engine/generator";
import { createLLMClient, jsonModeParams, withLLMErrors } from "@/lib/llm-error";

export interface MediaAnalysisResult {
  mediaType: "image" | "video";
  summary: string;
  subjects: string[];
  visualStyle: {
    lighting: string;
    palette: string;
    composition: string;
    camera: string;
  };
  motion?: {
    pacing: string;
    cameraMoves: string[];
    sceneRhythm: string;
  };
  reusablePrompt: string;
  negativePrompt: string;
  suggestedUses: string[];
}

const MAX_TEXT = 600;

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value.trim().slice(0, MAX_TEXT) : fallback;
}

function textList(value: unknown, max = 8): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      .map((item) => item.trim().slice(0, 120))
      .slice(0, max)
    : [];
}

/** Clamp drifting vision-model JSON into a stable, safe response contract. */
export function parseMediaAnalysis(raw: string, mediaType: "image" | "video"): MediaAnalysisResult {
  const parsed = JSON.parse(extractJSON(raw)) as Record<string, unknown>;
  const style = typeof parsed.visualStyle === "object" && parsed.visualStyle
    ? parsed.visualStyle as Record<string, unknown>
    : {};
  const motionRaw = typeof parsed.motion === "object" && parsed.motion
    ? parsed.motion as Record<string, unknown>
    : {};
  const result: MediaAnalysisResult = {
    mediaType,
    summary: text(parsed.summary),
    subjects: textList(parsed.subjects),
    visualStyle: {
      lighting: text(style.lighting),
      palette: text(style.palette),
      composition: text(style.composition),
      camera: text(style.camera),
    },
    reusablePrompt: text(parsed.reusablePrompt),
    negativePrompt: text(parsed.negativePrompt),
    suggestedUses: textList(parsed.suggestedUses, 5),
  };
  if (mediaType === "video") {
    result.motion = {
      pacing: text(motionRaw.pacing),
      cameraMoves: textList(motionRaw.cameraMoves, 8),
      sceneRhythm: text(motionRaw.sceneRhythm),
    };
  }
  return result;
}

function describeAspect(dimensions?: { width: number; height: number }): string {
  if (!dimensions || !(dimensions.width > 0) || !(dimensions.height > 0)) return "";
  const { width, height } = dimensions;
  const orientation =
    Math.abs(width - height) <= Math.max(width, height) * 0.08
      ? "square (1:1)"
      : height > width
        ? "vertical portrait (9:16)"
        : "horizontal landscape (16:9)";
  return `Original source frame resolution: ${width}x${height} (${orientation}).`;
}

function analysisPrompt(
  mediaType: "image" | "video",
  locale: "zh" | "en",
  sampleContext?: string,
  dimensions?: { width: number; height: number },
): string {
  const language = locale === "en" ? "English" : "简体中文";
  const aspectNote = describeAspect(dimensions);
  const sheetNote =
    mediaType === "video"
      ? "IMPORTANT: The supplied image is a horizontal multi-frame contact sheet stitched from sampled frames of the video (with an optional audio waveform strip below). Judge composition, framing, and aspect ratio strictly from each INDIVIDUAL video frame and the original source resolution above—NEVER misread the stitched contact sheet's wide strip as a horizontal widescreen composition."
      : "";
  return `You are a senior e-commerce & commercial video director trained in the S-A-C-S-C reverse-deconstruction method (Subject, Action sequence, Context/lighting, Shot/camera, Color/mood). Analyze the supplied ${mediaType} visual${mediaType === "video" ? " contact sheet" : ""} and return ONLY one JSON object. Write all values in ${language}.
${aspectNote}
${sampleContext ? `Sampling context: ${sampleContext}` : ""}
${sheetNote}
Do not identify real people. Describe observable visual facts, concrete physics/texture/material details (never vague adjectives like "nice" or "cinematic" alone), and reusable Seedance/AI-video-ready creative direction.
For video contact sheets: identify whether the traffic style leans toward organic native-feel UGC (自然流种草) or high-contrast paid-ad pacing (付费流千川), capture the opening 3-second hook mechanism, and break down shot transitions & action progression clearly.
JSON schema:
{
  "summary": "concise content, hook mechanism, organic-vs-paid style judgment, and creative-intent description",
  "subjects": ["main subject or object with observable material/color/outfit details"],
  "visualStyle": {
    "lighting": "light direction, quality, color temperature and contrast",
    "palette": "dominant colors, saturation and mood relationship",
    "composition": "foreground/midground/background depth, framing and visual hierarchy",
    "camera": "shot size, viewpoint, lens feel and depth of field"
  },
  "motion": {
    "pacing": "video pace and organic-vs-paid rhythm; empty string for an image",
    "cameraMoves": ["observable or strongly implied camera movement"],
    "sceneRhythm": "shot-by-shot progression, hook-to-demo-to-CTA structure and cut rhythm; empty string for an image"
  },
  "reusablePrompt": "a production-ready S-A-C-S-C generation prompt (subject + continuous action steps + scene/lighting + shot/camera + color/mood + product fidelity constraints) that recreates the visual language without copying brand names, logos, text or personal identity",
  "negativePrompt": "concrete visual failures and artifacts to avoid (e.g. morphing, warped text/logo, plastic skin, sudden scene jump, on-screen captions/watermarks)",
  "suggestedUses": ["specific downstream e-commerce or short-video creation use"]
}`;
}

/** Analyze one image or a scene-aware contact sheet through the configured OpenAI-compatible vision model. */
export async function analyzeVisualMedia(input: {
  imageDataUrl: string;
  mediaType: "image" | "video";
  locale: "zh" | "en";
  config: LLMConfig;
  sampleContext?: string;
  dimensions?: { width: number; height: number };
  progress?: ScriptStreamProgress;
}): Promise<MediaAnalysisResult> {
  const model = input.config.visionModel || input.config.model;
  const client = createLLMClient({ ...input.config, model });
  const content: OpenAI.Chat.Completions.ChatCompletionContentPart[] = [
    { type: "text", text: analysisPrompt(input.mediaType, input.locale, input.sampleContext, input.dimensions) },
    { type: "image_url", image_url: { url: input.imageDataUrl, detail: "high" } },
  ];
  const reqParams = {
    model,
    messages: [{ role: "user" as const, content }],
    temperature: 0.2,
    max_tokens: 6000,
    ...reasoningParams(input.config.baseUrl),
    ...jsonModeParams(input.config.baseUrl),
  };
  let rawContent = "";
  if (input.progress) {
    rawContent = await collectStreamCompletion(
      client,
      reqParams,
      { ...input.config, model },
      input.progress,
    );
  } else {
    const response = await withLLMErrors(
      () => client.chat.completions.create(reqParams),
      { ...input.config, model },
    );
    rawContent = response.choices[0]?.message?.content || "";
  }
  if (!rawContent.trim()) {
    throw new Error("当前模型未返回视觉解构结果，请在设置中选择支持看图的多模态模型（如 GPT / Claude / Gemini / Qwen-VL）");
  }
  return parseMediaAnalysis(rawContent, input.mediaType);
}
