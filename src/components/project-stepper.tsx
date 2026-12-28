"use client";

import Link from "next/link";
import { useParams, usePathname } from "next/navigation";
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
  return (
    <nav aria-label={STEPS.map(step => t(step.key)).join(" / ")} className="flex shrink-0 items-center gap-0.5 sm:gap-1">
      {STEPS.map((step, i) => {
        const current = pathname.endsWith("/" + step.path);
        return <Link key={step.path} href={`/project/${id}/${step.path}`}
          aria-current={current ? "step" : undefined}
          className="flex min-h-9 items-center gap-1.5 rounded-lg px-1.5 text-xs font-medium text-muted-foreground hover:bg-muted aria-[current=step]:bg-primary aria-[current=step]:text-primary-foreground sm:px-3 sm:text-sm">
          <span className="hidden text-xs opacity-70 sm:inline">{i + 1}</span>{t(step.key)}
        </Link>;
      })}
    </nav>
  );
}
