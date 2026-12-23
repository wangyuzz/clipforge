import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { RandianAccount } from "@/components/randian-account";

it("submits the visible login button through password, 2FA and SMS flows", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const requests: Record<string, string>[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    expect(url).toBe("/api/randian");
    const body = JSON.parse(String(init.body));
    requests.push(body);
    if (body.action === "login") return Response.json({ flow: "challenge" });
    if (body.action === "captcha")
      return Response.json({ token: "captcha", image: "test" });
    if (body.action === "send") return Response.json({ sent: true });
    if (body.action === "sms")
      return Response.json({ retryAfter: 60 }, { status: 429 });
    return Response.json({ error: "验证码无效" }, { status: 400 });
  });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  function fill(name: string, value: string) {
    container.querySelector<HTMLInputElement>(
      "input[name=" + name + "]",
    )!.value = value;
  }
  async function click(label: string) {
    const button = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent === label,
    );
    expect(button).toBeDefined();
    await act(async () => {
      button!.click();
    });
  }
  try {
    await act(async () => {
      root.render(createElement(RandianAccount));
    });
    fill("username", "demo");
    fill("password", "mock-password");
    await click("登录燃点 AI");
    expect(requests[0]).toMatchObject({
      action: "login",
      username: "demo",
      password: "mock-password",
    });
    fill("code", "123456");
    await click("登录燃点 AI");
    expect(requests[1]).toMatchObject({
      action: "2fa",
      flow_token: "challenge",
      code: "123456",
    });
    expect(container.textContent).toContain("验证码无效");
    await click("返回账号登录");
    await click("短信登录");
    fill("phone", "12345678901");
    fill("captcha_code", "abcd");
    await click("发送短信验证码");
    expect(requests[3]).toMatchObject({
      action: "send",
      captcha_token: "captcha",
      captcha_code: "abcd",
    });
    fill("code", "654321");
    await click("登录燃点 AI");
    expect(requests[4]).toMatchObject({ action: "sms", code: "654321" });
    expect(container.textContent).toContain("请在 60 秒后重试");
    await click("请稍后重试");
    expect(requests).toHaveLength(5);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
