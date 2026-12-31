/**
 * Burn crisp viral-style Chinese/English subtitles onto generated continuous drama films
 * (`storyboard-film` route).
 *
 * Key upgrades:
 *  1. Real-audio VAD alignment (`alignWindowCuesToSpeechIntervals`): maps short caption chunks
 *     onto detected speech intervals so silent effects/breaths never trigger early or lagging captions.
 *  2. Premium viral typography (ASS via libass preferred, clean outlined drawtext fallback):
 *     bold white text + crisp dark outline + subtle drop shadow, NO cheap semi-transparent black box,
 *     stripped trailing commas/periods, short punchy 6–12 CJK char lines, subtle 115ms pop-in motion,
 *     and restrained warm-gold emphasis on prices/numbers.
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
import { assEscapeText, toAssTime } from "@/lib/video-composer/karaoke";
import { hasLibassSubtitles, needsAssFallback } from "@/lib/video-composer/ass-fallback";
import {
  alignWindowCuesToSpeechIntervals,
  type SpeechInterval,
} from "@/lib/film-subtitle-sync";
import { dirname } from "path";

export interface FilmSubtitleCue {
  text: string;
  startTime: number;
  endTime: number;
}

const CJK_CHAR_RE = /[一-鿿]/;

/** Remove trailing low-value Chinese/English punctuation while keeping ? / ! emotional punch. */
export function cleanCaptionDisplay(text: string): string {
  return (text || "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[，,。；;、：:]+$/u, "")
    .trim();
}

/**
 * Split a long single-shot voiceover into natural rhythmic caption chunks (legacy-compatible
 * punctuation splitter kept for deterministic unit tests and longer captions).
 */
export function splitCaptionSentences(raw: string): string[] {
  const clean = stripPauseMarks((raw || "").replace(/\s+/g, " ").trim());
  if (!clean) return [];
  const isCjk = CJK_CHAR_RE.test(clean);
  const softMax = isCjk ? 16 : 44;
  if (clean.length <= softMax) return [clean];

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
 * Split voiceover into high-cadence viral short-video caption lines (6–12 CJK chars per beat,
 * trailing commas/periods stripped, never splitting numbers + units like `29.9元` or `9.7分`).
 */
export function splitViralCaptionChunks(raw: string): string[] {
  const clean = stripPauseMarks((raw || "").replace(/\s+/g, " ").trim());
  if (!clean) return [];
  const isCjk = CJK_CHAR_RE.test(clean);
  const softMax = isCjk ? 12 : 34;
  // Already concise (<= 12 CJK chars) without an internal sentence break -> keep as one punchy beat
  if (clean.length <= softMax && !/[。！？!?；;].+/.test(clean)) {
    const trimmed = cleanCaptionDisplay(clean);
    return trimmed ? [trimmed] : [];
  }

  // Split on sentence endings, dashes, and natural comma pauses first.
  const rawClauses = clean
    .split(/(?<=[。！？!?；;，,、：:])|\s*——\s*/)
    .map((s) => cleanCaptionDisplay(s))
    .filter(Boolean);

  // Merge ultra-short adjacent fragments (<= 3 CJK chars) only when staying inside softMax.
  const balanced: string[] = [];
  for (const clause of rawClauses) {
    const prev = balanced[balanced.length - 1];
    if (
      prev &&
      !/[？！?!]$/.test(prev) &&
      ((isCjk && (prev.length <= 3 || clause.length <= 3) && prev.length + clause.length <= softMax) ||
        (!isCjk && clause.length <= 8 && prev.length + 1 + clause.length <= softMax))
    ) {
      balanced[balanced.length - 1] = isCjk ? `${prev} ${clause}` : `${prev} ${clause}`;
    } else {
      balanced.push(clause);
    }
  }

  // Hard-split any remaining unpunctuated long line without breaking numeric tokens (e.g. 29.9元, 9.7分).
  const out: string[] = [];
  for (const item of balanced) {
    if (item.length <= softMax + 2) {
      out.push(item);
      continue;
    }
    if (isCjk) {
      const tokens = item.match(/(?:\d+(?:\.\d+)?[%％元块折分秒克斤箱件个瓶盒]?|[A-Za-z0-9]+|.)/gu) ?? Array.from(item);
      const pieces = Math.ceil(item.length / softMax);
      const targetLen = Math.ceil(item.length / pieces);
      let cur = "";
      for (const tok of tokens) {
        if (cur && cur.length + tok.length > targetLen + 1) {
          out.push(cleanCaptionDisplay(cur));
          cur = tok;
        } else {
          cur += tok;
        }
      }
      if (cur.trim()) out.push(cleanCaptionDisplay(cur));
    } else {
      const words = item.split(/\s+/);
      let line = "";
      for (const w of words) {
        if (!line) line = w;
        else if (line.length + 1 + w.length <= softMax) line += ` ${w}`;
        else {
          out.push(line);
          line = w;
        }
      }
      if (line) out.push(line);
    }
  }
  return out.filter(Boolean);
}

/**
 * Map a contiguous group of shots onto a real playback window `[windowStartSec, windowStartSec + windowDurationSec]`.
 * Used both as proportional fallback and when real speech intervals are unavailable.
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

    const pieces = splitViralCaptionChunks(shots[i].voiceover ?? "");
    if (!pieces.length) continue;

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
      if (endTime - startTime < 0.14 && shotCues.length > 0) {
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
 * Audio-aware cue builder for a single window: aligns short caption chunks onto real
 * FFmpeg-detected speech intervals when available, automatically falling back to
 * proportional timing if audio detection yields no reliable voice segments.
 */
export function buildSyncedFilmSubtitleCuesForWindow(
  shots: Shot[],
  windowStartSec: number,
  windowDurationSec: number,
  speechIntervals?: SpeechInterval[],
): FilmSubtitleCue[] {
  if (speechIntervals && speechIntervals.length > 0) {
    const aligned = alignWindowCuesToSpeechIntervals(
      shots,
      windowStartSec,
      windowDurationSec,
      speechIntervals,
      splitViralCaptionChunks,
    );
    if (aligned && aligned.length > 0) {
      return aligned;
    }
  }
  return buildFilmSubtitleCuesForWindow(shots, windowStartSec, windowDurationSec);
}

/**
 * Build subtitle cues across multiple stitched film segments using each segment's
 * real probed duration (and optional per-segment detected speech intervals).
 */
export function buildSegmentedFilmSubtitleCues(
  segmentShots: Shot[][],
  segmentDurations: number[],
  segmentSpeechIntervals?: Array<SpeechInterval[] | undefined>,
): FilmSubtitleCue[] {
  const cues: FilmSubtitleCue[] = [];
  let offset = 0;
  for (let i = 0; i < segmentShots.length; i++) {
    const dur = Number.isFinite(segmentDurations[i]) && segmentDurations[i] > 0 ? segmentDurations[i] : 0;
    if (dur <= 0) continue;
    const speech = segmentSpeechIntervals?.[i];
    cues.push(...buildSyncedFilmSubtitleCuesForWindow(segmentShots[i], offset, dur, speech));
    offset += dur;
  }
  return cues;
}

/**
 * Build a clean drawtext filter chain (fallback when libass is unavailable).
 * No dark rectangular box — uses crisp bold outline + soft drop shadow matching viral drama captions.
 */
export function buildFilmDrawtextChain(
  cues: FilmSubtitleCue[],
  width: number,
  height: number,
  fontFile: string | undefined = resolveChineseFontFile(),
): string {
  if (!cues.length) return "";
  const fontSize = Math.max(24, Math.round(width * 0.056));
  const borderW = Math.max(3, Math.round(fontSize * 0.1));
  const shadowOffset = Math.max(2, Math.round(fontSize * 0.045));
  const lineSpacing = Math.round(fontSize * 0.24);
  const bottomY = (1 - CAPTION_SAFE_BOTTOM_RATIO_NOCARD).toFixed(2); // 0.78
  const yPos = `h*${bottomY}-text_h`;

  return cues
    .map((cue) => {
      const display = cleanCaptionDisplay(cue.text) || cue.text;
      // Use exclusive upper bound (< endTime) so adjacent cues never double-render on a shared boundary frame.
      const endExclusive = Number(Math.max(cue.startTime + 0.05, cue.endTime - 0.015).toFixed(3));
      return buildDrawtext({
        fontFile: fontFile || undefined,
        text: wrapCaption(display, fontSize, width),
        fontSize,
        fontColor: "white",
        borderW,
        lineSpacing,
        shadow: { color: "black@0.72", x: shadowOffset, y: shadowOffset },
        x: "(w-text_w)/2",
        y: yPos,
        enable: `enable='between(t,${cue.startTime},${endExclusive})'`,
      });
    })
    .join(",");
}

/**
 * Format inline ASS text with subtle warm-gold emphasis on price/metric numbers
 * (e.g. `29.9元`, `9.7分`, `3秒`, `100%`) while keeping body text crisp pure white.
 */
function formatViralAssText(wrappedText: string, baseFs: number): string {
  const accentFs = Math.round(baseFs * 1.12);
  const tokenRe = /(\d+(?:\.\d+)?[%％元块折分秒克斤箱件个瓶盒倍]?)/gu;
  let out = "";
  let last = 0;
  for (const m of wrappedText.matchAll(tokenRe)) {
    const idx = m.index ?? 0;
    if (idx > last) {
      out += assEscapeText(wrappedText.slice(last, idx));
    }
    out += `{\\fs${accentFs}\\1c&H0048E0FF&}${assEscapeText(m[0])}{\\fs${baseFs}\\1c&H00FFFFFF&}`;
    last = idx + m[0].length;
  }
  if (last < wrappedText.length) {
    out += assEscapeText(wrappedText.slice(last));
  }
  return out;
}

/**
 * Build a crisp, modern viral-commerce ASS subtitle script:
 * - Bold white typography + thick dark outline + subtle soft drop shadow (ZERO ugly black box)
 * - Fast 115ms spring pop-in (`93% -> 103% -> 100%`) so captions feel alive without lagging speech
 * - Subtle warm-gold accent on numeric hooks/prices
 */
export function buildFilmViralAss(
  cues: FilmSubtitleCue[],
  width: number,
  height: number,
  opts?: { position?: "bottom" | "center" | "top"; bottomRatio?: number },
): string {
  const fontSize = Math.max(28, Math.round(width * 0.062));
  const outline = Number(Math.max(2.6, fontSize * 0.088).toFixed(1));
  const shadow = Number(Math.max(1.4, fontSize * 0.042).toFixed(1));
  const pos = opts?.position ?? "bottom";
  const alignment = pos === "top" ? 8 : pos === "center" ? 5 : 2;
  const bottomRatio = opts?.bottomRatio ?? CAPTION_SAFE_BOTTOM_RATIO_NOCARD;
  const marginV =
    pos === "top"
      ? Math.round(height * 0.08)
      : pos === "center"
        ? 0
        : Math.round(height * bottomRatio);
  const marginH = Math.max(24, Math.round(width * 0.06));
  const fontName = resolveChineseFontFamily();

  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${width}
PlayResY: ${height}
ScaledBorderAndShadow: yes
WrapStyle: 2

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Viral,${fontName},${fontSize},&H00FFFFFF,&H00FFFFFF,&H00121212,&H88000000,-1,0,0,0,100,100,0.8,0,1,${outline},${shadow},${alignment},${marginH},${marginH},${marginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const events = cues
    .filter((c) => c.endTime > c.startTime + 0.04 && c.text.trim())
    .map((c) => {
      const display = cleanCaptionDisplay(c.text) || c.text.trim();
      const wrapped = wrapCaption(display, fontSize, width);
      const body = formatViralAssText(wrapped, fontSize);
      const dur = c.endTime - c.startTime;
      // Crisp 115ms spring pop-in on readable cues; skip animation on ultra-brief flashes.
      const anim = dur >= 0.42
        ? "{\\fscx93\\fscy93\\t(0,65,\\fscx103\\fscy103)\\t(65,115,\\fscx100\\fscy100)}"
        : "";
      return `Dialogue: 0,${toAssTime(c.startTime)},${toAssTime(c.endTime)},Viral,,0,0,0,,${anim}${body}`;
    });

  return header + events.join("\n") + "\n";
}

/** Backwards-compatible alias exported for legacy callers/tests. */
export const buildFilmFallbackAss = buildFilmViralAss;

/**
 * Prepare the FFmpeg filter expression for burning cues onto `[inputLabel]`.
 * Prefers libass (`subtitles=<ass>`) for crisp bold outlined typography + pop-in animation;
 * automatically falls back to clean boxless `drawtext` when libass or ASS path is unavailable.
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
  const canUseAss = Boolean(opts.assFilePath && opts.writeAss) && (await hasLibassSubtitles() || await needsAssFallback());
  if (canUseAss && opts.assFilePath && opts.writeAss) {
    const assText = buildFilmViralAss(opts.cues, opts.width, opts.height);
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
