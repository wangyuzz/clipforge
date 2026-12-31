/**
 * Real-audio subtitle timing alignment for AI-generated continuous films.
 *
 * Why: AI video models (Seedance / Wan / Kling / MiniMax) speak native voiceover
 * with natural pauses, opening breaths, and silent visual-effect beats (often 0.8–2.5s).
 * Dividing subtitle cues blindly by planned `shot.duration` makes captions pop in
 * early during silent effects or lag behind rapid dialogue.
 *
 * This module extracts real speech intervals from each generated segment's audio track
 * using FFmpeg bandpass + adaptive `silencedetect`, then maps every short caption chunk
 * onto the compressed active-speech timeline with pause-boundary snapping.
 * Pure alignment functions stay deterministic and unit-testable; detection failures
 * gracefully return `null` so callers fall back to proportional timing without losing video.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Shot } from "@/lib/db/schema";
import { ffmpegBin } from "@/lib/ffmpeg-path";
import { parseSilencedetect } from "@/lib/video-composer/qc";

const execFileAsync = promisify(execFile);

export interface SpeechInterval {
  /** Start time relative to the segment start (seconds) */
  startSec: number;
  /** End time relative to the segment start (seconds) */
  endSec: number;
}

export interface AlignedCue {
  text: string;
  startTime: number;
  endTime: number;
}

export interface SpokenWordTimestamp {
  text: string;
  startSec: number;
  endSec: number;
}

const CJK_RE = /[一-鿿]/;

/**
 * Invert FFmpeg `silencedetect` silence regions into clean active-speech intervals
 * within `[0, totalDurationSec]`, merging micro-gaps and discarding transient clicks.
 */
export function speechIntervalsFromSilences(
  silences: Array<{ start: number; end: number }>,
  totalDurationSec: number,
  opts?: { minSpeechSec?: number; mergeGapSec?: number },
): SpeechInterval[] {
  if (!Number.isFinite(totalDurationSec) || totalDurationSec <= 0.1) return [];
  const minSpeech = opts?.minSpeechSec ?? 0.14;
  const mergeGap = opts?.mergeGapSec ?? 0.16;

  // Normalize & sort silence intervals inside [0, totalDurationSec].
  const clamped = silences
    .map((s) => ({
      start: Math.max(0, Math.min(totalDurationSec, Number.isFinite(s.start) ? s.start : 0)),
      end: Math.max(0, Math.min(totalDurationSec, Number.isFinite(s.end) ? s.end : totalDurationSec)),
    }))
    .filter((s) => s.end > s.start + 0.02)
    .sort((a, b) => a.start - b.start);

  // Merge overlapping silence intervals.
  const mergedSilence: Array<{ start: number; end: number }> = [];
  for (const s of clamped) {
    const prev = mergedSilence[mergedSilence.length - 1];
    if (prev && s.start <= prev.end + 0.01) {
      prev.end = Math.max(prev.end, s.end);
    } else {
      mergedSilence.push({ ...s });
    }
  }

  // Take the complement inside [0, totalDurationSec].
  const rawSpeech: SpeechInterval[] = [];
  let cursor = 0;
  for (const sil of mergedSilence) {
    if (sil.start > cursor + 0.02) {
      rawSpeech.push({ startSec: cursor, endSec: sil.start });
    }
    cursor = Math.max(cursor, sil.end);
  }
  if (totalDurationSec > cursor + 0.02) {
    rawSpeech.push({ startSec: cursor, endSec: totalDurationSec });
  }

  // Merge tiny breath gaps and filter out sub-140ms clicks/pops.
  const out: SpeechInterval[] = [];
  for (const seg of rawSpeech) {
    const prev = out[out.length - 1];
    if (prev && seg.startSec - prev.endSec <= mergeGap) {
      prev.endSec = seg.endSec;
    } else if (seg.endSec - seg.startSec >= minSpeech) {
      out.push({ startSec: Number(seg.startSec.toFixed(3)), endSec: Number(seg.endSec.toFixed(3)) });
    }
  }
  return out;
}

