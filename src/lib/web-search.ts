/**
 * Managed web search grounding for script generation.
 *
 * Uses the same DeepSeek-compatible endpoint mounted on airandian.com
 * (`POST {baseUrl}/tools/search`, authorized with the active Randian API key)
 * as RandianTV so scripts about recent products/news (e.g. iPhone 18 Pro Max)
 * are grounded in live web results rather than stale pretraining knowledge.
 */

export interface WebSearchItem {
  title: string;
  url: string;
  snippet: string;
}

export interface WebSearchResult {
  query: string;
  items: WebSearchItem[];
  contextText: string;
}

export function formatCurrentDateZh(now = new Date()): string {
  return `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日`;
}

export function formatWebSearchContext(
  query: string,
  items: WebSearchItem[],
  now = new Date(),
): string {
  if (!items.length) return "";
  const lines: string[] = [
    `【实时联网搜索资料（检索日期：${formatCurrentDateZh(now)}，关键词：「${query}」）】`,
    "请优先采用以下最新真实信息（如型号参数、发布时间、价格、核心亮点与真实口碑）撰写脚本，严禁停留在旧款信息或凭空编造未核实的参数：",
  ];
  let budget = 1800;
  for (const [idx, item] of items.slice(0, 5).entries()) {
    const title = item.title.replace(/\s+/g, " ").trim().slice(0, 80);
    const snippet = item.snippet.replace(/\s+/g, " ").trim().slice(0, 260);
    if (!title && !snippet) continue;
    const entry = `${idx + 1}. ${title}${snippet ? `：${snippet}` : ""}`;
    if (entry.length > budget) break;
    lines.push(entry);
    budget -= entry.length;
  }
  return lines.length > 2 ? lines.join("\n") : "";
}

/**
 * Query the Randian / DeepSeek-compatible managed search endpoint (`POST {baseUrl}/tools/search`).
 * Best-effort: returns null on network error, timeout, or unsupported endpoint so script
 * generation never fails because of search unavailability.
 */
export async function searchRandianWeb(
  rawQuery: string,
  llmConfig: { baseUrl?: string; apiKey?: string },
  opts?: { count?: number; timeoutMs?: number },
): Promise<WebSearchResult | null> {
  const query = rawQuery.trim().replace(/\s+/g, " ").slice(0, 120);
  const baseUrl = llmConfig.baseUrl?.trim().replace(/\/+$/, "");
  const apiKey = llmConfig.apiKey?.trim();
  if (!query || !baseUrl || !apiKey) return null;

  const endpoint = `${baseUrl}/tools/search`;
  const timeoutMs = opts?.timeoutMs ?? 10_000;
  const count = Math.max(1, Math.min(8, opts?.count ?? 5));

  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        query,
        count,
        need_content: false,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const decoded = (await res.json()) as {
      results?: Array<{
        title?: unknown;
        url?: unknown;
        snippet?: unknown;
        summary?: unknown;
        content?: unknown;
      }>;
      data?: {
        results?: Array<{
          title?: unknown;
          url?: unknown;
          snippet?: unknown;
          summary?: unknown;
          content?: unknown;
        }>;
      };
    };
    const rawList = Array.isArray(decoded?.results)
      ? decoded.results
      : Array.isArray(decoded?.data?.results)
        ? decoded.data.results
        : [];
    const items: WebSearchItem[] = [];
    for (const r of rawList) {
      if (!r || typeof r !== "object") continue;
      const title = typeof r.title === "string" ? r.title.trim() : "";
      const url = typeof r.url === "string" ? r.url.trim() : "";
      const snippet =
        (typeof r.snippet === "string" && r.snippet.trim()) ||
        (typeof r.summary === "string" && r.summary.trim()) ||
        (typeof r.content === "string" && r.content.trim()) ||
        "";
      if (!title && !snippet) continue;
      items.push({ title, url, snippet });
      if (items.length >= count) break;
    }
    const contextText = formatWebSearchContext(query, items);
    if (!contextText) return null;
    return { query, items, contextText };
  } catch {
    return null;
  }
}
