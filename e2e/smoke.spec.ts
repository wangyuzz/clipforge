import { test, expect } from "@playwright/test";

test.describe("冒烟测试", () => {
  test.use({ locale: "zh-CN" });

  test("首页将模板和直接创作放在同一工作区", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("textbox", { name: "文字主题" })).toBeVisible();
    await expect(page.getByRole("button", { name: "灵感模板" })).toBeVisible();
    await expect(page.locator('nav a[aria-current="page"]')).toHaveText("开始创作");
    await expect(page.locator('nav a[href="/project/clone"]')).toBeVisible();
    await expect(page.locator('img[src*="tissue-reference-strip"]')).toHaveCount(0);
  });

  test("搜索类目、键盘收藏和做同款不会丢失草稿", async ({ page }) => {
    const catalog = page.waitForResponse((response) => response.url().endsWith("/api/templates"));
    await page.goto("/start");
    await catalog;
    const draft = page.getByRole("textbox", { name: "文字主题" });
    await draft.fill("夏日旅行穿搭");
    await page.getByRole("searchbox").fill("跨境电商");
    const card = page.locator("article").first();
    await card.getByRole("button", { name: "收藏模板" }).press("Space");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.getByRole("button", { name: "我的收藏" }).click();
    await expect(page.locator("article")).toHaveCount(1);
    await card.getByRole("button").first().click();
    await page.getByRole("button", { name: "做同款" }).click();
    await page.getByRole("button", { name: "返回模板" }).click();
    await expect(draft).toHaveValue("夏日旅行穿搭");
    await expect(page.locator("article")).toHaveCount(1);
  });

  test("商品库页面可以加载", async ({ page }) => {
    await page.goto("/products");
    await expect(page.locator("text=商品库")).toBeVisible();
  });

  test("新建项目流程可以到达表单", async ({ page }) => {
    await page.goto("/project/new");
    await expect(page.locator("text=商品图片")).toBeVisible();
    await expect(page.locator("text=商品名称")).toBeVisible();
    await expect(page.locator("text=视频模式")).toBeVisible();
  });

  test("设置页可以切换 Tab", async ({ page }) => {
    await page.goto("/settings");
    await expect(page.locator("text=AI 平台")).toBeVisible();
    await page.click("text=出镜人物");
    await expect(page.locator("text=添加出镜人物")).toBeVisible();
    await page.click("text=品牌设置");
    await expect(page.locator("text=店铺名称")).toBeVisible();
  });

  test("批量出片页面可以加载", async ({ page }) => {
    await page.goto("/batch");
    await expect(page.locator("text=批量出片")).toBeVisible();
  });
});

test.describe("手机创作", () => {
  test.use({ locale: "zh-CN", viewport: { width: 390, height: 844 }, hasTouch: true });

  test("分类横滑、全屏预览、替换素材与逐级返回", async ({ page }) => {
    await page.goto("/start");
    const shelf = page.getByRole("region", { name: "带货模板" });
    await expect(shelf.getByRole("button", { name: "超吸水" })).toBeVisible();
    expect(await shelf.locator("article").first().evaluate((card) => {
      const rail = card.parentElement!;
      return rail.scrollWidth > rail.clientWidth;
    })).toBe(true);
    await shelf.getByRole("button", { name: "超吸水" }).tap();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    expect(await dialog.boundingBox()).toMatchObject({ x: 0, y: 0, width: 390, height: 844 });
    await dialog.getByRole("button", { name: "播放样片" }).tap();
    await expect.poll(() => dialog.locator("video").evaluate((video) => video.currentTime)).toBeGreaterThan(0);
    await dialog.getByRole("button", { name: "收藏模板" }).tap();
    await dialog.getByRole("button", { name: "做同款" }).tap();
    const remove = dialog.getByRole("button", { name: "移除图片" });
    await expect(remove).toHaveCount(3);
    await remove.first().tap();
    await expect(remove).toHaveCount(2);
    await dialog.locator('input[accept^="image/"]').first().setInputFiles("public/randian-logo.png");
    await expect(remove).toHaveCount(3);
    await dialog.getByLabel("清晰度").selectOption("720p");
    await expect(dialog.getByLabel("清晰度")).toHaveValue("720p");
    await page.goBack();
    await expect(dialog.getByRole("button", { name: "取消收藏" })).toBeVisible();
    await dialog.getByRole("button", { name: "返回" }).tap();
    await expect(dialog).toHaveCount(0);
    await page.getByRole("button", { name: "我的", exact: true }).tap();
    await page.getByRole("button", { name: "我的收藏" }).tap();
    await expect(page.locator("article")).toHaveCount(1);
  });

  test("使用当前燃点令牌的模型，生成请求保留用户选定的 ID", async ({ page }) => {
    let selected = 0;
    await page.route("**/api/randian", route => {
      if (route.request().method() === "POST") {
        const body = route.request().postDataJSON();
        selected = body.action === "login" ? 1 : Number(body.id);
      }
      return route.fulfill({ json: { account: selected ? {
        name: "测试账号", selected, fallback: false,
        tokens: [{ id: 1, name: "日常" }, { id: 2, name: "视频" }],
        catalog: selected === 1
          ? { text: ["glm-5.3"], image: [], video: [], audio: [] }
          : { text: ["deepseek-v4-flash", "glm-5.3"], image: ["qwen-image-3.0"],
              video: ["doubao-seedance-2-5", "kling-4.0", "magi-2"], audio: ["seed-tts-2.0"] },
      } : null } });
    });
    await page.route("**/api/project", route => route.fulfill({
      json: route.request().method() === "GET" ? [] : { id: "test-project" },
    }));
    await page.route("**/api/project/test-project", route => route.fulfill({ json: {} }));
    await page.route("**/api/upload", route => route.fulfill({ json: { paths: ["/api/files/test.jpg"] } }));
    await page.route("**/api/ai/video", route => route.fulfill({ json: { url: "/examples/sample-tissue.mp4" } }));

    await page.goto("/start");
    await page.getByRole("button", { name: "选模型" }).tap();
    const dialog = page.getByRole("dialog");
    await dialog.getByPlaceholder("输入燃点账号").fill("demo");
    await dialog.getByPlaceholder("输入密码").fill("mock-only");
    await dialog.getByRole("button", { name: "登录燃点 AI" }).tap();
    const video = dialog.getByLabel("视频模型", { exact: true });
    await expect(video).toBeDisabled();
    await dialog.getByLabel("平台令牌").selectOption("2");
    await video.selectOption("kling-4.0");
    await dialog.getByRole("button", { name: "完成" }).tap();
    await page.getByRole("button", { name: "超吸水" }).tap();
    await dialog.getByRole("button", { name: "做同款" }).tap();
    await expect(dialog.getByLabel("同款视频模型")).toHaveValue("kling-4.0");
    const sent = page.waitForRequest(req => req.url().endsWith("/api/ai/video"));
    await dialog.getByRole("button", { name: "生成", exact: true }).tap();
    expect((await sent).postDataJSON()).toMatchObject({
      provider: "randian", model: "kling-4.0", apiKey: "session-2",
    });
  });

  test("从首页开始创作，返回后保留已输入的主题", async ({ page }) => {
    await page.goto("/");
    const start = page.getByRole("button", { name: "开始创作" });
    await start.tap();
    const input = page.getByRole("textbox", { name: "文字主题" });
    await input.fill("早晨的第一杯咖啡");
    await page.getByRole("button", { name: "返回" }).tap();
    await start.tap();
    await expect(input).toHaveValue("早晨的第一杯咖啡");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  });
});
