# 文档地图

`docs/` 说明 RayAgent 的系统设计、工程边界与结构契约，源码是最终依据。文档按**全景概览 → 七大核心专题 → 工程速查**三层组织，每项详细规则只在唯一归属处维护。

## 三层阅读导航

### 第 1 层：全局心智
| 目标 | 入口 |
|---|---|
| 根架构选择、一次任务流转与七大核心工程主线 | [全景概览](overview.md) |
| 适用范围与后续演进规划 | [维护与优化计划](../PLAN.md) |

### 第 2 层：七大核心架构专题
按 Agent 工程核心投入维度拆分，聚焦设计思路、架构模式、不变量与工程取舍：

| 专题 | 核心议题 |
|---|---|
| [Agent Loop 设计](deep-dive/agent-loop.md) | 单循环状态账本 vs. 多 Agent 交接、流式容错、挂起与断点恢复、两层计划不变量、终态/交付/核验三层分离 |
| [Function Tool 体系](deep-dive/function-tools.md) | 工具动态裁剪、顺序敏感的拦截守卫链、只读并发与不可重放副作用、浏览器/抗代理抓取/分段文档/隔离预览 |
| [提示词工程与上下文工程](deep-dive/prompt-and-context.md) | 模块化提示装配、场景预设决定的三类运行轮廓、防注入与计划模式双保险；KV-Cache 前缀锁死、轮前剔除与三级容量防线 |
| [知识检索与长期记忆](deep-dive/knowledge-and-memory.md) | 磁盘 × 全文 × 向量 × 渐进 OCR 的单一发布水位线与降级兜底；异步长期记忆的截止序号、双版本乐观锁与指纹抑制 |
| [外部能力与多 Agent 边界](deep-dive/extensibility-and-protocols.md) | 多源 Skill 不可变快照、内置能力三层拆分与渐进披露、MCP 接入与默认审批、子 Agent / 多 Agent / A2A 评估取舍 |
| [权限体系与原位文件安全](deep-dive/permissions-and-safety.md) | 分域授权与原生目录句柄、逐级防逃逸与 APFS 折叠、持久化写租约与折叠撤销，以及本地运行底座（脱离式进程树、只读运行时与取消安全数据库） |
| [量化评测平台](deep-dive/evaluation-platform.md) | 一核两端纯文件隔离架构、受管 Git Tag Worktree 与五种对照方式、纯内存合成题库与三层互补裁决漏斗 |

### 第 3 层：工程契约与开发速查
| 目标 | 入口 |
|---|---|
| 模块边界、状态迁移、写协调、数据归属、资源寿命与模型目录账本 | [架构说明](architecture.md) |
| 全部可调默认值、超时、容量与限额（全仓唯一数字真相源） | [运行参数与限额](limits.md) |
| 机制 → 真实源码路径 → 定向回归测试索引 | [代码地图](code-map.md) |
| 运行配置与各端开发、打包、测试命令 | [运行指南](../ray_agent/README.md)、[API 指南](../ray_agent/api/README.md)、[UI 指南](../ray_agent/ui/README.md)、[UI 设计说明](../ray_agent/ui/DESIGN.md)、[桌面指南](../ray_agent/desktop/README.md)、[契约指南](../ray_agent/contracts/README.md) |

## 文档写作与维护纪律

全仓文档写作遵循 [write-tech-docs](../skills/write-tech-docs/SKILL.md)：
- 首页突出产品价值、核心能力、文档分组、技术栈表、本地开发与安装入口；
- 概览与七大专题坚持**单篇线性可读**，正文不插跨文档跳链，不把内部函数名、变量名、表名塞进原理叙述（精确符号归入 [代码地图](code-map.md)，数值阈值归入 [运行参数与限额](limits.md)）；
- 区分**代码事实**、**设计意图推断**与**运行边界**，通用内核规则不写入个案业务术语；
- 阶段变更同步更新所属专题、契约与索引，跨端契约变更遵循 [evolve-contracts](../skills/evolve-contracts/SKILL.md)，内置能力与评测变更遵循 [builtin-skill-and-eval](../skills/builtin-skill-and-eval/SKILL.md)，发版打包遵循 [release-and-bundle-gate](../skills/release-and-bundle-gate/SKILL.md)。

