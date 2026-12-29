# Local Knowledge MCP 只读技术栈审计报告

- 审计时间：2026-12-02 11:45–12:10（GMT+8）
- 审计对象：`D:\插件\访问本地文件\local-knowledge-mcp`
- 启动方式（来自 `C:\Users\lagom\.workbuddy\mcp.json`）：`.venv\Scripts\python.exe -m lkm.mcp.server_sdk`，`cwd` 同上，`PYTHONPATH=src`，`HF_HUB_OFFLINE=1`、`TRANSFORMERS_OFFLINE=1`
- 审计纪律：全程只读。未修改源码、配置、数据库、索引；未安装依赖、未下载模型、未重建索引、未批量导入、未重跑会写临时状态的测试套件。所有 Python 探测均使用 `-B` / `PYTHONDONTWRITEBYTECODE=1`，SQLite/Qdrant 存储均以 `mode=ro` URI 打开。
- 分级定义：**A 已安装** / **B 已实现** / **C 已实际运行** / **D 已验收** / **E 仅规划** / **F 尚未建设**。D 指存在既有验收证据文件，不代表本轮重跑测试。

---

## 一、结论速览

| # | 核实项 | 结论 | 关键事实 |
|---|---|---|---|
| 1 | 文档处理库 | PDF A/B/C/D；DOCX A/B/C/D；PPTX A/B/C/D；EPUB A/B/C(历史)/D(历史)；TXT A/B/C/D | PDF 用 PyMuPDF 1.28.2；DOCX/PPTX/EPUB/TXT 用 Python 标准库，未安装 python-docx/python-pptx/ebooklib |
| 2 | 图像处理 | A；B/C 仅 OCR 内部 | Pillow 13.0.0、OpenCV 5.0.0.93 已装；`cv2` 只用于 PDF 渲染图解码，Pillow 只出现在验收脚本；无通用图像处理模块 |
| 3 | OCR | A/B/C/D | RapidOCR 1.4.4 + 本地 PP-OCRv5 三模型已接入；输入仅为**PDF 页**（文本层缺失时渲染 OCR），无独立图片文件 OCR 入口 |
| 4 | 文本 Embedding | A/B/C/D（但**不是 ONNX**） | 实际是 BGE-small-zh-v1.5 `model.safetensors` 95,827,648 B + sentence-transformers 6.3.0 + torch 2.15.0+cpu，输出 FP32、512 维；CUDA 不可用；ONNX Runtime 只服务 OCR |
| 5 | 图像 Embedding | **F** | 无视觉模型、无推理模块、无图像向量、无跨模态检索；Qdrant 唯一 collection 是 512 维文本 profile |
| 6 | Qdrant | A/B/C/D | qdrant-client 1.20.0 **local mode**，目录 `data/vectors`，collection `lkm_vp_0f48139d7f029f88`，512 维 Cosine，3,494 点；无 6333/6334 服务监听 |
| 7 | 图文关联 | 文档→Chunk→Locator A/B/C/D；图片关联 **F** | 442 文档 / 3,494 chunk / 10,089 locator / 15,681 locator-chunk 链接全覆盖；图片文档与图片 locator 均为 0 |
| 8 | 一致性 | A/B/C/D（**但未自动接线**） | 六态状态机 + outbox + reconcile 已实现且演练通过；生产快照完全一致（3,494=3,494、哈希漂移 0）；但 `vector_job` 仅被脚本/CI 调用，未接入 `ingest_file`/删除路径 |

> 重要纠偏：用户提问中的「BGE-small ONNX FP32」与本机事实不符。FP32 指的是推理输出 dtype，模型格式是 safetensors（PyTorch），推理后端是 sentence-transformers/torch CPU；`onnxruntime` 的 ONNX 模型全部属于 OCR。

---

## 二、逐项证据

### 1. 文档处理库

#### 1.1 已安装版本（`.venv/Scripts/python.exe -m pip list --format=freeze` 实测摘录）

```
pymupdf==1.28.2
pillow==13.0.0
rapidocr-onnxruntime==1.4.4
onnxruntime==1.32.0
opencv-python==5.0.0.93
numpy==2.5.5
sentence-transformers==6.3.0
torch==2.15.0
transformers==5.23.0
qdrant-client==1.20.0
mcp==2.3.0
```

`requirements.txt` 锁定值与上面一致。**未安装** `python-docx`、`python-pptx`、`ebooklib`、`pypdf`、`PyPDF2`。

