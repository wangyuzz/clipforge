"use client";

import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { ProjectStepper } from "@/components/project-stepper";

/**
 * Slim sticky studio context bar for the four project pipeline pages
 * (script / assets / video / export).
 */
export function ProjectHeader({ projectName }: { projectName?: string }) {
  return (
    <div className="sticky top-12 z-40 border-b border-border/70 bg-background/85 backdrop-blur-xl md:top-0">
      <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-3 px-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-2">
          <Link
            href="/projects"
            aria-label="返回我的项目"
            title="返回我的项目"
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
        <ProjectStepper />
      </div>
    </div>
  );
}
