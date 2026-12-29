# PDF 原件只读标注 / 翻译 / 搜索 · 交付说明

日期：2026-11-29（GMT+8）  
对应需求：「增加一个针对 pdf 文件的内容进行翻译和划线做笔记的功能，也就是对导入的 pdf 文件进行处理，保持文件原样不动，但是可进行标注和搜索」。

---

## 一、改了什么

### 1. 核心原则：原样不动

- 导入的 PDF 以 **Blob 原样存入 `readings` 表**，只读打开、只渲染、只提取文本，**任何路径都不写回 / 覆盖 / 重编码原文件**。
- 划线、想法、译文位置、搜索索引全部是**独立数据**：
  - 逐页文本 / 页数 / 是否有文本层 → `ReadingDoc.pdf_pages`、`pdf_page_count`、`pdf_text_available`（行内字段）；
  - 划线与想法 → `annotations` 表新增行，带 `source:'pdf'`、归一化矩形 `pdf_rects`、原文引文 `pdf_quote`。
- **零新增 Dexie version、零改 `stores()`**：Dexie 仍 v14，原生 IndexedDB 仍 `@v140`，存量数据无迁移、无丢失风险。

### 2. 新增文件（9 个）

| 文件 | 作用 |
| --- | --- |
| `src/domain/pdf.ts` | 纯领域逻辑：矩阵变换、页文本与可选中片段、大小写不敏感搜索、翻译分块、选区矩形归一化 |
| `src/domain/pdfAnnotations.ts` | PDF 标注层 CRUD（`source:'pdf'` 隔离、`owner:'guest'`）、素材跳转分流 |
| `src/services/pdf/web.ts` | 唯一接触 pdf.js / canvas 的平台适配层；worker 本地打包、按需加载 |
| `src/services/pdf/index.ts` | 服务出口 |
| `src/components/pdf/PdfPageView.tsx` | 单页渲染：canvas 原页 + 透明文本层 + 独立标注层 + 搜索高亮 |
| `src/pages/PdfReader.tsx` | 全屏只读阅读页：划线圈注、笔记、选区/整页翻译、全文搜索定位 |
| `scripts/test_pdf.ts` | 67 项纯函数 + 持久化单测（含 OCR 索引、状态、书架与译文管理） |
| `scripts/test_local_translation.ts` | 15 项（归一化 / 精确匹配 / 未收录 / 真实语料与 Tatoeba+UN 双署名校验） |
| `scripts/check_pdf_browser.mjs` | Edge 真实浏览器端到端验收（10 项） |
| `scripts/make_pdf_fixture.py` | 生成可被 pdf.js 解析的两页测试 PDF（无第三方依赖） |

### 3. 修改文件（8 个）

- `src/pages/Import.tsx`：书籍页签新增 `.pdf`，真实提取逐页文本并保存原件 Blob，导入后直接进 `/pdf/:id`；素材列表显示「PDF（原件只读）」。
- `src/App.tsx`：新增 `/pdf/:id` 路由（全屏，不套 AppShell）。
- `src/pages/Reader.tsx`：旧链接 / 其它入口误入时重定向到 PDF 页，不让 PDF 掉进文本分页管线。
- `src/domain/types.ts`、`src/domain/learning.ts`：新增行内可选字段与 `saveReading` 的 PDF 入参。
- `vite.config.ts`：PWA precache 纳入 `.mjs`（pdf.js worker），否则离线打不开 PDF。
- `package.json` / `package-lock.json`：新增 `pdfjs-dist@4.10.38`（精确锁版本），测试脚本追加 PDF 单测。
- 前提卡正本（上层目录）：同步技术栈、页面清单、红线、实测事实与更新日志。

### 4. 关键实现取舍

