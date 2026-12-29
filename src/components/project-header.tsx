"use client";

import Link from "next/link";
import { ChevronLeft, Sparkles } from "lucide-react";
import { ProjectStepper } from "@/components/project-stepper";
import { useLocale } from "@/lib/i18n";

/**
 * Slim sticky studio context bar for project pages.
 * Direct template-remix ("clone") projects skip the 4-step script/assets/video/export
 * stepper and instead show a clean badge + back-to-templates shortcut.
 */
export function ProjectHeader({
  projectName,
  directMode = false,
}: {
  projectName?: string;
  directMode?: boolean;
}) {
  const locale = useLocale();
  return (
    <div className="sticky top-12 z-40 border-b border-border/70 bg-background/85 backdrop-blur-xl md:top-0">
      <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-3 px-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-2">
          <Link
            href="/projects"
            aria-label={locale === "zh" ? "返回我的项目" : "Back to projects"}
            title={locale === "zh" ? "返回我的项目" : "Back to projects"}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
          >
            <ChevronLeft className="h-4 w-4" />
          </Link>
          <span
            title={projectName}
            className="min-w-0 truncate text-[14.5px] font-semibold tracking-tight text-foreground"
          >
            {projectName ?? ""}
          </span>
        </div>
        {directMode ? (
          <div className="flex shrink-0 items-center gap-2">
            <span className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border/70 bg-secondary/70 px-3 text-xs font-medium text-muted-foreground">
              <Sparkles className="h-3.5 w-3.5 text-[var(--studio-accent)]" />
              {locale === "zh" ? "带货模板成片" : "Template Remix"}
            </span>
            <Link
              href="/start"
              className="inline-flex h-8 items-center rounded-full border border-border/70 bg-card px-3 text-xs font-medium text-foreground transition-colors hover:bg-secondary"
            >
              {locale === "zh" ? "返回灵感模板" : "Back to templates"}
            </Link>
          </div>
        ) : (
          <ProjectStepper />
        )}
      </div>
    </div>
  );
}
