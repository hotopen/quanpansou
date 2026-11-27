# 前端规格

> 目标：与 `quanpan.xyz` 视觉与交互高度一致，原生实现、零构建、离线可用。
> 所有数值来自对原站 CSS 的实测（颜色、尺寸、动效曲线）。

---

## 1. 页面状态机

`body` 的 class 驱动三态，CSS 负责过渡：

```
page-home ──(提交搜索)──► page-searching ──(有结果)──► page-result
     ▲                          │                          │
     └────────(清空/返回)────────┴──────(无结果/出错)───────┘
```

| 状态 | body class | 可见区块 | 隐藏区块 |
|---|---|---|---|
| 首页 | `page-home` | brand / search / orbit | loading / result |
| 搜索中 | `page-searching` | brand（shrink）/ search / loading | orbit / result |
| 结果页 | `page-result` | brand（shrink）/ search / result | orbit / loading |

---

## 2. HTML 骨架

```html
<main class="home">
  <div class="brand">
    <div class="brand-logo"><a href="./"><img src="/assets/icons/logo.svg" alt="全盘搜索"></a></div>
    <h1 class="brand-slogan">找网盘资源，<span class="brand-slogan-strong">全盘搜索</span>帮你搞定</h1>
    <div class="brand-subtitle">
      <div class="brand-subtitle-item"><i class="icon icon-yes"></i>主流网盘全覆盖</div>
      <div class="brand-subtitle-item"><i class="icon icon-yes"></i>链接有效性检测</div>
      <div class="brand-subtitle-item"><i class="icon icon-yes"></i>真免费无广告</div>
    </div>
  </div>

  <div class="search">
    <form class="search-form big" id="searchForm" autocomplete="off">
      <input id="searchInput" class="search-input" placeholder="输入影片名称" maxlength="100">
      <button type="button" class="search-clear" id="searchClear" aria-label="清除">
        <i class="icon icon-no"></i>
      </button>
      <button type="submit" class="search-btn">
        <i class="icon icon-search"></i><div class="loader" hidden></div>
      </button>
      <div class="suggest-box" id="suggestBox" hidden></div>
    </form>
  </div>

  <div class="orbit" hidden><!-- 见 §4 --></div>

  <div class="search-loading" hidden><!-- 跑马灯 --></div>

  <div class="result-main" hidden>
    <div class="result-meta" id="resultMeta"></div>
    <nav class="tabbar" id="tabbar"></nav>
    <div class="tabpanel" id="tabpanel"></div>
  </div>
</main>

<footer class="footbar">© 2026 全盘搜索. All Rights Reserved.</footer>
<div class="toast" id="toast"></div>
<div class="transfer-modal" id="transferModal" hidden><!-- 详情弹层 --></div>
```

---

## 3. 设计令牌（CSS 变量）

```css
:root {
  /* 品牌 */
  --brand: #6d81e2;
  --brand-deep: #5268ff;
  --grad-1: #d965ff;
  --grad-2: #658eff;
  --grad-3: #28c566;

  /* 文字 */
  --text: #464646;
  --text-strong: #1f2937;
  --text-weak: #6b7280;
  --text-muted: #9ca3af;

  /* 线与面 */
  --border: #e5e7ed;
  --bg-soft: #f7fcff;
  --bg-tab: #e5e7ed;
  --bg-btn: #edf3ff;
  --bg-btn-hover-1: #4577fc;
  --bg-btn-hover-2: #2356dc;

  /* 状态 */
  --ok: #15803d;
  --bad: #d53131;
  --warn: #f39c12;

  /* 尺寸 */
  --container: 900px;   /* ≥1440px 视口时 1000px */
  --gutter: 16px;       /* ≤720px 时 14px */
  --radius-lg: 14px;
  --radius-md: 12px;
  --radius-sm: 8px;

  /* 动效 */
  --ease-pop: cubic-bezier(.2,.7,.3,1);
  --dur-shrink: .4s;
  --dur-flip: .35s;
}
```

---

## 4. 组件规格

### 4.1 品牌区

| 属性 | 桌面 | 移动端 |
|---|---|---|
| 高度 | `clamp(160px, 26vh, 260px)` | `clamp(150px, 24vh, 210px)` |
| 收缩后高度 | 110px | 58px |
| 下边距 | `clamp(16px, 2.4vh, 28px)` | 18px |
| 收缩后下边距 | 18px | 14px |
| 网格对齐 | `align-content: center`（必须，否则行被拉伸，标语与卖点之间出现 100px+ 空隙） | 同 |
| 过渡 | `height .35s ease, margin-bottom .35s ease` | 同 |

