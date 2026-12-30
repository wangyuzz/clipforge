/**
 * Burn crisp Chinese/English subtitles onto generated continuous drama films
 * (`storyboard-film` route). The AI video prompt explicitly bans in-video text
 * so the model never hallucinates garbled CJK glyphs; this module times each
 * shot's voiceover proportionally onto the actual generated video/segment
 * durations and burns legible, safe-zone-positioned subtitles via FFmpeg.
 */
import type { Shot } from "@/lib/db/schema";
import { stripPauseMarks } from "@/lib/voice-markup";
import {
  buildDrawtext,
  resolveChineseFontFile,
  resolveChineseFontFamily,
  subtitleFilterPath,
  wrapCaption,
} from "@/lib/video-composer/composer";
import { CAPTION_SAFE_BOTTOM_RATIO_NOCARD } from "@/lib/video-composer/safe-zone";
import { assEscapeText, buildKaraokeAss, toAssTime } from "@/lib/video-composer/karaoke";
import { needsAssFallback } from "@/lib/video-composer/ass-fallback";
import { dirname } from "path";

export interface FilmSubtitleCue {
  text: string;
  startTime: number;
  endTime: number;
}

const CJK_CHAR_RE = /[一-鿿]/;

/**
 * Split a long single-shot voiceover into natural rhythmic caption chunks so
 * each cue stays concise (1–2 lines) on a 9:16 screen instead of a dense block.
 */
export function splitCaptionSentences(raw: string): string[] {
  const clean = stripPauseMarks((raw || "").replace(/\s+/g, " ").trim());
  if (!clean) return [];
  const isCjk = CJK_CHAR_RE.test(clean);
  const softMax = isCjk ? 16 : 44;
  if (clean.length <= softMax) return [clean];

  // Primary split on strong sentence endings, keeping punctuation attached to the preceding clause.
  const strongParts = clean
    .split(/(?<=[。！？!?；;])/)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  for (const part of strongParts) {
    if (part.length <= softMax) {
      chunks.push(part);
      continue;
    }
    // Secondary split on commas/pauses when a single sentence is still long.
    const subParts = part
      .split(/(?<=[，,、：:])/)
      .map((s) => s.trim())
      .filter(Boolean);
    let buf = "";
    for (const sub of subParts) {
      if (!buf) {
        buf = sub;
      } else if (buf.length + sub.length <= softMax) {
        buf += sub;
      } else {
        chunks.push(buf);
        buf = sub;
      }
    }
    if (buf) chunks.push(buf);
  }

  // Also break unpunctuated long CJK clauses into balanced <= softMax lines so no cue overflows the 9:16 width.
  const hardSplit: string[] = [];
  for (const c of chunks) {
    if (c.length <= softMax + 2) {
      hardSplit.push(c);
      continue;
    }
    if (isCjk) {
      const numPieces = Math.ceil(c.length / softMax);
      const step = Math.ceil(c.length / numPieces);
      for (let pos = 0; pos < c.length; pos += step) {
        const slice = c.slice(pos, pos + step).trim();
        if (slice) hardSplit.push(slice);
      }
    } else {
      const words = c.split(/\s+/);
      let line = "";
      for (const w of words) {
        if (!line) line = w;
        else if (line.length + 1 + w.length <= softMax) line += ` ${w}`;
        else {
          hardSplit.push(line);
          line = w;
        }
      }
      if (line) hardSplit.push(line);
    }
  }

  // Merge tiny trailing fragments (<= 4 CJK chars / <= 10 Latin chars) back into previous chunk.
  const minFrag = isCjk ? 4 : 10;
  const merged: string[] = [];
  for (const c of hardSplit) {
    if (merged.length > 0 && c.length <= minFrag && merged[merged.length - 1].length + c.length <= softMax + 6) {
      merged[merged.length - 1] += isCjk ? c : ` ${c}`;
    } else {
      merged.push(c);
    }
  }
  return merged.length > 0 ? merged : [clean];
}

