# RayAgent

RayAgent 是面向复杂任务执行的桌面 AI Agent 应用（Apple Silicon macOS），采用 **Tauri 2 桌面宿主 + 本机冻结 Python Harness + 原位文件夹工作区** 架构，将任务规划、工具守卫、原位文件保护、混合知识检索与量化评测收拢在完全由用户掌控的本机环境中。

![RayAgent 1.0.0 系统协作与三层安全边界](docs/assets/system-architecture.svg)

*桌面宿主、WebView 共享界面、本机核心、独立静态预览服、脱离式执行监管进程与本机持久化层各自持有清晰边界；业务数据保存在本机应用数据根，工作区材料保留在用户自己的磁盘文件夹中。*

## 1.0.0 核心能力

- **单循环 Harness 与运行轮廓**：同一模型在单循环中直读反馈并维护两层计划清单；按 `dialogue` / `interactive` / `workspace_task` / `default` 运行轮廓动态裁剪提示与工具；调用须经 10 步执行前守卫（含 `WorkspaceShellGuard` 工作区防污染与外部写拦截、`WriteLeaseConflictGuard` 租约熔断），严格区分运行终态、正式交付与显式核验。
- **原位文件夹安全与断层感知撤销**：宿主系统选择器签发一次性 `grant_id`，核心通过 `O_NOFOLLOW` 目录描述符逐级限根 IO 与 APFS 大小写/Unicode 折叠防护读写原位文件；所有文件工具、上传与界面手动操作统一经过持久化写租约与写前备份，支持运行级折叠撤销与纳秒乐观锁冲突处理。
- **KV-Cache 稳定前缀与三层容量防线**：固定系统提示、激活预设、冻结背景与静态排序的 Skill 前置锚定保护服务端前缀缓存，轮次前只剔除失效依据；超限依次由单条落盘整形（`ResultShaper`）、旧图退像素与整轮安全摘要（`Compactor`）、当前轮 2-pass 按比例折叠兜底。
- **混合知识检索与双版本长期记忆**：SQLite FTS5 全文 + 渐进 RapidOCR 扫描补录 + 按安装指纹隔离的 LanceDB 向量检索（RRF 融合与固定表版本校验）；工作方式带版本管理，长期记忆采用截止序号谓词、双版本确认与内容指纹抑制防覆盖。
- **应用内文件与项目预览**：统一只读预览文本、CSV、Excel、DOCX、PDF 与图片；专用回环 `StaticPreviewServer` 按高熵挂载令牌与前缀隔离 CSP 承载静态 HTML 与目录导出；`register_preview(kind="service")` 支持受管回环轻脚本服务预览。
- **多来源 Skill、内置预设、双币种账本与本机语音**：6 来源 Skill 发现与不可变内容快照、超出 12 项自动切换静态前缀 + `search_skills` 两层渐进目录、10 个内置包；核心唯一持有模型目录并按 CNY / USD 纳元整数记账；支持 Apple Silicon `whisper.cpp` 本机离线与 DeepSeek 云端转写。
- **一核两端开发者评测平台**：开发者模式与 `python -m scripts.eval` 共用纯文件隔离评测编排，支持受管 Git Tag Worktree 跨版本对照、全内存 `suite-v2`（5 组 14 题）、独立 L1 解析核验、防偷看双盲人工评审与位置对调 LLM-as-Judge。

## 快速开始

### 环境前提
- macOS Apple Silicon（`arm64`）与 Xcode Command Line Tools（含 CMake）
- Node.js 22 + `pnpm`、`uv` + Python 3.12+、Rust stable（`aarch64-apple-darwin`）

### 本地开发与模型配置
1. 在仓库根目录一键启动开发环境（自动补齐 UI 与桌面宿主依赖并热启动桌面窗口）：
   ```bash
   ./dev.sh
   ```
2. 模型地址与 API Key 保存在 `~/.config/rayagent/config.toml`（可在应用「设置 → 模型提供商」可视化编辑与测试，配置示例见 [config.example.toml](ray_agent/api/config.example.toml)）。
3. 构建 Apple Silicon `.app` 内部包见[桌面开发指南](ray_agent/desktop/README.md#构建内部包apple-silicon)。

## 文档导航

| 阅读目标 | 推荐入口 | 说明 |
|---|---|---|
| 20 分钟建立全局心智 | [全景概览](docs/overview.md) | 流畅主线、架构根取舍与 6 大核心工程难点 |
| 深入各子系统机制与取舍 | [文档地图](docs/README.md) → [deep-dive/](docs/deep-dive/harness-and-guards.md) | Harness 与守卫、上下文/记忆/知识、宿主/工作区安全、Skill/模型/评测 4 篇深度拆解 |
| 结构契约与数据归属速查 | [架构说明](docs/architecture.md) | 系统边界、状态迁移、写协调、事件投影与资源寿命 |
| 核对默认值与限额 | [运行参数与限额](docs/limits.md) | 全仓唯一可调默认值、超时、容量与限额真相源 |
| 定位源码与回归测试 | [代码地图](docs/code-map.md) | 机制 → 源码路径 → 定向测试全量索引 |
| 配置、开发、打包与验证 | [运行指南](ray_agent/README.md)、[API](ray_agent/api/README.md)、[UI](ray_agent/ui/README.md)、[桌面](ray_agent/desktop/README.md)、[契约](ray_agent/contracts/README.md) | 运行检查清单、各服务命令与覆盖边界 |
| 查看远期规划与许可 | [维护与优化计划](PLAN.md)、[LICENSE](LICENSE)、[第三方许可摘要](ray_agent/api/resources/THIRD_PARTY_NOTICES.md) | Post-1.0 路线（P10–P12）与 MIT 开源许可 |

## 1.0.0 已知边界

- 当前发行定位为 **Apple Silicon macOS 1.0.0 内部／开源可用版**，使用 ad-hoc 签名打包（Developer ID 公证、自动更新、Windows x64 与辅助移动端归属 [Post-1.0 规划](PLAN.md)）。
- 本地 Shell 按工作区／独立对话开关显式启用并受 `WorkspaceShellGuard` 静态守卫，沿当前用户权限运行，不宣称操作系统内核级沙箱隔离。
- 模型密钥存于受权限保护的本机 TOML 文件，请勿在配置或文档中提交真实凭据。