- **没有走后端 PDF→PNG 转换 / OCR 链路**：那条路会把原件变成图片，且依赖服务端，不符合「原样不动 + 离线」。改为浏览器端 pdf.js 渲染原页。
- **首次新增前端运行时依赖**：pdfjs-dist 4.10.38 精确锁定，**动态 `import()` 分包**，主 chunk 未增大（861.59 KiB）；worker 1.38 MB 与 PDF chunk 365 KB 均进 precache。
- **文本层坐标**：按 pdf.js 官方 `TextLayer` 的 `atan2(tx[1], tx[0])` 算旋转角；页面宽度由 scale 决定而非 CSS 压缩（否则 canvas 缩放而文本层不缩，划线会整体错位）。初始按视口自适应，用户放大后可横向滚动。
- **翻译（17:16 改为本地语料精确查找，20:44 并入 UN Corpus）**：不再依赖在线服务。语料来自两处用户本地数据：① Tatoeba 英中句对（manythings.org/anki 的 `cmn-eng.zip`）30,150 对；② `data/UN CORPUS/UNv1.0.en-zh.tar.gz.00/.01` 联合国平行语料，流式抽取 200,000 对。合并后 **230,150 对**，按首字母分 25 片放在 `data/translation/v1/`（47MB，不参与打包、按需加载单片、CacheFirst 离线缓存）；归一化后**精确匹配**，整段未命中则逐句查，未命中的句子标 `[未收录]`、一句未命中显示「本地翻译语料未收录这句话」，**不用近似句冒充译文**。Tatoeba 保留 CC BY 2.0 FR 逐句署名，联合国语料标记 `UN Corpus v1.0` 并在设置页显示所需引用（Ziemski et al., LREC 2016）。
- **译文管理**：译文自动存 `ReadingDoc.pdf_translations` 行内字段（零 schema 变更），刷新后仍在；译文面板可回看页码/原文/译文/署名，支持单条复制、删除、复制全部；与划线笔记并列。
- **采用本地语料的原因**：用户选择「先下载数据再查找」，且后端未配置 `TRANSLATE_API_URL` / LLM key。OPUS-100 句子级 parquet 在 HF 上（142MB）当前网络不可达，故用可稳定下载的公开句子对先把链路打通；数据文件可替换，接口不变。
- **搜索**：只对真实提取出的文本与明确标记的 OCR 索引做大小写不敏感匹配；无文本层（扫描版图片 PDF）时显示「该页无可提取文本（可点顶部 OCR 识别）」，不编造结果。
- **OCR 回退（负责人追加决策后接入，16:53 再精简）**：导入时若 PDF 没有文本层，**自动**把每页渲染成 JPEG 交给既有 PaddleOCR 全书识别，结果随原件一起保存，无需再点按钮。识别文本另存 `pdf_ocr_pages` 只补空页作搜索索引，来源标明 `extracted / ocr / mixed`，绝不冒充原件内嵌文字。状态与原因写 `pdf_ocr_status / pdf_ocr_message`，阅读页只用一条提示条展示；失败时条内保留一个低调的「重新识别」文字入口，顶栏不再有 OCR 图标、也没有 OCR 面板。OCR 不可用不阻塞导入，如实提示、不编造文本。后端每批 20 页、限流 10 次/小时。
- **进书架（负责人追加决策后接入）**：PDF 导入默认 `on_shelf:true`；首页书架与「我的 → 我的书籍」都显示 PDF 卡片（标注 `PDF · N 页`）并跳 `/pdf/:id`；`getShelfBooks` 口径扩为 `book|pdf`，多行代码仍共用 `readingHref` 分流。
- **大部头 OOM 修复（20:18 追加）**：用户导入 150MB 全集后打开阅读页报 Out of Memory。根因三处：① `openPdfDocument` 先 `blob.arrayBuffer()` 再 `Uint8Array`，150MB 文件在主线程产生数百 MB 峰值；② 打开时把**每一页**的 handle 与文本全部预取（导入时已存 `pdf_pages`，属重复劳动）；③ `pages.map` 同时挂载上千个页面组件。现改为 `blob:` URL 让 worker 按 Range 流式读取、页数只记数字、只加载并挂载**当前页**，搜索文本用导入时已存的 `pdf_pages`。
  - 验收：新增 `scripts/check_pdf_large.mjs`，600 页夹具实测打开后 JS 堆 **10.2 MB**、只挂 1 个 canvas、连续翻 20 页堆增长 **0.9 MB**，全部通过；截图 `验收证据/pdf-large-check.png`。
  - 交互变化：从「纵向连续滚动所有页」改为「一次一页 + 上一页/下一页/搜索跳页」；页码与书签继续持久化到 `last_page`。
  - 未复现项：合成的 150MB 单页大流文件在 puppeteer `uploadFile` 阶段超时（页面仍停在初始态），属工具传输限制，非应用打开阶段；真实 150MB 文件的打开阶段未在本机直接复现。

---

## 二、验证了什么

