/**
 * Commerce Inspiration Plaza & One-Click "Make Same Style" (做同款) R2V Template Engine.
 *
 * Models a visual e-commerce template gallery (9 vertical categories, 36 curated
 * templates with named replaceable reference slots + custom user templates + optional
 * remote feed) and compiles deterministic multi-reference prompts for Seedance 2.0/2.5,
 * Wan 3.0, MiniMax H3, and Kling R2V models.
 *
 * Pure module (no I/O): safe to import from both Next.js client pages and API routes.
 */

export type InspirationCategoryId =
  | "hot"
  | "remix"
  | "drama"
  | "commerce"
  | "womenswear"
  | "menswear"
  | "beauty"
  | "store_visit"
  | "crossborder";

export type TemplateResolution = "480p" | "720p" | "768p" | "1080p" | "1440p" | "2k" | "4k";
export type TemplateAspectRatio = "9:16" | "16:9" | "3:4" | "1:1";
export type TemplateSlotRole =
  | "actor_identity"
  | "actor_secondary"
  | "product_hero"
  | "scene_anchor";

export interface InspirationCategory {
  id: InspirationCategoryId;
  title: string;
  titleEn: string;
  badge?: string;
  accent: string;
}

export interface TemplateAssetSlot {
  /** Machine key referenced as {{key}} inside promptTemplate */
  key: string;
  /** Chinese label displayed on the slot card (e.g. "男主", "卫生巾/吸水产品（小件）") */
  label: string;
  /** English label */
  labelEn: string;
  role: TemplateSlotRole;
  required: boolean;
  hint: string;
  hintEn: string;
  /** Optional default reference image URL (local /examples/... or https://...) */
  defaultImageUrl?: string;
}

export interface InspirationTemplate {
  id: string;
  category: InspirationCategoryId;
  title: string;
  titleEn: string;
  subtitle: string;
  subtitleEn: string;
  tags: string[];
  tagsEn: string[];
  durationSec: number;
  aspectRatio: TemplateAspectRatio;
  defaultResolution: TemplateResolution;
  /** Visual poster gradient palette used when coverUrl is absent or fails to load */
  posterPalette: [string, string, string];
  posterEmoji: string;
  /** Optional real cover image URL */
  coverUrl?: string;
  /** Optional playable reference video URL (local /examples/... or /api/files/... or https://...) */
  previewVideoUrl?: string;
  /** Structured R2V prompt with {{slotKey}} placeholders */
  promptTemplate: string;
  /** Short shot-by-shot breakdown shown in the preview modal */
  beatOutline: string[];
  slots: TemplateAssetSlot[];
  /** Suggested script style when handing off to the full storyboard pipeline */
  fallbackStyleType?: string;
  sourceAttribution?: string;
  /** True for user-created / imported templates */
  custom?: boolean;
  createdAt?: number;
}

export interface SlotBinding {
  key: string;
  label: string;
  role: TemplateSlotRole;
  imageUrl: string;
}

export interface CompiledTemplatePrompt {
  prompt: string;
  referenceImageUrls: string[];
  referenceVideoUrls: string[];
  boundSlots: Array<{ index: number; key: string; label: string; imageUrl: string }>;
}

export const INSPIRATION_CATEGORIES: readonly InspirationCategory[] = [
  { id: "hot", title: "爆款带货视频", titleEn: "Trending Commerce", badge: "🔥", accent: "#e85d3f" },
  { id: "remix", title: "带货模板", titleEn: "Viral Remix", accent: "#2ab595" },
  { id: "drama", title: "AI剧情带货", titleEn: "AI Drama Ads", accent: "#c77d3e" },
  { id: "commerce", title: "AI带货视频", titleEn: "AI Commerce", accent: "#5078c8" },
  { id: "womenswear", title: "AI女装带货", titleEn: "Womenswear", accent: "#c96a8e" },
  { id: "menswear", title: "AI男装带货", titleEn: "Menswear", accent: "#4b6b88" },
  { id: "beauty", title: "AI美妆带货", titleEn: "Beauty & Skincare", accent: "#b778a8" },
  { id: "store_visit", title: "AI探店视频", titleEn: "Store Visits", accent: "#d48a3a" },
  { id: "crossborder", title: "AI跨境电商", titleEn: "Cross-Border UGC", accent: "#4e8c6f" },
] as const;

export const INSPIRATION_CATEGORY_IDS = new Set<string>(
  INSPIRATION_CATEGORIES.map((c) => c.id),
);