/**
 * Map a contiguous group of shots onto a real playback window `[windowStartSec, windowStartSec + windowDurationSec]`.
 * Used both for single-segment films (one window = `[0, probedDuration]`) and
 * multi-segment films (one window per segment, preventing timing drift across seams).
 */
export function buildFilmSubtitleCuesForWindow(
  shots: Shot[],
  windowStartSec: number,
  windowDurationSec: number,
): FilmSubtitleCue[] {
  if (!shots.length || !Number.isFinite(windowDurationSec) || windowDurationSec <= 0.1) return [];
  const planned = shots.map((s) => (Number.isFinite(s.duration) && s.duration > 0 ? s.duration : 4));
  const rawTotal = planned.reduce((a, b) => a + b, 0) || shots.length;
  const scale = windowDurationSec / rawTotal;
  const windowEnd = windowStartSec + windowDurationSec;

  const cues: FilmSubtitleCue[] = [];
  let cursor = windowStartSec;
  for (let i = 0; i < shots.length; i++) {
    const shotStart = cursor;
    const shotEnd = i === shots.length - 1 ? windowEnd : Math.min(windowEnd, shotStart + planned[i] * scale);
    cursor = shotEnd;
    const shotDur = shotEnd - shotStart;
    if (shotDur < 0.15) continue;

    const pieces = splitCaptionSentences(shots[i].voiceover ?? "");
    if (!pieces.length) continue;

    // Slight breathing padding at edges so captions don't flash across cut boundaries.
    const padStart = Math.min(0.08, shotDur * 0.05);
    const padEnd = Math.min(0.08, shotDur * 0.05);
    const innerStart = shotStart + padStart;
    const innerDur = Math.max(0.1, shotDur - padStart - padEnd);
    const weights = pieces.map((p) => Math.max(1, Array.from(p.replace(/[^\p{L}\p{N}]/gu, "")).length || p.length));
    const totalWeight = weights.reduce((a, b) => a + b, 0);

    let pieceCursor = innerStart;
    const shotCues: FilmSubtitleCue[] = [];
    for (let j = 0; j < pieces.length; j++) {
      const startTime = Number(pieceCursor.toFixed(3));
      const pieceDur = (weights[j] / totalWeight) * innerDur;
      const endTime = Number(
        (j === pieces.length - 1 ? innerStart + innerDur : Math.min(innerStart + innerDur, pieceCursor + pieceDur)).toFixed(3),
      );
      pieceCursor = endTime;
      if (endTime - startTime < 0.12 && shotCues.length > 0) {
        // Merge ultra-short fragment into previous cue rather than dropping words.
        const prev = shotCues[shotCues.length - 1];
        prev.text = CJK_CHAR_RE.test(prev.text) ? `${prev.text}${pieces[j]}` : `${prev.text} ${pieces[j]}`;
        prev.endTime = endTime;
      } else if (endTime > startTime) {
        shotCues.push({ text: pieces[j], startTime, endTime });
      }
    }
    cues.push(...shotCues);
  }
  return cues;
}

/**
 * Build subtitle cues across multiple stitched film segments using each segment's
 * real probed duration so subtitles stay locked to every scene's exact boundaries.
 */
export function buildSegmentedFilmSubtitleCues(
  segmentShots: Shot[][],
  segmentDurations: number[],
): FilmSubtitleCue[] {
  const cues: FilmSubtitleCue[] = [];
  let offset = 0;
  for (let i = 0; i < segmentShots.length; i++) {
    const dur = Number.isFinite(segmentDurations[i]) && segmentDurations[i] > 0 ? segmentDurations[i] : 0;
    if (dur <= 0) continue;
    cues.push(...buildFilmSubtitleCuesForWindow(segmentShots[i], offset, dur));
    offset += dur;
  }
  return cues;
}