/**
 * Probe active speech intervals from a local video/audio file using FFmpeg voice-band
 * filtering (85Hz–7.5kHz) + adaptive `silencedetect`. Audio-only decode runs in ~50–120ms
 * per 15s segment and needs zero external models or network calls.
 */
export async function detectSpeechIntervals(
  mediaPath: string,
  totalDurationSec: number,
  ffmpegBinary = ffmpegBin(),
): Promise<SpeechInterval[]> {
  if (!mediaPath || !Number.isFinite(totalDurationSec) || totalDurationSec <= 0.2) return [];

  const runPass = async (noiseDb: number, minSilenceSec: number): Promise<SpeechInterval[]> => {
    try {
      const { stderr } = await execFileAsync(
        ffmpegBinary,
        [
          "-hide_banner",
          "-i", mediaPath,
          "-vn",
          "-af", `highpass=f=85,lowpass=f=7500,silencedetect=n=${noiseDb}dB:d=${minSilenceSec}`,
          "-f", "null",
          "-",
        ],
        { maxBuffer: 8 * 1024 * 1024, timeout: 15_000 },
      );
      const silences = parseSilencedetect(stderr || "");
      return speechIntervalsFromSilences(silences, totalDurationSec);
    } catch {
      return [];
    }
  };

  const primary = await runPass(-32, 0.22);
  const sum = (list: SpeechInterval[]) => list.reduce((acc, s) => acc + (s.endSec - s.startSec), 0);
  const primaryRatio = sum(primary) / totalDurationSec;

  // If the primary pass found reasonable voice/pause structure (15%–93% active), use it directly.
  if (primary.length > 0 && primaryRatio >= 0.15 && primaryRatio <= 0.93) {
    return primary;
  }
  // Quiet audio track -> lower threshold to -38dB.
  if (primaryRatio < 0.15) {
    const sensitive = await runPass(-38, 0.22);
    if (sensitive.length > 0 && sum(sensitive) / totalDurationSec >= 0.12) {
      return sensitive;
    }
    return primary;
  }
  // Dense BGM / ambient floor masking pauses -> raise threshold to -26dB to expose real speech gaps.
  const stricter = await runPass(-26, 0.22);
  const stricterRatio = sum(stricter) / totalDurationSec;
  if (stricter.length > 0 && stricterRatio >= 0.25 && stricterRatio < primaryRatio) {
    return stricter;
  }
  return primary;
}

interface SpeechPiece {
  text: string;
  weight: number;
  isShotEnd: boolean;
  isStrongPunct: boolean;
}

/** Speakable character weight for proportional mapping inside active speech. */
function pieceSpeakWeight(text: string): number {
  const letters = Array.from(text.replace(/[^\p{L}\p{N}]/gu, "")).length;
  return Math.max(1, letters || text.length);
}

/**
 * Map a single segment's shot voiceover chunks onto the segment's real detected
 * `speechIntervals`, skipping silent openings, mid-scene effect pauses, and tail silence,
 * and snapping sentence boundaries onto nearby real speech pauses.
 *
 * Returns `null` when speech intervals are absent or implausible (<12% active speech) so
 * callers safely fall back to proportional timing.
 */
