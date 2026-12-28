import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { NextRequest } from "next/server";
import { BASE, ORIGIN, catalogFor, extractVideoSpecs, models, type Account } from "./randian";

export const COOKIE = "clipforge-randian";
export const lifetime = 7 * 86400;
type Session = {
  account: Account;
  access: string;
  refresh: string;
  sid: string;
  key: string;
  expires: number;
  tokenExpires: number;
};
// Desktop only. Chromium holds the random 256-bit secret in its protected
// HttpOnly cookie store. The single desktop profile file contains only
// [nonce, authentication tag, ciphertext], never the password or cookie.
const sessionFile =
  process.versions.electron && process.env.APP_DATA_DIR
    ? join(process.env.APP_DATA_DIR, "randian-session.bin")
    : undefined;

function save(id: string, s: Session) {
  if (!sessionFile) return;
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(id, "hex"), nonce);
  const data = Buffer.concat([
    cipher.update(JSON.stringify(s)),
    cipher.final(),
  ]);
  try {
    writeFileSync(
      sessionFile + ".tmp",
      Buffer.concat([nonce, cipher.getAuthTag(), data]),
      { mode: 0o600 },
    );
    renameSync(sessionFile + ".tmp", sessionFile);
  } catch {
    console.warn("Unable to persist desktop session");
  }
}

function restore(id: string): Session | undefined {
  if (!sessionFile || !/^[a-f0-9]{64}$/.test(id)) return;
  try {
    const bytes = readFileSync(sessionFile);
    const decipher = createDecipheriv(
      "aes-256-gcm",
      Buffer.from(id, "hex"),
      bytes.subarray(0, 12),
    );
    decipher.setAuthTag(bytes.subarray(12, 28));
    const s: Session = JSON.parse(
      Buffer.concat([
        decipher.update(bytes.subarray(28)),
        decipher.final(),
      ]).toString(),
    );
    // JSON encodes Infinity (a token without a deadline) as null.
    if (s.tokenExpires === null) s.tokenExpires = Infinity;
    if (s.expires > Date.now()) {
      sessions.set(id, s);
      return s;
    }
    rmSync(sessionFile, { force: true });
  } catch {
    // Missing file, wrong cookie or failed authentication: stay signed out.
    return;
  }
}

const shared = globalThis as typeof globalThis & {
  randianSessions?: Map<string, Session>;
};
const sessions = (shared.randianSessions ??= new Map<string, Session>());
export function session(req: NextRequest) {
  const id = req.cookies.get(COOKIE)?.value ?? "";
  const s = sessions.get(id) ?? restore(id);
  if (s && s.expires > Date.now()) return s;
  sessions.delete(id);
}
export function forget(req: NextRequest) {
  const id = req.cookies.get(COOKIE)?.value ?? "";
  if (sessions.delete(id) && sessionFile) rmSync(sessionFile, { force: true });
}
export function remember(s: Session) {
  for (const [id, entry] of sessions)
    if (entry.expires <= Date.now()) sessions.delete(id);
  const id = randomBytes(32).toString("hex");
  if (sessionFile) sessions.clear();
  save(id, s);
  sessions.set(id, s);
  return id;
}
export function sameSite(req: NextRequest) {
  const origin = req.headers.get("origin");
  return (
    req.headers.get("sec-fetch-site") !== "cross-site" &&
    (!origin ||
      (/^https?:\/\//.test(origin) &&
        new URL(origin).host === req.headers.get("host")))
  );
}
export function active(req: NextRequest) {
  const s = sameSite(req) && session(req);
  return s && s.key && s.tokenExpires > Date.now() ? s : undefined;
}
export function unauthorized() {
  return Response.json(
    { error: "请先登录燃点 AI 并选择可用令牌" },
    { status: 401 },
  );
}

