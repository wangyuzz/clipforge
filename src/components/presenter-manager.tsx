"use client";

import { randomUUID } from "@/lib/uuid";
import { useRef, useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { LuPlus, LuTrash2, LuUser, LuStar, LuUpload } from "react-icons/lu";
import { useLocale, useT } from "@/lib/i18n";
import { useSettingsStore } from "@/lib/stores/settings-store";
import { useCharacterStore, type Character } from "@/lib/stores/project-store";
import { resolveDefaultModelTarget, buildImageOptions } from "@/lib/gen-params";

/* eslint-disable @next/next/no-img-element -- sheet previews are local uploads served by our own API */

/**
 * Presenter library manager: create/edit presenters and generate their 2x2
 * multi-view reference sheets (the identity anchor consumed by the storyboard
 * grid, the one-tap film and the generic image API).
 *
 * Shared by the dedicated /presenters page and the settings "characters" tab —
 * extracted from the settings page so the library has a first-class home in
 * the sidebar instead of being buried three tabs deep.
 *
 * Sheet generations run per-presenter (a Set of in-flight ids), so styling one
 * presenter no longer locks the button on every other card.
 */
export function PresenterManager({ header }: { header?: React.ReactNode }) {
  const t = useT("settings");
  const locale = useLocale();
  const { characters, addCharacter, updateCharacter, removeCharacter } = useCharacterStore();
  const { providers, defaultImageModel, customModels, imageParams } = useSettingsStore();
  const [isCreating, setIsCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState({ name: "", description: "", appearance: "", voiceStyle: "", photoUrl: "" });
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const formUpload = useRef<AbortController | null>(null);
  const formPhotoInput = useRef<HTMLInputElement>(null);
  const cardPhotoInput = useRef<HTMLInputElement>(null);
  const [cardUploadTarget, setCardUploadTarget] = useState<string | null>(null);
  // per-presenter in-flight sheet generations (the result lands in referenceImages[0])
  const [sheetGenIds, setSheetGenIds] = useState<Set<string>>(new Set());
  const [sheetNotice, setSheetNotice] = useState<string | null>(null);
  // full-size sheet preview dialog (null = closed)
  const [preview, setPreview] = useState<{ url: string; name: string } | null>(null);

  const uploadPresenterPhoto = async (file: File, signal?: AbortSignal): Promise<string | null> => {
    setUploadingPhoto(true);
    setSheetNotice(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/templates/upload", { method: "POST", body: fd, signal });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || typeof data.path !== "string") {
        throw new Error(data.error || (locale === "en" ? "Photo upload failed" : "上传参考图失败"));
      }
      return data.path;
    } catch (e) {
      if (signal?.aborted) return null;
      setSheetNotice(e instanceof Error ? e.message : locale === "en" ? "Photo upload failed" : "上传参考图失败");
      return null;
    } finally {
      if (!signal?.aborted) setUploadingPhoto(false);
    }
  };

  // generate the 2x2 turnaround sheet: same person from four angles in ONE generation,
  // then every downstream pass (grid / film / keyframes) can pin the identity to it
  const generateSheet = async (char: Character) => {
    if (!char.appearance?.trim()) {
      setSheetNotice(t("characterSheetNeedsAppearance"));
      return;
    }
    if (sheetGenIds.has(char.id)) return;
    setSheetGenIds((prev) => new Set(prev).add(char.id));
    setSheetNotice(null);
    try {
      const target = await resolveDefaultModelTarget(providers, defaultImageModel, customModels, "image");
      if (!target) throw new Error(t("characterSheetNoModel"));
      const res = await fetch("/api/characters/sheet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          appearance: char.appearance,
          name: char.name,
          provider: target.provider,
          model: target.model,
          apiKey: target.apiKey,
          baseUrl: target.baseUrl,
          // the sheet is a square 2x2 grid, regardless of the user's video aspect default
          options: buildImageOptions(imageParams ? { ...imageParams, aspectRatio: "1:1", count: 1 } : undefined),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t("characterSheetFailed"));
      updateCharacter(char.id, { referenceImages: [data.url, ...(char.referenceImages ?? []).slice(1)] });
      setSheetNotice(t("characterSheetDone", { name: char.name }));
    } catch (e) {
      setSheetNotice(e instanceof Error ? e.message : t("characterSheetFailed"));
    } finally {
      setSheetGenIds((prev) => {
        const next = new Set(prev);
        next.delete(char.id);
        return next;
      });
    }
  };

  const cancelFormUpload = () => {
    if (!formUpload.current) return;
    formUpload.current.abort();
    formUpload.current = null;
    setUploadingPhoto(false);
  };

  const resetForm = () => {
    cancelFormUpload();
    setForm({ name: "", description: "", appearance: "", voiceStyle: "", photoUrl: "" });
    setIsCreating(false);
    setEditingId(null);
  };

  const handleSave = () => {
    if (uploadingPhoto || !form.name.trim()) return;
    if (editingId) {
      const existing = characters.find((c) => c.id === editingId);
      const rest = (existing?.referenceImages ?? []).filter((u) => u !== form.photoUrl);
      updateCharacter(editingId, {
        name: form.name,
        description: form.description,
        appearance: form.appearance,
        referenceImages: form.photoUrl ? [form.photoUrl, ...rest] : existing?.referenceImages ?? [],
        voiceProfile: form.voiceStyle ? { style: form.voiceStyle } : undefined,
      });
    } else {
      addCharacter({
        id: randomUUID(),
        name: form.name,
        description: form.description,
        appearance: form.appearance,
        referenceImages: form.photoUrl ? [form.photoUrl] : [],
        voiceProfile: form.voiceStyle ? { style: form.voiceStyle } : undefined,
        isDefault: characters.length === 0,
      });
    }
    resetForm();
  };

  const startEdit = (char: Character) => {
    cancelFormUpload();
    setEditingId(char.id);
    setIsCreating(true);
    setForm({
      name: char.name,
      description: char.description || "",
      appearance: char.appearance || "",
      voiceStyle: char.voiceProfile?.style || "",
      photoUrl: char.referenceImages?.[0] || "",
    });
  };

  const setAsDefault = (id: string) => {
    characters.forEach((c) => updateCharacter(c.id, { isDefault: c.id === id }));
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 empty:hidden">
        {header}
        {!isCreating && (
          <Button className="brand-gradient min-h-10 rounded-xl px-4 text-sm font-medium text-white" onClick={() => setIsCreating(true)}>
            <LuPlus className="w-4 h-4 mr-2" />
            {t("characterAddButton")}
          </Button>
        )}
      </div>
      <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">
        {t("characterIntro")}
      </p>

      {sheetNotice && (
        <div className="rounded-lg border border-border bg-muted/40 px-4 py-2.5 text-xs text-muted-foreground">
          {sheetNotice}
        </div>
      )}

      {isCreating && (
        <Card className="rounded-2xl py-0 ring-1 ring-[var(--studio-accent)]/30">
          <CardContent className="p-5 space-y-4">
            <h3 className="text-sm font-semibold">{editingId ? t("characterFormEditTitle") : t("characterFormAddTitle")}</h3>
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">{t("characterNameLabel")}</Label>
              <Input value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder={t("characterNamePlaceholder")} className="text-sm" />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">{t("characterDescLabel")}</Label>
              <Input value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} placeholder={t("characterDescPlaceholder")} className="text-sm" />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">{t("characterAppearanceLabel")}</Label>
              <Textarea value={form.appearance} onChange={(e) => setForm((f) => ({ ...f, appearance: e.target.value }))} placeholder={t("characterAppearancePlaceholder")} rows={3} className="text-sm resize-none" />
              <p className="text-xs text-muted-foreground">{t("characterAppearanceTip")}</p>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">{t("characterVoiceLabel")}</Label>
              <Input value={form.voiceStyle} onChange={(e) => setForm((f) => ({ ...f, voiceStyle: e.target.value }))} placeholder={t("characterVoicePlaceholder")} className="text-sm" />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">
                {locale === "en" ? "Reference Photo (optional)" : "人物参考图（选填，可在做同款中一键选取）"}
              </Label>
              <div className="flex items-center gap-3">
                {form.photoUrl && (
                  <img
                    src={form.photoUrl}
                    alt={form.name || "presenter"}
                    className="h-14 w-14 rounded-lg object-cover ring-1 ring-border"
                  />
                )}
                <input
                  ref={formPhotoInput}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (!file) return;
                    formUpload.current?.abort();
                    const controller = new AbortController();
                    formUpload.current = controller;
                    const path = await uploadPresenterPhoto(file, controller.signal);
                    if (controller.signal.aborted) return;
                    formUpload.current = null;
                    if (path) setForm((f) => ({ ...f, photoUrl: path }));
                  }}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={uploadingPhoto}
                  onClick={() => formPhotoInput.current?.click()}
                >
                  <LuUpload className="w-3.5 h-3.5 mr-1.5" />
                  {uploadingPhoto
                    ? locale === "en"
                      ? "Uploading…"
                      : "上传中…"
                    : form.photoUrl
                      ? locale === "en"
                        ? "Change photo"
                        : "更换参考图"
                      : locale === "en"
                        ? "Upload photo"
                        : "上传参考图"}
                </Button>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <Button variant="outline" size="sm" onClick={resetForm}>{t("characterCancel")}</Button>
              <Button size="sm" className="brand-gradient text-white" onClick={handleSave} disabled={uploadingPhoto || !form.name.trim()}>
                {editingId ? t("characterSaveEdit") : t("characterAddSubmit")}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {characters.length > 0 && (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,17rem),1fr))] gap-6">
          {characters.map((char) => (
            <Card key={char.id} className={`group rounded-2xl py-0 shadow-sm transition-[translate,box-shadow] duration-200 motion-safe:hover:-translate-y-1 hover:shadow-lg ${char.isDefault ? "ring-2 ring-[var(--studio-accent)]/50" : ""}`}>
              <CardContent className="flex-1 p-0">
                <div className="flex h-full flex-col">
                  <div className="min-w-0 flex-1">
                    {char.referenceImages?.[0] ? (
                      // click opens the full-size sheet so the four views are actually inspectable
                      <button
                        type="button"
                        className="block aspect-square w-full cursor-zoom-in overflow-hidden bg-secondary focus-visible:outline-offset-[-3px]"
                        onClick={() => setPreview({ url: char.referenceImages![0], name: char.name })}
                        title={t("characterSheetAlt", { name: char.name })}
                      >
                        <img
                          src={char.referenceImages[0]}
                          alt={t("characterSheetAlt", { name: char.name })}
                          className="h-full w-full object-cover motion-safe:transition-transform duration-500 ease-out motion-safe:group-hover:scale-105"
                        />
                      </button>
                    ) : (
                      <div className="flex aspect-square items-center justify-center bg-secondary">
                        <LuUser className="size-24 rounded-full bg-card p-6 text-muted-foreground shadow-sm" />
                      </div>
                    )}
                    <div className="min-w-0 space-y-1.5 p-4 [overflow-wrap:anywhere]">
                      <div className="flex items-center gap-2 mb-1">
                        <h3 className="font-semibold text-base">{char.name}</h3>
                        {char.isDefault && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-primary/15 px-2 py-0.5 text-xs text-primary">
                            <LuStar className="w-3 h-3" />
                            {t("characterDefault")}
                          </span>
                        )}
                      </div>
                      {char.description && <p className="text-xs text-muted-foreground mb-1">{char.description}</p>}
                      {char.appearance && <p className="text-xs text-muted-foreground line-clamp-1">{t("characterAppearancePrefix", { appearance: char.appearance })}</p>}
                      {char.voiceProfile?.style && <p className="text-xs text-muted-foreground mt-0.5">{t("characterVoicePrefix", { voice: char.voiceProfile.style })}</p>}
                    </div>
                  </div>
                  <div className="mx-4 flex flex-wrap items-center gap-1 border-t border-border/60 py-3">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-xs h-8 rounded-lg px-2"
                      disabled={uploadingPhoto}
                      onClick={() => {
                        setCardUploadTarget(char.id);
                        cardPhotoInput.current?.click();
                      }}
                    >
                      <LuUpload className="w-3 h-3 mr-1" />
                      {locale === "en" ? "Photo" : "传参考图"}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-xs h-8 rounded-lg px-2 text-primary"
                      disabled={sheetGenIds.has(char.id)}
                      onClick={() => generateSheet(char)}
                      title={t("characterSheetTip")}
                    >
                      {sheetGenIds.has(char.id) ? t("characterSheetRunning") : char.referenceImages?.[0] ? t("characterSheetRedo") : t("characterSheetBtn")}
                    </Button>
                    {!char.isDefault && (
                      <Button variant="ghost" size="sm" className="text-xs h-8 rounded-lg px-2" onClick={() => setAsDefault(char.id)}>
                        <LuStar className="w-3 h-3" />
                      </Button>
                    )}
                    <Button variant="ghost" size="sm" className="text-xs h-8 rounded-lg px-2" onClick={() => startEdit(char)}>{t("characterEdit")}</Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={locale === "zh" ? `删除主播 ${char.name}` : `Delete ${char.name}`}
                      title={locale === "zh" ? "删除主播" : "Delete presenter"}
                      className="text-xs h-8 rounded-lg px-2 text-destructive hover:text-destructive"
                      onClick={() => {
                        if (!window.confirm(locale === "zh" ? `确定删除主播「${char.name}」？此操作不可撤销。` : `Delete presenter "${char.name}"?`)) return;
                        removeCharacter(char.id);
                      }}
                    >
                      <LuTrash2 className="w-3 h-3" />
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {/* hidden upload input for quick photo update on existing presenter cards */}
      <input
        ref={cardPhotoInput}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          const targetId = cardUploadTarget;
          e.target.value = "";
          if (!file || !targetId) return;
          const path = await uploadPresenterPhoto(file);
          if (!path) return;
          const cur = characters.find((c) => c.id === targetId);
          updateCharacter(targetId, {
            referenceImages: [path, ...(cur?.referenceImages ?? []).filter((u) => u !== path)],
          });
        }}
      />

      {/* full-size sheet preview */}
      <Dialog open={preview !== null} onOpenChange={(open) => !open && setPreview(null)}>
        <DialogContent className="max-w-2xl p-4">
          <DialogTitle className="text-sm">
            {preview ? t("characterSheetAlt", { name: preview.name }) : ""}
          </DialogTitle>
          {preview && (
            <img src={preview.url} alt={t("characterSheetAlt", { name: preview.name })} className="w-full rounded-lg" />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