const RAW_BUILTIN_INSPIRATION_TEMPLATES: readonly InspirationTemplate[] = [
  // ── 1. 🔥 爆款带货视频 (hot) ──────────────────────────────────────────────
  {
    id: "hot-trunk-haul",
    category: "hot",
    title: "后备箱闺蜜惊呼",
    titleEn: "Trunk Bulk Haul UGC",
    subtitle: "停车场掀开塞满囤货的后备箱+闺蜜惊呼质疑→拆袋验货种草",
    subtitleEn: "Handheld parking-lot car-trunk haul reveal with real unboxing check",
    tags: ["去AI味实拍", "囤货爆款", "手机随手拍", "居家日用"],
    tagsEn: ["Raw UGC", "Bulk Haul", "Handheld", "Home"],
    durationSec: 12,
    aspectRatio: "9:16",
    defaultResolution: "720p",
    posterPalette: ["#334155", "#64748b", "#cbd5e1"],
    posterEmoji: "🚗",
    promptTemplate:
      "真实 iPhone 手持竖屏随手拍质感，小区露天停车场自然阴天日光下。{{host}} 素颜清爽穿搭，一把掀开塞满整箱囤货的轿车后备箱，笑着回怼画外闺蜜质疑，双手自然托稳 {{product}} 底边与侧边（真实承重、位于胸前不遮挡眼睛和嘴巴），现场拆封举近镜头展示厚实细节与质感。自然户外微风与拆箱沙沙声真实，保留毛孔与手持呼吸微晃。",
    beatOutline: [
      "0-4s 手持推进掀开塞满整箱好物的后备箱，制造强视觉冲击",
      "4-8s 主角笑着抱起商品双手承重展示，现场拆封验货",
      "8-12s 凑近镜头拉扯/展示质地细节，自然引导下单",
    ],
    slots: [
      {
        key: "host",
        label: "出镜素人/博主",
        labelEn: "UGC Creator",
        role: "actor_identity",
        required: false,
        hint: "可选，上传真实生活照或留空使用默认素颜居家女生",
        hintEn: "Optional portrait; leave blank for natural everyday creator",
      },
      {
        key: "product",
        label: "囤货/日用/零食商品",
        labelEn: "Featured Product",
        role: "product_hero",
        required: true,
        hint: "上传清晰的商品主体实拍图",
        hintEn: "Upload a clear photo of your product",
      },
    ],
    fallbackStyleType: "pain_point",
    sourceAttribution: "realistic-ugc-video",
  },
  {
    id: "hot-warehouse-direct",
    category: "hot",
    title: "源头仓库直发",
    titleEn: "Source Warehouse Dispatch",
    subtitle: "发货台边装冷链/快递箱边拆盒验货，专治白牌与生鲜信任痛点",
    subtitleEn: "Real packing-table warehouse inspection shot that builds instant buyer trust",
    tags: ["源头直发", "生鲜白牌", "信任背书", "纪实实拍"],
    tagsEn: ["Factory Direct", "Fresh Food", "Trust Proof", "Documentary"],
    durationSec: 12,
    aspectRatio: "9:16",
    defaultResolution: "720p",
    posterPalette: ["#0f172a", "#1e3a5f", "#dc2626"],
    posterEmoji: "📦",
    promptTemplate:
      "真实手机竖屏手持纪实画质，明亮宽敞的源头打包发货仓库，背景堆满冷链泡沫箱与忙碌打包人员。前景打包台前，{{host}} 穿着整洁工装将 {{product}} 装入发货箱，随即停手用双手自然托稳商品举到胸前凑近镜头（真实承重、不遮挡脸部眼嘴），现场打开包装特写展示饱满新鲜的实物细节，最后自然微笑点头示意满仓现发。真实仓库环境音与开盒声清晰自然。",
    beatOutline: [
      "0-4s 仓库打包台实景，利落装箱建立源头直发信任感",
      "4-8s 双手托起商品凑近镜头，开盒微距验货展示新鲜与分量",
      "8-12s 真诚微笑点头收尾，背景带出满仓现发实景",
    ],
    slots: [
      {
        key: "host",
        label: "仓库发货员/老板",
        labelEn: "Warehouse Staff / Owner",
        role: "actor_identity",
        required: false,
        hint: "可选，上传真实人像或留空使用默认仓库发货大姐",
        hintEn: "Optional portrait; leave blank for warehouse staff",
      },
      {
        key: "product",
        label: "生鲜/白牌/源头好物",
        labelEn: "Product",
        role: "product_hero",
        required: true,
        hint: "上传清晰的实物或礼盒照片",
        hintEn: "Upload a clear photo of your product",
      },
    ],
    fallbackStyleType: "talking_head",
    sourceAttribution: "realistic-ugc-video",
  },
  {
    id: "hot-fresh-apple",
    category: "hot",
    title: "苹果",
    titleEn: "Orchard Fresh Apples",
    subtitle: "商超/果园直拍实测，切开爆汁特写+真实口碑种草",
    subtitleEn: "Supermarket & orchard live demo with crisp bite close-up",
    tags: ["生鲜水果", "产地直发", "爆款带货", "实拍质感"],
    tagsEn: ["Fresh Food", "Origin Direct", "Viral", "Real Shot"],
    durationSec: 12,
    aspectRatio: "9:16",
    defaultResolution: "720p",
    posterPalette: ["#7f1d1d", "#b91c1c", "#f59e0b"],
    posterEmoji: "🍎",
    promptTemplate:
      "真实手机竖屏探访视角，明亮商超鲜果货架前，{{host}} 穿着整洁工作服热情拿起 {{product}} 靠近镜头展示果面光泽，随即特写咔嚓咬开或对半切开展现饱满汁水与清脆质感，最后举起商品自然微笑推荐。画面自然日光写实，手持呼吸感，环境人声与清脆咀嚼音效真实。",
    beatOutline: [
      "0-3s 货架前热情拿起商品拉近镜头，抓人停留",
      "3-8s 怼脸特写展示色泽、切面汁水与脆度",
      "8-12s 真诚试吃表情+举起商品引导下单",
    ],
    slots: [
      {
        key: "host",
        label: "出镜达人/店主",
        labelEn: "Host / Seller",
        role: "actor_identity",
        required: false,
        hint: "可选，上传人物正面照或留空由 AI 生成真实素人",
        hintEn: "Optional portrait photo; leave blank for AI realistic seller",
      },
      {
        key: "product",
        label: "水果/生鲜商品",
        labelEn: "Fresh Product",
        role: "product_hero",
        required: true,
        hint: "上传清晰的商品主体实拍图",
        hintEn: "Upload a clear photo of the product",
      },
    ],
    fallbackStyleType: "talking_head",
    sourceAttribution: "liangdabiao/make-prompt-seedance2",
  },
  {
    id: "hot-color-palette",
    category: "hot",
    title: "配色展示",
    titleEn: "Color Palette OOTD",
    subtitle: "穿搭展示+右侧三色卡依次浮现+转身秀版型，高点击率女装/针织单品爆款模板",
    subtitleEn: "Outfit showcase with 3 floating color-swatch cards & turn-around fit reveal",
    tags: ["服饰穿搭", "配色展示", "爆款带货", "种草"],
    tagsEn: ["Fashion", "Color Swatch", "Viral", "Seeding"],
    durationSec: 10,
    aspectRatio: "9:16",
    defaultResolution: "720p",
    posterPalette: ["#4c3a4f", "#8e6c88", "#c8d9b8"],
    posterEmoji: "🎨",
    promptTemplate:
      "柔和明亮现代室内客厅自然光，固定中景 9:16 竖屏实拍。{{model}} 穿着 {{product}} 面向镜头自然微笑展示穿搭上身效果，随后画面右侧依次轻盈浮现三张柔和同色系配色卡片（如浅粉、米白、浅绿，纯色无文字），接着 {{model}} 优雅慢转身展示背部剪裁、版型与面料垂坠纹理。服装配色与参考图高度一致，配轻快清新的时尚背景音乐，全程无字幕无水印。",
    beatOutline: [
      "0-3s 温馨室内自然光开场，正面展示穿搭上身比例与配色",
      "3-7s 右侧依次浮现三张同款配色色卡，轻整理衣领衣摆强化多色可选",
      "7-10s 优雅慢转身 360° 秀出修身版型与针织/面料垂感",
    ],
    slots: [
      {
        key: "model",
        label: "出镜模特",
        labelEn: "Model",
        role: "actor_identity",
        required: false,
        hint: "上传模特正面半身或全身照（留空则沿用默认风格）",
        hintEn: "Upload a front photo of the model",
      },
      {
        key: "product",
        label: "服饰/配色单品",
        labelEn: "Apparel / Item",
        role: "product_hero",
        required: true,
        hint: "上传需要展示配色的开衫、连衣裙或上衣单品图",
        hintEn: "Upload the garment or item image",
      },
    ],
    fallbackStyleType: "scenario",
    sourceAttribution: "片小二",
  },
  {
    id: "hot-wardrobe-carry",
    category: "hot",
    title: "衣柜",
    titleEn: "Extreme Durability Carry",
    subtitle: "夸张动作片大片感！硬核搬运反差秀家具/大件承重质量",
    subtitleEn: "Action-movie contrast showing ultra-solid furniture build",
    tags: ["家居大件", "硬核反差", "搞笑吸睛", "爆款带货"],
    tagsEn: ["Furniture", "Action Contrast", "Comedy Hook", "Viral"],
    durationSec: 12,
    aspectRatio: "9:16",
    defaultResolution: "480p",
    posterPalette: ["#3b2f2f", "#78533a", "#d9a066"],
    posterEmoji: "🪵",
    promptTemplate:
      "电影级动作大片写实质感，漫天尘土与逆光环境。{{hero}} 身穿战术装备咬紧牙关，单肩稳稳扛起巨大的 {{product}} 在沙地奔跑前行，镜头低机位跟拍突出强烈反差与震撼张力，最后稳稳落地特写展示商品完好无损的材质与结构细节。",
    beatOutline: [
      "0-4s 低机位大片跟拍，硬汉扛着大件冲锋制造黄金 3 秒反差",
      "4-9s 疾跑急停稳稳放下，尘土飞扬却纹丝不动",
      "9-12s 推近特写展示材质结构与承重细节",
    ],
    slots: [
      {
        key: "hero",
        label: "硬汉主角",
        labelEn: "Action Hero",
        role: "actor_identity",
        required: false,
        hint: "可选，上传人物参考图",
        hintEn: "Optional character portrait",
      },
      {
        key: "product",
        label: "衣柜/大件家具或箱包",
        labelEn: "Bulky Product",
        role: "product_hero",
        required: true,
        hint: "上传衣柜、行李箱、家电等商品图",
        hintEn: "Upload furniture, luggage, or appliance photo",
      },
    ],
    fallbackStyleType: "drama",
    sourceAttribution: "片小二",
  },
  {
    id: "hot-street-encounter",
    category: "hot",
    title: "街头偶遇",
    titleEn: "Street Style Encounter",
    subtitle: "欧式街拍回头抓拍感，适合包包、大衣、墨镜、配饰带货",
    subtitleEn: "Candid European street-style walk-by for bags and coats",
    tags: ["时尚街拍", "包袋配饰", "高级感", "爆款带货"],
    tagsEn: ["Street Style", "Bags", "Editorial", "Viral"],
    durationSec: 10,
    aspectRatio: "9:16",
    defaultResolution: "720p",
    posterPalette: ["#27272a", "#52525b", "#a1887f"],
    posterEmoji: "👜",
    promptTemplate:
      "欧洲古典米色石墙街道自然光，路人抓拍手持跟拍视角。{{model}} 穿着利落简约通勤穿搭从容走过，肩背/手持 {{product}}，随步伐微微回眸看向镜头，镜头平滑侧跟并推进至商品皮质与五金光泽特写，高级松弛感杂志大片氛围。",
    beatOutline: [
      "0-3s 街角抓拍入画，松弛走路姿态自带氛围感",
      "3-7s 侧身回眸+自然摆动展示单品上身比例",
      "7-10s 顺滑推近定格单品材质细节",
    ],
    slots: [
      {
        key: "model",
        label: "街拍达人",
        labelEn: "Street Model",
        role: "actor_identity",
        required: false,
        hint: "可选，上传模特参考图",
        hintEn: "Optional model reference",
      },
      {
        key: "product",
        label: "包袋/外套/配饰",
        labelEn: "Bag / Accessory",
        role: "product_hero",
        required: true,
        hint: "上传清晰商品图",
        hintEn: "Upload clear product photo",
      },
    ],
    fallbackStyleType: "scenario",
    sourceAttribution: "片小二",
  },

  // ── 2. 带货模版 (remix) ───────────────────────────────────────────────────
  {
    id: "remix-super-absorbent",
    category: "remix",
    title: "超吸水",
    titleEn: "Super Absorbent Twist",
    subtitle: "湖边夸张惊讶开场+整杯水实测秒吸不滴漏+竖大拇指收尾，适配卫生巾/纸巾/抹布",
    subtitleEn: "Viral lakeside surprise opener + full-glass instant zero-leak absorption proof",
    tags: ["产品展示", "短剧带货", "日用品", "通用", "搞笑反转"],
    tagsEn: ["Product Showcase", "Short Drama", "Daily Goods", "Universal", "Comedy Twist"],
    durationSec: 15,
    aspectRatio: "9:16",
    defaultResolution: "720p",
    posterPalette: ["#0f4c75", "#1b6ca8", "#3fc1c9"],
    posterEmoji: "💧",
    promptTemplate:
      "写实短剧搞笑反转实测风格，15秒紧凑三幕结构，阳光湖畔自然实拍光影。开场 {{male_lead}} 对着镜头瞪大双眼、张嘴夸张惊讶并说出悬念开场台词（如有搭档 {{female_lead}} 可在一旁自然配合出镜）；中段镜头切至桌面近景特写，一整杯透明清水直接倾倒在 {{product}} 表面，水流瞬间被牢牢吸收锁住、完全不渗不滴漏，展现肉眼可见的超强吸水实测效果；结尾切回 {{male_lead}} 瞪大眼睛满脸不可思议、冲镜头高高竖起大拇指赞叹并说出收尾种草台词。全程人物五官服装与参考图高度一致，商品外观严禁变形，无字幕无水印。",
    beatOutline: [
      "0-4s 湖边夸张惊讶开场+悬念中文口播，前 3 秒瞬间拉住停留",
      "4-10s 整杯清水实测倒在产品表面，秒吸锁水不滴漏强视觉证明",
      "10-15s 男主瞪眼竖大拇指惊叹赞美+干爽特写强势转化",
    ],
    slots: [
      {
        key: "male_lead",
        label: "男主",
        labelEn: "Male Lead",
        role: "actor_identity",
        required: false,
        hint: "上传男主正面照或三视图（留空则由 AI 生成）",
        hintEn: "Upload male actor turnaround/portrait (optional)",
      },
      {
        key: "female_lead",
        label: "女主",
        labelEn: "Female Lead",
        role: "actor_secondary",
        required: false,
        hint: "可选，上传搭档人物照（如单人出镜可点 × 移除）",
        hintEn: "Optional co-host portrait (click × for solo lead)",
      },
      {
        key: "product",
        label: "卫生巾/吸水产品（小件）",
        labelEn: "Absorbent Product (Small)",
        role: "product_hero",
        required: true,
        hint: "上传卫生巾、纸巾、干发帽、海绵拖把等吸水商品图",
        hintEn: "Upload pad, tissue, towel, or absorbent product photo",
      },
    ],
    fallbackStyleType: "drama",
    sourceAttribution: "片小二",
  },
  {
    id: "remix-tsunami-coming",
    category: "remix",
    title: "海啸来袭",
    titleEn: "Tsunami Incoming",
    subtitle: "海滩淡定喝饮品对比遮天巨浪逼近，结尾化作水花笑着举杯，适配饮品/防晒/户外单品",
    subtitleEn: "Calm beach sip vs giant wave turning into sparkling spray & joyful toast",
    tags: ["创意反转", "饮品防晒", "视觉奇观", "带货模版"],
    tagsEn: ["Visual Twist", "Drinks & SPF", "Spectacle", "Remix"],
    durationSec: 15,
    aspectRatio: "9:16",
    defaultResolution: "720p",
    posterPalette: ["#164e63", "#0e7490", "#d97706"],
    posterEmoji: "🌊",
    promptTemplate:
      "电影级阳光棕榈沙滩实拍，15秒震撼反转结构。两位好友 {{actor_a}} 和 {{actor_b}} 惬意坐在海滩野餐垫上笑着聊天、手里拿着 {{product}}；中段身后碧蓝海面突然掀起遮天蔽日的巨浪缓缓逼近，而两人依旧淡定享受 {{product}} 形成强烈幽默反差；结尾巨浪在两人身后轰然化作漫天晶莹清凉的水花洒落，阳光闪烁，两人开怀大笑高举 {{product}} 碰杯定格。人物表情自然、商品外观清晰保真，配海浪与轻快夏日音效，全程无字幕无水印。",
    beatOutline: [
      "0-5s 阳光棕榈沙滩淡定野餐闲聊，自然露出手中饮品/单品",
      "5-10s 身后遮天巨浪逼近与两人淡定自若形成极致视觉反差",
      "10-15s 巨浪化作漫天清凉水花洒落，两人大笑举杯/展示商品定格",
    ],
    slots: [
      {
        key: "actor_a",
        label: "主角 A",
        labelEn: "Lead A",
        role: "actor_identity",
        required: false,
        hint: "可选，上传人物参考图",
        hintEn: "Optional character photo",
      },
      {
        key: "actor_b",
        label: "主角 B",
        labelEn: "Lead B",
        role: "actor_secondary",
        required: false,
        hint: "可选，上传第二位人物参考图",
        hintEn: "Optional second character photo",
      },
      {
        key: "product",
        label: "饮品/防晒/户外单品",
        labelEn: "Product",
        role: "product_hero",
        required: true,
        hint: "上传饮料、果汁、防晒霜、户外单品图",
        hintEn: "Upload drink, sunscreen, or outdoor gear photo",
      },
    ],
    fallbackStyleType: "drama",
    sourceAttribution: "片小二",
  },
  {
    id: "remix-turn-the-tide",
    category: "remix",
    title: "力挽狂澜护航",
    titleEn: "Save the Day Shield",
    subtitle: "海风/暴雨场景强力守护，凸显产品防漏、防晒、锁妆或耐用卖点",
    subtitleEn: "Heroic protection moment for leak-proof, SPF, or waterproof gear",
    tags: ["功能实测", "强反差", "护航防漏", "带货模版"],
    tagsEn: ["Function Test", "Contrast", "Protection", "Remix"],
    durationSec: 12,
    aspectRatio: "9:16",
    defaultResolution: "480p",
    posterPalette: ["#1e3a5f", "#3b82f6", "#e2e8f0"],
    posterEmoji: "🛡️",
    promptTemplate:
      "海景露台轻纱随风剧烈飘动，电影级写实光影。{{lead}} 身穿清爽运动装束背身转头，从容亮出 {{product}}，面对迎面扑来的水雾与狂风丝毫不乱，形成无形防护屏障般的干爽体验，镜头环绕推进到商品本体，清晰展示包装细节与轻盈质感。",
    beatOutline: [
      "0-3s 飘动白纱与海风营造紧张氛围",
      "3-8s 主角利落转身亮出产品化解狼狈瞬间",
      "8-12s 干爽特写+商品定帧展示",
    ],
    slots: [
      {
        key: "lead",
        label: "出镜主角",
        labelEn: "Heroine / Lead",
        role: "actor_identity",
        required: false,
        hint: "可选，上传主角参考图",
        hintEn: "Optional lead portrait",
      },
      {
        key: "product",
        label: "防护/护理/户外商品",
        labelEn: "Product",
        role: "product_hero",
        required: true,
        hint: "上传需要突出防护力的商品图",
        hintEn: "Upload product image",
      },
    ],
    fallbackStyleType: "pain-point",
    sourceAttribution: "片小二",
  },
  {
    id: "remix-louvre-down-jacket",
    category: "remix",
    title: "卢浮宫名画穿羽绒",
    titleEn: "Louvre Painting Puffer",
    subtitle: "名画人物冻得发抖→穿上你的羽绒服/保暖神器瞬间回暖，自带爆款传播力",
    subtitleEn: "Classic museum portrait shivering until warmed by your puffer",
    tags: ["脑洞创意", "秋冬服饰", "保暖神器", "带货模版"],
    tagsEn: ["Creative Hook", "Winter Wear", "Viral Meme", "Remix"],
    durationSec: 12,
    aspectRatio: "9:16",
    defaultResolution: "480p",
    posterPalette: ["#1e293b", "#475569", "#92400e"],
    posterEmoji: "🧥",
    promptTemplate:
      "博物馆古典油画质感与写实3D光影巧妙融合。古典名画中的人物一开始冻得脸色发青、口吐白雾瑟瑟发抖，突然一只手递入 {{product}} 穿在名画人物身上，瞬间画面暖金光晕洒满，人物脸色红润露出满意温暖微笑，镜头推进特写展现 {{product}} 的蓬松质感、车线工艺与面料细节。",
    beatOutline: [
      "0-4s 名画人物冻得口吐白雾，强视觉冲击钩住停留",
      "4-8s 穿上你的保暖单品，画面瞬间转为温暖金光",
      "8-12s 推近展示服饰蓬松版型与核心卖点",
    ],
    slots: [
      {
        key: "product",
        label: "羽绒服/围巾/保暖神器",
        labelEn: "Winter Product",
        role: "product_hero",
        required: true,
        hint: "上传羽绒服、棉服、暖风机、保温杯等保暖商品图",
        hintEn: "Upload puffer jacket, scarf, or winter item photo",
      },
    ],
    fallbackStyleType: "drama",
    sourceAttribution: "片小二",
  },

  // ── 3. AI剧情带货 (drama) ─────────────────────────────────────────────────
  {
    id: "drama-alien-science",
    category: "drama",
    title: "外星人科普带货",
    titleEn: "Alien Science Explainer",
    subtitle: "高维外星来客全息微距揭秘商品原理→收回超能力由地球人亲手真香验证",
    subtitleEn: "Friendly alien uses holographic macro reveal so the human tests and loves the product",
    tags: ["外星人科普", "硬核原理", "创意反转", "吸睛爆款"],
    tagsEn: ["Alien Sci-Fi", "Explainer", "Viral Hook", "Creative"],
    durationSec: 12,
    aspectRatio: "9:16",
    defaultResolution: "720p",
    posterPalette: ["#0f172a", "#1d4ed8", "#38bdf8"],
    posterEmoji: "👽",
    promptTemplate:
      "竖屏 9:16 电影级科幻广告质感短片，冷暖光影强对比。泛银蓝光泽的拟人外星来客与 {{host}} 在主场景展开互动，外星人微笑抬手投射淡蓝全息微距光束揭秘 {{product}} 核心原理；随后可跳切现实踩坑反差案例与商品微距实证特写，再切回主场景收回超能力由主角亲手真香验证并举在胸前自然展示（不遮挡眼睛和嘴）。电影级冷暖调色与轻柔科幻音效真实融合。",
    beatOutline: [
      "开场主场景（s1_main）：外星人冷暖轮廓光下指尖全息扫描引爆悬念，前3秒商品入画",
      "反差案例插播（s2_cutaway）：硬切现实痛点/普通货踩坑场景，主角画外音吐槽对比",
      "视觉冲击实证（s3_macro）：硬切商品微距质地/内部结构/全息扫描特写，直观打消顾虑",
      "回到主场景（s1_main）：收回超能力由地球主角亲手实测真香反转，自然合规促单",
    ],
    slots: [
      {
        key: "host",
        label: "地球主角",
        labelEn: "Human Protagonist",
        role: "actor_identity",
        required: false,
        hint: "可选，上传出镜人物正面照或留空使用默认年轻主角",
        hintEn: "Optional portrait; leave blank for default protagonist",
      },
      {
        key: "product",
        label: "核心商品（功效/科技/美妆佳）",
        labelEn: "Featured Product",
        role: "product_hero",
        required: true,
        hint: "上传清晰的商品正面实拍图",
        hintEn: "Upload a clear front photo of your product",
      },
    ],
    fallbackStyleType: "drama",
    sourceAttribution: "alien-story-skill",
  },
  {
    id: "drama-table-reversal",
    category: "drama",
    title: "餐桌温情反转",
    titleEn: "Family Table Reversal",
    subtitle: "家人起初嫌贵皱眉推开→亲手尝过默默把整盒拉回自己面前真香护食",
    subtitleEn: "Skeptical parent pushes the gift away, tries one bite, then quietly pulls the whole box back",
    tags: ["温情反转", "家庭餐桌", "真香打脸", "食品礼品"],
    tagsEn: ["Heartwarming", "Family Drama", "Reversal", "Food & Gift"],
    durationSec: 12,
    aspectRatio: "9:16",
    defaultResolution: "720p",
    posterPalette: ["#78350f", "#b45309", "#fcd34d"],
    posterEmoji: "🍽️",
    promptTemplate:
      "竖屏 9:16 真实手机直出生活感温情剧情短片，温暖中式家庭原木餐桌旁、窗边柔和自然日光。{{young}} 把 {{product}} 递给对面的 {{elder}}，长辈起初皱眉摆手把商品轻轻往外推开一脸怀疑；随后年轻人拆开实物递过去，长辈半信半疑亲手试吃/试用，眼神渐渐发亮眉头舒展；最后长辈一言不发，伸手把原本推远的商品默默拉回自己身前护住，嘴角藏不住笑意。保留真实毛孔与居家烟火气，拆封动作声自然。",
    beatOutline: [
      "0-4s 餐桌递上商品，长辈皱眉嫌贵直接把东西往外推开制造冲突",
      "4-8s 现场拆开亲手验证/试吃，长辈微表情由怀疑转为惊艳",
      "8-12s 一言不发把原本推远的商品默默拉回自己面前真香收尾",
    ],
    slots: [
      {
        key: "elder",
        label: "长辈/质疑方",
        labelEn: "Skeptical Elder",
        role: "actor_identity",
        required: false,
        hint: "可选，上传人物照片或留空使用默认慈祥妈妈",
        hintEn: "Optional portrait; leave blank for default elder",
      },
      {
        key: "young",
        label: "家人/推荐方",
        labelEn: "Family Member",
        role: "actor_secondary",
        required: false,
        hint: "可选，上传第二位人物照片或留空使用默认家人",
        hintEn: "Optional second portrait",
      },
      {
        key: "product",
        label: "零食/食品/居家礼品",
        labelEn: "Featured Product",
        role: "product_hero",
        required: true,
        hint: "上传清晰的商品主体实拍图",
        hintEn: "Upload a clear photo of your product",
      },
    ],
    fallbackStyleType: "reversal",
    sourceAttribution: "product-story-skill",
  },
  {
    id: "drama-palace-bird-nest",
    category: "drama",
    title: "燕窝",
    titleEn: "Imperial Palace Elixir",
    subtitle: "古装宫廷剧质感植入滋补/护肤好物，反差高贵、停留率拉满",
    subtitleEn: "Period-drama palace scene seamlessly featuring wellness gifts",
    tags: ["AI剧情带货", "古风短剧", "滋补礼盒", "高客单"],
    tagsEn: ["AI Drama", "Period Costume", "Wellness", "Premium"],
    durationSec: 15,
    aspectRatio: "9:16",
    defaultResolution: "720p",
    posterPalette: ["#5c2d2d", "#9a4c3b", "#d4af37"],
    posterEmoji: "👑",
    promptTemplate:
      "电影级古装宫廷电视剧实拍质感，柔和自然日光与精致头饰服化道。{{lead}} 身着华贵古装与侍女低声交谈，侍女恭敬捧上 {{product}}，女主轻启礼盒/瓶身，镜头特写晶莹质感与精致包装，女主品尝或试用后气色红润、展露优雅从容神态。古风器乐与细腻对话氛围自然贴合。",
    beatOutline: [
      "0-4s 古装对话抛出保养/状态痛点悬念",
      "4-10s 侍女呈上商品，开盖近景呈现高级质感",
      "10-15s 女主惊艳神态+商品礼盒定格",
    ],
    slots: [
      {
        key: "lead",
        label: "古装女主",
        labelEn: "Palace Lead",
        role: "actor_identity",
        required: false,
        hint: "可选，上传人物面部参考图",
        hintEn: "Optional portrait reference",
      },
      {
        key: "product",
        label: "燕窝/滋补/护肤品",
        labelEn: "Wellness / Gift Product",
        role: "product_hero",
        required: true,
        hint: "上传滋补品、礼盒、精华等商品图",
        hintEn: "Upload product photo",
      },
    ],
    fallbackStyleType: "drama",
    sourceAttribution: "片小二",
  },
  {
    id: "drama-inlaw-tissue",
    category: "drama",
    title: "婆媳纸巾",
    titleEn: "Family Twist: Premium Tissue",
    subtitle: "经典家庭冲突反转！开场灵魂拷问→现场暴力拉扯实测真香打脸",
    subtitleEn: "Classic family argument turned into jaw-dropping product proof",
    tags: ["AI剧情带货", "婆媳反转", "抽纸日用", "高转化"],
    tagsEn: ["AI Drama", "Family Twist", "Tissue & Home", "High CVR"],
    durationSec: 15,
    aspectRatio: "9:16",
    defaultResolution: "480p",
    posterPalette: ["#1f3a4d", "#3d6b82", "#94b8c7"],
    posterEmoji: "🧻",
    coverUrl: "/examples/tissue.png",
    previewVideoUrl: "/examples/sample-tissue.mp4",
    promptTemplate:
      "真实接地气生活短剧风，明亮超市日化区或温馨客厅背景。开场 {{elder}} 皱眉质疑 {{young}} 买贵了，{{young}} 立刻拿出 {{product}} 现场演示厚实柔韧、湿水拉扯不易破的强悍品质；{{elder}} 接过亲手一摸瞬间由怒转喜连连夸赞，最后特写展示 {{product}} 整箱/单包高性价比包装。自然生活化对白节奏与清晰字幕留白。",
    beatOutline: [
      "0-4s 婆婆灵魂拷问制造强冲突，3秒锁住停留",
      "4-10s 儿媳拿商品现场湿水/承重实测，反转打脸",
      "10-15s 婆婆真香抢着囤货+产品包装特写",
    ],
    slots: [
      {
        key: "elder",
        label: "婆婆/长辈角色",
        labelEn: "Elder Character",
        role: "actor_identity",
        required: false,
        hint: "可选，上传人物参考图",
        hintEn: "Optional elder character photo",
      },
      {
        key: "young",
        label: "儿媳/年轻主角",
        labelEn: "Young Lead",
        role: "actor_secondary",
        required: false,
        hint: "可选，上传人物参考图",
        hintEn: "Optional young lead photo",
      },
      {
        key: "product",
        label: "抽纸/日用囤货商品",
        labelEn: "Daily Goods Product",
        role: "product_hero",
        required: true,
        hint: "上传抽纸、洗脸巾、清洁用品等商品图",
        hintEn: "Upload tissue or daily goods image",
        defaultImageUrl: "/examples/tissue.png",
      },
    ],
    fallbackStyleType: "drama",
    sourceAttribution: "片小二",
  },
  {
    id: "drama-family-approval",
    category: "drama",
    title: "靠产品获得认可",
    titleEn: "Winning Elder Approval",
    subtitle: "中式豪门/团圆家宴质感，长辈一见倾心，适配烟酒茶/滋补/数码礼盒",
    subtitleEn: "Warm banquet scene where your gift steals the spotlight",
    tags: ["AI剧情带货", "送礼场景", "家族认可", "礼盒带货"],
    tagsEn: ["AI Drama", "Gifting", "Banquet", "Gift Box"],
    durationSec: 15,
    aspectRatio: "9:16",
    defaultResolution: "720p",
    posterPalette: ["#451a03", "#92400e", "#f59e0b"],
    posterEmoji: "🎁",
    promptTemplate:
      "暖金色烛光中式复古厅堂，电影级暖调景深。{{elder}} 身穿深红唐装原本神色威严，接过晚辈送上的 {{product}} 仔细端详细节后，瞬间眉开眼笑竖起大拇指连连称赞，镜头特写手中所握的 {{product}} 精致质感与高光反射，满堂欢声笑语氛围感拉满。",
    beatOutline: [
      "0-4s 厅堂家宴严肃开场，制造送礼紧张感",
      "4-10s 递上礼盒/单品，长辈眼前一亮细节端详",
      "10-15s 慈祥大笑点赞+产品特写定帧",
    ],
    slots: [
      {
        key: "elder",
        label: "长辈主角",
        labelEn: "Elder Lead",
        role: "actor_identity",
        required: false,
        hint: "可选，上传人物参考图",
        hintEn: "Optional portrait reference",
      },
      {
        key: "product",
        label: "茶叶/酒水/礼盒商品",
        labelEn: "Gift Product",
        role: "product_hero",
        required: true,
        hint: "上传礼盒或主打商品清晰图",
        hintEn: "Upload gift product image",
      },
    ],
    fallbackStyleType: "drama",
    sourceAttribution: "片小二",
  },
  {
    id: "drama-campus-comeback",
    category: "drama",
    title: "全校都笑她",
    titleEn: "Campus Glow-Up Comeback",
    subtitle: "青春校园逆袭剧情，适合洗护、美妆、文具、数码、鞋服年轻向带货",
    subtitleEn: "Youthful campus comeback story for skincare, fashion & gear",
    tags: ["AI剧情带货", "校园逆袭", "年轻群体", "情绪价值"],
    tagsEn: ["AI Drama", "Campus Story", "Gen-Z", "Storytelling"],
    durationSec: 15,
    aspectRatio: "9:16",
    defaultResolution: "720p",
    posterPalette: ["#1e3a8a", "#3b82f6", "#93c5fd"],
    posterEmoji: "🎓",
    promptTemplate:
      "明媚青春校园操场日光实拍质感。{{student}} 身着干净学院风校服，开场略显羞涩低头，随后自信举起手中的 {{product}}，阳光洒在脸庞与瓶身/商品上焕发清新光彩，周围同学投来惊喜羡慕的目光，镜头跟拍主角自信微笑并切至 {{product}} 清晰近景。",
    beatOutline: [
      "0-4s 校园操场群像制造情绪共鸣与好奇",
      "4-10s 亮出同款好物，镜头切换呈现清爽蜕变状态",
      "10-15s 主角自信手持产品特写种草",
    ],
    slots: [
      {
        key: "student",
        label: "校园主角",
        labelEn: "Student Lead",
        role: "actor_identity",
        required: false,
        hint: "可选，上传人物正面图",
        hintEn: "Optional portrait photo",
      },
      {
        key: "product",
        label: "洗护/美妆/校园好物",
        labelEn: "Youth Product",
        role: "product_hero",
        required: true,
        hint: "上传洁面、香水、文具、服饰等商品图",
        hintEn: "Upload product image",
      },
    ],
    fallbackStyleType: "drama",
    sourceAttribution: "片小二",
  },

  // ── 4. AI带货视频 (commerce) ──────────────────────────────────────────────
  {
    id: "commerce-elevator-pose",
    category: "commerce",
    title: "电梯摆拍",
    titleEn: "Elevator Mirror Chic",
    subtitle: "电梯对镜自拍+门开走出秀垂感，10 秒拍出高级通勤穿搭/配饰大片",
    subtitleEn: "Brushed-steel elevator mirror pose + step-out drape walk for chic apparel",
    tags: ["AI带货视频", "电梯摆拍", "氛围感", "服饰配饰"],
    tagsEn: ["AI Commerce", "Elevator Chic", "Vibe", "Apparel"],
    durationSec: 10,
    aspectRatio: "9:16",
    defaultResolution: "720p",
    posterPalette: ["#27272a", "#52525b", "#a1a1aa"],
    posterEmoji: "🪞",
    promptTemplate:
      "拉丝不锈钢现代高级电梯轿厢，冷调都市柔和顶光，10秒时尚穿搭实拍。开场 {{model}} 身穿/搭配 {{product}} 站在电梯镜前自然举起手机对镜摆拍，轻调站姿展示利落上身剪裁；中段电梯门缓缓打开，{{model}} 收起手机从容迈步走出轿厢，镜头平滑侧跟拍出服装下摆随步伐摇曳的高级垂坠质感；结尾回眸自信微笑定格。配时尚轻快都市背景音乐，全程无字幕无水印。",
    beatOutline: [
      "0-4s 金属电梯内对镜自拍定格，都市冷调氛围拉满",
      "4-7s 电梯门缓缓开启，自然走出轿厢展示全身比例与面料垂感",
      "7-10s 走廊迈步侧跟收尾，利落高级感种草",
    ],
    slots: [
      {
        key: "model",
        label: "出镜达人",
        labelEn: "Creator",
        role: "actor_identity",
        required: false,
        hint: "可选，上传人物参考图",
        hintEn: "Optional creator photo",
      },
      {
        key: "product",
        label: "服装/手机壳/配饰",
        labelEn: "Featured Product",
        role: "product_hero",
        required: true,
        hint: "上传核心带货穿搭、包袋或配饰图",
        hintEn: "Upload product image",
      },
    ],
    fallbackStyleType: "scenario",
    sourceAttribution: "片小二",
  },
  {
    id: "commerce-daily-chemical",
    category: "commerce",
    title: "日化广告",
    titleEn: "Home Care Commercial",
    subtitle: "干净奶油风居家洗衣/清洁场景，温柔生活感+强效体验画面",
    subtitleEn: "Clean cream-tone home laundry & care commercial",
    tags: ["AI带货视频", "家居日化", "生活种草", "清洁洗护"],
    tagsEn: ["AI Commerce", "Home Care", "Lifestyle", "Laundry"],
    durationSec: 12,
    aspectRatio: "9:16",
    defaultResolution: "720p",
    posterPalette: ["#57534e", "#a8a29e", "#e7e5e4"],
    posterEmoji: "🫧",
    promptTemplate:
      "明亮奶油风现代家居洗衣房/客厅，温柔晨光。{{host}} 身穿浅米色针织家居服微笑拿起 {{product}}，轻松倾倒或使用于洁白衣物/台面，细腻泡沫与洁净光泽特写，随后展示干净松软的成果与 {{product}} 瓶身正面清晰镜头，整体治愈清透。",
    beatOutline: [
      "0-4s 居家晨光入画，轻松拿取商品自然引入",
      "4-9s 倒液/起泡/洁净特写，直观呈现使用体验",
      "9-12s 温柔微笑+商品正面定格",
    ],
    slots: [
      {
        key: "host",
        label: "居家女主",
        labelEn: "Home Host",
        role: "actor_identity",
        required: false,
        hint: "可选，上传人物参考图",
        hintEn: "Optional host photo",
      },
      {
        key: "product",
        label: "洗衣液/凝珠/日化商品",
        labelEn: "Home Care Product",
        role: "product_hero",
        required: true,
        hint: "上传洗衣液、柔顺剂、清洁剂等商品图",
        hintEn: "Upload bottle or package photo",
      },
    ],
    fallbackStyleType: "scenario",
    sourceAttribution: "liangdabiao/make-prompt-seedance2",
  },
  {
    id: "commerce-scented-candle",
    category: "commerce",
    title: "香薰大片",
    titleEn: "Aesthetic Candle & Coffee Film",
    subtitle: "暖光火柴点燃/微距缓慢环绕，高颜值治愈系家居/咖啡/香薰大片",
    subtitleEn: "Warm match-strike macro film for candles, coffee & lifestyle",
    tags: ["AI带货视频", "美学大片", "微距特写", "高客单"],
    tagsEn: ["AI Commerce", "Aesthetic Film", "Macro", "Premium"],
    durationSec: 10,
    aspectRatio: "9:16",
    defaultResolution: "720p",
    posterPalette: ["#2c1810", "#7c3f1d", "#f59e0b"],
    posterEmoji: "🕯️",
    coverUrl: "/examples/coffee.png",
    promptTemplate:
      "暖色调胶片美学微距商业大片，柔和木质桌面与干花虚化前景。一只戴着温暖针织袖口的手划亮火柴轻轻靠近 {{product}}，摇曳暖光映照瓶身与标签文字，镜头以极平滑微距慢动作环绕推进，展现细腻玻璃/陶瓷光泽、缕缕轻烟与松弛治愈氛围。",
    beatOutline: [
      "0-3s 划燃火柴/倾倒瞬间，听觉与视觉双重治愈",
      "3-7s 微距缓推环绕，突出材质、标签与光影反射",
      "7-10s 暖光浅景深定帧，高级品牌质感收尾",
    ],
    slots: [
      {
        key: "product",
        label: "香薰/咖啡/家居美学单品",
        labelEn: "Aesthetic Product",
        role: "product_hero",
        required: true,
        hint: "上传香薰蜡烛、咖啡罐、杯具、香水等高颜值商品图",
        hintEn: "Upload candle, coffee, or decor product photo",
        defaultImageUrl: "/examples/coffee.png",
      },
    ],
    fallbackStyleType: "pain-point",
    sourceAttribution: "ofoxai/awesome-ai-video-prompts",
  },
  {
    id: "commerce-fresh-juicer",
    category: "commerce",
    title: "厨电/果饮特写",
    titleEn: "Kitchen Appliance Action",
    subtitle: "高速搅打/倾倒爆汁动态实拍，适配小家电、杯壶与健康食品",
    subtitleEn: "Dynamic splash & pour showcase for kitchen appliances & drinks",
    tags: ["AI带货视频", "厨电数码", "动态特写", "实测"],
    tagsEn: ["AI Commerce", "Kitchen Tech", "Dynamic Demo", "Proof"],
    durationSec: 10,
    aspectRatio: "9:16",
    defaultResolution: "720p",
    posterPalette: ["#14532d", "#15803d", "#facc15"],
    posterEmoji: "🧃",
    coverUrl: "/examples/juicer.png",
    promptTemplate:
      "明亮现代厨房台面，阳光斜射通透明亮。特写镜头展示 {{product}} 启动运作的澎湃动力与细腻质感，鲜亮果肉与饮品在高速旋转中丝滑翻涌，随后倒出绵密饱满的一杯，镜头拉回到 {{product}} 机身正面清晰展示外观与设计工艺，干净利落的商业广告节奏。",
    beatOutline: [
      "0-3s 俯拍入料/一键启动，清脆动作抓睛",
      "3-7s 慢动作动态运转与倾倒质感特写",
      "7-10s 机身正面完整亮相收尾",
    ],
    slots: [
      {
        key: "product",
        label: "小家电/杯壶/饮品商品",
        labelEn: "Appliance / Drink",
        role: "product_hero",
        required: true,
        hint: "上传榨汁杯、咖啡机、保温杯等商品图",
        hintEn: "Upload appliance or bottle photo",
        defaultImageUrl: "/examples/juicer.png",
      },
    ],
    fallbackStyleType: "unboxing",
    sourceAttribution: "ofoxai/awesome-ai-video-prompts",
  },

  // ── 5. AI女装带货 (womenswear) ────────────────────────────────────────────
  {
    id: "womenswear-mirror-selfie",
    category: "womenswear",
    title: "对镜自拍",
    titleEn: "Mirror Selfie OOTD",
    subtitle: "小红书/抖音超高转化对镜试穿，自然居家全身镜显瘦展示",
    subtitleEn: "High-converting full-length mirror try-on for womenswear",
    tags: ["AI女装带货", "对镜自拍", "试穿显瘦", "小红书风"],
    tagsEn: ["Womenswear", "Mirror Selfie", "Try-On", "Xiaohongshu"],
    durationSec: 10,
    aspectRatio: "9:16",
    defaultResolution: "720p",
    posterPalette: ["#5c4033", "#a47c64", "#f5e6d3"],
    posterEmoji: "👗",
    promptTemplate:
      "真实暖调木质全身镜前手机自拍视角。{{model}} 穿着 {{outfit}} 站在卧室穿衣镜前，自然举起手机对镜左右微转身体、轻提裙摆或整理衣领，完整展示上身显瘦比例、剪裁线条与面料垂坠感，光线柔和真实，毫无 AI 塑料感。",
    beatOutline: [
      "0-3s 全身镜正面入画展示整体显瘦比例",
      "3-7s 侧身微转+整理衣角展示面料与腰线",
      "7-10s 微微靠近镜面展示细节工艺",
    ],
    slots: [
      {
        key: "model",
        label: "女装模特",
        labelEn: "Female Model",
        role: "actor_identity",
        required: false,
        hint: "可选，上传专属模特参考图",
        hintEn: "Optional model photo",
      },
      {
        key: "outfit",
        label: "女装单品/套装图",
        labelEn: "Womenswear Outfit",
        role: "product_hero",
        required: true,
        hint: "上传平铺图、挂拍图或人台图均可",
        hintEn: "Upload flat-lay or garment photo",
      },
    ],
    fallbackStyleType: "scenario",
    sourceAttribution: "liangdabiao/make-prompt-seedance2",
  },
  {
    id: "womenswear-road-high-angle",
    category: "womenswear",
    title: "马路俯拍",
    titleEn: "Crosswalk High-Angle Walk",
    subtitle: "街拍斑马线微俯拍广角走秀感，酷飒外套/辣妹套装专属模版",
    subtitleEn: "High-angle street crosswalk walk for chic coats & sets",
    tags: ["AI女装带货", "马路俯拍", "街拍酷飒", "外套套装"],
    tagsEn: ["Womenswear", "High Angle", "Streetwear", "Chic"],
    durationSec: 10,
    aspectRatio: "9:16",
    defaultResolution: "720p",
    posterPalette: ["#262626", "#525252", "#d4d4d8"],
    posterEmoji: "🕶️",
    promptTemplate:
      "城市晴日斑马线街头，微俯拍广角镜头跟随拍摄。{{model}} 穿着 {{outfit}} 迈着自信轻快步伐迎面走过斑马线，衣角随风自然扬起，镜头平滑后退跟拍突出修长腿部比例与服装立体剪裁，胶片通透色彩、时尚博主实拍感。",
    beatOutline: [
      "0-3s 高机位俯拍迈步入镜，视觉张力十足",
      "3-7s 迎面走近，衣摆飘动展示版型垂感",
      "7-10s 飒爽定格回眸展示整体穿搭效果",
    ],
    slots: [
      {
        key: "model",
        label: "女装模特",
        labelEn: "Female Model",
        role: "actor_identity",
        required: false,
        hint: "可选，上传模特参考图",
        hintEn: "Optional model reference",
      },
      {
        key: "outfit",
        label: "外套/套装女装图",
        labelEn: "Streetwear Outfit",
        role: "product_hero",
        required: true,
        hint: "上传清晰的服装商品图",
        hintEn: "Upload garment image",
      },
    ],
    fallbackStyleType: "scenario",
    sourceAttribution: "片小二",
  },
  {
    id: "womenswear-travel-vibe",
    category: "womenswear",
    title: "旅行氛围",
    titleEn: "Scenic Travel Dress",
    subtitle: "窗边草原/海景自然风拂过，连衣裙、法式上衣氛围感种草天花板",
    subtitleEn: "Breezy scenic window light for dresses & vacation looks",
    tags: ["AI女装带货", "旅行氛围", "连衣裙", "氛围感"],
    tagsEn: ["Womenswear", "Travel Vibe", "Dress", "Cinematic"],
    durationSec: 10,
    aspectRatio: "9:16",
    defaultResolution: "720p",
    posterPalette: ["#1e4e5f", "#4a8c6f", "#dbeafe"],
    posterEmoji: "🌿",
    promptTemplate:
      "清新绿意山坡与蓝天白云窗景，温柔自然阳光洒入。{{model}} 身穿 {{outfit}} 倚坐窗边微风轻拂发丝与裙摆，随后轻盈起身回眸微笑，充分展现服装轻盈飘逸的面料肌理与清新度假氛围，自然胶片色调。",
    beatOutline: [
      "0-4s 窗边绝美风景构图，营造向往感",
      "4-8s 微风拂动展示面料轻盈感与细节",
      "8-10s 回眸浅笑定格穿搭氛围",
    ],
    slots: [
      {
        key: "model",
        label: "女装模特",
        labelEn: "Female Model",
        role: "actor_identity",
        required: false,
        hint: "可选，上传模特照片",
        hintEn: "Optional model photo",
      },
      {
        key: "outfit",
        label: "连衣裙/度假穿搭",
        labelEn: "Vacation Outfit",
        role: "product_hero",
        required: true,
        hint: "上传连衣裙、衬衫等商品图",
        hintEn: "Upload dress or top photo",
      },
    ],
    fallbackStyleType: "scenario",
    sourceAttribution: "片小二",
  },
  {
    id: "womenswear-walk-in",
    category: "womenswear",
    title: "走入进场",
    titleEn: "Walk-In Studio Reveal",
    subtitle: "干净极简背景从画外轻盈步入定格，最稳的日常上新试穿模版",
    subtitleEn: "Clean minimal walk-in reveal ideal for daily catalog drops",
    tags: ["AI女装带货", "走入进场", "极简上新", "通用女装"],
    tagsEn: ["Womenswear", "Walk-In", "Catalog", "Universal"],
    durationSec: 8,
    aspectRatio: "9:16",
    defaultResolution: "720p",
    posterPalette: ["#3f3f46", "#71717a", "#e4e4e7"],
    posterEmoji: "✨",
    promptTemplate:
      "干净极简奶白色室内背景与木框镜面。镜头固定机位，{{model}} 穿着 {{outfit}} 从画面一侧轻盈自然走入中心，站定后轻松插兜并小幅度左右转身，清晰无遮挡地呈现服装正背面版型、腰线剪裁与面料质感。",
    beatOutline: [
      "0-3s 从画外步入中心，自然动态展示垂感",
      "3-6s 站定微转展示侧面与细节剪裁",
      "6-8s 干净正面定格",
    ],
    slots: [
      {
        key: "model",
        label: "女装模特",
        labelEn: "Female Model",
        role: "actor_identity",
        required: false,
        hint: "可选，上传模特参考图",
        hintEn: "Optional model photo",
      },
      {
        key: "outfit",
        label: "女装商品图",
        labelEn: "Apparel Item",
        role: "product_hero",
        required: true,
        hint: "上传任意女装单品图",
        hintEn: "Upload womenswear photo",
      },
    ],
    fallbackStyleType: "scenario",
    sourceAttribution: "片小二",
  },

  // ── 6. AI男装带货 (menswear) ──────────────────────────────────────────────
  {
    id: "menswear-street-wall",
    category: "menswear",
    title: "街边展示",
    titleEn: "Brick-Wall Street Look",
    subtitle: "复古红砖墙日系/cleanfit 街拍，男装衬衫、工装裤、卫衣闭眼冲",
    subtitleEn: "Vintage brick-wall cleanfit showcase for shirts & trousers",
    tags: ["AI男装带货", "街边展示", "Cleanfit", "日系男装"],
    tagsEn: ["Menswear", "Street Wall", "Cleanfit", "Casual"],
    durationSec: 10,
    aspectRatio: "9:16",
    defaultResolution: "720p",
    posterPalette: ["#5c2c24", "#8c4a3c", "#d6c3b3"],
    posterEmoji: "👔",
    promptTemplate:
      "复古红砖墙街边自然光，干净松弛的男装博主实拍质感。{{model}} 穿着 {{outfit}} 轻松靠墙站立，随后自然迈步向前微调袖口与衣摆，镜头小幅平移推进展示上身宽松廓形、裤脚垂坠与面料纹理，色调复古高级。",
    beatOutline: [
      "0-3s 红砖墙松弛站姿入画，突出整体穿搭比例",
      "3-7s 迈步整理衣领/袖口展示版型廓形",
      "7-10s 推进近景呈现面料质感与细节",
    ],
    slots: [
      {
        key: "model",
        label: "男装模特",
        labelEn: "Male Model",
        role: "actor_identity",
        required: false,
        hint: "可选，上传男模参考图",
        hintEn: "Optional male model photo",
      },
      {
        key: "outfit",
        label: "男装单品/套装",
        labelEn: "Menswear Outfit",
        role: "product_hero",
        required: true,
        hint: "上传衬衫、T恤、卫衣或裤装商品图",
        hintEn: "Upload menswear photo",
      },
    ],
    fallbackStyleType: "scenario",
    sourceAttribution: "片小二",
  },
  {
    id: "menswear-dorm-room",
    category: "menswear",
    title: "宿舍展示",
    titleEn: "Campus Dorm Try-On",
    subtitle: "超高真实感男生宿舍日常试穿，平价潮牌、格子衫、卫衣转化神器",
    subtitleEn: "Authentic dorm-room try-on for casual & streetwear basics",
    tags: ["AI男装带货", "宿舍展示", "高真实感", "学生党"],
    tagsEn: ["Menswear", "Dorm Try-On", "Authentic", "Streetwear"],
    durationSec: 10,
    aspectRatio: "9:16",
    defaultResolution: "720p",
    posterPalette: ["#2f3e46", "#52796f", "#cad2c5"],
    posterEmoji: "🧢",
    promptTemplate:
      "真实大学生宿舍上下铺背景，手机支架固定中景实拍。{{model}} 穿着 {{outfit}} 站在宿舍过道轻松展示穿搭，双手插兜微微晃动并自然转身展示正反面版型，日常真实室内光线，毫无摆拍违和感，极具宿舍同款种草代入感。",
    beatOutline: [
      "0-3s 真实宿舍场景开场，零广告感极易停留",
      "3-7s 轻松转身+展示袖口下摆版型",
      "7-10s 靠近镜头展示印花/面料实拍细节",
    ],
    slots: [
      {
        key: "model",
        label: "少年模特",
        labelEn: "Youth Model",
        role: "actor_identity",
        required: false,
        hint: "可选，上传人物参考图",
        hintEn: "Optional model photo",
      },
      {
        key: "outfit",
        label: "潮牌/休闲男装",
        labelEn: "Casual Menswear",
        role: "product_hero",
        required: true,
        hint: "上传卫衣、衬衫、牛仔裤等商品图",
        hintEn: "Upload menswear photo",
      },
    ],
    fallbackStyleType: "scenario",
    sourceAttribution: "片小二",
  },
  {
    id: "menswear-car-follow",
    category: "menswear",
    title: "视角追随",
    titleEn: "Car-Side Follow Shot",
    subtitle: "蓝天豪车旁运镜追随，利落夹克、西装、轻商务男装质感直接翻倍",
    subtitleEn: "Smooth tracking shot by a car for jackets & smart casual",
    tags: ["AI男装带货", "视角追随", "轻商务", "夹克外套"],
    tagsEn: ["Menswear", "Follow Cam", "Smart Casual", "Jacket"],
    durationSec: 10,
    aspectRatio: "9:16",
    defaultResolution: "720p",
    posterPalette: ["#0c4a6e", "#0284c7", "#cbd5e1"],
    posterEmoji: "🚗",
    promptTemplate:
      "澄澈蓝天户外停车场，低机位丝滑追随运镜。{{model}} 穿着 {{outfit}} 推开车门利落下车，顺手整理外套翻领大步向前走去，镜头环绕侧跟捕捉挺括肩线与高级垂坠感，阳光勾勒硬朗轮廓，大片质感拉满。",
    beatOutline: [
      "0-3s 推门下车瞬间，气场直接拉满",
      "3-7s 侧向平滑追随展示挺括剪裁",
      "7-10s 抬头整理衣领定格质感",
    ],
    slots: [
      {
        key: "model",
        label: "男装模特",
        labelEn: "Male Model",
        role: "actor_identity",
        required: false,
        hint: "可选，上传模特参考图",
        hintEn: "Optional model photo",
      },
      {
        key: "outfit",
        label: "夹克/商务休闲男装",
        labelEn: "Jacket / Smart Casual",
        role: "product_hero",
        required: true,
        hint: "上传夹克、风衣、西装外套等商品图",
        hintEn: "Upload jacket or outfit photo",
      },
    ],
    fallbackStyleType: "scenario",
    sourceAttribution: "片小二",
  },
  {
    id: "menswear-subway-look",
    category: "menswear",
    title: "地铁站展示",
    titleEn: "Subway Commuter Look",
    subtitle: "都市地铁冷白光通勤街拍，适合百搭衬衫、T恤、通勤背包与鞋履",
    subtitleEn: "Urban subway lighting for commuter shirts, tees & bags",
    tags: ["AI男装带货", "地铁站展示", "都市通勤", "男装穿搭"],
    tagsEn: ["Menswear", "Subway", "Commuter", "Urban"],
    durationSec: 10,
    aspectRatio: "9:16",
    defaultResolution: "720p",
    posterPalette: ["#1e293b", "#475569", "#94a3b8"],
    posterEmoji: "🚇",
    promptTemplate:
      "现代都市地铁站台，冷调金属与灯箱环境光。{{model}} 穿着 {{outfit}} 站立于站台前沿，随背景列车呼啸驶过发丝与衣角微动，人物从容迈步迎向镜头，清晰展示上身色彩搭配、宽松版型与清爽通勤气质。",
    beatOutline: [
      "0-3s 列车疾驰背景反衬人物定格，电影感十足",
      "3-7s 自然迈步展示上身垂坠廓形",
      "7-10s 中近景定格商品细节",
    ],
    slots: [
      {
        key: "model",
        label: "男装模特",
        labelEn: "Male Model",
        role: "actor_identity",
        required: false,
        hint: "可选，上传男模参考图",
        hintEn: "Optional model photo",
      },
      {
        key: "outfit",
        label: "通勤/街头男装",
        labelEn: "Commuter Menswear",
        role: "product_hero",
        required: true,
        hint: "上传清晰男装商品图",
        hintEn: "Upload menswear photo",
      },
    ],
    fallbackStyleType: "scenario",
    sourceAttribution: "片小二",
  },

  // ── 7. AI美妆带货 (beauty) ────────────────────────────────────────────────
  {
    id: "beauty-skincare-ugc",
    category: "beauty",
    title: "护肤品",
    titleEn: "Skincare Honest Review",
    subtitle: "洗漱台/自然光真实自拍口播感，强信任度精华、面霜、洁面种草",
    subtitleEn: "Bathroom vanity UGC review with natural radiant skin",
    tags: ["AI美妆带货", "护肤品", "真实UGC", "口碑种草"],
    tagsEn: ["Beauty", "Skincare", "UGC", "Authentic"],
    durationSec: 12,
    aspectRatio: "9:16",
    defaultResolution: "720p",
    posterPalette: ["#7f1d1d", "#be123c", "#fecdd3"],
    posterEmoji: "🧴",
    promptTemplate:
      "明亮自然光居家洗漱台前，真实前置摄像头口播自拍视角。{{creator}} 肌肤水润清透，自然微笑举起 {{product}} 靠近脸颊展示完整瓶身与文字，随后挤出适量质地轻点于脸颊柔和推开，展现水润光泽与真实使用体验，完全还原真实美妆博主分享感。",
    beatOutline: [
      "0-4s 素颜好皮肤举瓶贴脸展示，建立第一信任",
      "4-9s 挤出质地+上脸涂抹展示吸收水光感",
      "9-12s 微笑持瓶特写清晰露出包装",
    ],
    slots: [
      {
        key: "creator",
        label: "美妆博主",
        labelEn: "Beauty Creator",
        role: "actor_identity",
        required: false,
        hint: "可选，上传博主参考图",
        hintEn: "Optional creator portrait",
      },
      {
        key: "product",
        label: "护肤品/洁面/精华",
        labelEn: "Skincare Product",
        role: "product_hero",
        required: true,
        hint: "上传瓶身清晰、文字完整的商品图",
        hintEn: "Upload clear bottle/tube photo",
      },
    ],
    fallbackStyleType: "talking_head",
    sourceAttribution: "liangdabiao/make-prompt-seedance2",
  },
  {
    id: "beauty-body-butter",
    category: "beauty",
    title: "身体霜",
    titleEn: "Body Butter Glow Close-Up",
    subtitle: "暖光近景水光肌+罐装膏体特写，极具视觉诱惑力的个护种草",
    subtitleEn: "Warm sunlit skin close-up with rich cream texture reveal",
    tags: ["AI美妆带货", "身体霜", "水光质感", "质地特写"],
    tagsEn: ["Beauty", "Body Cream", "Glow", "Texture"],
    durationSec: 10,
    aspectRatio: "9:16",
    defaultResolution: "720p",
    posterPalette: ["#701a3c", "#9d174d", "#f4a261"],
    posterEmoji: "✨",
    promptTemplate:
      "金色夕阳暖光近景怼脸实拍，真实健康水光肌理。{{creator}} 手捧打开或完整包装的 {{product}} 紧贴脸侧微笑展示，镜头切至丝滑绵密膏体在手背轻抹化开的特写，柔和光泽与细腻质地一目了然。",
    beatOutline: [
      "0-3s 暖光近景持罐展示，抓睛肤质与高级色感",
      "3-7s 丝滑膏体抹开呈现水润光泽",
      "7-10s 包装正面与健康光泽定帧",
    ],
    slots: [
      {
        key: "creator",
        label: "护肤模特",
        labelEn: "Beauty Model",
        role: "actor_identity",
        required: false,
        hint: "可选，上传模特参考图",
        hintEn: "Optional model photo",
      },
      {
        key: "product",
        label: "身体霜/罐装面霜",
        labelEn: "Jar Cream Product",
        role: "product_hero",
        required: true,
        hint: "上传罐装或瓶装商品图",
        hintEn: "Upload cream jar photo",
      },
    ],
    fallbackStyleType: "product_closeup",
    sourceAttribution: "片小二",
  },
  {
    id: "beauty-night-cream",
    category: "beauty",
    title: "晚霜",
    titleEn: "Botanical Night Cream Macro",
    subtitle: "高级森系微距手部特写，无需露脸也能拍出大牌护肤 TVC 质感",
    subtitleEn: "Faceless luxury botanical macro with delicate hand gesture",
    tags: ["AI美妆带货", "晚霜面霜", "免露脸大片", "大牌质感"],
    tagsEn: ["Beauty", "Night Cream", "Faceless", "Luxury"],
    durationSec: 10,
    aspectRatio: "9:16",
    defaultResolution: "720p",
    posterPalette: ["#3f4e37", "#7d8f69", "#f4f1de"],
    posterEmoji: "🌸",
    promptTemplate:
      "柔和高级鼠尾草绿植与白色小花背景，大牌护肤商业微距实拍。{{product}} 优雅置于温润石台中央，纤细白皙的手指轻触瓶盖并展示细腻如冰激凌般的乳霜质地，自然柔光下玻璃与磨砂质感尽显奢华高级。",
    beatOutline: [
      "0-3s 植萃光影缓推聚焦商品主体",
      "3-7s 手部优雅开盖/试香/取霜微距展示",
      "7-10s 柔和花影衬托产品高清定帧",
    ],
    slots: [
      {
        key: "product",
        label: "晚霜/面霜/精华瓶",
        labelEn: "Luxury Skincare Jar",
        role: "product_hero",
        required: true,
        hint: "上传高颜值瓶罐商品图（无需人物也能直出大片）",
        hintEn: "Upload skincare bottle or jar photo",
      },
    ],
    fallbackStyleType: "pain-point",
    sourceAttribution: "ofoxai/awesome-ai-video-prompts",
  },
  {
    id: "beauty-body-lotion",
    category: "beauty",
    title: "身体乳",
    titleEn: "Body Lotion Hook UGC",
    subtitle: "生活化惊讶/痛点表情开场+泵头按压展示，爆款短视频高完播公式",
    subtitleEn: "Expressive hook + pump demo for everyday body care",
    tags: ["AI美妆带货", "身体乳", "痛点钩子", "日常种草"],
    tagsEn: ["Beauty", "Body Lotion", "Hook", "UGC"],
    durationSec: 12,
    aspectRatio: "9:16",
    defaultResolution: "720p",
    posterPalette: ["#1e3a5f", "#60a5fa", "#fce7f3"],
    posterEmoji: "🫧",
    promptTemplate:
      "真实居家房间自然光手持自拍。{{creator}} 开场做出略带惊讶/吐槽的表情举起 {{product}} 晃动引起好奇，随即单手按压泵头在手臂涂抹展示一抹化水不粘腻的清爽肤感，最后满意点头把 {{product}} 推近镜头清晰展示。",
    beatOutline: [
      "0-3s 强情绪表情+举瓶特写制造钩子",
      "3-8s 现场按压涂抹验证水润不粘腻",
      "8-12s 推近瓶身展示卖点与包装",
    ],
    slots: [
      {
        key: "creator",
        label: "种草达人",
        labelEn: "Creator",
        role: "actor_identity",
        required: false,
        hint: "可选，上传达人正面照",
        hintEn: "Optional creator photo",
      },
      {
        key: "product",
        label: "身体乳/洗护泵头瓶",
        labelEn: "Lotion Bottle",
        role: "product_hero",
        required: true,
        hint: "上传身体乳、沐浴露、洗发水等商品图",
        hintEn: "Upload bottle photo",
      },
    ],
    fallbackStyleType: "pain-point",
    sourceAttribution: "片小二",
  },

  // ── 8. AI探店视频 (store_visit) ───────────────────────────────────────────
  {
    id: "store-fantasy-dessert",
    category: "store_visit",
    title: "奇幻甜品店",
    titleEn: "Dreamy Dessert Shop Visit",
    subtitle: "暖黄橱窗第一视角探店，本地生活团购、烘焙甜品、饮品引流必备",
    subtitleEn: "Warm glowing bakery storefront vlog for local deals",
    tags: ["AI探店视频", "甜品烘焙", "本地团购", "第一视角"],
    tagsEn: ["Store Visit", "Dessert", "Local Deal", "POV Vlog"],
    durationSec: 12,
    aspectRatio: "9:16",
    defaultResolution: "720p",
    posterPalette: ["#78350f", "#d97706", "#fde68a"],
    posterEmoji: "🧁",
    promptTemplate:
      "温暖童话风甜品店暖黄灯光，第一人称探店 Vlog 手持跟拍。{{creator}} 推门走入甜品店兴奋分享，镜头自然摇向精致展示柜与 {{dish}} 的诱人特写，拉丝/绵密奶油细节清晰可见，最后微笑举起甜品推荐打卡。",
    beatOutline: [
      "0-3s 推门暖光入画，达人热情开场安利",
      "3-8s 怼近特写甜品切面与颜值细节",
      "8-12s 一口满足表情+门店氛围收尾",
    ],
    slots: [
      {
        key: "creator",
        label: "探店博主",
        labelEn: "Food Vlogger",
        role: "actor_identity",
        required: false,
        hint: "可选，上传探店达人照片",
        hintEn: "Optional vlogger photo",
      },
      {
        key: "dish",
        label: "甜品/门店图",
        labelEn: "Dessert / Storefront",
        role: "product_hero",
        required: true,
        hint: "上传招牌甜品或门头环境图",
        hintEn: "Upload signature dessert or store photo",
      },
    ],
    fallbackStyleType: "talking_head",
    sourceAttribution: "片小二",
  },
  {
    id: "store-sichuan-bistro",
    category: "store_visit",
    title: "川菜馆探店",
    titleEn: "Sichuan Bistro Food Vlog",
    subtitle: "烟火气门头开场+红油沸腾特写，餐饮团购核销率最高的话术结构",
    subtitleEn: "Sizzling street-food storefront & spicy dish close-ups",
    tags: ["AI探店视频", "餐饮美食", "烟火气", "抖音团购"],
    tagsEn: ["Store Visit", "Food Vlog", "Sizzling", "Local Promo"],
    durationSec: 12,
    aspectRatio: "9:16",
    defaultResolution: "720p",
    posterPalette: ["#7f1d1d", "#dc2626", "#fb923c"],
    posterEmoji: "🌶️",
    promptTemplate:
      "夜晚霓虹灯牌烟火气川菜馆门头与热气腾腾餐桌，真实手机探店视角。{{creator}} 站在店门口热情招呼带观众进店，随即镜头切至 {{dish}} 红亮诱人、热油滋滋作响的近景特写，筷子夹起满满一筷展示诱人色泽，食欲感爆棚。",
    beatOutline: [
      "0-3s 门头招牌前热情入画，锚定地域与烟火气",
      "3-8s 菜品近景夹起拉丝/冒热气诱人特写",
      "8-12s 满足干饭神态+丰盛一桌收尾",
    ],
    slots: [
      {
        key: "creator",
        label: "探店达人",
        labelEn: "Food Vlogger",
        role: "actor_identity",
        required: false,
        hint: "可选，上传人物参考图",
        hintEn: "Optional vlogger photo",
      },
      {
        key: "dish",
        label: "招牌菜品/门店图",
        labelEn: "Signature Dish / Store",
        role: "product_hero",
        required: true,
        hint: "上传招牌菜或门头照片",
        hintEn: "Upload dish or storefront photo",
      },
    ],
    fallbackStyleType: "talking_head",
    sourceAttribution: "片小二",
  },
  {
    id: "store-hotpot-tour",
    category: "store_visit",
    title: "火锅店",
    titleEn: "Steaming Hotpot Tour",
    subtitle: "女主进店挥手+鸳鸯锅沸腾蒸汽特写+涮毛肚满足竖大拇指，沉浸式餐饮探店模板",
    subtitleEn: "Warm walk-in wave + steaming hotpot close-up + tripe dip & thumbs-up",
    tags: ["AI探店视频", "火锅烧烤", "沉浸体验", "团购引流"],
    tagsEn: ["Store Visit", "Hotpot", "Immersive", "Local"],
    durationSec: 12,
    aspectRatio: "9:16",
    defaultResolution: "720p",
    posterPalette: ["#991b1b", "#ea580c", "#fde047"],
    posterEmoji: "🍲",
    promptTemplate:
      "热闹暖光红灯笼中式火锅店实拍，12秒沉浸式探店短片。开场 {{creator}} 站在温馨店堂里冲镜头灿烂微笑挥手招揽；中段切至翻滚沸腾的红油清汤鸳鸯锅特写，热气氤氲扑面而来，筷子夹起鲜嫩 {{dish}} 入锅涮煮；结尾 {{creator}} 满足吃下鲜嫩食材、惊喜点头竖起大拇指推荐。配真实热闹餐厅氛围声与一句自然中文探店口播，全程无字幕无水印。",
    beatOutline: [
      "0-3s 暖光火锅店门口/桌边挥手笑迎，第一视角代入感拉满",
      "3-7s 沸腾鸳鸯锅底蒸汽特写+夹起招牌菜入锅涮煮激发食欲",
      "7-12s 满足试吃竖大拇指+真实餐厅氛围声与自然探店口播",
    ],
    slots: [
      {
        key: "creator",
        label: "探店达人",
        labelEn: "Host",
        role: "actor_identity",
        required: false,
        hint: "可选，上传探店达人照片",
        hintEn: "Optional host photo",
      },
      {
        key: "dish",
        label: "火锅锅底/招牌菜品",
        labelEn: "Hotpot / Platter",
        role: "product_hero",
        required: true,
        hint: "上传锅底、毛肚、肥牛或餐饮拼盘图",
        hintEn: "Upload hotpot or dish photo",
      },
    ],
    fallbackStyleType: "scenario",
    sourceAttribution: "片小二",
  },
  {
    id: "store-teahouse-story",
    category: "store_visit",
    title: "茶肆打工人",
    titleEn: "Ancient Teahouse Vlog",
    subtitle: "国风汉服店员第一视角，新中式茶饮、文旅古镇、汉服体验馆爆款模版",
    subtitleEn: "Guofeng tea-shop staff POV for new-Chinese tea & tourism",
    tags: ["AI探店视频", "新中式茶饮", "国风文旅", "情景探店"],
    tagsEn: ["Store Visit", "Tea House", "Guofeng", "POV"],
    durationSec: 12,
    aspectRatio: "9:16",
    defaultResolution: "720p",
    posterPalette: ["#7c2d12", "#b45309", "#fcd34d"],
    posterEmoji: "🍵",
    promptTemplate:
      "青石板古镇夕阳暖光，新中式木质茶肆街景。{{staff}} 身穿清新汉服麻花辫造型在阳光下热情招揽，镜头跟拍制作与端出 {{product}}，茶汤倾倒热气袅袅，将国风氛围与产品颜值完美结合。",
    beatOutline: [
      "0-4s 古镇夕阳下汉服店员笑迎客官，氛围吸睛",
      "4-9s 端出特色茶饮/点心，特写国风杯身与茶汤",
      "9-12s 轻晃茶杯微笑邀约打卡",
    ],
    slots: [
      {
        key: "staff",
        label: "古风店员/博主",
        labelEn: "Guofeng Host",
        role: "actor_identity",
        required: false,
        hint: "可选，上传人物参考图",
        hintEn: "Optional host photo",
      },
      {
        key: "product",
        label: "茶饮/古风门店图",
        labelEn: "Tea / Storefront",
        role: "product_hero",
        required: true,
        hint: "上传新中式茶饮杯、点心或古风门店图",
        hintEn: "Upload tea drink or shop photo",
      },
    ],
    fallbackStyleType: "drama",
    sourceAttribution: "片小二",
  },

  // ── 9. AI跨境电商 (crossborder) ───────────────────────────────────────────
  {
    id: "crossborder-cleaner-demo",
    category: "crossborder",
    title: "清洁剂",
    titleEn: "Auto & Home Cleaner TikTok",
    subtitle: "欧美车库/家庭实测风，一喷即净强对比，TikTok Shop 爆单日用模版",
    subtitleEn: "US garage hands-on spray-and-wipe proof for TikTok Shop",
    tags: ["AI跨境电商", "TikTok Shop", "清洁汽配", "效果对比"],
    tagsEn: ["Cross-Border", "TikTok Shop", "Auto & Home", "Before/After"],
    durationSec: 12,
    aspectRatio: "9:16",
    defaultResolution: "720p",
    posterPalette: ["#18181b", "#3f3f46", "#dc2626"],
    posterEmoji: "🧽",
    promptTemplate:
      "Authentic handheld TikTok Shop UGC video shot in a bright American garage. {{creator}} holds {{product}} close to the camera showing the exact label and trigger nozzle, sprays directly onto a dusty car wheel or surface, and wipes clean in one effortless swipe revealing a mirror shine. Natural daylight, crisp spray sound, zero text distortion.",
    beatOutline: [
      "0-3s 欧美实测者举瓶怼镜展示包装，直接切入痛点",
      "3-9s 现场喷涂+一擦即净前后对比，强说服力",
      "9-12s 焕然一新光泽+手持瓶身推荐",
    ],
    slots: [
      {
        key: "creator",
        label: "欧美实测主播",
        labelEn: "Western Creator",
        role: "actor_identity",
        required: false,
        hint: "可选，上传欧美出镜人物图",
        hintEn: "Optional creator portrait",
      },
      {
        key: "product",
        label: "清洁剂/汽配喷雾瓶",
        labelEn: "Cleaner Bottle",
        role: "product_hero",
        required: true,
        hint: "上传带英文包装的商品图",
        hintEn: "Upload product bottle photo",
      },
    ],
    fallbackStyleType: "pain-point",
    sourceAttribution: "liangdabiao/make-prompt-seedance2",
  },
  {
    id: "crossborder-foundation-ugc",
    category: "crossborder",
    title: "粉底",
    titleEn: "Luxury Foundation Macro Film",
    subtitle: "石榴樱桃微距环绕+手背推开水光质地+柔光高级定格，大牌美妆/精华/底妆通用大片",
    subtitleEn: "Macro pomegranate & cherry orbit + satin hand swatch + soft-glow packshot",
    tags: ["AI跨境电商", "大牌美妆", "微距大片", "粉底底妆"],
    tagsEn: ["Cross-Border", "Luxury Beauty", "Macro Film", "Foundation"],
    durationSec: 12,
    aspectRatio: "9:16",
    defaultResolution: "720p",
    posterPalette: ["#44291d", "#8d5b4c", "#e6ccb2"],
    posterEmoji: "💄",
    promptTemplate:
      "高端奢华美妆商业广告微距实拍，12秒电影级镜头语言。开场 {{product}} 瓶身/软管稳稳立在晶莹剔透的红石榴籽与暗红樱桃之间，表面点缀细腻水珠，镜头缓慢丝滑微距环绕展现质感与光泽；中段切至暖光手背微距特写，指尖蘸取细腻丝滑的底妆/精华质地轻轻推开，呈现水润服帖的自然缎光肌感（参考 {{swatch}} 质地光泽）；结尾镜头回到 {{product}} 柔光梦幻定格特写。全程商品外观与包装严格保真，配高级轻奢氛围配乐，无字幕无水印。",
    beatOutline: [
      "0-4s 石榴与樱桃间水珠微距环绕，拉满大牌高定质感",
      "4-8s 手背指尖推开质地特写，直观呈现水润丝滑与自然光泽",
      "8-12s 柔光静物定格商品本体，高级收尾促转化",
    ],
    slots: [
      {
        key: "product",
        label: "粉底管/美妆单品",
        labelEn: "Foundation / Beauty Product",
        role: "product_hero",
        required: true,
        hint: "上传粉底液、口红、面霜或精华瓶身清晰图",
        hintEn: "Upload foundation, serum, or makeup product photo",
      },
      {
        key: "swatch",
        label: "质地/涂抹参考图（可选）",
        labelEn: "Texture Swatch (Optional)",
        role: "scene_anchor",
        required: false,
        hint: "可选，上传膏体/手背试色质地参考图",
        hintEn: "Optional cream/swatch texture reference",
      },
    ],
    fallbackStyleType: "scenario",
    sourceAttribution: "片小二",
  },
  {
    id: "crossborder-skincare-review",
    category: "crossborder",
    title: "欧美护肤品",
    titleEn: "Global Skincare Testimonial",
    subtitle: "自然日光居家白衬衫口碑分享，欧美亚马逊/独立站高转化着陆视频",
    subtitleEn: "Clean sunlit testimonial ideal for Amazon & Shopify PDP",
    tags: ["AI跨境电商", "独立站", "欧美护肤", "口碑分享"],
    tagsEn: ["Cross-Border", "Shopify PDP", "Skincare", "Testimonial"],
    durationSec: 12,
    aspectRatio: "9:16",
    defaultResolution: "720p",
    posterPalette: ["#7f1d1d", "#991b1b", "#f3f4f6"],
    posterEmoji: "🌍",
    promptTemplate:
      "Natural daylight bathroom mirror testimonial video for Shopify and TikTok. {{creator}} wearing a crisp white shirt smiles warmly while holding {{product}} beside her face, showing exact tube/bottle branding, then gently dabs cream onto her skin to highlight instant hydration and healthy glow.",
    beatOutline: [
      "0-4s 自然白衬衫阳光开场，建立欧美专业信赖感",
      "4-9s 挤出涂抹呈现水润吸收瞬间",
      "9-12s 持品微笑定帧，适配独立站详情页",
    ],
    slots: [
      {
        key: "creator",
        label: "欧美博主",
        labelEn: "Western Presenter",
        role: "actor_identity",
        required: false,
        hint: "可选，上传人物参考图",
        hintEn: "Optional presenter photo",
      },
      {
        key: "product",
        label: "管装/瓶装护肤品",
        labelEn: "Skincare Tube/Bottle",
        role: "product_hero",
        required: true,
        hint: "上传商品清晰图",
        hintEn: "Upload skincare product photo",
      },
    ],
    fallbackStyleType: "talking_head",
    sourceAttribution: "liangdabiao/make-prompt-seedance2",
  },
  {
    id: "crossborder-luxury-candle",
    category: "crossborder",
    title: "跨境香薰大片",
    titleEn: "Global Home Fragrance Film",
    subtitle: "欧美 Ins/Reels 爆款治愈系慢镜头，无语言门槛全球通投礼品/家居品",
    subtitleEn: "Language-free Reels/Shorts aesthetic film for global gifts",
    tags: ["AI跨境电商", "无语言门槛", "Reels大片", "家居礼品"],
    tagsEn: ["Cross-Border", "Language-Free", "Reels", "Home Gift"],
    durationSec: 10,
    aspectRatio: "9:16",
    defaultResolution: "720p",
    posterPalette: ["#291d18", "#6f4e37", "#e0a96d"],
    posterEmoji: "🕯️",
    coverUrl: "/examples/coffee.png",
    promptTemplate:
      "Cinematic 4K aesthetic Reels commercial with warm autumn amber tones. A cozy knit-sleeved hand lights a wooden match and ignites {{product}} on a textured rustic table surrounded by dried botanicals. Smooth macro dolly-in captures crisp label typography, flickering warm flame reflections, and soothing ambient atmosphere.",
    beatOutline: [
      "0-3s 划火柴点燃瞬间，跨语种零门槛吸睛",
      "3-7s 微距慢推展现瓶身文字与暖光质感",
      "7-10s 治愈系浅景深收尾，适合全球广告投放",
    ],
    slots: [
      {
        key: "product",
        label: "香薰/礼品/居家好物",
        labelEn: "Home Fragrance / Gift",
        role: "product_hero",
        required: true,
        hint: "上传商品高清正面图",
        hintEn: "Upload clear product photo",
        defaultImageUrl: "/examples/coffee.png",
      },
    ],
    fallbackStyleType: "pain-point",
    sourceAttribution: "ofoxai/awesome-ai-video-prompts",
  },
];