export class AuthError extends Error {}
export class UpstreamRateLimit extends AuthError {
  constructor(readonly retryAfter: number) {
    super("燃点 AI 暂时限制了登录请求");
  }
}
export async function upstream(
  path: string,
  body?: object,
  access = "",
  refresh = "",
  sid = "",
) {
  const res = await fetch(ORIGIN + "/api/" + path, {
    method: body ? "POST" : "GET",
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(20000),
    headers: {
      "Content-Type": "application/json",
      "Accept-Language": "zh-CN",
      ...(access && { Authorization: "Bearer " + access }),
      ...(refresh && {
        Cookie: refresh,
        Origin: ORIGIN,
        "X-Auth-Session": sid,
      }),
    },
    body: body && JSON.stringify(body),
  });
  if (res.status === 429) {
    const header = res.headers.get("retry-after") ?? "";
    const seconds = /^\d+$/.test(header)
      ? Number(header)
      : Math.ceil((Date.parse(header) - Date.now()) / 1000);
    throw new UpstreamRateLimit(
      Math.max(1, Math.min(86400, Number.isFinite(seconds) ? seconds : 60)),
    );
  }
  const result = await res.json();
  if (!res.ok || !result.success)
    throw new AuthError(result.message || "燃点服务暂时不可用");
  return {
    data: result.data,
    cookie: res.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; "),
  };
}
type Token = {
  id: number;
  name: string;
  group: string;
  status: number;
  expired_time: number;
  remain_quota: number;
  unlimited_quota: boolean;
  created_time: number;
};
export function usable(tokens: Token[]) {
  const general = (t: Token) =>
    Number(/^(default|auto)?$/i.test(t.group?.trim() || ""));
  const named = (t: Token) =>
    Number(/片小二|燃点tv|randiantv|randianclip|clipforge/i.test(t.name));
  return tokens
    .filter(
      (t) =>
        t.status === 1 &&
        (t.expired_time <= 0 || t.expired_time * 1000 > Date.now()) &&
        (t.unlimited_quota || t.remain_quota > 0),
    )
    .sort(
      (a, b) =>
        general(b) - general(a) ||
        named(b) - named(a) ||
        Number(b.unlimited_quota) - Number(a.unlimited_quota) ||
        b.remain_quota - a.remain_quota ||
        b.created_time - a.created_time ||
        b.id - a.id,
    );
}
async function withAccessRetry<T>(
  s: Session,
  fn: (access: string) => Promise<T>,
): Promise<T> {
  try {
    return await fn(s.access);
  } catch (error) {
    if (!s.refresh || !(error instanceof AuthError)) throw error;
    const r = await upstream("user/auth/refresh", {}, "", s.refresh, s.sid);
    if (!r.data.access_token) throw new AuthError("登录已过期");
    s.access = r.data.access_token;
    s.refresh = r.cookie || s.refresh;
    s.sid = r.data.session?.id || s.sid;
    return fn(s.access);
  }
}

function persistIfActive(s: Session) {
  // A refresh may rotate credentials. Never resurrect a logged-out session.
  for (const [id, current] of sessions) {
    if (current === s) save(id, s);
  }
}

export async function refreshQuota(s: Session): Promise<Account> {
  try {
    const self = await withAccessRetry(s, (access) =>
      upstream("user/self", undefined, access),
    );
    const user = self?.data;
    if (user && typeof user === "object") {
      const nextName = user.display_name || user.username || s.account.name;
      const nextQuota =
        typeof user.quota === "number" ? user.quota : s.account.quota;
      if (nextName !== s.account.name || nextQuota !== s.account.quota) {
        s.account = { ...s.account, name: nextName, quota: nextQuota };
      }
      persistIfActive(s);
    }
  } catch {
    /* Keep cached account through transient upstream/network errors. */
  }
  return s.account;
}

export async function createToken(
  s: Session,
  rawName?: string,
): Promise<Account> {
  const name =
    typeof rawName === "string" && rawName.trim()
      ? rawName.trim().slice(0, 48)
      : "片小二";
  const before = await withAccessRetry(s, (access) =>
    upstream("token/?p=1&size=100", undefined, access),
  );
  const beforeItems: Token[] = Array.isArray(before.data?.items ?? before.data)
    ? (before.data.items ?? before.data)
    : [];
  const beforeIds = new Set(beforeItems.map((t) => t.id));

  await withAccessRetry(s, (access) =>
    upstream(
      "token/",
      {
        name,
        expired_time: -1,
        remain_quota: 0,
        unlimited_quota: true,
        group: "",
      },
      access,
    ),
  );

  const after = await withAccessRetry(s, (access) =>
    upstream("token/?p=1&size=100", undefined, access),
  );
  const afterItems: Token[] = Array.isArray(after.data?.items ?? after.data)
    ? (after.data.items ?? after.data)
    : [];
  const created = usable(afterItems)
    .filter((t) => !beforeIds.has(t.id))
    .sort((a, b) => b.id - a.id)[0];

  return bind(s, created?.id);
}

