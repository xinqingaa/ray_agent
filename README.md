# RayAgent

**把 AI 直接带进你本地文件夹干重活的桌面任务 Agent。**

传统聊天框只能给建议，云端沙箱 Agent 又要反复上传下载、脱离你真实的工作现场。RayAgent 选择在你的本机原地闭环：直接面向磁盘上的真实文件夹规划、查证、读写、执行与核验——**文件留在原地、改错可一键撤销、高风险动作先审批再执行、结果经客观核验再交付**。

## 核心产品价值与能力

- **原位文件夹协作，零上传断层**：Excel、PPT、Word、PDF 与代码素材直接留在你自己的磁盘目录里，无需打包上传云端，随时可以和你本地的其他软件同步编辑。
- **长链路可控交付，而不只是陪聊**：内置单循环任务引擎与两层进度账本，遇到复杂任务自动拆解阶段、按需向你确认缺口，并严格区分“文件落盘”“正式交付”与“独立核验通过”。
- **可逆修改与清晰权限边界**：所有文件改动在写入前自动留底，支持按运行任务折叠撤销并感知外部修改断层；本地命令、敏感目录与外部工具受静态守卫与人工审批约束。
- **跨文档知识与防漂移长期记忆**：将文件夹内的电子文档、扫描 PDF 与表格纳入本地混合检索（全文 + 语义向量 + 渐进 OCR）并附可跳转来源；以工作区为单位积累工作方式与长期记忆，同时支持一键开启默认不写记忆的隐私纯对话。
- **开放技能生态与可控质量演进**：兼容多来源 Skill（含现有外部工具目录）与 MCP 工具接入，支持本地离线语音输入、隔离静态/轻服务预览与双币种成本透明记账，并内置“一核两端”纯文件隔离的量化评测工作台。

![RayAgent 核心能力全景与明确边界](docs/assets/capability-boundaries.svg)

---

## 系统架构

![RayAgent 系统架构与三层信任边界](docs/assets/system-architecture.svg)

---

## 技术栈与开箱分发边界

> **开箱即用**：正式桌面发布包已内置冻结核心、独立 CPython 3.12（预装办公处理库）、独立 Node 与离线语音执行程序——**终端用户电脑无需预装 Python、Node 或 Rust，双击即可直接运行全部基础与脚本交付能力**；浏览器、向量编码、OCR 与语音模型等大体积增强组件支持在应用内按需一键拉取。

![RayAgent 技术栈与开箱分发边界](docs/assets/tech-stack.svg)

| 分层 | 核心选型 | 承担职责 |
|---|---|---|
| 桌面宿主 | Tauri 2（Rust） | 窗口生命周期、系统原生文件夹选择器、一次性授权与子进程托管 |
| 共享界面 | React 19 + TypeScript + Vite + Tailwind CSS | 单一事实状态投影、工作台与文档预览、可视化配置与开发者评测视图 |
| 本机冻结核心 | Python 3.12 + FastAPI + asyncio（PyInstaller 冻结） | Agent Loop、Function Tool 管线、上下文与提示词引擎、模型账本与评测编排 |
| 随包脚本运行时 | 只读归档 CPython 3.12（含办公库）+ 独立 Node | 用户零环境依赖直接执行本地数据处理与脚本，首次使用时原子展开至数据目录 |
| 本地存储与检索 | SQLite WAL（FTS5）+ LanceDB + ONNX Embedding + RapidOCR | 取消安全事务库、混合全文/向量检索、渐进 OCR 补录与长期记忆 |
| 受管执行与离线能力 | 脱离式 Supervisor + Playwright Chromium + `whisper.cpp` | 进程树托管与回收、隔离浏览器观察、本机离线语音转写 |
| 跨端契约 | OpenAPI / JSON Schema + 统一生成脚本 | 前后端协议与事件类型单一事实生成与校验 |

---

## 文档分组导航

文档按**全局心智 → 七大核心专题 → 工程速查**三层组织，既适合从零理解 Agent 架构设计，也方便直达真实源码与开发命令：

### 1. 全局概览
- [全景概览](docs/overview.md) — 15 分钟建立完整架构心智：原位本地协同的根取舍、一次任务的完整流转与核心工程主线。
- [文档地图](docs/README.md) — 全仓文档职责、审阅清单与制图约定。