#### 1.2 代码入口与解析能力

| 格式 | 库/依赖 | 代码入口 | 解析能力 | 分级 |
|---|---|---|---|---|
| PDF | PyMuPDF 1.28.2 + RapidOCR 1.4.4 | `src/lkm/parsers/pdf.py`（仅结构探测，不产正文）、`src/lkm/parsers/pdf_ocr.py`（实际正文路径） | 有文本层：`page.get_text("blocks")`，产出 `pdf_text` locator（page+bbox）；无文本层：150 DPI 渲染 → `cv2.imdecode` → RapidOCR，产出 `pdf_ocr` locator（page+bbox+score+dpi）。上限 64 MiB / 4000 页 / DPI 72–400 | A/B/C/D |
| DOCX | 标准库 `zipfile` + `xml.etree` | `src/lkm/parsers/docx.py:38` `DocxParser` | `word/document.xml` 正文段落、表格（table/row/col）、styles.xml 标题层级；locator `docx_paragraph` / `docx_table_cell`。不解析超链接目标（避免 SSRF） | A/B/C/D |
| PPTX | 标准库 `zipfile` + `xml.etree` | `src/lkm/parsers/pptx.py:38` `PptxParser` | 按 `sldIdLst` 顺序读 slide，shape 文本、标题占位符、graphicFrame 表格；locator `pptx_shape`，带 slide_index/shape_index | A/B/C/D |
| EPUB | 标准库 `zipfile` + `html.parser` + `xml.etree` | `src/lkm/parsers/epub.py:102` `EpubParser` | 校验 mimetype/加密描述，按 OPF spine 阅读顺序抽 XHTML 正文块（p/h/li/td/…），忽略 script/style/svg/img 等；`epub_section` locator | A/B/C(历史)/D(历史) |
| TXT/MD | 标准库 `re` | `src/lkm/parsers/text.py:115` `PlainTextParser` / `MarkdownParser` | 魔数拒绝伪装二进制；标题、列表、表格、段落分块，保留 char_start/char_end、section_path | A/B/C/D |

运行时只读探测（`ParserRegistry(...).probe()`）输出：9 种后缀全部 `available=True`；`settings.pdf_ocr=True` 时 `.pdf` 实际解析类为 `PdfOcrParser`。

#### 1.3 实际运行/验收证据

- 正式库 `document_versions.parser_name` 分布：`markdown 270 / txt 94 / pptx 32 / xlsx 29 / docx 14 / pdf-text-ocr 3`（共 442）。当前正式库**没有 EPUB 文档**；EPUB 的真实样本解析证据在 `docs/evidence/wp01r-real-samples.json`（含 `女生会学习…epub`，`parser=epub:1.0`，`locator_type=epub_section`）。
- `docs/evidence/acceptance/locator-closure.json`：.docx 12、.md 2448、.pdf 9、.pptx 24、.txt 969、.xlsx 25 均完成逐字回查闭环（历史快照）。
- `docs/test-run-latest.json`：236 测试、235 通过、0 失败、0 错误、1 跳过（2026-11-18）。

### 2. 图像处理

- 安装：**Pillow 13.0.0**、**OpenCV 5.0.0.93**（`pip list` 实测）。
- 生产代码使用：`src/lkm/parsers/pdf_ocr.py:174-179` 仅用 `numpy` + `cv2.imdecode` 把 PyMuPDF 渲染的 PNG 解码为 BGR 数组供 RapidOCR 使用。
- Pillow 在 `src/` **零引用**；仅在 `scripts/ci/ocr_en_acceptance.py:23`、`ocr_gap_acceptance.py:41`、`ocr_multisample_acceptance.py:21` 用于生成验收图像。
- 结论：图像库是「已安装 + 局部实际运行」，但没有独立图像预处理/增强/去重/缩略图模块，也没有图像资产表。

### 3. OCR