/**
 * Local bundled visual assets (covers, playable reference MP4s, and default slot images)
 * for all 36 built-in templates. Stored under `public/templates/` and `public/examples/`
 * so every card renders instantly offline with zero broken external links.
 */
const FEMALE_PORTRAIT = "/templates/covers/hot-color-palette.webp";
const BUILTIN_TEMPLATE_MEDIA: Record<
  string,
  {
    coverUrl: string;
    previewVideoUrl?: string;
    slotDefaults?: Record<string, string>;
  }
> = {
  "hot-trunk-haul": {
    coverUrl: "/templates/covers/hot-trunk-haul.jpg",
    previewVideoUrl: "/templates/videos/hot-trunk-haul.mp4",
    slotDefaults: {
      host: "/templates/covers/hot-trunk-haul.jpg",
      product: "/templates/slots/slot-trunk-tissue.jpg",
    },
  },
  "hot-warehouse-direct": {
    coverUrl: "/templates/covers/hot-warehouse-direct.jpg",
    previewVideoUrl: "/templates/videos/hot-warehouse-direct.mp4",
    slotDefaults: {
      host: "/templates/covers/hot-warehouse-direct.jpg",
      product: "/templates/slots/slot-warehouse-cherry.jpg",
    },
  },
  "drama-alien-science": {
    coverUrl: "/templates/covers/drama-alien-science.jpg",
    previewVideoUrl: "/templates/videos/drama-alien-science.mp4",
    slotDefaults: {
      host: "/templates/covers/drama-alien-science.jpg",
      product: "/templates/slots/slot-alien-serum.jpg",
    },
  },
  "drama-table-reversal": {
    coverUrl: "/templates/covers/drama-table-reversal.jpg",
    previewVideoUrl: "/templates/videos/drama-table-reversal.mp4",
    slotDefaults: {
      elder: "/templates/slots/slot-table-elder.jpg",
      young: "/templates/covers/drama-table-reversal.jpg",
      product: "/templates/slots/slot-table-nuts.jpg",
    },
  },
  "hot-fresh-apple": {
    coverUrl: "/templates/covers/hot-fresh-apple.webp",
    slotDefaults: { host: FEMALE_PORTRAIT, product: "/templates/covers/hot-fresh-apple.webp" },
  },
  "hot-color-palette": {
    coverUrl: "/templates/covers/hot-color-palette-preview.jpg",
    previewVideoUrl: "/templates/videos/hot-color-palette.mp4",
    slotDefaults: {
      model: "/templates/covers/hot-color-palette-preview.jpg",
      product: "/templates/slots/slot-palette-cardigan.jpg",
    },
  },
  "hot-wardrobe-carry": {
    coverUrl: "/templates/covers/hot-wardrobe-carry.jpg",
    slotDefaults: { hero: "/templates/slots/slot-male-turnaround.jpg", product: "/templates/covers/hot-wardrobe-carry.jpg" },
  },
  "hot-street-encounter": {
    coverUrl: "/templates/covers/hot-street-encounter.webp",
    previewVideoUrl: "/templates/videos/seedance-promo.mp4",
    slotDefaults: { model: FEMALE_PORTRAIT, product: "/templates/covers/hot-street-encounter.webp" },
  },
  "remix-super-absorbent": {
    coverUrl: "/templates/covers/remix-super-absorbent.jpg",
    previewVideoUrl: "/templates/videos/remix-super-absorbent.mp4",
    slotDefaults: {
      male_lead: "/templates/covers/remix-super-absorbent.jpg",
      female_lead: "/templates/covers/womenswear-walk-in.webp",
      product: "/templates/slots/slot-absorbent-demo.jpg",
    },
  },
  "remix-tsunami-coming": {
    coverUrl: "/templates/covers/remix-tsunami-coming.jpg",
    previewVideoUrl: "/templates/videos/remix-tsunami-coming.mp4",
    slotDefaults: {
      actor_a: "/templates/covers/remix-tsunami-coming.jpg",
      actor_b: "/templates/covers/womenswear-walk-in.webp",
      product: "/templates/slots/slot-tsunami-drink.jpg",
    },
  },
  "remix-turn-the-tide": {
    coverUrl: "/templates/covers/remix-turn-the-tide.webp",
    slotDefaults: { lead: FEMALE_PORTRAIT, product: "/templates/slots/slot-case1005-input.webp" },
  },
  "remix-louvre-down-jacket": {
    coverUrl: "/templates/covers/remix-louvre-down-jacket.jpg",
    slotDefaults: { product: "/templates/slots/slot-case1012-input.webp" },
  },
  "drama-palace-bird-nest": {
    coverUrl: "/templates/covers/drama-palace-bird-nest.jpg",
    slotDefaults: { lead: FEMALE_PORTRAIT, product: "/templates/slots/slot-case1007-input.webp" },
  },
  "drama-inlaw-tissue": {
    coverUrl: "/templates/covers/drama-inlaw-tissue.jpg",
    previewVideoUrl: "/examples/sample-tissue.mp4",
    slotDefaults: {
      elder: "/templates/covers/drama-inlaw-tissue.jpg",
      young: FEMALE_PORTRAIT,
      product: "/examples/tissue.png",
    },
  },
  "drama-family-approval": {
    coverUrl: "/templates/covers/drama-family-approval.jpg",
    slotDefaults: { elder: "/templates/covers/drama-family-approval.jpg", product: "/examples/coffee.png" },
  },
  "drama-campus-comeback": {
    coverUrl: "/templates/covers/drama-campus-comeback.webp",
    previewVideoUrl: "/templates/videos/seedance-campus.mp4",
    slotDefaults: { student: FEMALE_PORTRAIT, product: "/templates/slots/slot-case1007-input.webp" },
  },
  "commerce-elevator-pose": {
    coverUrl: "/templates/covers/commerce-elevator-pose.jpg",
    previewVideoUrl: "/templates/videos/commerce-elevator-pose.mp4",
    slotDefaults: {
      model: "/templates/covers/commerce-elevator-pose.jpg",
      product: "/templates/slots/slot-elevator-outfit.jpg",
    },
  },
  "commerce-daily-chemical": {
    coverUrl: "/templates/covers/commerce-daily-chemical.webp",
    slotDefaults: { host: FEMALE_PORTRAIT, product: "/templates/covers/commerce-daily-chemical.webp" },
  },
  "commerce-scented-candle": {
    coverUrl: "/templates/covers/commerce-scented-candle.webp",
    slotDefaults: { product: "/examples/coffee.png" },
  },
  "commerce-fresh-juicer": {
    coverUrl: "/templates/covers/commerce-fresh-juicer.webp",
    slotDefaults: { product: "/examples/juicer.png" },
  },
  "womenswear-mirror-selfie": {
    coverUrl: "/templates/covers/womenswear-mirror-selfie.jpg",
    slotDefaults: { model: FEMALE_PORTRAIT, outfit: "/templates/covers/womenswear-mirror-selfie.jpg" },
  },
  "womenswear-road-high-angle": {
    coverUrl: "/templates/covers/womenswear-road-high-angle.jpg",
    previewVideoUrl: "/templates/videos/seedance-fashion.mp4",
    slotDefaults: { model: FEMALE_PORTRAIT, outfit: "/templates/covers/womenswear-road-high-angle.jpg" },
  },
  "womenswear-travel-vibe": {
    coverUrl: "/templates/covers/womenswear-travel-vibe.webp",
    previewVideoUrl: "/templates/videos/seedance-travel.mp4",
    slotDefaults: { model: FEMALE_PORTRAIT, outfit: "/templates/covers/womenswear-travel-vibe.webp" },
  },
  "womenswear-walk-in": {
    coverUrl: "/templates/covers/womenswear-walk-in.webp",
    slotDefaults: { model: FEMALE_PORTRAIT, outfit: "/templates/covers/womenswear-walk-in.webp" },
  },
  "menswear-street-wall": {
    coverUrl: "/templates/covers/menswear-street-wall.webp",
    slotDefaults: { model: "/templates/slots/slot-male-turnaround.jpg", outfit: "/templates/slots/slot-case1012-input.webp" },
  },
  "menswear-dorm-room": {
    coverUrl: "/templates/covers/menswear-dorm-room.jpg",
    slotDefaults: { model: "/templates/slots/slot-male-turnaround.jpg", outfit: "/templates/slots/slot-case1012-input.webp" },
  },
  "menswear-car-follow": {
    coverUrl: "/templates/covers/menswear-car-follow.webp",
    slotDefaults: { model: "/templates/slots/slot-male-turnaround.jpg", outfit: "/templates/slots/slot-case1012-input.webp" },
  },
  "menswear-subway-look": {
    coverUrl: "/templates/covers/menswear-subway-look.jpg",
    slotDefaults: { model: "/templates/slots/slot-male-turnaround.jpg", outfit: "/templates/slots/slot-case1012-input.webp" },
  },
  "beauty-skincare-ugc": {
    coverUrl: "/templates/covers/beauty-skincare-ugc.webp",
    slotDefaults: { creator: FEMALE_PORTRAIT, product: "/templates/slots/slot-case1007-input.webp" },
  },
  "beauty-body-butter": {
    coverUrl: "/templates/covers/beauty-body-butter.jpg",
    slotDefaults: { creator: FEMALE_PORTRAIT, product: "/templates/covers/beauty-body-butter.jpg" },
  },
  "beauty-night-cream": {
    coverUrl: "/templates/covers/beauty-night-cream.webp",
    slotDefaults: { product: "/templates/slots/slot-case1007-input.webp" },
  },
  "beauty-body-lotion": {
    coverUrl: "/templates/covers/beauty-body-lotion.jpg",
    slotDefaults: { creator: FEMALE_PORTRAIT, product: "/templates/covers/beauty-body-lotion.jpg" },
  },
  "store-fantasy-dessert": {
    coverUrl: "/templates/covers/store-fantasy-dessert.webp",
    slotDefaults: { creator: FEMALE_PORTRAIT, dish: "/templates/slots/slot-biscuit.webp" },
  },
  "store-sichuan-bistro": {
    coverUrl: "/templates/covers/store-sichuan-bistro.webp",
    slotDefaults: { creator: FEMALE_PORTRAIT, dish: "/templates/covers/store-sichuan-bistro.webp" },
  },
  "store-hotpot-tour": {
    coverUrl: "/templates/covers/store-hotpot-tour.jpg",
    previewVideoUrl: "/templates/videos/store-hotpot-tour.mp4",
    slotDefaults: {
      creator: "/templates/covers/store-hotpot-tour.jpg",
      dish: "/templates/slots/slot-hotpot-dish.jpg",
    },
  },
  "store-teahouse-story": {
    coverUrl: "/templates/covers/store-teahouse-story.webp",
    slotDefaults: { staff: FEMALE_PORTRAIT, product: "/templates/slots/slot-case1006-input.webp" },
  },
  "crossborder-cleaner-demo": {
    coverUrl: "/templates/covers/crossborder-cleaner-demo.webp",
    slotDefaults: { creator: "/templates/slots/slot-male-turnaround.jpg", product: "/templates/covers/crossborder-cleaner-demo.webp" },
  },
  "crossborder-foundation-ugc": {
    coverUrl: "/templates/covers/crossborder-foundation-ugc.jpg",
    previewVideoUrl: "/templates/videos/crossborder-foundation-ugc.mp4",
    slotDefaults: {
      product: "/templates/covers/crossborder-foundation-ugc.jpg",
      swatch: "/templates/slots/slot-foundation-swatch.jpg",
    },
  },
  "crossborder-skincare-review": {
    coverUrl: "/templates/covers/crossborder-skincare-review.webp",
    slotDefaults: { creator: FEMALE_PORTRAIT, product: "/templates/slots/slot-case1007-input.webp" },
  },
  "crossborder-luxury-candle": {
    coverUrl: "/templates/covers/crossborder-luxury-candle.webp",
    slotDefaults: { product: "/templates/covers/crossborder-luxury-candle.webp" },
  },
};