标语：`clamp(24px, 2.4vw, 40px) / font-weight 900 / #222 / margin 18px 0 0`。
渐变字：`linear-gradient(135deg, #cf54f7, #507dff, #19bc12)` + `background-clip:text`。
波浪装饰：底部 `15px` 高，用自绘 SVG（替代原站 webp）。
卖点：`15px`，`padding 0 10px`，对勾 `9px` 圆形绿边。

**结果页头部（`body.page-result .topbar`）**：品牌与搜索变成一行并吸附顶部

```
display:flex; align-items:center; gap:14px; padding:10px var(--gutter)
background rgba(255,255,255,.93) + backdrop-filter blur(12px)
box-shadow 0 1px 0 #e5e7ed, 0 6px 18px rgba(15,23,42,.04)
.logo 40×40（点击原地回首页）  .search flex:1
```

首屏（`page-home`，≥721px 且 ≥640px 高）以 `justify-content:center` 垂直居中，
内容高于视口时自动回落为正常流（不会出现顶部不可滚动的裁切）。

### 4.2 搜索框

| 属性 | 值 |
|---|---|
| 边框 | `2px solid #6d81e2` |
| 圆角 | 14px |
| 内边距 | 2px，`min-height 50px`（移动端 48） |
| 输入框 | `padding 10px 14px / 16px`（移动端字号保持 16px，避免 iOS 聚焦自动放大） |
| 按钮 | 宽 50px / 圆角 10px；`pointerdown` 捕获指针后 `pointerup` 提交，布局位移也不丢点击 |
| hover | 背景 `#f4faff`，按钮图标渐变 `#d965ff→#658eff→#28c566` |
| 清除按钮 | 34×34 圆形热区，图标 18px，颜色 `#9ca3af`，hover `#4b5563` |

### 4.3 轨道动画（首页）

```
容器 360×360，不再上移（top:0），z-index:-1
外层容器桌面 392 高 / 移动端 318 高，整环完整可见（避免被搜索框切掉图标）
中心球 66×66 白底
内环 220（虚线 2px rgba(0,0,0,.08)），外环 340（rgba .06）
图标 44×44，白底圆形 + 阴影 0 4px 14px rgba(15,23,42,.12)
```

| 动画 | 参数 |
|---|---|
| 公转 | 内环 90s / 外环 120s 反向，`rotate + translateY(-r) + rotate(-θ)` 保持正立 |
| 呼吸 | 每个图标独立 `--dur: 7s–13s`、`--wave` 负延迟，互不同步 |
| 脉冲圈 | 3 个，4s，`scale(.6→1.8)` + 淡出 |
| 中心光晕 | 10s 循环，四色 `#d7ebf7→#ecd4f4→#d4f0f2→#fffae0` |
| 粒子 | 5 个，3–5s 漂移 |

移动端：容器 280，图标 36，环 176/264，半径 -88/-132。

### 4.4 加载态（跑马灯）

```
容器 80×250，两侧渐隐遮罩
图标 48×48，白底圆，阴影
整条 8.8s 线性循环，位移 -45px/格
文案：全盘搜索中...  15px 700，圆角胶囊边框
```

### 4.5 结果 Tab

| 属性 | 值 |
|---|---|
| 容器 | `.tabbar` 左右负边距做到整屏宽；`.tab-box` `padding 12px var(--gutter) 0`，横向滚动，隐藏滚动条 |
| 溢出提示 | 真溢出时 JS 加 `.fade-right` / `.fade-left`，用 `mask-image` 做 34px 渐隐 |
| 项 | `padding 6px 11px 9px`，圆角 8，右外边距 5，底色 `#e5e7ed` |
| 激活 | 白底，`#202020`，名字 700 |
| 名称 | 16px `#505050` |
| 计数条 | 高 3px 宽 12px 圆角 10，激活时用网盘品牌色（`--c`） |
| 键盘 | `role="tablist"` / `role="tab"` + `tabindex`，Enter/空格切换，左右方向键移动 |

### 4.6 结果项

