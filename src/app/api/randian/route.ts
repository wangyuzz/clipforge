import { NextRequest, NextResponse } from "next/server";
import {
  AuthError,
  bind,
  COOKIE,
  createToken,
  forget,
  lifetime,
  login,
  refreshQuota,
  remember,
  sameSite,
  session,
  unauthorized,
  upstream,
  UpstreamRateLimit,
} from "@/lib/randian-session";
import {
  recordUpstreamLimit,
  takeLoginAttempt,
} from "@/lib/randian-login-limits";

function throttled(retryAfter: number) {
  return NextResponse.json(
    { error: "请求过于频繁，请稍后重试", retryAfter },
    {
      status: 429,
      headers: {
        "Retry-After": String(retryAfter),
        "Cache-Control": "no-store",
      },
    },
  );
}

function validField(value: unknown, maxLength: number): value is string {
  return (
    typeof value === "string" &&
    value.length <= maxLength &&
    value.trim().length > 0
  );
}

export async function GET(req: NextRequest) {
  if (!sameSite(req)) return unauthorized();
  const s = session(req);
  if (!s) {
    return NextResponse.json(
      { account: null },
      { headers: { "Cache-Control": "no-store" } },
    );
  }
  const account = await refreshQuota(s);
  return NextResponse.json(
    { account },
    { headers: { "Cache-Control": "no-store" } },
  );
}
export async function POST(req: NextRequest) {
  try {
    if (
      !sameSite(req) ||
      !req.headers.get("content-type")?.startsWith("application/json")
    )
      return unauthorized();
    const {
      action,
      username,
      password,
      phone,
      code,
      flow_token,
      captcha_token,
      captcha_code,
      id,
      name,
    } = await req.json();
    const s = session(req);
    if (action === "logout") {
      forget(req);
      if (s)
        await upstream(
          "user/auth/logout",
          {},
          s.access,
          s.refresh,
          s.sid,
        ).catch(() => null);
      const response = NextResponse.json({ account: null });
      response.cookies.delete(COOKIE);
      return response;
    }
    if (action === "select" || action === "refresh") {
      if (!s) return unauthorized();
      return NextResponse.json({
        account: await bind(s, action === "select" ? Number(id) : undefined),
      });
    }
    if (action === "create_token") {
      if (!s) return unauthorized();
      return NextResponse.json({
        account: await createToken(s, typeof name === "string" ? name : undefined),
      });
    }
    if (
      action !== "login" &&
      action !== "2fa" &&
      action !== "sms" &&
      action !== "send" &&
      action !== "captcha"
    )
      return unauthorized();

    let identity: string | undefined;
    if (
      action === "login" &&
      validField(username, 320) &&
      validField(password, 1024)
    ) {
      identity = username.trim().normalize("NFKC").toLowerCase();
    } else if (
      action === "2fa" &&
      validField(flow_token, 4096) &&
      validField(code, 32)
    ) {
      identity = flow_token.trim();
    } else if (
      (action === "sms" || action === "send") &&
      validField(phone, 40) &&
      /^\+?\d{6,20}$/.test(phone.trim().replace(/[ -]/g, "")) &&
      (action === "sms"
        ? validField(code, 32)
        : validField(captcha_token, 4096) && validField(captcha_code, 32))
    ) {
      identity = phone.replace(/[ +\-]/g, "").replace(/^86(1\d{10})$/, "$1");
    } else if (action !== "captcha") {
      return NextResponse.json(
        { error: "请检查登录信息是否填写完整" },
        { status: 400 },
      );
    }
    const retryAfter = takeLoginAttempt(action, identity);
    if (retryAfter) return throttled(retryAfter);
    const result = await (
      action === "captcha"
        ? upstream("user/sms/captcha?purpose=login")
        : action === "send"
          ? upstream("user/sms/code", {
              phone,
              purpose: "login",
              captcha_token,
              captcha_code,
            })
          : action === "sms"
            ? upstream("user/sms/login", { phone, code })
            : action === "2fa"
              ? upstream("user/login/2fa", { flow_token, code })
              : upstream("user/login", { username: username.trim(), password })
    ).catch((error) => {
      if (error instanceof UpstreamRateLimit)
        recordUpstreamLimit(action, identity, error.retryAfter);
      throw error;
    });
    if (action === "captcha") {
      const { token, image } = result.data;
      return NextResponse.json({ token, image });
    }
    if (action === "send") return NextResponse.json({ sent: true });
    if (result.data.require_2fa)
      return NextResponse.json({ flow: result.data.flow_token });
    const next = await login(result.data, result.cookie);
    forget(req);
    const response = NextResponse.json({ account: next.account });
    response.cookies.set(COOKIE, remember(next), {
      httpOnly: true,
      sameSite: "strict",
      secure: req.nextUrl.protocol === "https:",
      path: "/",
      maxAge: lifetime,
    });
    return response;
  } catch (e) {
    if (e instanceof UpstreamRateLimit) return throttled(e.retryAfter);
    return NextResponse.json(
      {
        error:
          e instanceof AuthError ? e.message : "无法连接燃点 AI，请稍后重试",
      },
      { status: 400 },
    );
  }
}