- 引擎：`rapidocr-onnxruntime==1.4.4`；默认包内 PP-OCRv4 中文模型位于 `.venv/Lib/site-packages/rapidocr_onnxruntime/models/`（`ch_PP-OCRv4_det_infer.onnx`、`ch_PP-OCRv4_rec_infer.onnx`、`ch_ppocr_mobile_v2.0_cls_infer.onnx`）。
- 当前项目启用的是本地 PP-OCRv5：`models/ocr/ppocrv5/` 下 `ch_PP-OCRv5_det_mobile.onnx` 4,819,576 B、`ch_PP-OCRv5_rec_mobile.onnx` 16,631,306 B、`ch_PP-LCNet_cls_mobile.onnx` 1,018,508 B、`config_v5.yaml`、`ppocrv5_dict.txt`；由 `config/settings.toml` 的 `ocr_config_path` 指定。
- 接入链路：`config/settings.toml:pdf_ocr=true` → `core/config.py:154` → `engine/api.py:86-87` `ParserRegistry` → `parsers/registry.py:100-104` → `PdfOcrParser`。`_get_ocr()` 强制离线环境变量后用 `RapidOCR(config_path=...)`；失败抛 `ParserUnavailable`，不切云端。
- 输入支持：**仅 PDF**。注册表 `FORMAT_SPECS` 没有 `.png/.jpg/.jpeg` 等图片后缀；没有单图 OCR 工具或 MCP tool。MCP 8 个工具均为只读检索（见 `docs/evidence/acceptance/mcp-e2e-client.json`），导入走 `engine.ingest_file` / 批量脚本。
- 实际运行证据：
  - 正式库有 3 个文档由 `pdf-text-ocr:1.0` 解析。
  - `docs/evidence/acceptance/ocr-en-acceptance-20261120.json`：构造 PDF 样本 E01 纯英文 CER/WER=0，E02 三页英文 CER/WER=0，E03 中英混合 CER=0.0612，空白页 `fail_closed_expected`，损坏 PDF `fail_closed`。
  - `docs/evidence/acceptance/ocr-e2e-citation-20261120.json`：临时 DB 中经 `KnowledgeEngine.ingest_file` → OCR → chunk → locator → 跨进程检索/引用回查，`all_ok=true`。
  - 注意：这些英文/混排样本是**构造样本**，不是真实扫描文档；历史 139 页真实扫描件仅验证首页。
- 分级：A/B/C/D，能力边界为「PDF 页 OCR（中英混合已过构造样本验收），非通用图片 OCR」。

### 4. 文本 Embedding（BGE 实际形态）

- 目录事实：`D:\插件\访问本地文件\local-knowledge-mcp\models\` 只有 `llm/` 和 `ocr/`，**没有 embedding 模型目录**。
- HF 缓存实测：
  - `C:\Users\lagom\.cache\huggingface\hub\models--BAAI--bge-small-zh-v1.5\snapshots\7999e1d3359715c523056ef9478215996d62a620\model.safetensors`，95,827,648 B。
  - bge-m3 的 `pytorch_model.bin` 2,271,145,830 B（另一 revision 有 `model.safetensors`）。**未发现任何 BGE 的 `.onnx` 文件**。
- 代码入口：`src/lkm/embeddings/catalog.py:29-36` 资产目录；`src/lkm/embeddings/base.py:97` `SentenceTransformersEmbedder`，`_load()` 用 `SentenceTransformer(local_path, device=self._device)`，`embed()` 返回 `normalize_embeddings=True` 的向量。
- 运行时只读探测输出：

```
torch 2.15.0+cpu
torch_cuda_available False
torch_cuda_device_count 0
onnxruntime 1.32.0
ort_providers ['AzureExecutionProvider', 'CPUExecutionProvider']
embedder= {'status': 'available', 'model_id': 'BAAI/bge-small-zh-v1.5',
           'dimension': 512, 'backend': 'sentence-transformers(local)'}