export function alignWindowCuesToSpeechIntervals(
  shots: Shot[],
  windowStartSec: number,
  windowDurationSec: number,
  speechIntervals: SpeechInterval[],
  splitFn: (voiceover: string) => string[],
): AlignedCue[] | null {
  if (!shots.length || !Number.isFinite(windowDurationSec) || windowDurationSec <= 0.2) return null;
  if (!speechIntervals.length) return null;

  // Normalize speech intervals to [0, windowDurationSec].
  const cleanRegions = speechIntervals
    .map((r) => ({
      startSec: Math.max(0, Math.min(windowDurationSec, r.startSec)),
      endSec: Math.max(0, Math.min(windowDurationSec, r.endSec)),
    }))
    .filter((r) => r.endSec - r.startSec >= 0.12)
    .sort((a, b) => a.startSec - b.startSec);

  const totalSpeech = cleanRegions.reduce((sum, r) => sum + (r.endSec - r.startSec), 0);
  if (totalSpeech < 0.4 || totalSpeech / windowDurationSec < 0.12) {
    return null;
  }

  // Flatten spoken chunks across shots in order.
  const pieces: SpeechPiece[] = [];
  for (const shot of shots) {
    const raw = (shot.voiceover ?? "").trim();
    if (!raw) continue;
    const chunks = splitFn(raw);
    chunks.forEach((chunk, idx) => {
      const text = chunk.trim();
      if (!text) return;
      pieces.push({
        text,
        weight: pieceSpeakWeight(text),
        isShotEnd: idx === chunks.length - 1,
        isStrongPunct: /[？！?!。]$/.test(text),
      });
    });
  }
  if (!pieces.length) return [];

  // Build compressed speech-axis segments: each real region occupies [vStart, vEnd].
  const axis: Array<{ vStart: number; vEnd: number; rStart: number; rEnd: number; gapAfter: number }> = [];
  let vCursor = 0;
  for (let i = 0; i < cleanRegions.length; i++) {
    const r = cleanRegions[i];
    const len = r.endSec - r.startSec;
    const next = cleanRegions[i + 1];
    const gapAfter = next ? Math.max(0, next.startSec - r.endSec) : 0;
    axis.push({
      vStart: vCursor,
      vEnd: vCursor + len,
      rStart: r.startSec,
      rEnd: r.endSec,
      gapAfter,
    });
    vCursor += len;
  }

  // Map compressed speech coordinate v -> real segment-relative time.
  // `side: "start"` chooses the start of the next speech island when landing right on a pause seam;
  // `side: "end"` chooses the end of the preceding speech island so captions vanish during silent gaps!
  const mapVToReal = (v: number, side: "start" | "end"): number => {
    const clampedV = Math.max(0, Math.min(totalSpeech, v));
    for (let i = 0; i < axis.length; i++) {
      const seg = axis[i];
      const eps = 1e-4;
      if (side === "start") {
        if (clampedV < seg.vEnd - eps || i === axis.length - 1) {
          return seg.rStart + Math.max(0, clampedV - seg.vStart);
        }
      } else {
        if (clampedV <= seg.vEnd + eps || i === axis.length - 1) {
          return seg.rStart + Math.min(seg.vEnd - seg.vStart, Math.max(0, clampedV - seg.vStart));
        }
      }
    }
    return axis[axis.length - 1].rEnd;
  };

  // Initial boundary positions on the compressed speech axis (length = pieces.length + 1).
  const totalWeight = pieces.reduce((sum, p) => sum + p.weight, 0);
  const boundaries: number[] = [0];
  let accW = 0;
  for (let i = 0; i < pieces.length; i++) {
    accW += pieces[i].weight;
    boundaries.push(i === pieces.length - 1 ? totalSpeech : (accW / totalWeight) * totalSpeech);
  }

  // Pause-boundary snapping: pull internal sentence boundaries onto real pause seams
  // (>= 0.26s silence) when close enough so captions never straddle a silent effect beat.
  const pauseSeams = axis
    .slice(0, -1)
    .filter((seg) => seg.gapAfter >= 0.26)
    .map((seg) => ({ vPos: seg.vEnd, gap: seg.gapAfter }));

  const minPieceDur = 0.22;
  const usedBoundary = new Set<number>();
  // Snap strongest pauses first so long visual-effect silences always get clean sentence breaks.
  const sortedSeams = [...pauseSeams].sort((a, b) => b.gap - a.gap);
  for (const seam of sortedSeams) {
    let bestIdx = -1;
    let bestScore = Infinity;
    for (let bIdx = 1; bIdx < boundaries.length - 1; bIdx++) {
      if (usedBoundary.has(bIdx)) continue;
      const dist = Math.abs(boundaries[bIdx] - seam.vPos);
      const maxSnap = seam.gap >= 0.7 ? 1.15 : 0.65;
      if (dist > maxSnap) continue;
      // Ensure snapping does not crush neighboring chunks below minPieceDur.
      const prevB = boundaries[bIdx - 1];
      const nextB = boundaries[bIdx + 1];
      if (seam.vPos - prevB < minPieceDur || nextB - seam.vPos < minPieceDur) continue;
      // Prefer shot endings & strong punctuation boundaries.
      const pieceBefore = pieces[bIdx - 1];
      const bonus = (pieceBefore.isShotEnd ? 0.22 : 0) + (pieceBefore.isStrongPunct ? 0.12 : 0);
      const score = dist - bonus;
      if (score < bestScore) {
        bestScore = score;
        bestIdx = bIdx;
      }
    }
    if (bestIdx !== -1) {
      boundaries[bestIdx] = seam.vPos;
      usedBoundary.add(bestIdx);
    }
  }

  // Emit strictly monotonic, non-overlapping cues in absolute timeline coordinates.
  const cues: AlignedCue[] = [];
  const winEnd = windowStartSec + windowDurationSec;
  for (let i = 0; i < pieces.length; i++) {
    const vStart = boundaries[i];
    const vEnd = boundaries[i + 1];
    if (vEnd <= vStart + 0.02) continue;

    let rStart = mapVToReal(vStart, "start");
    let rEnd = mapVToReal(vEnd, "end");
    // Tiny visual anticipation (-0.03s) feels snappier on screen without popping early.
    if (i === 0 || (cues.length > 0 && windowStartSec + rStart - cues[cues.length - 1].endTime > 0.15)) {
      rStart = Math.max(0, rStart - 0.03);
    }
    // Slight hold (+0.08s) into trailing silence so short punchy lines remain readable.
    const nextRealStart = i + 1 < pieces.length ? mapVToReal(boundaries[i + 1], "start") : windowDurationSec;
    if (nextRealStart - rEnd > 0.12) {
      rEnd = Math.min(nextRealStart - 0.04, rEnd + 0.08);
    }

    let absStart = Number((windowStartSec + rStart).toFixed(3));
    const absEnd = Number(Math.min(winEnd, windowStartSec + rEnd).toFixed(3));
    if (cues.length > 0 && absStart < cues[cues.length - 1].endTime) {
      absStart = cues[cues.length - 1].endTime;
    }

    if (absEnd - absStart < 0.16 && cues.length > 0) {
      const prev = cues[cues.length - 1];
      prev.text = CJK_RE.test(prev.text) ? `${prev.text}${pieces[i].text}` : `${prev.text} ${pieces[i].text}`;
      prev.endTime = Math.max(prev.endTime, absEnd);
    } else if (absEnd > absStart) {
      cues.push({ text: pieces[i].text, startTime: absStart, endTime: absEnd });
    }
  }

  return cues;
}