export const BUILTIN_INSPIRATION_TEMPLATES: readonly InspirationTemplate[] =
  RAW_BUILTIN_INSPIRATION_TEMPLATES.map((tpl) => {
    const media = BUILTIN_TEMPLATE_MEDIA[tpl.id];
    if (!media) return tpl;
    return {
      ...tpl,
      coverUrl: media.coverUrl,
      ...(media.previewVideoUrl ? { previewVideoUrl: media.previewVideoUrl } : {}),
      slots: tpl.slots.map((slot) => {
        const def = media.slotDefaults?.[slot.key];
        return def ? { ...slot, defaultImageUrl: def } : slot;
      }),
    };
  });

/** Cost estimate per second in CNY (used to show transparent cost preview before submit). */
const RESOLUTION_CNY_PER_SEC: Record<TemplateResolution, number> = {
  "480p": 0.45,
  "720p": 0.95,
  "768p": 1.0,
  "1080p": 1.8,
  "1440p": 2.4,
  "2k": 2.4,
  "4k": 3.2,
};

/** Equivalent credit display (matches typical 5 credits/sec at 480p -> 75 credits for 15s). */
const RESOLUTION_CREDITS_PER_SEC: Record<TemplateResolution, number> = {
  "480p": 5,
  "720p": 10,
  "768p": 10,
  "1080p": 18,
  "1440p": 24,
  "2k": 24,
  "4k": 32,
};

