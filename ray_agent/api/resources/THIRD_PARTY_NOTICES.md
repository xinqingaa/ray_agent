# 第三方许可摘要

本内部／开源包随附的 Python 核心、共享界面、桌面宿主与受管组件包含开源依赖。完整许可文本随各包的 `LICENSE`／`dist-info` 文件分发；下列为产品侧摘要，不替代原许可全文。

## 受管组件（见 `component_manifest.json`）

| 组件 | 许可 |
|---|---|
| browser-chromium（Playwright Chromium） | BSD-3-Clause |
| embedding-e5（multilingual-e5-small ONNX） | MIT |
| ocr（RapidOCR／PaddleOCR 模型） | Apache-2.0 |
| whisper-asr（OpenAI Whisper 多语言 small Q5_1） | MIT |

## 核心运行时（摘要）

Python 解释器与标准库按 PSF 许可；PyInstaller 引导程序仅作为打包构建工具并带 Bootloader Exception。核心运行期主要直接依赖还包括（不穷尽）：

- **Web 与契约框架**：FastAPI、Starlette、uvicorn、Pydantic、pydantic-settings、sse-starlette（MIT / BSD）
- **数据与异步**：SQLAlchemy、Alembic、aiosqlite、anyio、watchfiles（MIT / Apache-2.0）
- **协议与网络**：openai、httpx、httpx2、a2a-sdk、mcp、beautifulsoup4、markdownify、PyYAML、tomlkit、async-lru、protobuf（Apache-2.0 / MIT / BSD）
- **检索、文档与视觉**：ONNX Runtime、LanceDB、PyArrow、OpenCV、NumPy、tokenizers、Playwright、RapidOCR、jieba、pypdf、pypdfium2、python-docx、python-pptx、openpyxl、xlrd、defusedxml、Pillow（MIT / Apache-2.0 / BSD / HPND）

各自以包内许可证为准。本机语音转写程序链接 `whisper.cpp` 和 `ggml`，采用 MIT 许可；完整许可随 `voice/` 分发，也包含 OpenAI Whisper 模型的 MIT 许可文本。

## 基础工具运行时

正常 CPython 来自 python-build-standalone，采用 PSF 与发行包内附的依赖许可，许可文本随 `tool-runtimes/python/` 分发。随包预装的办公与文档 Python 库（版本固定于 `tool_runtime_manifest.json`，完整 LICENSE 位于各自 `.dist-info/`）：
- `openpyxl`、`et-xmlfile`、`python-pptx`、`python-docx`、`typing-extensions`（MIT / PSF）
- `pypdf`、`lxml`、`XlsxWriter`（BSD-3-Clause / BSD-2-Clause）
- `Pillow`（HPND / MIT-CMU）

正常 Node 来自锁定 Playwright 发行包内的原生解释器，采用 MIT 及其捆绑依赖许可，完整文本随 `tool-runtimes/node/LICENSE` 分发；它独立执行工具脚本。版本、来源与哈希见 `tool_runtime_manifest.json`。

## 界面与桌面宿主

共享界面基于 React、Vite、React Router、Radix UI、Tailwind CSS、react-markdown、remark-gfm、rehype-highlight 与 IBM Plex 字体等；桌面宿主基于 Tauri 2 及其官方插件（`tauri-plugin-dialog`、`tauri-plugin-opener`、`tauri-plugin-notification`、`tauri-plugin-clipboard-manager`）与 `serde` / `ureq` 等 Rust 依赖，许可见对应 npm / Cargo 包（MIT / Apache-2.0）。

当前包已随依赖分发组件与工具运行时 LICENSE 文本；面向公证对外分发渠道（Post-1.0 P10）前将接入自动生成全量依赖许可证清单。
