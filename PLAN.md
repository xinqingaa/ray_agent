# RayAgent 维护与优化计划

RayAgent **1.0.0（Apple Silicon macOS 内部／开源版）** 核心闭环已收敛就绪：Tauri 2 桌面宿主、冻结 Python Harness、原位文件夹工作区保护、FTS5 + LanceDB + RapidOCR 混合知识索引、双版本长期记忆、KV-Cache 稳定前缀与三层容量治理、 10 个内置 Skill，其中 6 个是预设、CNY/USD 双币种计费、本机 Whisper 语音与一核两端纯文件隔离评测平台均已落地并归入正式文档。

现行体系入口见[文档地图](docs/README.md)与[全景概览](docs/overview.md)。

## Post-1.0 远期规划（尚未实现，仅供立项参考）

| 阶段 | 目标与主要内容 | 说明 |
|---|---|---|
| **P10 · Mac 正式对外分发** | Apple Developer ID 签名与公证、DMG 打包、带签名校验与失败回退的自动更新、离线组件归档包、完整数据备份／恢复界面、自动生成全量第三方许可证清单 | 1.0.0 仅包含 ad-hoc 签名 `.app` 与人工复制数据根备份 |
| **P11 · Windows x64 适配与发布** | 原生句柄防重解析点限根 IO、Job Object 进程树回收、PowerShell 执行环境、Windows 受管运行时与签名安装包 | 1.0.0 仅验证 Apple Silicon macOS |
| **P12 · 辅助移动端与云端转写扩展** | 基于共享 UI 与契约的局域网设备配对（TLS 证书固定 + 离线补读，先 Android 后 iOS）；接入 OpenAI 云端音频转写（`gpt-4o-mini-transcribe` 等） | 1.0.0 仅包含桌面端与本机 Whisper / DeepSeek ASR |

## 规划管理规则

后续仅在正式立项跨模块专题时于 `docs/plan/` 建档（明确目标、依赖与完成条件）；专题完成后立即将有效设计与机制合入 `docs/` 正文并删除临时计划文件，不保留阶段台账或逐轮修复日志。
