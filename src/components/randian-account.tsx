"use client";
import Image from "next/image";
import {
  LuArrowRight,
  LuCircleAlert,
  LuExternalLink,
  LuLoaderCircle,
  LuLockKeyhole,
  LuPlus,
  LuRefreshCw,
  LuWallet,
} from "react-icons/lu";
import styles from "./randian-account.module.css";
import { useEffect, useState } from "react";
import { useSettingsStore } from "@/lib/stores/settings-store";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ORIGIN, formatQuotaYuan } from "@/lib/randian";

export function RandianSession() {
  const setAccount = useSettingsStore((s) => s.setAccount);
  useEffect(() => {
    const controller = new AbortController();
    async function restore() {
      const before = useSettingsStore.getState().account;
      try {
        const res = await fetch("/api/randian", {
          signal: controller.signal,
          cache: "no-store",
        });
        const { account } = await res.json();
        if (
          res.ok &&
          !controller.signal.aborted &&
          before === useSettingsStore.getState().account
        )
          setAccount(account);
      } catch {
        /* Keep the current state through temporary network failures. */
      }
    }
    void restore();
    const onRefreshQuota = () => {
      void restore();
    };
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible" && useSettingsStore.getState().account) {
        void restore();
      }
    }, 60_000);
    window.addEventListener("focus", restore);
    window.addEventListener("randian:refresh-quota", onRefreshQuota);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", restore);
      window.removeEventListener("randian:refresh-quota", onRefreshQuota);
    };
  }, [setAccount]);
  return null;
}

export const selectClass =
  "h-10 w-full rounded-lg border border-border bg-background px-3 text-sm";