export function estimateTemplateCost(durationSec: number, resolution: TemplateResolution) {
  const sec = Math.max(4, Math.min(30, Math.round(durationSec || 10)));
  const cnyRate = RESOLUTION_CNY_PER_SEC[resolution] ?? RESOLUTION_CNY_PER_SEC["720p"];
  const creditRate = RESOLUTION_CREDITS_PER_SEC[resolution] ?? RESOLUTION_CREDITS_PER_SEC["720p"];
  const cny = Math.round(sec * cnyRate * 100) / 100;
  const credits = Math.round(sec * creditRate);
  return { cny, credits, durationSec: sec };
}

/** Map resolution tier + aspect ratio to exact pixel dimensions accepted by video providers. */
export function resolutionDimensions(
  resolution: TemplateResolution,
  aspectRatio: TemplateAspectRatio = "9:16",
): { width: number; height: number } {
  const normalized = String(resolution || "720p").toLowerCase();
  const shortSide =
    normalized === "4k" || normalized === "2160p"
      ? 2160
      : normalized === "2k" || normalized === "1440p"
        ? 1440
        : normalized === "1080p"
          ? 1080
          : normalized === "768p"
            ? 768
            : normalized === "480p"
              ? 480
              : 720;
  switch (aspectRatio) {
    case "16:9":
      return { width: Math.round((shortSide * 16) / 9), height: shortSide };
    case "1:1":
      return { width: shortSide, height: shortSide };
    case "3:4":
      return { width: shortSide, height: Math.round((shortSide * 4) / 3) };
    case "9:16":
    default:
      return { width: shortSide, height: Math.round((shortSide * 16) / 9) };
  }
}

