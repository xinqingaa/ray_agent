# RayAgent 工作指南

## 项目定位

RayAgent 是面向复杂任务执行的桌面 AI Agent 应用（Apple Silicon macOS），采用 Tauri 2 桌面宿主 + 本机冻结 Python Harness + 原位文件夹工作区架构，经执行环境操作文件、终端与浏览器，并通过 MCP / A2A 接入外部工具与远程 Agent。

## 工作范围与 AI 职责

现行能力以真实源码为准，不得把计划或建议写成已实现能力；未验证范围必须明确标注。解释实现时严格区分**代码事实**、**设计意图推断**与**改进建议**。后续远期阶段与立项规则见[维护与优化计划](PLAN.md)。

## 按任务读取文档

| 任务 | 优先阅读 |
|---|---|
| 了解产品定位与核心难点 | [项目首页](README.md)、[全景概览](docs/overview.md)、[文档地图](docs/README.md) |
| 深入核心专题与架构取舍 | [Agent Loop](docs/deep-dive/agent-loop.md)、[Function Tool](docs/deep-dive/function-tools.md)、[提示词与上下文](docs/deep-dive/prompt-and-context.md)、[知识与记忆](docs/deep-dive/knowledge-and-memory.md)、[外部能力与多 Agent 边界](docs/deep-dive/extensibility-and-protocols.md)、[权限与原位安全](docs/deep-dive/permissions-and-safety.md)、[量化评测平台](docs/deep-dive/evaluation-platform.md) |
| 核对模块边界、状态与数据归属 | [架构说明](docs/architecture.md) |
| 核对可调默认值、超时与限额 | [运行参数与限额](docs/limits.md) |
| 定位真实源码与回归测试 | [代码地图](docs/code-map.md) |
| 运行配置、开发与各端构建验证 | [运行指南](ray_agent/README.md)、[API](ray_agent/api/README.md)、[UI](ray_agent/ui/README.md)、[桌面](ray_agent/desktop/README.md)、[契约](ray_agent/contracts/README.md) |

## 仓库级 Skill 绑定

执行对应高频高风险工程工作流时，先读取以下仓库级 Skill 指南：

- 编写或重构技术文档：[write-tech-docs](skills/write-tech-docs/SKILL.md)
- 绘制或审计技术配图：[draw-tech-diagrams](skills/draw-tech-diagrams/SKILL.md)（项目参数以[制图约定](docs/README.md#制图约定)为准）
- 修改跨端接口、事件或握手契约：[evolve-contracts](skills/evolve-contracts/SKILL.md)
- 新增或调整内置 Skill、场景预设与 `suite-v2` 评测：[builtin-skill-and-eval](skills/builtin-skill-and-eval/SKILL.md)
- 升版、全量验证与 Apple Silicon 整包构建验签：[release-and-bundle-gate](skills/release-and-bundle-gate/SKILL.md)
- 界面设计与交互契约：遵循 [UI 设计说明](ray_agent/ui/DESIGN.md)（仅在制作独立原型/HTML 交付时参考 [frontend-design](skills/frontend-design/SKILL.md)）

## 实现与文档纪律

- 沿现有分层定位修改，保持路由适配、应用协调、领域逻辑与基础设施访问的职责边界。
- 通用规则不写入个案术语：系统提示词、工具说明、运行反馈与通用判定规则只写与任务类型无关的原则与运行时事实，禁止把某次评测或业务样本的具体名词、限制或示例写入通用内核。
- 单一真相源：可调默认值、超时、容量与限额只维护在[运行参数与限额](docs/limits.md)；代码位置集中在[代码地图](docs/code-map.md)；构建与运行命令留在各自服务指南；历史计划完成后即合入正文并清理，不追加日期补丁或阶段流水账。
- 文档配图：`docs/assets/` 仅存放 SVG 正式源图，渲染预览只放 `/tmp/` 并经 Playwright Chromium 目视核对后清理；交付前校验全仓相对链接、`#anchor` 与图文一致性。
- 各服务使用独立依赖环境，命令在所属指南目录执行；保留必要作者与许可声明，绝不在配置或文档中写入真实凭据。

## 验证要求

验证实际受影响的行为并如实报告验证条件与结果；明确区分静态核对与实际运行验证，未执行的命令或跨平台分支不表述为已通过。禁止在未获授权时擅自运行付费批量模型评测或执行 `git commit` / `git tag` / `git push`。
