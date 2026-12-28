import type { Account } from "@/lib/randian";
import type { TTSSetting } from "@/lib/stores/settings-store";

// A configured voice can be auditioned without enabling paid narration by default.
export function narrationIssue(account: Account | null, tts: TTSSetting) {
  if (!account?.selected || tts.apiKey !== "session-" + account.selected) return "account";
  if (!tts.model || !account.catalog.audio.includes(tts.model)) return "model";
  if (!tts.voice?.trim()) return "voice";
  return null;
}

export function narrationRequest(tts: TTSSetting) {
  // The marker pins the selected token. The server supplies the actual credentials.
  return {
    apiKey: tts.apiKey,
    model: tts.model,
    voice: tts.voice.trim(),
    speed: tts.speed ?? 1,
  };
}