/**
 * Compile a template + user-bound slot images into an ordinal-referenced R2V prompt
 * compatible with Seedance 2.0/2.5 (Ark & Atlas), Wan 3.0, MiniMax H3, and Kling O3.
 */
function rescaleBeatOutline(
  beats: string[],
  templateDurationSec: number | undefined,
  targetDurationSec: number | undefined,
): string[] {
  if (!targetDurationSec || !templateDurationSec || targetDurationSec === templateDurationSec || templateDurationSec <= 0) {
    return beats;
  }
  const scale = targetDurationSec / templateDurationSec;
  const fmt = (n: number) => {
    const rounded = Math.round(n * 10) / 10;
    return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  };
  return beats.map((line) =>
    line.replace(
      /(\d+(?:\.\d+)?)\s*[-–—~至]\s*(\d+(?:\.\d+)?)\s*(s|秒)/gi,
      (_m, startStr: string, endStr: string, unit: string) => {
        const s = Math.min(targetDurationSec, Math.max(0, Number(startStr) * scale));
        const e = Math.min(targetDurationSec, Math.max(s, Number(endStr) * scale));
        return `${fmt(s)}-${fmt(e)}${unit}`;
      },
    ),
  );
}

const MAX_COMPILED_TEMPLATE_PROMPT_CHARS = 2200;