| 项目 | 结果 |
| --- | --- |
| `npx tsc --noEmit` | 通过，0 错误 |
| `npm test` | 通过，35 套 0 失败（PDF 67 项 + 本地翻译 15 项断言，含 fake-indexeddb 真实 Dexie 路径） |
| `npm run build` | 通过；precache 17 条 / ~3043 KiB，词库零泄漏 |
| `python scripts/check_pwa.py` | 11 项全过（含 worker 产物与翻译语料缓存路由） |
| Edge 真实浏览器验收 | **17/17**：导入 → worker 渲染 → 文本层选区 → 跨页搜索跳页 → 划线 → 刷新后仍在 → 翻译语料清单可加载 → 翻译给出语料结果或未收录提示 → 扫描版导入自动 OCR 且如实提示 → 无 OCR 工具栏按钮 → 仅提示条文字重试 → 书架出现 PDF → 点击书架卡片进只读页 |
| 大部头内存 / 丛书验收 | 600 页 PDF 内存回归 **7/7**（堆 10.2MB，翻 20 页 +0.9MB）；大 EPUB 丛书 **8/8**（目录、3 册、子册阅读、书架单入口、小 EPUB 原行为） |
| 视觉复核 | 截图 `验收证据/pdf-browser-check.png`（原页与划线）、`验收证据/pdf-bookshelf-check.png`（书架 PDF 卡片） |

四件套与浏览器验收的原始输出见本轮会话记录；截图与 PDF 夹具在 `验收证据/`。

---

## 二·补 5：扫描页 OCR 文本层，和第 1 册一样能原位选中（2026-12-01 21:57）

用户发现 Downloads 里《1000 Basic English Words》只有第 1 册能选中，第 2/3/4 册不行。核查：第 1 册 pdfjs 第 1 页有 29~43 个文本片段（真文本层），第 2/3/4 册 **0 个**（纯扫描图片）。用户裁定：「和 1 册一样」——扫描页也要原位选中。

**做法**：后端 PaddleOCR 的 JSONL 里本来就有 `rec_boxes/rec_polys`，`OcrBlock.bbox` 早已解析但没对外暴露。本次把坐标链路打通：
- 后端：`JobStatusResponse` 加 `blocks`（原图像素坐标），`syncScanRow` 从 `raw_ocr_json.responseBlocks` 读回；顺手修了 Paddle 失败码从 `data` 里读（原来误报 `paddle_0 / Success`）。
- 前端：`normalizeOcrBlocks()` 按渲染图片尺寸把 bbox 归一化到 0..1，存 `ReadingDoc.pdf_ocr_blocks` 行内字段（零 schema 变更）；`PdfPageView` 无原生文本层时用 OCR spans 生成同构透明文本层，`captureSelection` 与搜索高亮同步改用 `renderSpans`。
- 原件仍一像素不动；OCR 文本仍是索引，现在额外提供定位能力，不冒充原件内嵌文字。

**端到端验证**：从用户第 1 册截一页真实画面 → 生成无文本层单页扫描 PDF（`验收证据/scan-real-1page.pdf`，已验证 pdfjs 提取 0 个文本片段）→ 导入触发 OCR → 文本层出现 "Basic English Words"，真实鼠标拖拽选中 "Basic English"，**划线工具条正常弹出**；有文本层第 1 册第 7 页回归同样通过。
全量：前后端 typecheck/test/build 全绿，PDF 17/17、导入静默 3/3、EPUB 6/6、丛书 8/8、600 页内存 7/7、OCR 断网 4/4 全通过。

---

## 二·补 4：导入页静默处理（2026-12-01 20:56）

用户反馈截图里「自动 OCR：正在把页面转成图片 88 / 88」刷了两行，还有「弱提示：支持 TXT / EPUB / PDF…」。按要求改为：

- OCR 进度回调不再写状态栏（静默识别）；**失败原因仍在阅读页提示条如实显示**，红线不变。
- 删除三处「弱提示：…」文案块（书籍 / 音频 / 扫描）。
- 同一状态此前被 `busy &&` 和 `status &&` 渲染两次，合并为一行。
- 验收：`scripts/check_import_ui.mjs` 3/3（无弱提示、OCR 不刷进度、状态不重复）；PDF 17/17、EPUB 6/6 无回归。

---

## 二·补 3：EPUB 阅读器功能对齐（2026-12-01 20:06）

用户指出最初需求是「PDF 和 EPUB 都能翻译、划线做笔记、搜索，文件保持原样」。核查结论：**PDF 的划线/笔记/搜索/翻译入口一直在**（17/17 验收覆盖），中间改的是 PDF 的 OOM、OCR 与单页渲染，没有删功能；EPUB 此前只有划线/想法，**确实缺全文搜索和选区翻译**。本次补齐：