export async function bind(s: Session, requested?: number, firstLogin = false) {
  const list = () =>
    withAccessRetry(s, (access) =>
      upstream("token/?p=1&size=100", undefined, access),
    );
  const { data } = await list();
  let items = data.items ?? data;
  // Match RandianTV's first-login provisioning, never replace disabled or exhausted keys.
  if (firstLogin && Array.isArray(items) && items.length === 0) {
    try {
      await upstream(
        "token/",
        {
          name: "片小二",
          expired_time: -1,
          remain_quota: 0,
          unlimited_quota: true,
          group: "",
        },
        s.access,
      );
      const next = await list();
      items = next.data.items ?? next.data;
    } catch {
      /* Account remains available for manual management. */
    }
  }
  if (!firstLogin || s.account.quota == null) {
    const self = await upstream("user/self", undefined, s.access).catch(
      () => null,
    );
    if (typeof self?.data?.quota === "number")
      s.account.quota = self.data.quota;
  }
  const tokens = usable(items);
  const token = requested
    ? tokens.find((t) => t.id === requested)
    : (tokens.find((t) => t.id === s.account.selected) ?? tokens[0]);
  if (requested && !token) throw new AuthError("请选择有效令牌");
  let key = "";
  let catalog = models;
  let videoSpecs = s.account.videoSpecs;
  let fallback = true;
  if (token) {
    const result = await upstream("token/" + token.id + "/key", {}, s.access);
    const raw = result.data.key?.trim();
    if (!raw) throw new AuthError("令牌不可用");
    key = raw.startsWith("sk-") ? raw : "sk-" + raw;
    try {
      const res = await fetch(BASE + "/models", {
        headers: { Authorization: "Bearer " + key },
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(12000),
      });
      if (res.status === 401 || res.status === 403)
        throw new AuthError("燃点令牌无权读取模型，请检查平台权限");
      if (res.ok) {
        const remoteItems = (await res.json()).data;
        catalog = catalogFor(remoteItems);
        videoSpecs = extractVideoSpecs(remoteItems);
        fallback = false;
      }
    } catch (error) {
      if (error instanceof AuthError) throw error;
    }
  }
  s.key = key;
  s.tokenExpires =
    token && token.expired_time > 0 ? token.expired_time * 1000 : Infinity;
  s.account = {
    name: s.account.name,
    quota: s.account.quota,
    tokens: tokens.map(({ id, name, group, unlimited_quota, remain_quota }) => ({
      id,
      name,
      group,
      unlimited_quota,
      remain_quota,
    })),
    selected: token?.id ?? 0,
    catalog,
    ...(videoSpecs && Object.keys(videoSpecs).length > 0 ? { videoSpecs } : {}),
    fallback,
  };
  persistIfActive(s);
  return s.account;
}
export async function login(
  data: {
    access_token: string;
    session?: { id: string };
    user?: { username: string; display_name?: string; quota?: number };
  },
  refresh: string,
) {
  if (!data.access_token) throw new AuthError("登录失败");
  const user =
    data.user ??
    (await upstream("user/self", undefined, data.access_token)).data;
  const s: Session = {
    access: data.access_token,
    refresh,
    sid: data.session?.id || "",
    key: "",
    expires: Date.now() + lifetime * 1000,
    tokenExpires: 0,
    account: {
      name: user.display_name || user.username,
      quota: user.quota,
      tokens: [],
      selected: 0,
      catalog: models,
      fallback: true,
    },
  };
  await bind(s, undefined, true);
  return s;
}

// Only build outbound credentials here, after validating the session and capability.
export function authorize(
  req: NextRequest,
  payload: unknown,
  kind: "text" | "image" | "video" | "audio" | "task",
) {
  const s = active(req);
  if (!s) return unauthorized();
  const invalid = () =>
    Response.json(
      { error: "请在燃点 AI 中选择当前令牌可用的模型" },
      { status: 400 },
    );
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    return invalid();
  const body = payload as Record<string, unknown>;
  const config = (
    kind === "text" ? body.llmConfig : kind === "audio" ? body.ttsConfig : body
  ) as Record<string, unknown>;
  if (!config || typeof config !== "object" || Array.isArray(config))
    return invalid();
  const catalog = s.account.catalog;
  if (kind !== "task" && !catalog[kind].includes(config.model as string))
    return invalid();
  if (
    kind === "text" &&
    config.visionModel &&
    !catalog.text.includes(config.visionModel as string)
  )
    return invalid();
  if (config.baseUrl && config.baseUrl !== BASE) return invalid();
  if (config.apiKey && config.apiKey !== "session-" + s.account.selected)
    return invalid();
  if (kind === "image" || kind === "video" || kind === "task") {
    if (config.provider !== "randian") return invalid();
    if (
      body.options &&
      typeof body.options === "object" &&
      "modelId" in body.options
    )
      return invalid();
  }
  if (kind === "audio") config.provider = "openai";
  config.baseUrl = BASE;
  config.apiKey = s.key;
}
