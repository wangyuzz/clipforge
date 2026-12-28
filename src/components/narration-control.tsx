"use client";

import { useEffect, useRef, useState } from "react";
import { LuHeadphones, LuLoaderCircle } from "react-icons/lu";
import { Button } from "@/components/ui/button";
import { useSettingsStore } from "@/lib/stores/settings-store";
import { narrationIssue, narrationRequest } from "@/lib/randian-narration";
import { useLocale, useT } from "@/lib/i18n";

export function NarrationControl({ checked, onChange, global = false, disabled = false }: {
  checked: boolean;
  onChange: (enabled: boolean) => void;
  global?: boolean;
  disabled?: boolean;
}) {
  const { account, tts } = useSettingsStore();
  const zh = useLocale() === "zh";
  const issue = narrationIssue(account, tts);
  const label = global ? (zh ? "默认启用配音" : "Narrate by default") : (zh ? "本次合成配音" : "Narrate this render");
  const reason = issue && {
    account: zh ? "请登录燃点并选择令牌。" : "Sign in and select a token.",
    model: zh ? "请选择当前令牌支持的配音模型。" : "Select a voice model available to this token.",
    voice: zh ? "请填写音色 ID。" : "Enter a voice ID.",
  }[issue];
  const active = checked && (global || !issue);
  return <div className="space-y-2">
    <div className="flex items-center justify-between gap-3">
      <span className="text-sm">{label}</span>
      <button type="button" role="switch" aria-label={label} aria-checked={active}
        disabled={disabled || (!!issue && !active)}
        onClick={() => onChange(!active)}
        className={`flex h-6 w-10 shrink-0 items-center rounded-full p-0.5 transition-colors disabled:opacity-50 ${active ? "bg-emerald-600" : "bg-zinc-300 dark:bg-zinc-600"}`}>
        <span className={`size-5 rounded-full bg-white shadow-sm transition-transform ${active ? "translate-x-4" : ""}`} />
      </button>
    </div>
    {reason ? <p className="text-xs text-amber-700 dark:text-amber-400">{reason}</p> : <>
      {!global && <p className="break-all text-xs leading-5 text-muted-foreground">{tts.model} · {tts.voice} · {tts.speed ?? 1}×</p>}
      <p className="text-xs leading-5 text-muted-foreground">
        {global
          ? checked ? (zh ? "新合成默认使用燃点配音，按用量计费。" : "New renders use metered narration by default.")
            : (zh ? "默认关闭。可在合成页单独开启，不改变这里的设置。" : "Off by default. You can opt in per render.")
          : checked ? (zh ? "按用量计费。图片和静音镜头使用配音，有声视频保留原声。" : "Metered narration for images and silent clips. Original audio is kept.")
            : (zh ? "本次只保留原声，不生成旁白。" : "Original audio only. No narration will be generated.")}
      </p>
      <VoiceSample key={JSON.stringify([account?.selected, tts.model, tts.voice, tts.speed])} disabled={disabled} />
    </>}
  </div>;
}

function VoiceSample({ disabled }: { disabled: boolean }) {
  const tts = useSettingsStore(s => s.tts);
  const t = useT("video");
  const zh = useLocale() === "zh";
  const controller = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [url, setUrl] = useState("");
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);

  const audition = async () => {
    if (controller.current) return;
    const request = new AbortController();
    controller.current = request;
    setError("");
    setPending(true);
    try {
      const response = await fetch("/api/tts", {
        method: "POST", signal: request.signal,
        headers: { "Content-Type": "application/json", "Accept-Language": zh ? "zh" : "en" },
        body: JSON.stringify({ text: t("ttsPreviewText"), ttsConfig: narrationRequest(tts) }),
      });
      if (!response.ok) throw new Error((await response.json()).error || (zh ? "试听失败，请检查模型和音色。" : "Could not preview this voice."));
      const audio = await response.blob();
      if (request.signal.aborted) return;
      if (!audio.size) throw new Error(zh ? "未收到音频" : "Empty audio response");
      setUrl(URL.createObjectURL(audio));
      window.dispatchEvent(new Event("randian:refresh-quota"));
    } catch (e) {
      if (!request.signal.aborted) setError(e instanceof Error ? e.message : (zh ? "试听失败，请检查模型和音色。" : "Could not preview this voice."));
    } finally {
      controller.current = null;
      if (!request.signal.aborted) setPending(false);
    }
  };
  return <div className="space-y-2">
    {url ? <audio controls autoPlay src={url} className="h-9 w-full"
      onError={() => { setUrl(""); setError(zh ? "音频无法播放，请检查模型与音色 ID。" : "Invalid audio. Check your model and voice ID."); }} />
      : <Button type="button" variant="outline" disabled={disabled || pending} onClick={audition}>
          {pending ? <LuLoaderCircle className="animate-spin" /> : <LuHeadphones />}
          {pending ? t("ttsPreviewing") : zh ? "试听音色（按量计费）" : "Preview voice (metered)"}
        </Button>}
    {error && <p role="alert" className="break-words text-xs text-destructive">{error}</p>}
  </div>;
}