export function RandianAccount({
  featured = false,
}: { featured?: boolean } = {}) {
  const { account, setAccount } = useSettingsStore();
  const [sms, setSms] = useState(false);
  const [flow, setFlow] = useState("");
  const [captcha, setCaptcha] = useState({ token: "", image: "" });
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [retryUntil, setRetryUntil] = useState<Record<string, number>>({});
  const [now, setNow] = useState(Date.now);
  const submitAction = flow ? "2fa" : sms ? (sent ? "sms" : "send") : "login";
  const secondsLeft = (action: string) =>
    Math.max(0, Math.ceil(((retryUntil[action] ?? 0) - now) / 1000));
  const submitCooldown = secondsLeft(submitAction);
  const captchaCooldown = sms && !sent && !flow ? secondsLeft("captcha") : 0;
  const cooldown = Math.max(submitCooldown, captchaCooldown);

  useEffect(() => {
    if (!cooldown) return;
    const timer = window.setTimeout(() => setNow(Date.now()), 1000);
    return () => window.clearTimeout(timer);
  }, [cooldown, now]);

  async function run(action: string, fields: object = {}) {
    if (busy || (retryUntil[action] ?? 0) > Date.now()) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/randian", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...fields }),
      });
      const data = await res.json();
      if (res.status === 429) {
        const seconds =
          Number(data.retryAfter ?? res.headers.get("Retry-After")) || 60;
        const receivedAt = Date.now();
        setNow(receivedAt);
        setRetryUntil((previous) => ({
          ...previous,
          [action]: receivedAt + seconds * 1000,
        }));
        return;
      }
      if (!res.ok) {
        if (res.status === 401) setAccount(null);
        throw new Error(data.error);
      }
      if (data.flow) setFlow(data.flow);
      else if (data.image) setCaptcha(data);
      else if (data.sent) {
        setSent(true);
        setNotice("短信验证码已发送");
      } else {
        setAccount(data.account);
        if (action === "refresh") setNotice("余额、令牌与模型已更新");
        if (action === "create_token") setNotice("已新建并绑定「片小二」默认分组令牌");
        setFlow("");
        setSms(false);
        setSent(false);
        setCaptcha({ token: "", image: "" });
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "登录失败");
    } finally {
      setBusy(false);
    }
  }
  function switchMethod(nextSms: boolean) {
    setFlow("");
    setSent(false);
    setError("");
    setNotice("");
    setSms(nextSms);
    if (nextSms) void run("captcha");
  }

  return (
    <div className={featured ? styles.featured : styles.compact}>
      {featured && (
        <aside className={styles.brand}>
          <div className={styles.brandName}>片小二</div>
          <div className={styles.artwork}>
            <div className={styles.halo} aria-hidden="true" />
            <div className={styles.emblem}>
              <Image
                src="/randian-logo.png"
                width={108}
                height={108}
                alt=""
                priority
              />
            </div>
          </div>
          <div className={styles.brandCopy}>
            <p>账号与创作模型</p>
            <span>使用燃点账号管理脚本、生图、视频和配音。</span>
          </div>
        </aside>
      )}
      <div className={styles.content}>
        <header className={styles.header}>
          <Image
            src="/randian-logo.png"
            width={38}
            height={38}
            alt=""
            className={styles.mark}
          />
          <div>
            <h2>{account ? "燃点 AI 账号" : "登录燃点 AI"}</h2>
            <a href={ORIGIN} target="_blank" rel="noreferrer">
              airandian.com <LuExternalLink aria-hidden="true" />
            </a>
          </div>
        </header>
        {account ? (
          <>
            <div className={styles.profile}>
              <div className="min-w-0">
                <p className={styles.status}>
                  <span />
                  已登录
                </p>
                <strong className="block break-all">{account.name}</strong>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  {formatQuotaYuan(account.quota) && (
                    <span className="text-sm font-medium tabular-nums">
                      余额 {formatQuotaYuan(account.quota)}
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => run("refresh")}
                    title="刷新余额、令牌与模型"
                    aria-label="刷新余额"
                    className="inline-flex items-center gap-1 rounded-md border border-border/80 bg-background px-2 py-0.5 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
                  >
                    <LuRefreshCw
                      className={busy ? "h-3 w-3 animate-spin" : "h-3 w-3"}
                      aria-hidden="true"
                    />
                    刷新余额
                  </button>
                  <a
                    href={`${ORIGIN}/console/topup`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-md border border-primary/30 bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary hover:bg-primary/15"
                  >
                    <LuWallet className="h-3 w-3" aria-hidden="true" />
                    去充值
                  </a>
                </div>
              </div>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => run("logout")}
              >
                退出登录
              </Button>
            </div>
            <div className="grid gap-2 text-sm">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="randian-token-select">平台令牌</label>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => run("create_token", { name: "片小二" })}
                  className="h-7 gap-1 px-2.5 text-xs"
                >
                  <LuPlus className="h-3.5 w-3.5" aria-hidden="true" />
                  {busy ? "处理中…" : "新建 Key"}
                </Button>
              </div>
              {account.selected ? (
                <select
                  id="randian-token-select"
                  className={selectClass}
                  disabled={busy}
                  value={account.selected}
                  onChange={(e) => run("select", { id: e.target.value })}
                >
                  {account.tokens.map((t) => {
                    const groupLabel = t.group?.trim() ? t.group.trim() : "默认分组";
                    const quotaLabel = t.unlimited_quota
                      ? "无限"
                      : formatQuotaYuan(t.remain_quota) ?? "";
                    const meta = quotaLabel ? `${groupLabel} · ${quotaLabel}` : groupLabel;
                    return (
                      <option key={t.id} value={t.id}>
                        {t.name} · #{t.id}（{meta}）
                      </option>
                    );
                  })}
                </select>
              ) : (
                <p className="text-xs text-muted-foreground">
                  暂无可用令牌，可直接点击右上角「新建 Key」，或前往燃点 AI 创建/充值后刷新。
                </p>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => run("refresh")}
              >
                <LuRefreshCw
                  className={busy ? "animate-spin" : undefined}
                  aria-hidden="true"
                />
                {busy ? "更新中…" : "刷新余额、令牌与模型"}
              </Button>
            </div>
          </>
        ) : (
          <form
            className={styles.form}
            aria-busy={busy}
            onSubmit={(e) => {
              e.preventDefault();
              const fields = Object.fromEntries(new FormData(e.currentTarget));
              void run(submitAction, {
                ...fields,
                flow_token: flow,
                captcha_token: captcha.token,
              });
            }}
          >
            {!flow && (
              <div
                className={styles.methods}
                role="group"
                aria-label="登录方式"
              >
                <button
                  type="button"
                  aria-pressed={!sms}
                  disabled={busy}
                  onClick={() => {
                    if (sms) switchMethod(false);
                  }}
                >
                  账号密码
                </button>
                <button
                  type="button"
                  aria-pressed={sms}
                  disabled={busy}
                  onClick={() => {
                    if (!sms) switchMethod(true);
                  }}
                >
                  短信登录
                </button>
              </div>
            )}
            {flow ? (
              <label className={styles.field}>
                二次验证
                <Input
                  key="2fa"
                  name="code"
                  autoComplete="one-time-code"
                  required
                  placeholder="输入二次验证码"
                />
              </label>
            ) : sms ? (
              <>
                <label className={styles.field}>
                  手机号
                  <Input
                    name="phone"
                    type="tel"
                    placeholder="手机号"
                    required
                    readOnly={sent}
                    autoComplete="tel"
                  />
                </label>
                {sent ? (
                  <label className={styles.field}>
                    短信验证码
                    <Input
                      key="code"
                      name="code"
                      placeholder="输入短信验证码"
                      autoComplete="one-time-code"
                      required
                    />
                  </label>
                ) : (
                  <div className={styles.captcha}>
                    <label className={styles.field}>
                      图形验证码
                      <Input
                        name="captcha_code"
                        placeholder="输入图形验证码"
                        required
                      />
                    </label>
                    <button
                      type="button"
                      aria-label="刷新图形验证码"
                      onClick={() => run("captcha")}
                      disabled={busy || captchaCooldown > 0}
                    >
                      {captcha.image ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          alt="刷新验证码"
                          className="h-10 min-w-24"
                          src={
                            captcha.image.startsWith("data:")
                              ? captcha.image
                              : "data:image/png;base64," + captcha.image
                          }
                        />
                      ) : (
                        "刷新"
                      )}
                    </button>
                  </div>
                )}
              </>
            ) : (
              <>
                <label className={styles.field}>
                  燃点账号
                  <Input
                    key="user"
                    name="username"
                    autoComplete="username"
                    required
                    placeholder="输入燃点账号"
                  />
                </label>
                <label className={styles.field}>
                  密码
                  <Input
                    name="password"
                    type="password"
                    autoComplete="current-password"
                    required
                    placeholder="输入密码"
                  />
                </label>
              </>
            )}
            <Button
              className={styles.submit}
              type="submit"
              disabled={busy || submitCooldown > 0}
            >
              {busy
                ? "请稍候…"
                : submitCooldown > 0
                  ? "请稍后重试"
                  : !flow && sms && !sent
                    ? "发送短信验证码"
                    : "登录燃点 AI"}
              {busy ? (
                <LuLoaderCircle className={styles.spinner} aria-hidden="true" />
              ) : (
                <LuArrowRight aria-hidden="true" />
              )}
            </Button>
            <div className={styles.formLinks}>
              {flow || sent ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => switchMethod(false)}
                >
                  返回账号登录
                </button>
              ) : (
                <span />
              )}
              <a href={ORIGIN} target="_blank" rel="noreferrer">
                注册或管理账号 <LuExternalLink aria-hidden="true" />
              </a>
            </div>
          </form>
        )}
        {error && (
          <p role="alert" className={styles.error}>
            <LuCircleAlert aria-hidden="true" />
            {error}
          </p>
        )}
        {cooldown > 0 && (
          <p role="status" className={styles.notice}>
            请求过于频繁，请在 {cooldown} 秒后重试。
          </p>
        )}
        {notice && (
          <p role="status" className={styles.notice}>
            {notice}
          </p>
        )}
        {!account && (
          <p className={styles.hint}>
            <LuLockKeyhole aria-hidden="true" />
            首次登录时，若账号没有令牌，将自动创建 片小二 通用令牌。
          </p>
        )}
      </div>
    </div>
  );
}