- **全文搜索**：阅读页顶栏新增「搜索全文」，按当前分页方案拼索引（不额外存数据），命中列表显示页码 + 片段，点击跳页；查不到显示未找到。
- **选区翻译**：划词菜单新增「翻译」按钮，走本地语料精确查找（复用 PDF 的同一套查找与署名），译文可复制；查不到显示「本地翻译语料未收录这句话」，不编造。划线、写想法入口保留。
- **顺手修一致性**：TXT/EPUB 导入此前默认不上架（PDF 默认上架），导致导入后书架找不到书；现在统一 `on_shelf:true`。
- 验收：`scripts/check_epub_features.mjs` 6/6（导入→书架→搜索命中→跳页→翻译按钮→未收录提示）；PDF 17/17、丛书 8/8、600 页内存 7/7、OCR 断网 4/4 全绿。

---

## 二·补 2：OCR 识别失败 / 只能识别 20 页（2026-12-01 排查）

用户反馈：导入的 PDF 自动 OCR 失败，点「重新识别」报 `重新识别未成功：Failed to fetch`，且只能识别 20 页。

**根因**
1. `Failed to fetch` = 旁路后端 8787 没启动（本机实测 `curl /api/health` 不通）；`requestJson` 把浏览器原始 TypeError 直接抛给 UI。
2. 后端 `SERVER_MAX_BATCH_FILES = 20`、限流 10 次/小时；前端每批 20 页。大文件撞限流后**只完成前 20 页**。
3. 自动 OCR 只要有任一页成功就标 `status='done'`，重试入口消失 → 用户卡在「只识别 20 页」无法继续。
4. 重试会把全书页码重新提交，已成功页白跑一遍，更快撞限流。

**修复**
- `requestJson` 把 fetch 断线统一转成 `backend_unreachable`，`ocrFailureMessage` 翻成「本地后端服务未连接：请确认 shutree 后端已启动（默认 127.0.0.1:8787）」；限流错误补上「每批 20 页、每小时 10 次」说明。
- `pendingOcrPages(existing, numPages)` 纯函数：只返回还没文本的页码；重试跳过已完成页，提示「将补识别 N 页（已完成 M 页跳过）」。
- 自动 OCR / 重试只要仍有页未识别，状态保持 `failed`，**重试入口一直保留**；提示显示累计 `已识别 X/N 页，剩余 Y 页待识别`。
- 后端已在本机启动验证：`/api/health` 200，PaddleOCR 令牌/公开开关均已配置。

**验收**：断网模拟 4/4（提示人话、不暴露 Failed to fetch、重试入口保留）；PDF 17/17；600 页内存 7/7；四件套 + PWA 11 项全绿。
**OCR 结果的用途（19:53 补充说明）**：识别文本只写入 `pdf_ocr_pages` 作**搜索索引**——跨页搜索命中跳页高亮、来源如实标 `extracted / ocr / mixed`；**不会叠回页面文本层**，所以扫描版页面上本来就没有可选中的文字（红线：不用 OCR 结果冒充原件内嵌文字）。有文本层的 PDF 选中/划线功能正常（17/17 复验通过）。21:23 用用户 Downloads 里那本真实 PDF（6.4MB / 92 页 / 43 个文本片段）在第 1、2、7 页做真实鼠标拖拽，均能选中且工具条出现。用户反馈其浏览器为国产 Chromium 系（夸克/360/QQ/搜狗）「完全没有蓝色高亮」，故给文本层补了显式兼容样式：`-webkit-user-select:text` / `user-select:text` / `-webkit-touch-callout:default`、canvas `pointer-events:none`、文本层 `zIndex:1`（避免国产浏览器对 Tailwind utility 支持不全、或把透明文字判为不可选）。需在用户实际浏览器确认；建议切「极速模式」并 Ctrl+Shift+R 硬刷新（PWA SW 缓存）。21:13 用户明确纠正方向：**要的就是有文本层 PDF 这种原位选中能力，不要 OCR 文字面板；OCR 识别是作为 RAG 的数据来源，不是把导入书籍内容再导出一遍**。OCR 文字面板已于 21:13 再次撤销（20:01 曾撤销、21:04 短暂恢复）。

**OCR 数据现状（21:13 核查）**：OCR 文本只写入 `ReadingDoc.pdf_ocr_pages`，当前仅用于 PDF 内搜索命中与来源标记；项目里**尚无 RAG / 知识库 / AI 问答入口**。若要让 OCR 成为 RAG 数据源，需要另建索引与问答链路——这是后续架构工作，不属于阅读器功能。

