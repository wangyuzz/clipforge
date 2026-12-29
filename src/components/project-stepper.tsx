"use client";

import Link from "next/link";
import { useParams, usePathname } from "next/navigation";
import { Check } from "lucide-react";
import { useT } from "@/lib/i18n";

// Pipeline steps in order; `path` is the route suffix under /project/[id]/
const STEPS = [
  { key: "stepScript", path: "script" },
  { key: "stepAssets", path: "assets" },
  { key: "stepVideo", path: "video" },
  { key: "stepExport", path: "export" },
] as const;

export function ProjectStepper() {
  const t = useT("common");
  const { id } = useParams<{ id: string }>();
  const pathname = usePathname();
  const activeIdx = STEPS.findIndex((s) => pathname.endsWith("/" + s.path));

  return (
    <nav
      aria-label={STEPS.map((step) => t(step.key)).join(" / ")}
      className="flex shrink-0 items-center gap-1 rounded-full border border-border/70 bg-secondary/65 p-1"
    >
      {STEPS.map((step, i) => {
        const current = i === activeIdx;
        const passed = activeIdx > i;
        return (
          <Link
            key={step.path}
            href={`/project/${id}/${step.path}`}
            aria-current={current ? "step" : undefined}
            className={`group flex h-8 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-[color,background-color,box-shadow,transform] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.97] sm:px-3.5 sm:text-[13px] ${
              current
                ? "bg-primary text-primary-foreground shadow-[0_2px_8px_rgba(0,0,0,0.14)]"
                : passed
                  ? "text-foreground/85 hover:bg-card/80 hover:text-foreground"
                  : "text-muted-foreground hover:bg-card/70 hover:text-foreground"
            }`}
          >
            <span
              className={`hidden h-4.5 w-4.5 items-center justify-center rounded-full text-[11px] font-semibold tabular-nums sm:inline-flex ${
                current
                  ? "bg-primary-foreground/20 text-primary-foreground"
                  : passed
                    ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                    : "bg-foreground/[0.06] text-muted-foreground"
              }`}
            >
              {passed ? <Check className="h-3 w-3 stroke-[2.5]" /> : i + 1}
            </span>
            <span>{t(step.key)}</span>
          </Link>
        );
      })}
    </nav>
  );
}
