"use client";

import { useState, useSyncExternalStore } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useT } from "@/lib/i18n";
import { useBrandStore } from "@/lib/stores/brand-store";
import { GenerationSettings } from "@/components/generation-settings";
import { PresenterManager } from "@/components/presenter-manager";
import {
  LuAudioLines,
  LuCheck,
  LuChevronDown,
  LuChevronRight,
  LuClapperboard,
  LuFileText,
  LuImage,
  LuPalette,
  LuSettings2,
  LuShieldCheck,
  LuStethoscope,
  LuUpload,
  LuUserRound,
  LuUsersRound,
} from "react-icons/lu";
import { RandianAccount, selectClass } from "@/components/randian-account";
import { useSettingsStore } from "@/lib/stores/settings-store";
import styles from "./settings.module.css";

const SETTINGS_SECTIONS = [
  { id: "providers", labelKey: "tabProviders", icon: LuUserRound },
  { id: "llm", labelKey: "tabLlm", icon: LuFileText },
  { id: "image", labelKey: "tabImage", icon: LuImage },
  { id: "video", labelKey: "tabVideo", icon: LuClapperboard },
  { id: "tts", labelKey: "tabTts", icon: LuAudioLines },
  { id: "characters", labelKey: "tabCharacters", icon: LuUsersRound },
  { id: "brand", labelKey: "tabBrand", icon: LuPalette },
];
const SETTINGS_TABS: string[] = SETTINGS_SECTIONS.map((s) => s.id);
function Toggle({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
        checked ? "bg-primary" : "bg-muted"
      }`}
    >
      <span
        className={`pointer-events-none inline-block h-4 w-4 rounded-full bg-white shadow-lg transition-transform duration-200 ${
          checked ? "translate-x-4" : "translate-x-0"
        }`}
      />
    </button>
  );
}

function currentTab() {
  const q = new URLSearchParams(window.location.search).get("tab");
  return q && SETTINGS_TABS.includes(q) ? q : "providers";
}
function subscribeTab(listener: () => void) {
  window.addEventListener("settings-tab", listener);
  window.addEventListener("popstate", listener);
  return () => {
    window.removeEventListener("settings-tab", listener);
    window.removeEventListener("popstate", listener);
  };
}
export default function SettingsPage() {
  const t = useT("settings");
  const s = useSettingsStore();
  const { account, llm, tts } = s;
  const catalog = account?.catalog;
  // Active tab, synced with ?tab= so "go to settings" links can deep-link a section
  const tab = useSyncExternalStore(subscribeTab, currentTab, () => "providers");
  const section =
    SETTINGS_SECTIONS.find((item) => item.id === tab) ?? SETTINGS_SECTIONS[0];
  const sectionName = tab === "providers" ? "燃点账号" : t(section.labelKey);
  const switchTab = (v: string) => {
    const url = new URL(window.location.href);
    url.searchParams.set("tab", v);
    window.history.replaceState(null, "", url.toString());
    window.dispatchEvent(new Event("settings-tab"));
  };

  // 系统诊断信息（/api/health），报障截图用
  const [diagnostics, setDiagnostics] = useState("");
  const loadDiagnostics = async () => {
    try {
      const res = await fetch("/api/health");
      setDiagnostics(JSON.stringify(await res.json(), null, 2));
    } catch (e) {
      setDiagnostics(String(e));
    }
  };

  function picker(
    label: string,
    options: string[],
    value: string,
    change: (value: string) => void,
  ) {
    return (
      <label className="grid gap-2 text-sm font-medium">
        {label}
        <select
          className={selectClass}
          value={value}
          disabled={!options.length}
          onChange={(e) => change(e.target.value)}
        >
          {!options.length && <option>当前令牌没有可用模型</option>}
          {options.map((id) => (
            <option key={id} value={id}>
              {id}
            </option>
          ))}
        </select>
      </label>
    );
  }
  return (
    <div className={styles.workspace}>
      <main className={styles.page}>
        <header className={styles.pageHeader}>
          <div className={styles.titleGroup}>
            <span className={styles.titleIcon}>
              <LuSettings2 aria-hidden="true" />
            </span>
            <div>
              <h1>设置</h1>
              <p>管理燃点账号、创作模型和工作台偏好。</p>
            </div>
          </div>
          <div className={styles.saved}>
            <LuCheck aria-hidden="true" />
            自动保存
          </div>
        </header>
        <div className={styles.layout}>
          <nav className={styles.navigation} aria-label="设置分区">
            {SETTINGS_SECTIONS.map((item, index) => (
              <div
                key={item.id}
                className={index === 5 ? styles.navDivider : undefined}
              >
                <button
                  type="button"
                  onClick={() => switchTab(item.id)}
                  aria-current={tab === item.id ? "page" : undefined}
                >
                  <item.icon aria-hidden="true" />
                  <span>
                    {item.id === "providers" ? "燃点账号" : t(item.labelKey)}
                  </span>
                  <LuChevronRight
                    className={styles.navArrow}
                    aria-hidden="true"
                  />
                </button>
              </div>
            ))}
          </nav>
          <section className={styles.section} aria-label={sectionName}>
            {tab === "characters" ? (
              <PresenterManager />
            ) : tab === "brand" ? (
              <BrandSettings />
            ) : tab === "providers" || !account?.selected || !catalog ? (
              <>
                {tab !== "providers" && (
                  <p className={styles.connectionHint}>
                    连接燃点账号后即可选择{sectionName}。
                  </p>
                )}
                <RandianAccount featured />
              </>
            ) : (
              <div className={styles.modelCard}>
                <header className={styles.modelHeader}>
                  <span className={styles.titleIcon}>
                    <section.icon aria-hidden="true" />
                  </span>
                  <div>
                    <h2>{sectionName}</h2>
                    <p>
                      {account.fallback
                        ? "使用内置预设，模型权限以当前令牌为准。"
                        : "从当前燃点令牌可用的模型中选择。"}
                    </p>
                  </div>
                </header>
                <div className={styles.modelAccount}>
                  <LuShieldCheck aria-hidden="true" />
                  {account.name}
                </div>
                {tab === "llm" && (
                  <>
                    {picker("脚本模型", catalog.text, llm.model, (model) =>
                      s.setLLM({ ...llm, model }),
                    )}
                    {picker(
                      "视觉分析模型",
                      catalog.text,
                      llm.visionModel || "",
                      (visionModel) => s.setLLM({ ...llm, visionModel }),
                    )}
                  </>
                )}
                {tab === "image" &&
                  picker(
                    "生图模型",
                    catalog.image,
                    s.defaultImageModel,
                    s.setDefaultImageModel,
                  )}
                {tab === "video" &&
                  picker(
                    "视频模型",
                    catalog.video,
                    s.defaultVideoModel,
                    s.setDefaultVideoModel,
                  )}
                {tab === "tts" && (
                  <>
                    <div className="flex justify-between">
                      启用配音
                      <Toggle
                        checked={tts.enabled}
                        onChange={(enabled) => s.setTTS({ ...tts, enabled })}
                      />
                    </div>
                    {picker("配音模型", catalog.audio, tts.model, (model) =>
                      s.setTTS({ ...tts, model }),
                    )}
                    <label className="grid gap-2 text-sm">
                      音色 ID
                      <Input
                        value={tts.voice}
                        onChange={(e) =>
                          s.setTTS({ ...tts, voice: e.target.value })
                        }
                      />
                    </label>
                    <label className="grid gap-2 text-sm">
                      语速 · {tts.speed}×
                      <input
                        type="range"
                        min="0.5"
                        max="2"
                        step="0.1"
                        value={tts.speed ?? 1}
                        onChange={(e) =>
                          s.setTTS({
                            ...tts,
                            speed: Number(e.target.value),
                          })
                        }
                      />
                    </label>
                  </>
                )}
              </div>
            )}
            <div className={styles.tools}>
              <details className={styles.detail}>
                <summary>
                  <LuSettings2 aria-hidden="true" />
                  生成参数
                  <LuChevronDown aria-hidden="true" />
                </summary>
                <div className={styles.detailBody}>
                  <div className="mb-5 grid gap-4 sm:grid-cols-3">
                    {picker(
                      "默认分辨率",
                      ["720p", "1080p"],
                      s.defaultResolution,
                      (v) =>
                        s.setDefaultResolution(v as typeof s.defaultResolution),
                    )}
                    {picker(
                      "画面比例",
                      ["9:16", "16:9", "1:1"],
                      s.defaultAspectRatio,
                      (v) =>
                        s.setDefaultAspectRatio(
                          v as typeof s.defaultAspectRatio,
                        ),
                    )}
                    <label className="grid gap-2 text-sm">
                      单次预算（人民币元，0 不限）
                      <Input
                        type="number"
                        min={0}
                        step="0.01"
                        value={s.spendCapCny}
                        onChange={(e) =>
                          s.setSpendCapCny(Number(e.target.value))
                        }
                      />
                    </label>
                  </div>
                  <GenerationSettings />
                </div>
              </details>
              <details className={styles.detail}>
                <summary>
                  <LuStethoscope aria-hidden="true" />
                  {t("diagnosticsTitle")}
                  <LuChevronDown aria-hidden="true" />
                </summary>
                <div className={styles.detailBody}>
                  <div className="flex gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={loadDiagnostics}
                    >
                      {diagnostics
                        ? t("diagnosticsRefresh")
                        : t("diagnosticsShow")}
                    </Button>
                    {diagnostics && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          navigator.clipboard.writeText(diagnostics)
                        }
                      >
                        {t("diagnosticsCopy")}
                      </Button>
                    )}
                  </div>
                  {diagnostics && (
                    <pre className="mt-3 max-h-64 overflow-auto rounded bg-muted/30 p-3 text-xs leading-relaxed whitespace-pre-wrap break-all">
                      {diagnostics}
                    </pre>
                  )}
                  <p className="mt-2 text-xs text-muted-foreground">
                    {t("diagnosticsHint")}
                  </p>
                </div>
              </details>
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}

// ==================== character management component ====================

// ==================== brand settings component ====================

// watermark position options (labelKey is rendered per language inside the component)
const WATERMARK_POSITIONS = [
  { value: "top-left" as const, labelKey: "brandPositionTopLeft" },
  { value: "top-right" as const, labelKey: "brandPositionTopRight" },
  { value: "bottom-left" as const, labelKey: "brandPositionBottomLeft" },
  { value: "bottom-right" as const, labelKey: "brandPositionBottomRight" },
] as const;

function BrandSettings() {
  const t = useT("settings");
  const { brand, updateBrand, updateWatermark } = useBrandStore();

  return (
    <div className="space-y-6">
      {/* shop basic info */}
      <Card className="glass-card">
        <CardContent className="p-5">
          <div className="flex items-center gap-2 mb-4">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-indigo-500 to-violet-600 text-white">
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                <polyline points="9 22 9 12 15 12 15 22" />
              </svg>
            </div>
            <h3 className="font-semibold text-sm">{t("brandShopTitle")}</h3>
          </div>

          <div className="grid gap-4">
            {/* shop name */}
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">
                {t("brandNameLabel")}
              </Label>
              <Input
                value={brand.name}
                onChange={(e) => updateBrand({ name: e.target.value })}
                placeholder={t("brandNamePlaceholder")}
                className="text-sm"
              />
            </div>

            {/* Logo upload area */}
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">Logo</Label>
              <div className="flex items-center gap-4">
                <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-xl border-2 border-dashed border-border bg-muted/30 overflow-hidden">
                  {brand.logoUrl ? (
                    <img
                      src={brand.logoUrl}
                      alt={t("brandLogoAlt")}
                      className="h-full w-full object-contain"
                    />
                  ) : (
                    <svg
                      width="24"
                      height="24"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className="text-muted-foreground/50"
                    >
                      <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                      <circle cx="8.5" cy="8.5" r="1.5" />
                      <polyline points="21 15 16 10 5 21" />
                    </svg>
                  )}
                </div>
                <div className="flex flex-col gap-2">
                  <label className="cursor-pointer">
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) {
                          // convert the selected image to a Data URL for storage
                          const reader = new FileReader();
                          reader.onload = (ev) => {
                            updateBrand({
                              logoUrl: ev.target?.result as string,
                            });
                          };
                          reader.readAsDataURL(file);
                        }
                      }}
                    />
                    <span className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium hover:bg-accent transition-colors">
                      <LuUpload className="w-3 h-3" />
                      {t("brandUploadLogo")}
                    </span>
                  </label>
                  {brand.logoUrl && (
                    <button
                      onClick={() => updateBrand({ logoUrl: undefined })}
                      className="text-xs text-destructive hover:underline text-left"
                    >
                      {t("brandRemove")}
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* brand color settings */}
      <Card className="glass-card">
        <CardContent className="p-5">
          <div className="flex items-center gap-2 mb-4">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-pink-500 to-rose-600 text-white">
              <LuPalette className="w-4 h-4" />
            </div>
            <h3 className="font-semibold text-sm">{t("brandColorTitle")}</h3>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* primary color */}
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">
                {t("brandPrimaryColor")}
              </Label>
              <div className="flex items-center gap-2">
                <div className="relative">
                  <input
                    type="color"
                    value={brand.primaryColor}
                    onChange={(e) =>
                      updateBrand({ primaryColor: e.target.value })
                    }
                    className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                  />
                  <div
                    className="h-9 w-9 rounded-lg border border-border shadow-sm"
                    style={{ backgroundColor: brand.primaryColor }}
                  />
                </div>
                <Input
                  value={brand.primaryColor}
                  onChange={(e) =>
                    updateBrand({ primaryColor: e.target.value })
                  }
                  className="font-mono text-xs uppercase flex-1"
                  maxLength={7}
                />
              </div>
            </div>

            {/* secondary color */}
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">
                {t("brandSecondaryColor")}
              </Label>
              <div className="flex items-center gap-2">
                <div className="relative">
                  <input
                    type="color"
                    value={brand.secondaryColor}
                    onChange={(e) =>
                      updateBrand({ secondaryColor: e.target.value })
                    }
                    className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                  />
                  <div
                    className="h-9 w-9 rounded-lg border border-border shadow-sm"
                    style={{ backgroundColor: brand.secondaryColor }}
                  />
                </div>
                <Input
                  value={brand.secondaryColor}
                  onChange={(e) =>
                    updateBrand({ secondaryColor: e.target.value })
                  }
                  className="font-mono text-xs uppercase flex-1"
                  maxLength={7}
                />
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* watermark settings */}
      <Card className="glass-card">
        <CardContent className="p-5">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-cyan-500 to-blue-600 text-white">
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                </svg>
              </div>
              <h3 className="font-semibold text-sm">
                {t("brandWatermarkTitle")}
              </h3>
            </div>
            <Toggle
              checked={brand.watermark.enabled}
              onChange={(enabled) => updateWatermark({ enabled })}
            />
          </div>

          {brand.watermark.enabled && (
            <div className="space-y-4 pt-2">
              {/* watermark position */}
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">
                  {t("brandWatermarkPosition")}
                </Label>
                <div className="grid grid-cols-4 gap-2">
                  {WATERMARK_POSITIONS.map((pos) => (
                    <button
                      key={pos.value}
                      onClick={() => updateWatermark({ position: pos.value })}
                      className={`h-9 rounded-lg border text-xs font-medium transition-colors ${
                        brand.watermark.position === pos.value
                          ? "border-primary bg-primary/10 text-primary"
                          : "border-border bg-background hover:bg-accent text-muted-foreground"
                      }`}
                    >
                      {t(pos.labelKey)}
                    </button>
                  ))}
                </div>
              </div>

              {/* opacity */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label className="text-xs text-muted-foreground">
                    {t("brandWatermarkOpacity")}
                  </Label>
                  <span className="text-xs text-muted-foreground font-mono">
                    {Math.round(brand.watermark.opacity * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min="10"
                  max="100"
                  step="5"
                  value={Math.round(brand.watermark.opacity * 100)}
                  onChange={(e) =>
                    updateWatermark({ opacity: Number(e.target.value) / 100 })
                  }
                  className="w-full h-1.5 bg-muted rounded-full appearance-none cursor-pointer accent-primary"
                />
                <div className="flex justify-between text-[10px] text-muted-foreground/50">
                  <span>10%</span>
                  <span>100%</span>
                </div>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* outro settings */}
      <Card className="glass-card">
        <CardContent className="p-5">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-amber-500 to-orange-600 text-white">
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <polygon points="23 7 16 12 23 17 23 7" />
                  <rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
                </svg>
              </div>
              <h3 className="font-semibold text-sm">{t("brandOutroTitle")}</h3>
            </div>
            <Toggle
              checked={brand.outroEnabled}
              onChange={(enabled) => updateBrand({ outroEnabled: enabled })}
            />
          </div>

          {brand.outroEnabled && (
            <div className="space-y-1.5 pt-2">
              <Label className="text-xs text-muted-foreground">
                {t("brandOutroTextLabel")}
              </Label>
              <Textarea
                value={brand.outroText ?? ""}
                onChange={(e) => updateBrand({ outroText: e.target.value })}
                placeholder={t("brandOutroTextPlaceholder")}
                rows={2}
                className="text-sm resize-none"
              />
              <p className="text-[11px] text-muted-foreground/60">
                {t("brandOutroTip")}
              </p>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