/**
 * Build a chained FFmpeg `drawtext=...` filter expression for burning cues onto
 * a video stream of dimensions `width x height`.
 */
export function buildFilmDrawtextChain(
  cues: FilmSubtitleCue[],
  width: number,
  height: number,
  fontFile: string | undefined = resolveChineseFontFile(),
): string {
  if (!cues.length) return "";
  const fontSize = Math.max(22, Math.round(width * 0.048));
  const borderW = Math.max(2, Math.round(fontSize * 0.08));
  const lineSpacing = Math.round(fontSize * 0.28);
  const boxBorderW = Math.max(6, Math.round(fontSize * 0.28));
  const bottomY = (1 - CAPTION_SAFE_BOTTOM_RATIO_NOCARD).toFixed(2); // 0.78
  const yPos = `h*${bottomY}-text_h`;

  return cues
    .map((cue) =>
      buildDrawtext({
        fontFile: fontFile || undefined,
        text: wrapCaption(cue.text, fontSize, width),
        fontSize,
        fontColor: "white",
        borderW,
        lineSpacing,
        box: { color: "black@0.48", borderW: boxBorderW },
        x: "(w-text_w)/2",
        y: yPos,
        enable: `enable='between(t,${cue.startTime},${cue.endTime})'`,
      }),
    )
    .join(",");
}

/** Build a fallback ASS document when the FFmpeg binary lacks drawtext (libass-only builds). */
export function buildFilmFallbackAss(cues: FilmSubtitleCue[], width: number, height: number): string {
  const fontSize = Math.max(22, Math.round(width * 0.048));
  const marginV = Math.round(height * CAPTION_SAFE_BOTTOM_RATIO_NOCARD);
  const header = buildKaraokeAss([], {
    position: "bottom",
    fontName: resolveChineseFontFamily(),
    fontSize,
    playResX: width,
    playResY: height,
    marginV,
  });
  const events = cues
    .filter((c) => c.endTime > c.startTime && c.text.trim())
    .map((c) => {
      const wrapped = assEscapeText(wrapCaption(c.text, fontSize, width));
      return `Dialogue: 0,${toAssTime(c.startTime)},${toAssTime(c.endTime)},K,,0,0,0,,{\\fs${fontSize}\\1c&HFFFFFF&}${wrapped}`;
    });
  return header + events.join("\n") + "\n";
}

/**
 * Prepare the FFmpeg filter expression for burning cues onto `[inputLabel]`,
 * automatically choosing `drawtext` (Windows-safe with C:\Windows\Fonts) or
 * `subtitles=<ass>` fallback when `drawtext` is unavailable in the binary.
 */
export async function buildFilmSubtitleFilterStage(opts: {
  inputLabel: string;
  outputLabel: string;
  cues: FilmSubtitleCue[];
  width: number;
  height: number;
  assFilePath?: string;
  writeAss?: (path: string, content: string) => Promise<void>;
}): Promise<{ filter: string; createdAssPath?: string } | null> {
  if (!opts.cues.length) return null;
  const useAss = await needsAssFallback();
  if (useAss && opts.assFilePath && opts.writeAss) {
    const assText = buildFilmFallbackAss(opts.cues, opts.width, opts.height);
    await opts.writeAss(opts.assFilePath, assText);
    const fontFile = resolveChineseFontFile();
    const fontsdirArg = fontFile ? `:fontsdir=${subtitleFilterPath(dirname(fontFile))}` : "";
    return {
      filter: `[${opts.inputLabel}]subtitles=${subtitleFilterPath(opts.assFilePath)}${fontsdirArg}[${opts.outputLabel}]`,
      createdAssPath: opts.assFilePath,
    };
  }
  const chain = buildFilmDrawtextChain(opts.cues, opts.width, opts.height);
  if (!chain) return null;
  return {
    filter: `[${opts.inputLabel}]${chain}[${opts.outputLabel}]`,
  };
}
