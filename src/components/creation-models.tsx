"use client";

import { Clapperboard, FileText, ImageIcon, Mic2, Settings2 } from "lucide-react";
import { useSettingsStore } from "@/lib/stores/settings-store";
import { useT } from "@/lib/i18n";
import { RandianAccount } from "@/components/randian-account";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import styles from "./creation-models.module.css";

export function CreationModels({ visuals = true }: { visuals?: boolean }) {
  const t = useT("start");
  const { account, llm, setLLM, defaultImageModel, defaultVideoModel,
    setDefaultImageModel, setDefaultVideoModel, tts, setTTS } = useSettingsStore();
  if (!account?.selected) return null;
  const { catalog } = account;
  const fields = [
    { icon: FileText, label: t("scriptChoice"), options: catalog.text, value: llm.model,
      select: (model: string) => setLLM({ ...llm, model }) },
    ...(visuals ? [
      { icon: ImageIcon, label: t("imageChoice"), options: catalog.image,
        value: defaultImageModel, select: setDefaultImageModel },
      { icon: Clapperboard, label: t("videoChoice"), options: catalog.video,
        value: defaultVideoModel, select: setDefaultVideoModel },
    ] : []),
    { icon: Mic2, label: t("audioChoice"), options: catalog.audio,
      value: tts.enabled ? tts.model : "", off: t("voiceOff"),
      select: (model: string) => setTTS({ ...tts, enabled: !!model, model: model || tts.model }) },
  ];

  return (
    <>
      {account.fallback && <p className={styles.notice}>{t("fallbackCatalog")}</p>}
      <div className={styles.fields}>
        {fields.map(({ label, icon: Icon, options, value, select, off }) => (
          <label key={label}>
            <span><Icon size={14} />{label}</span>
            <select aria-label={label} value={value || ""} disabled={!options.length}
              onChange={e => select(e.target.value)}>
              {!options.length ? <option value="">{t("noModels")}</option> : off && <option value="">{off}</option>}
              {options.map(id => <option key={id} value={id}>{id}</option>)}
            </select>
          </label>
        ))}
      </div>
    </>
  );
}

export function ModelAccessDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT("start");
  const connected = useSettingsStore(s => !!s.account?.selected);
  return (
    <Dialog open={open} onOpenChange={next => { if (!next) onClose(); }}>
      <DialogContent className={`${styles.panel} block rounded-2xl sm:max-w-lg`}>
        <DialogTitle className="sr-only">{t("accountModels")}</DialogTitle>
        <RandianAccount />
        {connected && (
          <div className={styles.preferences}>
            <h3><Settings2 size={17} />{t("modelDefaults")}</h3>
            <CreationModels />
            <Button onClick={onClose} className="mt-4 h-11 w-full rounded-xl">{t("doneModels")}</Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