export function compileTemplatePrompt(
  template: Pick<InspirationTemplate, "title" | "promptTemplate" | "slots" | "previewVideoUrl"> & {
    beatOutline?: string[];
    durationSec?: number;
  },
  slotImages: Record<string, string | undefined>,
  opts?: {
    productName?: string;
    sellingPoints?: string;
    customPrompt?: string;
    referenceVideoUrl?: string;
    includeReferenceVideo?: boolean;
    targetDurationSec?: number;
  },
): CompiledTemplatePrompt {
  const boundSlots: CompiledTemplatePrompt["boundSlots"] = [];
  const tokenMap = new Map<string, string>();

  for (const slot of template.slots) {
    const img = slotImages[slot.key]?.trim();
    if (!img) continue;
    const index = boundSlots.length + 1;
    boundSlots.push({ index, key: slot.key, label: slot.label, imageUrl: img });
    tokenMap.set(slot.key, `图${index}（${slot.label}）`);
  }

  const baseText = (opts?.customPrompt?.trim() || template.promptTemplate).trim();
  const interpolated = baseText.replace(/\{\{(\w+)\}\}/g, (_match, key: string) => {
    const bound = tokenMap.get(key);
    if (bound) return bound;
    const slot = template.slots.find((s) => s.key === key);
    if (slot?.role === "product_hero" && opts?.productName?.trim()) {
      return `「${opts.productName.trim()}」`;
    }
    return slot?.label ?? key;
  });

  const refVideo =
    opts?.includeReferenceVideo === false
      ? undefined
      : (opts?.referenceVideoUrl ?? template.previewVideoUrl)?.trim();
  const referenceVideoUrls = refVideo ? [refVideo] : [];

  const parts: string[] = [];
  if (referenceVideoUrls.length > 0) {
    parts.push("参考 视频1 的运镜轨迹、镜头节奏、景别推进与丝滑转场进行同款复刻，全片保持一气呵成的连贯感");
  }
  parts.push(interpolated);

  if (!opts?.customPrompt?.trim() && Array.isArray(template.beatOutline) && template.beatOutline.length > 0) {
    const beats = rescaleBeatOutline(template.beatOutline, template.durationSec, opts?.targetDurationSec);
    parts.push(`时间节奏连贯推进：${beats.join(" → ")}`);
  }

  const actorSlots = boundSlots.filter((b) => {
    const meta = template.slots.find((s) => s.key === b.key);
    return meta?.role === "actor_identity" || meta?.role === "actor_secondary";
  });
  if (actorSlots.length > 0) {
    const actorRefs = actorSlots.map((a) => `图${a.index}（${a.label}）`).join("、");
    parts.push(`出镜人物的面部五官、发型、体型穿搭与神态全程严格保持与 ${actorRefs} 一致，绝不换脸或中途换装`);
  }

  const productSlots = boundSlots.filter((b) => {
    const meta = template.slots.find((s) => s.key === b.key);
    return meta?.role === "product_hero";
  });
  if (productSlots.length > 0) {
    const refs = productSlots.map((p) => `图${p.index}`).join("、");
    const prodLabel = opts?.productName?.trim() ? `「${opts.productName.trim()}」` : "核心商品";
    parts.push(
      `${prodLabel}的外观、款式、颜色、材质、包装、Logo 与文字全程严格还原 ${refs}，严禁替换成其他款式或颜色，严禁扭曲变形或篡改文字`,
    );
  }
  const points = opts?.sellingPoints?.trim();
  if (points) {
    parts.push(`重点突出卖点：${points.slice(0, 140)}`);
  }
  parts.push(
    "画面与质感要求：人物外貌服装与商品外观全程严格一致，景别与动作运镜富有节奏变化（支持自然切镜与商品微距特写），画面电影级通透锐利、无字幕、无水印、无乱码文字",
  );

  let prompt = parts.join("。").replace(/。。+/g, "。");
  if (prompt.length > MAX_COMPILED_TEMPLATE_PROMPT_CHARS) {
    prompt = prompt.slice(0, MAX_COMPILED_TEMPLATE_PROMPT_CHARS);
  }

  return {
    prompt,
    referenceImageUrls: boundSlots.map((s) => s.imageUrl),
    referenceVideoUrls,
    boundSlots,
  };
}

