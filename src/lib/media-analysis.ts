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
  return `You are a senior commercial video art director. Analyze the supplied ${mediaType} visual${mediaType === "video" ? " contact sheet" : ""} and return ONLY one JSON object. Write all values in ${language}.
${aspectNote}
${sampleContext ? `Sampling context: ${sampleContext}` : ""}
${sheetNote}
Do not identify real people. Describe observable visual facts, production techniques, and reusable creative direction.
JSON schema:
{
  "summary": "concise content and creative-intent description",
  "subjects": ["main subject or object"],
  "visualStyle": {
    "lighting": "light direction, quality and contrast",
    "palette": "dominant colors and color relationship",
    "composition": "framing, depth and visual hierarchy",
    "camera": "shot size, lens feel and viewpoint"
  },
  "motion": {
    "pacing": "video pace; empty string for an image",
    "cameraMoves": ["observable or strongly implied movement"],
    "sceneRhythm": "cut rhythm and progression; empty string for an image"
  },
  "reusablePrompt": "a production-ready generation prompt that recreates the visual language without copying names, logos, text or identity",
  "negativePrompt": "failures and artifacts to avoid",
  "suggestedUses": ["specific downstream creation use"]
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
