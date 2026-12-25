"use client";

import { useState, useRef } from "react";
import { X, Upload, Plus, Trash2, Film, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  INSPIRATION_CATEGORIES,
  type InspirationCategoryId,
  type InspirationTemplate,
  type TemplateSlotRole,
} from "@/lib/inspiration-templates";
import { useLocale, useT } from "@/lib/i18n";
import styles from "@/app/templates/templates-plaza.module.css";

interface DraftSlot {
  key: string;
  label: string;
  role: TemplateSlotRole;
  required: boolean;
  hint: string;
}

interface CustomTemplateModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (template: InspirationTemplate) => void;
}

export function CustomTemplateModal({
  open,
  onClose,
  onCreated,
}: CustomTemplateModalProps) {
  const t = useT("templates");
  const locale = useLocale();
  const [title, setTitle] = useState("");
  const [subtitle, setSubtitle] = useState("");
  const [category, setCategory] = useState<InspirationCategoryId>("remix");
  const [durationSec, setDurationSec] = useState(12);
  const [tagsText, setTagsText] = useState("产品展示, 爆款带货");
  const [previewVideoUrl, setPreviewVideoUrl] = useState("");
  const [coverUrl, setCoverUrl] = useState("");
  const [promptTemplate, setPromptTemplate] = useState(
    "参考爆款节奏与运镜，由 {{host}} 出镜展示 {{product}} 的核心亮点，镜头先给强钩子特写再展示使用效果，商品外观与文字保持完全一致。",
  );
  const [slots, setSlots] = useState<DraftSlot[]>([
    {
      key: "host",
      label: "出镜主角",
      role: "actor_identity",
      required: false,
      hint: "上传人物参考图（可选）",
    },
    {
      key: "product",
      label: "商品主体图",
      role: "product_hero",
      required: true,
      hint: "上传清晰商品主体图",
    },
  ]);

  const [uploadingKind, setUploadingKind] = useState<"video" | "cover" | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const videoInputRef = useRef<HTMLInputElement>(null);
  const coverInputRef = useRef<HTMLInputElement>(null);

  if (!open) return null;

  const uploadMedia = async (file: File, target: "video" | "cover") => {
    setUploadingKind(target);
    setError("");
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/templates/upload", { method: "POST", body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || t("uploadFailed"));
      if (target === "video") setPreviewVideoUrl(data.path);
      else setCoverUrl(data.path);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("uploadFailed"));
    } finally {
      setUploadingKind(null);
    }
  };

  const addSlot = () => {
    if (slots.length >= 6) return;
    const idx = slots.length + 1;
    setSlots((prev) => [
      ...prev,
      {
        key: `slot_${idx}`,
        label: `参考素材 ${idx}`,
        role: "product_hero",
        required: false,
        hint: "上传参考图片",
      },
    ]);
  };

  const updateSlot = (index: number, patch: Partial<DraftSlot>) => {
    setSlots((prev) => prev.map((s, i) => (i === index ? { ...s, ...patch } : s)));
  };

  const removeSlot = (index: number) => {
    setSlots((prev) => prev.filter((_, i) => i !== index));
  };

  const insertPlaceholder = (key: string) => {
    setPromptTemplate((prev) => `${prev}${prev.endsWith(" ") ? "" : " "}{{${key}}}`);
  };

  const handleSave = async () => {
    if (!title.trim() || !promptTemplate.trim()) {
      setError(t("customNeedTitlePrompt"));
      return;
    }
    setSaving(true);
    setError("");
    try {
      const tags = tagsText
        .split(/[,，、\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await fetch("/api/templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          subtitle: subtitle.trim() || undefined,
          category,
          durationSec,
          tags,
          previewVideoUrl: previewVideoUrl.trim() || undefined,
          coverUrl: coverUrl.trim() || undefined,
          promptTemplate: promptTemplate.trim(),
          slots,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || t("saveFailed"));
      onCreated(data.template as InspirationTemplate);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className={styles.modalBackdrop}
      role="dialog"
      aria-modal="true"
      aria-label={t("customModalTitle")}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl max-h-[90dvh] overflow-y-auto rounded-2xl border border-border bg-card p-6 shadow-2xl">
        <div className="mb-5 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold flex items-center gap-2">
              <Sparkles size={18} />
              {t("customModalTitle")}
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">{t("customModalDesc")}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("close")}
            className="grid h-8 w-8 place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X size={18} />
          </button>
        </div>

        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <Label className="mb-1.5 block text-xs">{t("fieldTitle")}</Label>
              <Input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={t("fieldTitlePlaceholder")}
              />
            </div>
            <div>
              <Label className="mb-1.5 block text-xs">{t("fieldCategory")}</Label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as InspirationCategoryId)}
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
              >
                {INSPIRATION_CATEGORIES.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.badge ? `${c.badge} ` : ""}
                    {locale === "en" ? c.titleEn : c.title}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <Label className="mb-1.5 block text-xs">{t("fieldSubtitle")}</Label>
              <Input
                value={subtitle}
                onChange={(e) => setSubtitle(e.target.value)}
                placeholder={t("fieldSubtitlePlaceholder")}
              />
            </div>
            <div>
              <Label className="mb-1.5 block text-xs">{t("fieldDuration")}</Label>
              <select
                value={durationSec}
                onChange={(e) => setDurationSec(Number(e.target.value))}
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
              >
                {[8, 10, 12, 15].map((sec) => (
                  <option key={sec} value={sec}>
                    {sec}s
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <Label className="mb-1.5 block text-xs">{t("fieldTags")}</Label>
            <Input
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              placeholder={t("fieldTagsPlaceholder")}
            />
          </div>

          {/* Reference video & cover */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-border bg-muted/40 p-3">
              <Label className="mb-1.5 flex items-center gap-1.5 text-xs">
                <Film size={14} />
                {t("fieldRefVideo")}
              </Label>
              <Input
                value={previewVideoUrl}
                onChange={(e) => setPreviewVideoUrl(e.target.value)}
                placeholder="https://... 或上传本地 MP4"
                className="mb-2 text-xs"
              />
              <input
                ref={videoInputRef}
                type="file"
                accept="video/mp4,video/webm,video/quicktime"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void uploadMedia(f, "video");
                  e.target.value = "";
                }}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={uploadingKind !== null}
                onClick={() => videoInputRef.current?.click()}
                className="w-full"
              >
                <Upload size={13} className="mr-1.5" />
                {uploadingKind === "video" ? t("uploading") : t("uploadRefVideo")}
              </Button>
            </div>

            <div className="rounded-xl border border-border bg-muted/40 p-3">
              <Label className="mb-1.5 block text-xs">{t("fieldCoverImage")}</Label>
              <Input
                value={coverUrl}
                onChange={(e) => setCoverUrl(e.target.value)}
                placeholder="https://... 或上传封面图"
                className="mb-2 text-xs"
              />
              <input
                ref={coverInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void uploadMedia(f, "cover");
                  e.target.value = "";
                }}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={uploadingKind !== null}
                onClick={() => coverInputRef.current?.click()}
                className="w-full"
              >
                <Upload size={13} className="mr-1.5" />
                {uploadingKind === "cover" ? t("uploading") : t("uploadCoverImage")}
              </Button>
            </div>
          </div>

          {/* Replaceable Slots */}
          <div className="rounded-xl border border-border bg-muted/30 p-3.5">
            <div className="mb-2.5 flex items-center justify-between">
              <Label className="text-xs font-semibold">{t("fieldSlots")}</Label>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={addSlot}
                disabled={slots.length >= 6}
              >
                <Plus size={13} className="mr-1" />
                {t("addSlot")}
              </Button>
            </div>
            <div className="space-y-2">
              {slots.map((slot, idx) => (
                <div
                  key={`${slot.key}-${idx}`}
                  className="grid grid-cols-12 items-center gap-2 rounded-lg border border-border bg-card p-2"
                >
                  <Input
                    value={slot.label}
                    onChange={(e) => updateSlot(idx, { label: e.target.value })}
                    placeholder="槽位名称（如：男主）"
                    className="col-span-4 h-8 text-xs"
                  />
                  <Input
                    value={slot.key}
                    onChange={(e) =>
                      updateSlot(idx, {
                        key: e.target.value.replace(/[^a-zA-Z0-9_]/g, ""),
                      })
                    }
                    placeholder="key"
                    className="col-span-3 h-8 font-mono text-xs"
                  />
                  <select
                    value={slot.role}
                    onChange={(e) =>
                      updateSlot(idx, { role: e.target.value as TemplateSlotRole })
                    }
                    className="col-span-3 h-8 rounded-md border border-input bg-background px-2 text-xs"
                  >
                    <option value="product_hero">{t("roleProduct")}</option>
                    <option value="actor_identity">{t("roleActor")}</option>
                    <option value="actor_secondary">{t("roleActor2")}</option>
                    <option value="scene_anchor">{t("roleScene")}</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => removeSlot(idx)}
                    disabled={slots.length <= 1}
                    aria-label={t("removeSlot")}
                    className="col-span-2 grid h-8 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-destructive disabled:opacity-40"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Prompt Template */}
          <div>
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
              <Label className="text-xs">{t("fieldPrompt")}</Label>
              <div className="flex flex-wrap gap-1">
                {slots.map((slot) => (
                  <button
                    key={slot.key}
                    type="button"
                    onClick={() => insertPlaceholder(slot.key)}
                    className="rounded border border-border bg-muted px-2 py-0.5 font-mono text-[11px] text-foreground hover:border-foreground"
                  >
                    + {`{{${slot.key}}}`} ({slot.label})
                  </button>
                ))}
              </div>
            </div>
            <Textarea
              rows={4}
              value={promptTemplate}
              onChange={(e) => setPromptTemplate(e.target.value)}
              placeholder={t("fieldPromptPlaceholder")}
              className="text-sm"
            />
          </div>

          {error && <p className="text-xs text-destructive">{error}</p>}

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={onClose}>
              {t("cancel")}
            </Button>
            <Button type="button" disabled={saving} onClick={handleSave}>
              {saving ? t("saving") : t("saveTemplate")}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