/** Whether a model ID supports multi-image / reference-to-video generation. */
export function isR2VCapableModel(modelId: string | undefined): boolean {
  if (!modelId) return false;
  // Kling 4.5 Preview gateway explicitly rejects refer_image and reference videos
  if (/^kling-4\.5-preview(?:[-_]|$)/i.test(modelId)) return false;
  return (
    /^doubao-seedance-/i.test(modelId) ||
    /^happyhorse-.*r2v/i.test(modelId) ||
    /^wan3\.0-video/i.test(modelId) ||
    /^MiniMax-H3/i.test(modelId) ||
    /^kling-4\./i.test(modelId) ||
    /\/reference-to-video$/i.test(modelId) ||
    /^(bytedance\/seedance-2\.[05](?:-fast|-mini)?|minimax\/h3|alibaba\/wan-(?:2\.7|3\.0(?:-prime)?)|kwaivgi\/kling-video-o3-(?:std|pro))\//i.test(
      modelId,
    )
  );
}

/** Preferred ordering when auto-selecting an R2V model from the user's available catalog. */
export function scoreR2VModel(modelId: string): number {
  const id = modelId.toLowerCase();
  if (id === "doubao-seedance-2-5") return 100;
  if (id === "doubao-seedance-2-5-s") return 99;
  if (id === "doubao-seedance-2-6") return 98;
  if (id === "doubao-seedance-2-5-flash-s") return 97;
  if (id === "doubao-seedance-2-5-flash") return 95;
  if (id === "doubao-seedance-2-0") return 92;
  if (id.includes("seedance-2.5/reference-to-video")) return 90;
  if (id.includes("seedance-2.0/reference-to-video")) return 86;
  if (id.startsWith("doubao-seedance-")) return 85;
  if (id.includes("wan-3.0") || id.startsWith("wan3.0")) return 80;
  if (id.includes("minimax/h3") || id.startsWith("minimax-h3")) return 76;
  if (id.includes("kling-video-o3") || id.startsWith("kling-4.")) return 72;
  if (id.includes("reference-to-video") || id.includes("r2v")) return 70;
  return 0;
}

export function getInspirationCategory(id: string): InspirationCategory | undefined {
  return INSPIRATION_CATEGORIES.find((c) => c.id === id);
}

/** Validate and normalize a user-created or remote template payload. */
export function normalizeCustomTemplate(raw: unknown): InspirationTemplate | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const title = typeof obj.title === "string" ? obj.title.trim().slice(0, 60) : "";
  const promptTemplate =
    typeof obj.promptTemplate === "string" ? obj.promptTemplate.trim().slice(0, 2000) : "";
  if (!title || !promptTemplate) return null;

  const category: InspirationCategoryId =
    typeof obj.category === "string" && INSPIRATION_CATEGORY_IDS.has(obj.category)
      ? (obj.category as InspirationCategoryId)
      : "remix";

  const rawSlots = Array.isArray(obj.slots) ? obj.slots : [];
  const slots: TemplateAssetSlot[] = [];
  const seenKeys = new Set<string>();
  for (const s of rawSlots.slice(0, 6)) {
    if (!s || typeof s !== "object") continue;
    const item = s as Record<string, unknown>;
    const key =
      typeof item.key === "string" && /^[a-zA-Z0-9_]{1,32}$/.test(item.key)
        ? item.key
        : `slot_${slots.length + 1}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    const label = typeof item.label === "string" && item.label.trim() ? item.label.trim().slice(0, 40) : key;
    const role: TemplateSlotRole =
      item.role === "actor_identity" ||
      item.role === "actor_secondary" ||
      item.role === "product_hero" ||
      item.role === "scene_anchor"
        ? item.role
        : "product_hero";
    slots.push({
      key,
      label,
      labelEn: typeof item.labelEn === "string" && item.labelEn.trim() ? item.labelEn.trim().slice(0, 40) : label,
      role,
      required: item.required !== false,
      hint: typeof item.hint === "string" ? item.hint.trim().slice(0, 120) : "上传参考图",
      hintEn: typeof item.hintEn === "string" ? item.hintEn.trim().slice(0, 120) : "Upload reference image",
      ...(typeof item.defaultImageUrl === "string" && item.defaultImageUrl.trim()
        ? { defaultImageUrl: item.defaultImageUrl.trim() }
        : {}),
    });
  }
  if (slots.length === 0) {
    slots.push({
      key: "product",
      label: "商品主体图",
      labelEn: "Product Image",
      role: "product_hero",
      required: true,
      hint: "上传清晰的商品主体图",
      hintEn: "Upload a clear product photo",
    });
  }

  const durationSec =
    typeof obj.durationSec === "number" && Number.isFinite(obj.durationSec)
      ? Math.max(4, Math.min(30, Math.round(obj.durationSec)))
      : 12;
  const aspectRatio: TemplateAspectRatio =
    obj.aspectRatio === "16:9" || obj.aspectRatio === "3:4" || obj.aspectRatio === "1:1"
      ? obj.aspectRatio
      : "9:16";
  const defaultResolution: TemplateResolution =
    obj.defaultResolution === "480p" || obj.defaultResolution === "1080p"
      ? obj.defaultResolution
      : "720p";

  const tags = Array.isArray(obj.tags)
    ? obj.tags
        .filter((t): t is string => typeof t === "string" && Boolean(t.trim()))
        .map((t) => t.trim().slice(0, 20))
        .slice(0, 6)
    : ["自定义模版"];

  const beatOutline = Array.isArray(obj.beatOutline)
    ? obj.beatOutline
        .filter((b): b is string => typeof b === "string" && Boolean(b.trim()))
        .map((b) => b.trim().slice(0, 120))
        .slice(0, 8)
    : [];

  const palette: [string, string, string] =
    Array.isArray(obj.posterPalette) &&
    obj.posterPalette.length === 3 &&
    obj.posterPalette.every((c) => typeof c === "string" && /^#[0-9a-fA-F]{3,8}$/.test(c))
      ? [obj.posterPalette[0], obj.posterPalette[1], obj.posterPalette[2]]
      : ["#1f2937", "#374151", "#6b7280"];

  const safeMediaUrl = (u: unknown) => {
    if (typeof u !== "string") return undefined;
    const trimmed = u.trim();
    if (!trimmed) return undefined;
    if (/^(https?:\/\/|\/api\/files\/|\/examples\/|\/templates\/)/i.test(trimmed)) return trimmed;
    return undefined;
  };

  return {
    id:
      typeof obj.id === "string" && /^[a-zA-Z0-9_-]{3,80}$/.test(obj.id)
        ? obj.id
        : `custom-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    category,
    title,
    titleEn: typeof obj.titleEn === "string" && obj.titleEn.trim() ? obj.titleEn.trim().slice(0, 80) : title,
    subtitle:
      typeof obj.subtitle === "string" && obj.subtitle.trim()
        ? obj.subtitle.trim().slice(0, 140)
        : "自定义导入的爆款带货模版",
    subtitleEn:
      typeof obj.subtitleEn === "string" && obj.subtitleEn.trim()
        ? obj.subtitleEn.trim().slice(0, 140)
        : "Custom imported commerce template",
    tags: tags.length > 0 ? tags : ["自定义模版"],
    tagsEn: tags.length > 0 ? tags : ["Custom"],
    durationSec,
    aspectRatio,
    defaultResolution,
    posterPalette: palette,
    posterEmoji: typeof obj.posterEmoji === "string" && obj.posterEmoji.trim() ? obj.posterEmoji.trim().slice(0, 4) : "🎬",
    coverUrl: safeMediaUrl(obj.coverUrl),
    previewVideoUrl: safeMediaUrl(obj.previewVideoUrl),
    promptTemplate,
    beatOutline,
    slots,
    sourceAttribution: typeof obj.sourceAttribution === "string" ? obj.sourceAttribution.trim().slice(0, 80) : "自定义模版",
    custom: obj.custom !== false,
    createdAt: typeof obj.createdAt === "number" ? obj.createdAt : Date.now(),
  };
}