### 2. 七大核心架构专题（`docs/deep-dive/`）
按 Agent 工程核心投入维度独立成篇，聚焦设计思路、架构模式、不变量与取舍：

| 专题 | 探讨的核心问题 |
|---|---|
| [Agent Loop 设计](docs/deep-dive/agent-loop.md) | 为什么用单循环状态账本而非多 Agent 交接；流式容错、断点挂起续接、计划不变量与三层终态分离 |
| [Function Tool 体系](docs/deep-dive/function-tools.md) | 工具动态裁剪、顺序敏感的拦截守卫管线、只读并发与不可重放副作用、浏览器/抗代理抓取/隔离预览设计 |
| [提示词工程与上下文工程](docs/deep-dive/prompt-and-context.md) | 模块化提示装配、运行轮廓裁剪与防注入纪律；KV-Cache 稳定前缀、运行中剔除与三级容量泄压防线 |
| [知识检索与长期记忆](docs/deep-dive/knowledge-and-memory.md) | 磁盘 × 全文 × 向量 × 渐进 OCR 的跨存储一致水位线；异步长期记忆的截止序号、双版本乐观锁与指纹抑制 |
| [外部能力与多 Agent 边界](docs/deep-dive/extensibility-and-protocols.md) | 多源 Skill 不可变快照与渐进披露、MCP 接入、子 Agent / 多 Agent / A2A 的真实评估取舍，以及模型目录与双币种账本 |
| [权限体系与原位文件安全](docs/deep-dive/permissions-and-safety.md) | 界面/宿主分域授权、防逃逸逐级打开、写租约与折叠撤销，以及脱离式进程树监管与取消安全本地库底座 |
| [量化评测平台](docs/deep-dive/evaluation-platform.md) | 一核两端纯文件隔离编排、跨版本 Worktree 对照、纯内存确定性题库与三层互补裁决漏斗 |

### 3. 工程契约与开发速查
- [架构说明](docs/architecture.md) · [运行参数与限额](docs/limits.md) · [代码地图](docs/code-map.md)
- [运行指南](ray_agent/README.md) · [维护与优化计划](PLAN.md) · [MIT 许可](LICENSE) · [第三方许可摘要](ray_agent/api/resources/THIRD_PARTY_NOTICES.md)

---

## 本地开发

> 当前主要适配 **Apple Silicon macOS** 开发与打包环境。完整工具链前提、环境变量、测试命令与分端说明见[运行指南](ray_agent/README.md)。

1. 在仓库根目录一键启动全栈开发环境（自动准备前端与桌面宿主并热启窗口）：
   ```bash
   ./dev.sh
   ```
2. 启动后在应用内打开「设置 → 模型提供商」，可视化配置模型接口地址与 API Key 即可使用（配置结构示例见 [config.example.toml](ray_agent/api/config.example.toml)）。
3. 分端测试与验证命令见 [API 指南](ray_agent/api/README.md)、[UI 指南](ray_agent/ui/README.md)、[桌面指南](ray_agent/desktop/README.md) 与 [契约指南](ray_agent/contracts/README.md)。

---

## 安装

> **预留说明**：项目当前处于 `1.0.0` 正式封板前收敛与多轮质量扫描阶段，尚未发布公开预编译安装包。  
> 正式封板后的 `.app` 发布包**开箱即用，自带冻结核心与独立 Python / Node 工具运行时，普通用户无需预先安装任何开发环境**；封板后此处将补充 Apple Silicon macOS 安装包下载链接、首次启动校验说明与版本更新指引。如需提前在本地构建内部 `.app` 测试包，可先参考[桌面端构建说明](ray_agent/desktop/README.md#构建内部包apple-silicon)。

---

## 已知边界

- 本地命令按工作区与对话开关显式启用，沿当前系统用户权限运行并通过静态守卫拦截高风险越界行为，不宣称操作系统内核级强制沙箱隔离。
- 模型 API Key 保存在本机受权限保护的配置文件中，切勿在配置或文档内提交真实凭据。
- Developer ID 公证、自动更新、Windows 适配及辅助移动端规划统一维护在[维护与优化计划](PLAN.md)。
