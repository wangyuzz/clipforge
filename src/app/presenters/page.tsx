"use client";

import { useT } from "@/lib/i18n";
import { PresenterManager } from "@/components/presenter-manager";

/**
 * Presenter library page (/presenters): first-class sidebar destination for
 * the reusable on-camera people. The manager itself is shared with the
 * settings "characters" tab (see src/components/presenter-manager.tsx).
 */
export default function PresentersPage() {
  const t = useT("presenters");

  return (
    <div className="min-h-screen grid-bg">
      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6 sm:py-10">
        <PresenterManager header={(
          <div>
            <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight">{t("pageTitle")}</h1>
            <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{t("pageSubtitle")}</p>
          </div>
        )} />
      </main>
    </div>
  );
}