## 阶段代码审查清单

1. **访问与权限边界**：回环监听限制、分域凭据与短期资源票据、原生目录一次性授权、静态预览前缀隔离与 CSP；
2. **文件与进程边界**：防逃逸逐级打开与根身份校验、APFS 折叠匹配、写租约释放时序、归档防穿越、脱离式进程树完整回收；
3. **执行与协议一致性**：异常终态清理、工具调用严格配对、并发受理幂等、断线事件序号连续、公网抓取 SSRF 校验与超时；
4. **异步与存储一致性**：后台任务持有与关闭清理、本地数据库防取消损坏与锁归还、跨存储知识发布水位线对齐、记忆双版本并发校验、前端切会话防旧响应覆盖。

## 配图清单与制图约定

[`assets/`](assets) 维护 10 张架构与机制 SVG 图（3 张首页能力/架构/技术栈全景图 + 7 张专题核心机制图），正式引用只使用 SVG：

| 图 | 对应主题与回答的问题 |
|---|---|
| [核心能力全景与明确边界](assets/capability-boundaries.svg) | 两种会话形态下的六类场景与运行轮廓、凭什么保证安全可控，以及主动克制的非目标边界 |
| [系统架构与三层信任边界](assets/system-architecture.svg) | 桌面界面、控制壳、本机核心、外部执行层与本地原位存储之间的职责划分与权限边界 |
| [技术栈与开箱分发边界](assets/tech-stack.svg) | 各层核心技术选型，以及随包开箱内置、应用内按需下载与源码开发期工具链的清晰分界 |
| [Agent Loop 主环与终态分离](assets/agent-loop.svg) | 单循环如何推进、如何挂起续接与修复断点，以及为何分离落盘/交付/核验 |
| [Function Tool 守卫与执行管线](assets/function-tools-pipeline.svg) | 工具调用如何穿过顺序敏感的多道守卫并分流只读并发、单次执行与拦截回填 |
| [提示词分层与 KV-Cache 三级防线](assets/prompt-context-kvcache.svg) | 模块化提示词如何拼装进锁定前缀区，以及上下文膨胀时三级泄压阀如何逐级接管 |
| [知识一致水位线与双版本记忆](assets/knowledge-memory-pipeline.svg) | 多存储知识如何凭单一发布水位线保一致，异步记忆如何靠双版本乐观锁与指纹抑制防覆盖 |
| [外部能力扩展与多 Agent 边界](assets/extensibility-protocols.svg) | 多源 Skill 快照、MCP 接入、A2A/多 Agent 三态取舍如何统一收口至核心控制面 |
| [原位文件安全、写租约与撤销链](assets/workspace-io-lease-undo.svg) | 无系统沙箱下如何安全写入本地文件夹、按生命周期释放租约并做断层感知撤销 |
| [量化评测平台双域隔离架构](assets/evaluation-platform.svg) | 评测域如何与日常主工作台物理隔离，并通过 Worktree 侧挂 A/B 对照与三层裁决迭代 |

### 制图约定

- **画布按内容自适应**：不强套固定 `1600×900`；根据横向流水或纵向分层自然选择宽高比，保证留白充足、线条舒展。
- **零竖排文字与低字数铁律**：全图所有文本必须水平排布；每个节点只放 **1 个短标题（2–8 字）+ 至多 1 条极短标签（≤ 10–12 字）**，禁止卡片内排版多行段落或堆砌代码符号。
- **因果连线零歧义**：每条箭头起点与终点严格对应真实控制流或数据流，不画偷懒的模糊合流线，不穿框压字。橙色表主控制/执行流，蓝色表反馈/观察，绿色表存储/快照/通过，紫色表挂起/授权/协议，红色表拦截/冲突/熔断。
- **视觉交付门禁**：遵循 [draw-tech-diagrams](../skills/draw-tech-diagrams/SKILL.md) 运行 `audit_and_render_svg.py` 经无头 Chromium 渲染到 `/tmp/` 并逐张目视检查，验收后立即清理临时目录。
