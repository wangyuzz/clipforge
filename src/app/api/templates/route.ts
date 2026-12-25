import { NextRequest, NextResponse } from "next/server";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getDataDir } from "@/lib/paths";
import { apiError } from "@/lib/api-error";
import {
  BUILTIN_INSPIRATION_TEMPLATES,
  INSPIRATION_CATEGORIES,
  normalizeCustomTemplate,
  type InspirationTemplate,
} from "@/lib/inspiration-templates";

const STORE_FILENAME = "inspiration-templates.json";

function storePath(): string {
  return join(getDataDir(), STORE_FILENAME);
}

async function readCustomTemplates(): Promise<InspirationTemplate[]> {
  try {
    const raw = await readFile(storePath(), "utf8");
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const list: InspirationTemplate[] = [];
    for (const item of parsed) {
      const normalized = normalizeCustomTemplate(item);
      if (normalized) list.push({ ...normalized, custom: true });
    }
    return list;
  } catch {
    return [];
  }
}

async function writeCustomTemplates(list: InspirationTemplate[]): Promise<void> {
  const dir = getDataDir();
  await mkdir(dir, { recursive: true });
  await writeFile(storePath(), JSON.stringify(list, null, 2), "utf8");
}

async function fetchRemoteTemplates(): Promise<InspirationTemplate[]> {
  const feedUrl = process.env.CLIPFORGE_TEMPLATE_FEED_URL?.trim();
  if (!feedUrl || !/^https?:\/\//i.test(feedUrl)) return [];
  try {
    const res = await fetch(feedUrl, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return [];
    const data = await res.json();
    const items = Array.isArray(data)
      ? data
      : Array.isArray(data?.templates)
        ? data.templates
        : [];
    const result: InspirationTemplate[] = [];
    for (const item of items.slice(0, 200)) {
      const normalized = normalizeCustomTemplate({ ...item, custom: false });
      if (normalized) result.push({ ...normalized, custom: false });
    }
    return result;
  } catch {
    return [];
  }
}

export async function GET() {
  const [custom, remote] = await Promise.all([
    readCustomTemplates(),
    fetchRemoteTemplates(),
  ]);

  // Deduplicate by id: custom > remote > built-in
  const seen = new Set<string>();
  const templates: InspirationTemplate[] = [];
  for (const item of [...custom, ...remote, ...BUILTIN_INSPIRATION_TEMPLATES]) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    templates.push(item);
  }

  return NextResponse.json(
    {
      categories: INSPIRATION_CATEGORIES,
      templates,
      counts: {
        custom: custom.length,
        remote: remote.length,
        builtin: BUILTIN_INSPIRATION_TEMPLATES.length,
      },
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const template = normalizeCustomTemplate(body);
  if (!template) {
    return apiError(
      req,
      "模版参数不完整：请至少填写模版名称与生成提示词",
      "Incomplete template: title and promptTemplate are required",
      400,
    );
  }

  const saved: InspirationTemplate = {
    ...template,
    custom: true,
    createdAt: Date.now(),
  };

  const existing = await readCustomTemplates();
  const next = [saved, ...existing.filter((t) => t.id !== saved.id)];
  await writeCustomTemplates(next);

  return NextResponse.json({ template: saved }, { status: 201 });
}

export async function DELETE(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("id")?.trim();
  if (!id || !/^[a-zA-Z0-9_-]{3,80}$/.test(id)) {
    return apiError(req, "无效的模版 ID", "Invalid template ID", 400);
  }
  const existing = await readCustomTemplates();
  const next = existing.filter((t) => t.id !== id);
  if (next.length === existing.length) {
    return apiError(req, "未找到该自定义模版", "Custom template not found", 404);
  }
  await writeCustomTemplates(next);
  return NextResponse.json({ deleted: id });
}