```

- 结论：**CPU / FP32 输出 / 512 维 / safetensors + torch**，无 CUDA、无 `onnxruntime-gpu`、无 BGE ONNX。`docs/evidence/t1-real-inference.json` 记录 2026-11-17 严格离线真实推理：shape `[6,512]`、`dtype=float32`、L2 norm 1.0、`device=cpu`、`torch_cuda_available=false`。bge-m3 资产完整且曾通过推理，但当前活动 profile 是 bge-small。
- 重排器：`src/lkm/retrieval/embedding_reranker.py` 有实现，`config/settings.toml:reranker_enabled=false`，默认未启用。

### 5. 图像 Embedding

- `src/` 全量检索 `clip|vit|image_embed|vision|Image.open` 等：命中仅为 OCR 路径的 `cv2` 与文档字符串中的 `img` 标签，无视觉编码器/推理模块。
- `models/` 无 CLIP/ViT 等视觉模型；`config/settings.toml` 无图像模型配置。
- Qdrant 仅一个 collection，512 维、payload 只有 `chunk_id/model_id/text_sha256`（及旧 build 路径的 page/char 定位），没有图像向量或图像引用字段。
- 分级：**F 尚未建设**。连「仅规划」的设计条目都未在本次审计中找到可引用的实现承诺。

### 6. Qdrant 实际状态

- 客户端与模式：`qdrant-client==1.20.0`，`src/lkm/vectors/vector_index.py:57-62` 使用 `QdrantClient(path=..., prefer_grpc=False)`，即**嵌入式 local mode**，不是独立服务。
- 存储位置：`D:\插件\访问本地文件\local-knowledge-mcp\data\vectors\`
  - `meta.json`（596 B）
  - `collection\lkm_vp_0f48139d7f029f88\storage.sqlite`（19,681,280 B，最后修改 2026-11-20 15:01）
  - `.lock`（13 B）
- `meta.json` 实测：`vectors.size=512`、`distance=Cosine`、`aliases={}`。
- 记录数：`storage.sqlite` 只读查询 `SELECT COUNT(*) FROM points` → **3,494**。
- 点对象只读反序列化样本：
  - id `581970661395400693`，payload `{'chunk_id': '00042241-...', 'model_id': 'BAAI/bge-small-zh-v1.5', 'text_sha256': '6ef8b09c...'}`，vector 长度 512。
- 运行状态：PowerShell `Get-NetTCPConnection -LocalPort 6333,6334` **无监听**；`Get-CimInstance Win32_Process` 显示 3 个 `python.exe -m lkm.mcp.server_sdk` 进程（PID 50944 / 5696 / 10964）。即 Qdrant 随 MCP 进程按需以本地库形式工作，不存在可独立启停的服务。
- 分级：A/B/C/D。`docs/evidence/phase2/vector-index-build.json` 记录构建：3,494 chunks、40 已存在、3,454 新增、0 失败、98.79s、coverage 1.0；`logs/vector-build-full-20261117.log` 有逐批输出。

### 7. 图文关联

- SQLite 只读统计（主库 `data/knowledge.db`，47,280,128 B，`user_version=3`）：

```
documents 442        document_versions 442     chunks 3494
source_anchors 11404 source_locators 10089     locator_chunks 15681
verification_runs 3998   index_profiles 1      chunk_embeddings 3494
vector_outbox 3494       ingestion_errors 29  indexing_jobs 442
```

- 关联闭合：`locator_chunks` 中 distinct locator=10,089（等于 `source_locators` 总数），distinct chunk=3,494（等于 `chunks` 总数）；即**所有 chunk 都有 locator、所有 locator 都挂到 chunk**。
- Locator 类型分布：`text_range/markdown 7,523`、`text_range/txt 1,832`、`xlsx_cell/xlsx 604`、`text_range/pptx 54`、`text_range/pdf 53`、`text_range/docx 23`。
- 核验状态：`verified 756 / unverified 9,191 / missing_source 142`。
- 图片侧：按图片扩展名查询 `documents.canonical_path` → **0 行**；按 `locator_type LIKE '%image%'` 或图片 `source_format` 查询 `source_locators` → **0 行**。schema 无 `images`/`image_chunks` 等表；PDF OCR 的页面图像仅在 `pdf_ocr.py:173-184` 内存中生成并交给 OCR，未落盘、未建索引。
- 结论：**文档→Chunk→Locator 已闭合；图片→文档/Chunk/Locator 尚未建设（F）**。

### 8. 一致性（SQLite ↔ Qdrant）

- 实现：`src/lkm/vectors/vector_job.py` 提供六态 `chunk_embeddings`（PENDING/PROCESSING/INDEXED/NEEDS_REINDEX/DELETED/FAILED）、`vector_outbox`、幂等 point_id、`register_pending/run_batch/recover_processing/mark_text_changed/mark_deleted/reconcile`；`src/lkm/vectors/vector_index.py:194` 另有 `reconcile()` 做孤儿清理/缺点报告。
- 关键限定：全量检索 `src/` 后，`vector_job` 的这些函数**只在 `vector_job.py` 自身定义**，调用方是 `scripts/ci/*`、`scripts/ci/phase2_migrate_production.py`、`tests/*`；`engine/api.py` 只在检索时构造 `VectorIndex` 并 hybrid 搜索，`ingest_file()`（`api.py:465-505`）不触发向量注册/重建，MCP 工具列表也没有删除文档能力。
- 本轮只读生产快照核对（逐点反序列化 3,494 个 Qdrant point 与 SQLite 比对）：

```
sqlite_chunks 3494 qdrant_points 3494
dimensions [512] model_ids ['BAAI/bge-small-zh-v1.5']
intersection 3494 sqlite_only 0 qdrant_only 0
hash_mismatch 0
```

同时 `chunk_embeddings` 全部 `INDEXED`（3,494），`vector_outbox` 全部 `UPSERT/DONE`（3,494），`index_profiles.status=active, coverage=1.0`。

- 既有验收：`docs/evidence/acceptance/consistency-drill.json` 在**临时副本**上 10 个场景全 PASS（删除重建、滞后补齐、版本变更、模型切换隔离、孤儿对账等）；`vector-reconciliation.json` 对生产 dry-run：`db_chunks=3494, vector_points=3494, orphan_count=0, missing_count=0`。
- 结论：算法与证据达到 B/C/D，但**生产写入路径尚未自动调用**；当前一致是"已构建并核对过的快照一致"，不是"每次删改自动同步"的运行时保证。纳闷点澄清：引擎 `counts_detail.vectors=1` 是 active profile 数（`store.py:514`），不是向量点数。

---

## 三、完整技术栈矩阵

| 领域 | 实际组件/版本 | 代码入口 | 能力摘要 | A | B | C | D | E | F |
|---|---|---|---|:-:|:-:|:-:|:-:|:-:|:-:|
| PDF 文本层 | PyMuPDF 1.28.2 | `parsers/pdf_ocr.py:111-168,244-258` | `get_text("blocks")` + page/bbox | ✓ | ✓ | ✓ | ✓ | | |
| PDF 扫描件 | RapidOCR 1.4.4 + PP-OCRv5 ONNX | `parsers/pdf_ocr.py:170-220` | 150 DPI 渲染 + OCR 行级 locator | ✓ | ✓ | ✓ | ✓ | | |
| DOCX | 标准库 zipfile/ElementTree | `parsers/docx.py:38` | 段落/表格/标题样式 | ✓ | ✓ | ✓ | ✓ | | |
| PPTX | 标准库 zipfile/ElementTree | `parsers/pptx.py:38` | 幻灯片/shape/表格 | ✓ | ✓ | ✓ | ✓ | | |
| EPUB | 标准库 zipfile/html.parser | `parsers/epub.py:102` | OPF spine 顺序章节抽取 | ✓ | ✓ | ✓(历史) | ✓(历史) | | |
| TXT/MD | 标准库 re | `parsers/text.py:115` | 标题/表格/列表/char 定位 | ✓ | ✓ | ✓ | ✓ | | |
| 图像处理 | Pillow 13.0.0 / OpenCV 5.0.0.93 | `pdf_ocr.py:174`（cv2）；`scripts/ci/ocr_*.py`（PIL） | OCR 解码 + 验收绘图；无通用图像模块 | ✓ | 部分 | 部分 | 部分 | | |
| OCR | rapidocr-onnxruntime 1.4.4 + 本地 v5 模型 | `parsers/pdf_ocr.py:89-109` | PDF 页 OCR；中英混排构造样本通过 | ✓ | ✓ | ✓ | ✓ | | |
| 文本 Embedding | BGE-small-zh-v1.5 safetensors 95.8MB；sentence-transformers 6.3.0；torch 2.15.0+cpu | `embeddings/catalog.py`、`embeddings/base.py:97` | 512 维 FP32、CPU、离线；**非 ONNX** | ✓ | ✓ | ✓ | ✓ | | |
| CUDA/GPU | 无（torch+cpu，ort 无 CUDA provider） | 运行时探测 | 不可用 | | | | | | ✓ |
| 图像 Embedding | 无 | 无 | 无模型/无推理/无向量/无检索 | | | | | | ✓ |
| 向量库 | qdrant-client 1.20.0 local mode | `vectors/vector_index.py:57-62` | collection `lkm_vp_0f48139d7f029f88`，512 维 Cosine，3,494 点 | ✓ | ✓ | ✓ | ✓ | | |
| 文档→Chunk→Locator | SQLite schema v3 | `storage/schema.py:139-181`、`canonical/locator.py` | 442/3,494/10,089/15,681 全闭合 | ✓ | ✓ | ✓ | ✓ | | |
| 图片→文档关联 | 无 | 无 | 图片不入库、不建 locator、不进向量 | | | | | | ✓ |
| 一致性状态机 | chunk_embeddings + vector_outbox | `vectors/vector_job.py` | 六态/outbox/对账已实现并演练通过 | ✓ | ✓ | ✓ | ✓ | | |
| 一致性自动接线 | 未接入生产写路径 | 仅 `scripts/ci/*` 调用 | 当前靠手工脚本与快照核对 | | | | | ✓ | |

---

## 四、缺失模块与建议建设顺序

1. **P0｜把一致性状态机接入产品写路径**。当前 `vector_job` 只在 CI/迁移脚本中被调用；应在 `ingest_file`、版本更新、删除/下架、模型切换时统一触发 `mark_text_changed/mark_deleted/register_pending`，并在 `KnowledgeEngine.create()` 启动时执行 `recover_processing + reconcile`（只读默认配置下也要能安全降级）。同时补 active profile 的覆盖率告警与「部分覆盖」显式提示。
2. **P0｜明确并记录 OCR 能力边界**。产品路径已可用，但验收样本为构造样本；真实扫描件仅首页验证。建议补真实多页全页样本、扫描质量分级指标，并保留「OCR 文本不可逐字回查」的标注语义。
3. **P1｜建设图片资产与图文关联**。新增图片表（内容哈希、原始字节/对象存储引用、尺寸、格式、来源文档/页码）、图片 Locator 类型、`image_chunks` 关联表；把 PDF OCR 使用的渲染页从"临时内存"升级为可追溯资产。
4. **P1｜引入本地图像 Embedding**。在授权后引入中文友好的视觉模型（如 Chinese-CLIP / CLIP ONNX），独立 profile、独立 collection、与文本 512 维隔离；先做离线真实推理验收（维度、归一化、零出网），再谈检索。
5. **P2｜多模态混合检索**。文本向量与图像向量分路召回 → RRF/重排 → 统一 Citation；保持"命中回规范库取原文/Locator"的 ARCH-003 约束，向量 payload 不存正文。
6. **P2｜运维形态与生命周期**。若并发/多进程成为瓶颈，再评估 Qdrant local mode → server mode；补 collection 版本清理策略、备份恢复演练、schema v3 之后的一致性回归基线。

---

## 五、本次未做 / 需决策

- 未做：源码/配置/数据库/索引修改；依赖安装；模型下载；索引重建；批量导入；破坏性一致性演练；重跑完整测试套件。
- 未做原因：用户要求严格只读；重跑测试会写临时目录/状态。
- 需决策：
  1. 是否授权把 `vector_job` 接入生产写入与启动恢复（P0，涉及源码修改）。
  2. 是否授权引入本地视觉模型并建立图片资产表（P1，涉及新增依赖/模型/表结构）。
  3. 是否保持 Qdrant local mode 现状，或规划服务化与备份策略（P2）。
- 对《产品前提卡-给协作方.md》的影响：**无**。本次仅审计另一个 MCP 工具，未改动述树 App 源码/页面/数据/技术栈，前提卡不更新。

---

## 六、证据索引（全部只读读取）

| 类别 | 路径 |
|---|---|
| 配置与依赖 | `requirements.txt`、`config/settings.toml`、`src/lkm/core/config.py` |
| 解析器 | `src/lkm/parsers/{pdf,pdf_ocr,docx,pptx,epub,text,container,registry}.py` |
| Embedding | `src/lkm/embeddings/{catalog,base}.py`、`docs/evidence/t1-real-inference.json` |
| 向量与一致性 | `src/lkm/vectors/{vector_index,vector_job}.py`、`src/lkm/indexing/vector_state.py`、`src/lkm/storage/schema.py` |
| 生产数据 | `data/knowledge.db`、`data/vectors/meta.json`、`data/vectors/collection/lkm_vp_0f48139d7f029f88/storage.sqlite` |
| 运行日志 | `logs/vector-build-full-20261117.log`、`logs/audit.jsonl`、`logs/mcp-e2e-server-stderr.log` |
| 验收证据 | `docs/test-run-latest.json`、`docs/evidence/phase2/{vector-index-build,retrieval-verification}.json`、`docs/evidence/acceptance/{vector-reconciliation,consistency-drill,locator-closure,ocr-en-acceptance-20261120,ocr-e2e-citation-20261120,mcp-e2e-client}.json`、`docs/evidence/wp01r-real-samples.json`、`docs/evidence/wp04r-pdf-ocr.json`（旧状态，仅作历史对照） |