/**
 * Optional high-precision alignment: map known script caption chunks onto real ASR
 * word-level timestamps using monotonic character alignment (keeps exact script spelling
 * while borrowing exact spoken start/end times). Returns `null` when ASR coverage is too sparse.
 */
export function alignPiecesToAsrWords(
  pieces: string[],
  words: SpokenWordTimestamp[],
  windowStartSec: number,
  windowDurationSec: number,
): AlignedCue[] | null {
  if (!pieces.length || !words.length) return null;
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const asrChars: Array<{ ch: string; startSec: number; endSec: number }> = [];
  for (const w of words) {
    const clean = norm(w.text);
    if (!clean || !Number.isFinite(w.startSec) || !Number.isFinite(w.endSec) || w.endSec <= w.startSec) continue;
    const chars = Array.from(clean);
    const step = (w.endSec - w.startSec) / chars.length;
    chars.forEach((ch, idx) => {
      asrChars.push({
        ch,
        startSec: w.startSec + idx * step,
        endSec: w.startSec + (idx + 1) * step,
      });
    });
  }
  if (asrChars.length < 3) return null;

  // Flatten script characters with piece index.
  const scriptChars: Array<{ ch: string; pieceIdx: number }> = [];
  pieces.forEach((p, pieceIdx) => {
    for (const ch of Array.from(norm(p))) {
      scriptChars.push({ ch, pieceIdx });
    }
  });
  if (!scriptChars.length) return null;

  // Monotonic Needleman-Wunsch alignment (O(N*M) — for a 15s segment ~50x50 = 2500 ops, <1ms).
  const n = scriptChars.length;
  const m = asrChars.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = 1; i <= n; i++) dp[i][0] = i * 0.9;
  for (let j = 1; j <= m; j++) dp[0][j] = j * 0.7;
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const subCost = scriptChars[i - 1].ch === asrChars[j - 1].ch ? 0 : 1.0;
      dp[i][j] = Math.min(
        dp[i - 1][j - 1] + subCost,
        dp[i - 1][j] + 0.9,
        dp[i][j - 1] + 0.7,
      );
    }
  }

  // Backtrack to find exact matched ASR index for each script character.
  const matched = new Array<number>(n).fill(-1);
  let i = n;
  let j = m;
  let exactMatches = 0;
  while (i > 0 && j > 0) {
    const subCost = scriptChars[i - 1].ch === asrChars[j - 1].ch ? 0 : 1.0;
    if (Math.abs(dp[i][j] - (dp[i - 1][j - 1] + subCost)) < 1e-6) {
      if (subCost === 0) {
        matched[i - 1] = j - 1;
        exactMatches += 1;
      }
      i--;
      j--;
    } else if (Math.abs(dp[i][j] - (dp[i - 1][j] + 0.9)) < 1e-6) {
      i--;
    } else {
      j--;
    }
  }

  // Require >= 45% exact character match so hallucinated/corrupted ASR transcripts never poison subtitles.
  if (exactMatches / n < 0.45) return null;

  // Compute per-character times by interpolating between anchored exact matches.
  const charStart = new Array<number>(n).fill(NaN);
  const charEnd = new Array<number>(n).fill(NaN);
  for (let k = 0; k < n; k++) {
    if (matched[k] >= 0) {
      charStart[k] = asrChars[matched[k]].startSec;
      charEnd[k] = asrChars[matched[k]].endSec;
    }
  }
  const firstSpeech = asrChars[0].startSec;
  const lastSpeech = asrChars[asrChars.length - 1].endSec;
  let k = 0;
  while (k < n) {
    if (!Number.isNaN(charStart[k])) {
      k++;
      continue;
    }
    const gapStartIdx = k;
    while (k < n && Number.isNaN(charStart[k])) k++;
    const gapEndIdx = k - 1;
    const t0 = gapStartIdx > 0 ? charEnd[gapStartIdx - 1] : firstSpeech;
    const t1 = k < n ? charStart[k] : lastSpeech;
    const span = Math.max(0.05, t1 - t0);
    const count = gapEndIdx - gapStartIdx + 1;
    for (let g = 0; g < count; g++) {
      charStart[gapStartIdx + g] = t0 + (g / count) * span;
      charEnd[gapStartIdx + g] = t0 + ((g + 1) / count) * span;
    }
  }

  // Aggregate per-piece [start, end] in absolute video time.
  const cues: AlignedCue[] = [];
  const winEnd = windowStartSec + windowDurationSec;
  for (let pIdx = 0; pIdx < pieces.length; pIdx++) {
    let first = -1;
    let last = -1;
    for (let idx = 0; idx < n; idx++) {
      if (scriptChars[idx].pieceIdx === pIdx) {
        if (first === -1) first = idx;
        last = idx;
      }
    }
    if (first === -1) continue;
    let startTime = Number(Math.max(windowStartSec, windowStartSec + charStart[first]).toFixed(3));
    const endTime = Number(Math.min(winEnd, windowStartSec + charEnd[last]).toFixed(3));
    if (cues.length > 0 && startTime < cues[cues.length - 1].endTime) {
      startTime = cues[cues.length - 1].endTime;
    }
    if (endTime > startTime + 0.05) {
      cues.push({ text: pieces[pIdx], startTime, endTime });
    }
  }
  return cues.length > 0 ? cues : null;
}
