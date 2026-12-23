"use client";
import { useEffect, useState } from "react";
import { useSettingsStore } from "@/lib/stores/settings-store";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ORIGIN } from "@/lib/randian";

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
    window.addEventListener("focus", restore);
    return () => {
      controller.abort();
      window.removeEventListener("focus", restore);
    };
  }, [setAccount]);
  return null;
}

export const selectClass =
  "h-10 w-full rounded-lg border border-border bg-background px-3 text-sm";
export function RandianAccount() {
  const { account, setAccount } = useSettingsStore();
  const [sms, setSms] = useState(false);
  const [flow, setFlow] = useState("");
  const [captcha, setCaptcha] = useState({ token: "", image: "" });
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(action: string, fields: object = {}) {
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/randian", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...fields }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (res.status === 401) setAccount(null);
        throw new Error(data.error);
      }
      if (data.flow) setFlow(data.flow);
      else if (data.image) setCaptcha(data);
      else if (data.sent) setSent(true);
      else {
        setAccount(data.account);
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
  return (
    <div className="space-y-5">
      <div className="flex items-center gap-3">
        <div className="grid size-11 place-items-center rounded-xl bg-primary text-lg font-bold text-primary-foreground">
          燃
        </div>
        <div>
          <h2 className="font-semibold">燃点 AI</h2>
          <a
            className="text-sm text-muted-foreground hover:underline"
            href={ORIGIN}
            target="_blank"
            rel="noreferrer"
          >
            airandian.com ↗
          </a>
        </div>
      </div>
      {account ? (
        <>
          <div className="flex items-center justify-between gap-3 border-t pt-4">
            <strong>{account.name}</strong>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => run("logout")}
            >
              退出登录
            </Button>
          </div>
          {account.selected ? (
            <label className="grid gap-2 text-sm">
              平台令牌
              <select
                className={selectClass}
                disabled={busy}
                value={account.selected}
                onChange={(e) => run("select", { id: e.target.value })}
              >
                {account.tokens.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} · #{t.id}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p>暂无可用令牌，请前往燃点 AI 创建或充值后刷新。</p>
          )}
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => run("refresh")}
          >
            {busy ? "更新中…" : "刷新令牌与模型"}
          </Button>
        </>
      ) : (
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            const fields = Object.fromEntries(new FormData(e.currentTarget));
            void run(flow ? "2fa" : sms ? (sent ? "sms" : "send") : "login", {
              ...fields,
              flow_token: flow,
              captcha_token: captcha.token,
            });
          }}
        >
          {flow ? (
            <Input
              key="2fa"
              name="code"
              autoComplete="one-time-code"
              required
              placeholder="输入二次验证码"
            />
          ) : sms ? (
            <>
              <Input
                name="phone"
                type="tel"
                placeholder="手机号"
                required
                readOnly={sent}
              />
              {sent ? (
                <Input
                  key="code"
                  name="code"
                  placeholder="短信验证码"
                  required
                />
              ) : (
                <div className="flex gap-3">
                  <Input
                    name="captcha_code"
                    placeholder="图形验证码"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => run("captcha")}
                    disabled={busy}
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
              <Input
                key="user"
                name="username"
                autoComplete="username"
                required
                placeholder="燃点账号"
              />
              <Input
                name="password"
                type="password"
                autoComplete="current-password"
                required
                placeholder="密码"
              />
            </>
          )}
          <p className="text-xs leading-5 text-muted-foreground">
            首次登录若账号下没有令牌，将自动创建 ClipForge
            通用令牌，额度由燃点账号统一管理。
          </p>
          <Button type="submit" disabled={busy}>
            {busy
              ? "请稍候…"
              : !flow && sms && !sent
                ? "发送短信验证码"
                : "登录燃点 AI"}
          </Button>
          <div className="flex justify-between text-sm text-primary">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setFlow("");
                setSent(false);
                setError("");
                setSms(!sms && !flow);
                if (!sms && !flow) void run("captcha");
              }}
            >
              {flow || sms ? "返回账号登录" : "短信登录"}
            </button>
            <a href={ORIGIN} target="_blank" rel="noreferrer">
              注册或管理账号 ↗
            </a>
          </div>
        </form>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
