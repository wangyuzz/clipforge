import { NextRequest, NextResponse } from "next/server";
import {
  AuthError,
  bind,
  COOKIE,
  forget,
  lifetime,
  login,
  remember,
  sameSite,
  session,
  unauthorized,
  upstream,
} from "@/lib/randian-session";

export function GET(req: NextRequest) {
  if (!sameSite(req)) return unauthorized();
  return NextResponse.json(
    { account: session(req)?.account ?? null },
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
    if (action === "captcha") {
      const { token, image } = (
        await upstream("user/sms/captcha?purpose=login")
      ).data;
      return NextResponse.json({ token, image });
    }
    if (action === "send") {
      await upstream("user/sms/code", {
        phone,
        purpose: "login",
        captcha_token,
        captcha_code,
      });
      return NextResponse.json({ sent: true });
    }
    const result =
      action === "sms"
        ? await upstream("user/sms/login", { phone, code })
        : action === "2fa"
          ? await upstream("user/login/2fa", { flow_token, code })
          : action === "login"
            ? await upstream("user/login", { username, password })
            : null;
    if (!result) return unauthorized();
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
    return NextResponse.json(
      {
        error:
          e instanceof AuthError ? e.message : "无法连接燃点 AI，请稍后重试",
      },
      { status: 400 },
    );
  }
}