| 属性 | 值 |
|---|---|
| 容器（桌面） | `display:flex`，`padding 15px`，`gap 15px`，边框 `#e5e7ed`，圆角 12，上边距 10，`overflow:hidden` |
| 容器（≤720px） | `display:grid`，`grid-template-columns: minmax(0,1fr) auto`，`align-items:end`，`padding 14px`，上边距 8 |
| hover | 仅 `@media (hover:hover)` 生效：背景 `#f7fcff`，标题变 `#2356dc` |
| 图标 | 32×32，圆角 12，内部图 65%（移动端隐藏） |
| 标题 | 15px 700，最多 2 行，`overflow-wrap:anywhere`（不把 DTS-HD 这类词拆碎） |
| 标签 | 12px，`padding 6px 7px`，圆角 5，最多 5 个 |
| 元信息 | 13px `#6b7280`，网盘名 + 相对时间，分隔竖线 2px |
| 按钮 | `padding 6px 18px`，圆角 8，底色 `#edf3ff`，字色 `#2356dc`（移动端隐藏，整行可点） |
| 状态徽标 | 11px，`padding 3px 10px`；**移动端放在网格第 2 列**与信息行同排，不再绝对定位压住文字 |

标签配色：

```css
.tag-reso   { background:#eaf1ff; color:#2356dc; }  /* 分辨率 */
.tag-quality{ background:#fff0f0; color:#cd3535; }  /* 画质 */
.tag-year   { background:#f8f0de; color:#b35e27; }  /* 年份 */
.tag-ep     { background:#f3ecff; color:#7c3aed; }  /* 集数 */
.tag-fps    { background:#fdeef6; color:#c026a3; }  /* 帧率 */
.tag-codec  { background:#eafaf1; color:#1e874b; }  /* 编码 */
.tag-audio  { background:#e7f7f8; color:#0e7c86; }  /* 音轨 */
.tag-lang   { background:#eef1f6; color:#4b5670; }  /* 语言 */
```

### 4.7 详情弹层

```
遮罩 rgba(15,23,42,.55) + blur 4px
面板 max-width 400，max-height 90dvh，圆角 16，阴影 0 20px 60px rgba(15,23,42,.25)
头部 position:sticky（长内容滚动时标题与关闭键常驻），padding 18px 22px 12px
体 padding 8px 26px 28px
移动端 ≤720px：底部抽屉，圆角 18 18 0 0，max-height 92dvh，体 padding 6px 20px 22px
             + padding-bottom env(safe-area-inset-bottom)
```

内容分区：

1. 标题 + 网盘
2. 倒计时（10:00，等宽数字，圆点脉冲）
3. 分享链接（可点）+ 复制
4. 提取码（等宽）+ 复制
5. 二维码（可选）
6. 推广位提示
7. 一键复制全部

### 4.8 Toast

`bottom 40px`，深色 `rgba(31,41,55,.92)`，圆角 8，13px，`opacity/translate` 过渡 .2s。

---

## 5. 交互细节

| 交互 | 行为 |
|---|---|
| 输入 | 150ms 防抖后请求联想；清除按钮在非空时显示（34×34 热区，pointerdown 不失焦） |
| 提交 | 表单 submit / 按钮 `pointerdown` 捕获指针 + `pointerup` 提交（按下后布局位移也不丢点击）；400ms 内重复触发只算一次 |
| 空关键词 | Toast「请输入关键词」并聚焦输入框，不再静默无反应 |
| 回车 | 先 `blur`（收软键盘）→ `scrollTo(0,0)` → 提交；URL 同步为 `?q=`（`replaceState`，保留 `mock` 等调试参数） |
| 首页按钮 | 点击 Logo **原地**回首页（`page-home`，清空结果与 `?q=`），不整页刷新；`scrollRestoration = manual` |
| 结果页头部 | 吸附顶部，滚动时搜索框与首页按钮常驻 |
| 联想 | ↑↓ 选择、Enter 采用、Esc 关闭、点击外部关闭 |
| 结果加载 | 首屏 30 条，`IntersectionObserver` 触底加载下一批（rootMargin 300px） |
| 获取 | 点击 → 弹层 → 三阶段进度 → 成功后展示链接/提取码 |
| 进度条 | **只跟后端 `stage` 推进**：验证 4→18%、转存 18→48%、分享 48→86% 封顶，阶段内按 `1-e^(-t/τ)` 渐近爬升；拿到结果才切视图，前端不预设完成度（旧实现 2.4s 冲到 88% 造成「资源没到、条先跑完」） |
| 排队 | 任务 `pending` 超过 1.2s 才显示「排队中，等待转存…」，避免一闪而过 |
| 倒计时到期 | 按钮变「重新获取」，再次 acquire（命中缓存则秒回） |
| 检测结论 | 写回数据层 + 刷新当前 DOM；切 Tab 往返不回退「待检测」 |
| 移动端 | 卡片整行可点；状态徽标与信息行同排（grid 第 2 列） |
| 键盘 | Tab 切 Tab（Enter/空格，←/→ 移动）；卡片 `tabindex=0`，Enter/空格打开 |
| 微信/QQ | 检测 UA → 全屏「在浏览器打开」引导 + 复制链接 |