**限制**：后端需保持运行。按用户 19:39 要求已**取消限流**：`ocr.ts` 的 IP 限流默认关闭（可用 `OCR_RATE_LIMIT_PER_HOUR=<正整数>` 恢复），`SERVER_MAX_BATCH_FILES` 从 20 提到 PaddleOCR 上游上限 100，前端 `BATCH_SIZE` 同步 100。实测连续 12 次请求无 429、单次提交 21 张图片返回 202/count=21。

---

## 二·补：大部头 EPUB → 整套丛书（21:15 已实施）

- 路径：`data/UN CORPUS/书虫·牛津英汉双语读物(全套)(套装共137册)...epub`（6,155 个 zip 条目，解压后约 162MB）。它是 EPUB，20:18 的 PDF OOM 修复不覆盖这条链路。
- 按你的要求**保持一个整体**：书架只有一个丛书入口，点进去是二级目录，里面是各册，每册仍走原阅读器。
- 触发条件：解压文本 > 8MB 才拆；小 EPUB 仍按单本保存（原行为不变）。
- 实现：`extractEpubChapters()` 按 spine 逐章读，按章节边界每 ~4MB 分一册；子册 `on_shelf:false` + `series_id/series_index`，容器 `is_series:true` + `series_children`，全部是 `ReadingDoc` 行内可选字段，**零 schema 变更**。新路由 `/series/:id` 显示目录；`readingHref` 对丛书分流。
- 验收：`scripts/check_epub_series.mjs` 8/8（大 EPUB → 丛书目录 → 3 册 → 点开子册正文 → 书架仅 1 个入口 → 小 EPUB 仍是单本）；截图 `验收证据/epub-series-check.png`。
- 边界：JSZip 导入阶段仍需把 157MB 压缩包解压到内存（未做流式 unzip），但不再把 162MB 拼成单字符串入 Dexie、也不再由阅读器全量分段——OOM 主因已移除。真实 157MB 文件未在本机端到端跑（上传工具限制）。

---

## 三、还有什么没做

1. 真实移动设备（无 adb / 真机）、跨内核矩阵（仅 Edge）——均为 N/A，不是通过。
2. OCR 已接链，但本机**没有真实 PaddleOCR 令牌**：只验证了「不可用时如实提示、不编造文本」与索引存储/来源标记；真实识别准确率与整书批处理未验证。
3. 批量 PDF 管理、译文 / 笔记的文件导出（当前只支持复制文本）、跨端同步（新增标注写 `owner:'guest'`，与现有无账号体系一致）。
4. 本地语料只有 30,150 条短句，真实 PDF 句子命中率预计很低；命中时给出真实译文，未命中如实显示未收录。这是「本地查找、不编造」的代价。
5. 生产部署需把 `data/translation/v1/` 作为静态目录部署（dev/preview 已由 vite 中间件映射），否则翻译语料加载失败。
6. 大 PDF（数百页）的内存与长文档滚动性能未压测；当前逐页懒渲染（视口外 700px 才绘制）；OCR 全书受后端 10 次/小时限流。
7. 标注 `pdf_rects` 为页面容器归一化坐标，页面比例变化后仍可复现；但若用户旋转 PDF 页面方向（pdf.js rotation）未单独验证。

---

## 四、需要你决策什么

已确认并执行：**接受 precache 增长**（~1093 → ~3043 KiB）、**接 OCR 回退**、**PDF 进书架**、**同步共享盘副本**（已另存为新文件 `产品前提卡-给协作方-2026-11-29.md`，原副本未覆盖）。

仍需你决策：
1. **OCR 令牌**：确认后端 `server/.env` 的 `PADDLEOCR_ACCESS_TOKEN` 已配置后，做一次真实扫描版 PDF 的端到端识别验收（当前本机无令牌，未验证）。
2. **全书 OCR 的批次策略**：当前每批 20 页、后端限流 10 次/小时，超大 PDF 需要分批多轮；是否要做断点续识别与进度持久化。
3. **前提卡共享盘同步**：已下载最新副本并合并本地正本（补入 Drive 独有的 11-25 PR #15 条目，并加注来源与 v7/v14 口径差异）。按你选择的「另存为新文件」方案，已上传为 `产品前提卡-给协作方-2026-11-29.md`（file_id `dhjwvgnEUIAy`），**原副本未覆盖**。✅ 16:53 精简改动后，按负责人「覆盖」授权已用本地正本覆盖该文件（file_id 不变）；下载复核与本地正本 MD5 完全一致（原副本 `产品前提卡-给协作方.md` 始终未动）。
4. **翻译语料规模**：当前 30,150 条短句命中率有限；若要更大语料（如 OPUS-100 20 万对），给我可下载的文件或镜像即可替换 `data/translation/v1/`，前端接口不变。
