/**
 * Classifies low-level errors into actionable user-facing messages (pure function, unit-testable, locale-aware).
 * In frontend catch blocks, call setError(friendlyError(e, locale)) directly — never expose raw strings
 * like "Failed to fetch" or "401" to the user.
 */
export type ErrorKind = "network" | "auth" | "ratelimit" | "policy" | "server" | "unknown";

/** Classification only (makes unit-testing the classification logic easier, decoupled from copy) */
export function classifyError(e: unknown): ErrorKind {
  const raw = (e instanceof Error ? e.message : String(e ?? "")).toLowerCase();
  if (/inputimagesensitivecontentdetected|policyviolation|copyright restrictions|sensitive.?content|content.?policy/.test(raw)) return "policy";
  if (/failed to fetch|networkerror|econnrefused|fetch failed|network request failed|aborted|timeout|etimedout/.test(raw)) return "network";
  if (/\b401\b|\b403\b|unauthorized|forbidden|invalid.*key|api[ _-]?key|缺少.*key|key 无效/.test(raw)) return "auth";
  if (/\b429\b|rate.?limit|too many requests|限流|频繁/.test(raw)) return "ratelimit";
  if (/\b5\d\d\b|server error|internal error|bad gateway|service unavailable/.test(raw)) return "server";
  return "unknown";
}

const MESSAGES: Record<ErrorKind, { zh: string; en: string }> = {
  network: { zh: "网络异常——请检查网络连接后重试。", en: "Network error — check your connection and try again." },
  auth: { zh: "API Key 无效或缺失——请到「设置」配置对应平台的 Key。", en: "API key invalid or missing — open Settings to configure it." },
  ratelimit: { zh: "平台限流了——请稍等片刻再重试。", en: "Rate-limited by the provider — wait a moment and retry." },
  policy: {
    zh: "参考图触发了视频模型版权/肖像风控（未扣费）：写实真人正脸照或含大牌 Logo/水印的商品图易被拦截。建议清空「人物」槽位留空、更换干净商品实拍图，或使用「生成带货脚本」走分镜重绘流程。",
    en: "Reference image was blocked by the video model's portrait/copyright policy (not billed). Clear optional face slots, use a clean product photo without brand logos/watermarks, or switch to the full storyboard script flow.",
  },
  server: { zh: "平台服务异常——请稍后再试。", en: "Provider service error — please try again later." },
  unknown: { zh: "", en: "" },
};

export function friendlyError(e: unknown, locale: "zh" | "en" = "zh"): string {
  const kind = classifyError(e);
  if (kind !== "unknown") return MESSAGES[kind][locale];
  // Unknown error: preserve the raw message (still better than nothing); fall back to a generic message if empty
  const raw = e instanceof Error ? e.message : String(e ?? "");
  return raw || (locale === "en" ? "Something went wrong — please retry." : "出错了，请重试。");
}