---

## 6. 图标方案

| 类型 | 来源 | 说明 |
|---|---|---|
| 站点 Logo | 自绘 SVG | 渐变圆角方块 + 盘形镂空 |
| 网盘图标 | simple-icons 官方 SVG 优先 | 单色 + CSS `mask` 上品牌色 |
| 缺失网盘 | 自绘 | 品牌色圆角块 + 字母/短名（夸克 Q、115 1、123 #、磁力 M、电驴 E） |
| UI 图标 | 内联 sprite.svg | search / clear / yes / no / question / copy / qr / close / arrow |

品牌色（来自 `/api/cloud-types`）：

| 网盘 | 色值 |
|---|---|
| 夸克 | `#3a25dc` |
| 迅雷 | `#1190f2` |
| 百度 | `#05a7ff` |
| UC | `#ec813f` |
| 移动 | `#0090fe` |
| 光鸭 | `#ff6800` |
| 阿里 | `#7180f3` |
| 天翼 | `#f1771a` |
| 115 | `#234887` |
| PikPak | `#0ea5e9` |
| 123 | `#597dfc` |
| 磁力 | `#da4453` |
| 电驴 | `#ae5130` |

---

## 7. 响应式

| 断点 | 变化 |
|---|---|
| `≥1440px` | 容器 900 → **1000px** |
| `≥721px 且 ≥640px 高` | 首页首屏垂直居中（`justify-content:center`），内容超高自动回落 |
| `≤720px` | `--gutter: 14px`；品牌区 `clamp(150px,24vh,210px)` / 收缩 58px；轨道容器 318；结果项改 grid（徽标第 2 列）；隐藏图标列与操作列；详情弹层变底部抽屉（92dvh + 安全区）；Toast 抬高到安全区 |
| 结果页（所有宽度） | 顶栏吸附：Logo 40 + 搜索框一行 |

**注意**：不要在输入框聚焦时改品牌区高度（旧实现用 `:has(input:focus)` 加高 20~90px），
按下提交按钮的瞬间会失焦、布局回弹，点击目标跑掉 → 表现为「点搜索没反应」。

---

## 8. 前端文件与职责

```
public/js/
├─ app.js       状态机、表单、清除、提交、中断、回首页、Tab 渐隐、微信引导
├─ api.js       fetch 封装、错误码 → 文案、超时与重试
├─ render.js    Tab/列表/标签/加载更多/空态/错误态/键盘可达
├─ suggest.js   联想下拉 + 键盘导航
├─ modal.js     弹层渲染、三阶段、倒计时、复制
├─ util.js      escapeHtml / 相对时间 / 剪贴板 / 历史 / URL 规范化
└─ icons.js     sprite 注入（可选）
```

---

## 9. 无障碍与性能

| 项 | 要求 |
|---|---|
| 对比度 | 正文 ≥ 4.5:1（`#464646` on white） |
| 键盘 | 搜索框、Tab、按钮、弹层关闭均可键盘操作 |
| 焦点 | `:focus-visible` 显示 2px 主色环 |
| 动效 | `prefers-reduced-motion` 时停轨道/粒子/跑马灯 |
| 图片 | `loading="lazy"`、`decoding="async"` |
| 首屏 | CSS 内联关键变量；JS 用 `type="module"` 延迟加载 |
| 离线 | 无外链字体/图标；图标全本地 |

---

## 10. 前端验收清单

- [ ] 首页：Logo、渐变标语、波浪、三条卖点、搜索框、整环轨道、粒子
- [ ] 搜索中：品牌收缩、跑马灯、文案
- [ ] 结果：Tab 计数条用品牌色、标签最多 5 个、相对时间、无限加载
- [ ] 详情：链接/提取码/复制/倒计时/二维码/失效态
- [ ] 空态与错误态文案
- [ ] 360 / 390 / 414 / 768 / 1024 / 1280 / 1440 / 1920 无横向滚动
- [ ] 聚焦输入框不产生布局位移；单击搜索按钮一次即触发
- [ ] 回车后页面停在顶部；点击 Logo 原地回首页（不刷新）
- [ ] 结果页滚动时搜索框吸附在顶部
- [ ] 移动端状态徽标与信息行不重叠、不溢出卡片
- [ ] 微信 UA 引导页
- [ ] `prefers-reduced-motion` 生效
- [ ] 无任何外网请求（除 `/api/*`）