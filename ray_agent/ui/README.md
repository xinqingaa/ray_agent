# RayAgent UI 开发指南

共享界面使用 Vite、React、React Router、TypeScript、Tailwind CSS 和 Radix UI，运行在桌面宿主的 WebView 中，消费核心数据与事件。系统流程见[全景概览](../../docs/overview.md)，设计规则见 [DESIGN.md](DESIGN.md)，整体数据与资源归属见[架构说明](../../docs/architecture.md)，宿主与运行方式见[桌面开发指南](../desktop/README.md)。本指南维护开发、数据契约及检查入口，命令仅提供运行入口，不表示已经通过。

## 安装与启动

使用 Node.js 22 与 pnpm。依赖和脚本以 [package.json](package.json) 与 [pnpm-lock.yaml](pnpm-lock.yaml) 为准。

```bash
pnpm install --frozen-lockfile
```

仓库根目录的 `./dev.sh` 会在本目录执行 `pnpm install --frozen-lockfile`，再启动桌面开发构建。

日常开发在 `ray_agent/desktop` 运行 `pnpm run dev`，它会在本目录启动 Vite 开发服务器（端口固定，见 [vite.config.ts](vite.config.ts)）并打开宿主窗口。单独运行本目录的 `pnpm run dev` 也能启动开发服务器，但业务页面只在宿主窗口中工作，普通浏览器只显示“请从 RayAgent 应用打开”；不需要核心的[组件状态目录](#组件状态目录)可以在普通浏览器打开。

## 核心连接与平台能力

界面不配置 API 地址。[core-gate.tsx](src/components/core-gate.tsx) 经宿主命令读取核心状态：启动中显示等待，就绪后把接口地址与实例令牌交给 [core-client.ts](src/lib/core-client.ts) 再渲染业务页面，失败、版本不匹配或核心退出时显示原因、日志尾部与重新启动入口。核心重新拉起后令牌变化，业务页面整体重新挂载。轮询间隔见[运行参数与限额](../../docs/limits.md#桌面宿主与核心进程)。

- 普通请求与 SSE 由请求封装经 `coreUrl` 拼地址、`coreHeaders` 加 `Authorization`，组件只传 `/sessions/...` 这类相对路径，不自行拼主机或令牌。
- 图片按内容地址加载。[preview.ts](src/lib/api/preview.ts) 先申请并缓存短期票据，再把票据拼进地址。PDF 预览接口返回目标页的渲染图，DOCX 返回正文块，XLSX 可按工作表及起始行列读取窗口。
- 下载、打包下载与保存图片经宿主的保存对话框完成；HTML 文件与外部链接交给系统浏览器打开。界面中的跨源链接点击由 [external-links.ts](src/lib/external-links.ts) 统一转交宿主，WebView 本身不打开外部页面。
- 访问宿主的代码只在 [platform.ts](src/lib/platform.ts)，组件和检查脚本只依赖这一个模块；宿主命令的语义见[桌面开发指南](../desktop/README.md#界面与宿主的接口)。
- 退出确认由宿主用原生对话框完成，界面不参与。[host-bridge.tsx](src/components/host-bridge.tsx) 不渲染内容，只把当前停留的会话报告给宿主（用于跳过已在查看的会话的通知），并在宿主发出打开会话事件时导航到该会话。宿主偏好经 [use-host-preferences.ts](src/hooks/use-host-preferences.ts) 读写，入口在设置页通用分区。

## 代码导航

| 职责 | 入口 |
|---|---|
| 应用入口与路由 | [main.tsx](src/main.tsx)、[app.tsx](src/app.tsx)、[src/pages/](src/pages) |
| 路由封装 | [navigation.tsx](src/lib/navigation.tsx)：组件统一从这里取 `Link`、`useRouter`、`usePathname` 与 `useParams` |
| 核心连接与宿主能力 | [core-client.ts](src/lib/core-client.ts)、[platform.ts](src/lib/platform.ts)、[core-gate.tsx](src/components/core-gate.tsx) |
| HTTP、流式请求和类型 | [src/lib/api/](src/lib/api) |
| 会话视图模型 | [session-view.ts](src/lib/session-view.ts) |
| 事件投影 | [session-projection.ts](src/lib/session-projection.ts) |
| 事件归一化 | [session-events.ts](src/lib/session-events.ts) |
| 会话详情与实时订阅 | [use-session-detail.ts](src/hooks/use-session-detail.ts) |
| 共享会话与工作区状态 | [src/providers/](src/providers)：`SessionsProvider` 按侧栏范围取列表，`WorkspacesProvider` 提供工作区列表与按 ID 读取 |
| 交互与结果展示 | [src/components/](src/components)；工作区相关在 [workspace/](src/components/workspace)；评测工作台在 [evaluation/](src/components/evaluation) 与 [evaluation-summary.ts](src/lib/evaluation-summary.ts) |

开发者模式通过统一 hook 与区域可见性工厂控制，默认关闭，保存在本地存储。显隐策略集中维护；入口见[代码地图](../../docs/code-map.md)。模式切换不修改配置、工具权限或事件订阅；关闭/隐藏终端停止轮询，隐藏设置保留草稿及原值。会话的“聊天／日志”使用分段控件并横向翻页，减少动态效果时关闭过渡；日志模式隐藏输入区但保留输入组件，切回聊天恢复草稿。

组件消费 hooks 和 providers 提供的状态。事件契约变化时，同时核对后端映射、前端类型和归一化逻辑，避免只调整展示组件。确认计划按钮附带来源运行、计划 ID、计划事件序号和持久请求标识；响应丢失后的重试沿用草稿里的原标识。

### 契约类型与错误

事件、错误、响应包装与核心状态的类型来自 [ray_agent/contracts](../contracts/README.md) 的生成结果，经路径别名 `@contracts/*` 引用，在 [types.ts](src/lib/api/types.ts) 中派生为界面使用的名称：前端把事件信封 `{event, data}` 统一为 `{type, data}`（`SSEEventData`，按类型取单个事件用 `SSEEventOf`）。只用 `import type` 引用生成文件，它们不进入打包产物，检查脚本的转译也不需要解析这些路径。其余接口类型仍为手写，修改对应接口时替换为生成类型；契约变化后先重新生成，再运行下文的类型检查与构建。

请求封装把失败统一为 `ApiError`：`status` 为 HTTP 状态，没有收到响应（超时、断网）时为 0；`code` 是核心返回的机器可读代码（如 `conflict`、`gone`），另有 `retryable`、`retryAfterMs`、`resourceVersion` 与 `details`。`rejected` 为真表示核心已明确拒绝，可以解除待核对状态；其余失败结果未知，先读回再决定是否重试。按冲突、过期等情况分支时判断 `code`，不要比较 HTTP 状态数字。

进入会话先取详情里的全部运行与事件，记下最大序号，再保持一条 `GET /sessions/{id}/events?after_seq=`。SSE 的 `id` 即序号，每帧的 `data` 带 `seq` 与 `event_version`。断开后按最后收到的序号重连，等待从较短间隔翻倍，直到上限。间隔见[运行参数与限额](../../docs/limits.md)。发送消息只调用 `POST /sessions/{id}/chat`，返回 `run_id`、`seq` 与 `route`（`started`、`resumed` 或 `injected`），不再为发送单独开流。

侧栏列表走 `POST /sessions/stream`：独立对话侧栏带 `independent=true`，只列没有工作区的对话；工作区侧栏带 `workspace_id` 只列该工作区，两者都由核心过滤、不能同用（参数由 [workspace-state.ts](src/lib/workspace-state.ts) 的 `sessionScopeParams` 生成）；不带范围的调用（退出前统计活动任务）得到全部会话。范围由路由决定。`SessionsProvider` 按范围保留首段目录，切换时只切换实时订阅，跨标签领头选举与广播频道按范围隔开。工作区侧栏保留各目录的展开状态和已读取分页，已有条目在后台读取中继续展示。可见标签共用这一条连接；服务端在目录有写入时重读一页，内容没变不推送，没有通知时按较长间隔兜底。页面重新可见时再核对一次。压缩进行中才定期读会话详情里的临时状态，结束后停止。终端仍只在命令运行中定期读取。间隔见[运行参数与限额](../../docs/limits.md)。

文本增量是没有 `id` 的 `event: delta`，载荷为 `run_id`、`turn`、`attempt`、`delta`。它不写入带序号的事件列表，刷新和重连也不会补发。订阅按 `(run_id, turn, attempt)` 拼成时间线末尾的临时旁白；同一 attempt 的助手消息到达后改由那条已保存消息显示。出现更大的 attempt、另一轮、该轮结束但没有对应助手消息，或运行进入终态时，临时旁白丢掉。断线重连同样丢掉尚未保存的半截文本。

## 视图契约

`useSessionDetail` 提供会话数据、投影 `view`、提交状态、`sendMessage`、`stop`、`replyApproval` 与 `loadTurnRequest`。组件消费 `view`，数据结构以 [session-view.ts](src/lib/session-view.ts)为准；事件合并与状态推导维护在投影层，避免各组件重新推断同一事实。

| 契约 | 处理方式 |
|---|---|
| 活动与终态 | 由 run、wait、approval 及本地提交状态推导；停止不等于完成，压缩状态独立 |
| 工具结果 | calling/called 按调用 ID 合并；失败、跳过、拒绝、未知结果分别表达；实时和历史共用归一化 |
| 审批 | pending 构造调用，结论原地更新，批准后的工具结果合并；expired 为未执行，审批等待不生成提问卡 |
| 临时文本 | 按 run/turn/attempt 合并，完整消息替换；刷新、重连或终态丢弃尚未保存内容 |
| 计划条 | `planBarMode` 区分 live/proposal/空态，依据当前运行归属与有效计划决定；确认入口与查看清单分开，提交中禁用，承接后显示准备执行。层级、进度与交互见 [设计契约](DESIGN.md#页面与状态契约) |
| 轮次与用量 | 从 turn 与 run 汇总生成本次统计，会话累计另算；可见文本估算与实际 usage 区分，生成速度扣除可用推理量。展示见 [状态表达](DESIGN.md#状态表达与恢复路径) |
| 计划历史 | `planHistory` 按计划身份归并每份最新清单，承接跨运行，无需计划声明不覆盖旧清单；打开时默认最新，打开期间手选保持。查看交互见设计契约 |
| 工作台 | 手选结果或打开文件后固定，回到最新恢复跟随；预览失败显示当前对象错误，旧响应不覆盖当前选择；终端读取失败保留已取得输出 |

审批提交调用 `replyApproval(toolCallId, 'approve' | 'deny')`，提交状态保持至结论到达；接口出错时重取详情。等待审批时输入框引导批准、拒绝或停止，待答复调用不进入工作台。工具策略经配置 API 整表读写。

模型请求原文使用 `loadTurnRequest` 或 `sessionApi.getTurnRequest`，只读重建，不重放工具。用户操作可用性由共用命令状态判断，按计划执行要核对有效计划，不能只检查 run.mode。

对话滚动离开底部一段距离后停止跟随，并显示回到底部的图标按钮。距离以组件实现为准。失败重试的展示关联保存在 WebView 的 localStorage：读到受理后的用户回显时替换原失败条，并合并本次重试回显。刷新和重新进入沿用，开发者日志保留原始事件。该关联不跨设备同步，也不追溯修改此前未记录关联的重试。

## 工作区

路由 `workspaces/:id` 是工作区首页（在该工作区发起新对话），`workspaces/:id/sessions/:sid` 是其中的会话，沿用 `SessionDetailView`。会话只有一个规范地址，[use-canonical-session-route.ts](src/hooks/use-canonical-session-route.ts) 按会话实际的 `workspace_id` 把错放的地址就地改写。首页列出工作区（名称、文件夹位置、可用、不可用或已归档）、新建与打开文件夹；打开文件夹需要桌面宿主的选择器，普通浏览器里入口禁用并说明原因。

- **选择文件夹与授权。** 界面不接触桌面路径与宿主密钥：[platform.ts](src/lib/platform.ts) 的 `selectFolderGrant(purpose)` 让宿主弹出选择器并登记授权，只返回一次性 `grant_id` 与显示名；界面把它交给打开工作区或更改默认位置的接口。取消选择返回空。宿主命令的字符串错误在 `platform.ts` 统一变成 `Error`。
- **打开结果。** 认回已知文件夹（移动或已存在）用轻提示；复制出的文件夹带着旧标记时弹出冲突对话框，说明“作为新工作区”与“改绑到这里”各自的后果；打开后在工作区页顶部显示一次扫描摘要。重新定位是另一条路径，见下一条。
- **重新定位。** 不可用横幅的“重新定位”由 [use-relocate-folder.ts](src/hooks/use-relocate-folder.ts) 完成：宿主选择器（用途 `relocate_workspace`）产生一次性授权，交给核心的 `relocate` 接口并带上当前版本，不依赖身份标记。成功后写回工作区、整体刷新文件树（核心已把变更订阅切到新位置）；取消选择没有提示。失败文案由 [workspace-relocate.ts](src/lib/workspace-relocate.ts) 按核心 409 的 `details` 区分：目标已绑定其他工作区（配上名字）、标记属于本机另一个工作区、有写入租约（说明占用者）、有活动运行，其余 409 是版本不符（提示已刷新）；嵌套、数据根与系统目录（400/403）带核心原因，授权失效与工作区不存在各有说明。
- **状态。** 文件夹不可用时横幅提供重新检查与重新定位，对话仍可继续，文件夹面板暂停；归档为只读，输入框换成说明，文件夹不可添加文件；正在删除的工作区只显示说明页。重命名、归档和取消归档带版本，别处已修改时提示刷新后重试。
- **删除。** 确认框说明文件夹与其中文件不会被删除。受理后工作区立即退出列表，清理在后台进行：[workspace-deletions.ts](src/lib/workspace-deletions.ts) 把操作身份记在本地，[workspace-deletion-notice.tsx](src/components/workspace/workspace-deletion-notice.tsx) 挂在主区顶部轮询，失败可重试，完成后清理对应草稿。
- **草稿作用域。** 独立首页、各工作区首页与具体会话各自一份草稿（`independent`、`workspace:<id>`、`session:<id>`），创建会话的幂等标识随作用域保存，互不覆盖。
- **工作方式与记忆。** 工作区顶栏打开「背景」，通过页签进入[工作方式](src/components/workspace/working-style-settings.tsx)或[记忆](src/components/workspace/memory-panel.tsx)。会话详情可切换「参与记忆」。助手最终回复下可展开[本次参考](src/components/run/run-references.tsx)，按分组查阅本次采用的材料与版本。`memory_remember` 成功后可从「已记住」提示撤销。独立对话没有这些入口。
- **右侧面板。** 工作区会话与首页右侧是 [folder-panel.tsx](src/components/workspace/folder-panel.tsx)，沿用工作台的拖拽条与宽度。会话里面板顶部有“文件夹 / 工作台（开发者视图下为“查看”）”切换，两块内容同时保持挂载，切换不丢文件夹里的展开与预览；点工具卡片会切到工作台并选中该工具，工作台的终端、页面、结果与“本次对话”文件与独立对话一致。文件夹面板里文件树按目录懒加载，符号链接与特殊文件只显示；点击文件在面板内预览，预览地址是 `root_id` 加相对路径，文件夹文件不提供下载；底部显示文档索引汇总（可检索／处理中／待 OCR／失败）。添加文件放进所选目录（没有选择时是根目录），同名不覆盖，核心返回的另存名称用轻提示告知，文件夹被占用时说明占用者。会话里另有“本次成果”：列出交付的文件并预览交付时保存的版本，交付自文件夹的文件可跳到文件夹中的当前版本。桌面窗口里面板标题栏有“在 Finder 中显示”：预览中的文件、否则树里选中的条目、否则文件夹本身（只在这些目标上出现，交付版本没有）；位置由宿主向核心解析，界面只传 `root_id` 与相对路径，失败原因以轻提示显示，浏览器开发模式不显示。有运行修改过文件夹时多一个“最近修改”页，列出这些运行和撤销操作，运行可进入撤销，撤销操作本身也可撤回。
- **外部变更。** [workspace-live-provider.tsx](src/providers/workspace-live-provider.tsx) 包住整个工作区路由：页面打开期间订阅文件夹的 `changes/stream`，离开即退订；断线按会话事件流同样的退避重连，重连后整体刷新。`changed` 在短窗口内合并（路径去重，出现 `refresh` 就整体刷新），再递增信号：文件树只重读变化条目所在的已读取目录，整体刷新时重读根与全部已展开目录，展开状态保留。正在预览的文件被明确报告变化时，预览上方提示“重新载入”，不自动替换正在看的内容；整体刷新无法判断具体文件，不提示。`ready` 与 `availability` 立即把文件夹可用状态写回工作区，不可用横幅同时出现或消失并带核心给出的原因。应用自己的写入（添加文件、撤销、对话里的文件工具）同样触发刷新。
- **写入租约。** 同一文件夹同一时刻只有一个写入者。provider 读取租约（有租约时轮询到释放，回到前台再读一次），工作区页横幅在别的对话或文件夹自己的写入占用时说明是谁并可跳到那个对话，自己的对话正常写入时不提示；停止后未能确认写入结束（`blocked`）时给出“重试收尾”，成功才解除。添加文件与撤销遇到 409 租约冲突时显示占用者。
- **撤销本次修改。** 运行结束条（`runFooter`，参数为最近一次运行的 id）在这次运行有可撤销的文件变化时显示 [run-changes-bar.tsx](src/components/workspace/run-changes-bar.tsx)；运行进行中、工作区归档或文件夹不可用、没有净变化时不显示入口，已打开的结果窗口保持到用户关闭。同时只显示一个撤销窗口：从最近修改再打开时关掉运行底部的窗口。[undo-dialog.tsx](src/components/workspace/undo-dialog.tsx) 逐个文件列出操作与状态：默认勾选可直接撤销的，已是运行前状态的不可选，冲突项（运行之后又被改动）默认不勾并说明原因，只有核心允许时才能勾“仍要覆盖”，此时提交把界面看到的当前版本原样放进 `force`（纳秒时间戳按字符串回传，避免 JavaScript 数字失真）；每个文件可展开查看撤销后的差异，二进制与过大的文件只说明大小。提交后逐项显示结果，仍冲突且允许覆盖的项可用结果里最新的当前版本再次覆盖。运行期间被外部改动过的文件（`modified_during_run`）同样按冲突处理，说明撤销会一并丢掉这些改动。文案明确撤销只恢复文件内容，不改变对话和记忆。

## 文件与图片查看

输入区可以粘贴图片，图文混合粘贴保留文字；图片只显示缩略图，悬浮或键盘聚焦时显示预览和移除按钮，触屏保留按钮。图片名称与大小放在共用大预览中。文字高度按内容、宽度、字号和视口重新计算，达到上限后内部滚动；Enter 发送，Shift + Enter 换行，兼容 Alt + Enter。独立首页恢复草稿后聚焦一次，会话沿用主动聚焦入口。图片发送固定使用 `image_mode=auto`，不依赖模型目录加载、不显示视觉能力提示；后端按本次实际模型组织像素或文件材料。旧请求与发送恢复仍兼容 `files`，恢复旧草稿后新提交使用自动方式。API/UI 需一起更新。

附件与交付文件共用预览接口和查看器，按资源版本处理分页及异步归属。格式与预览边界见[应用内预览边界](../../docs/deep-dive/harness-and-guards.md#4-应用内文件预览与-web-项目预览register_preview)，点击、下载、焦点与缩放交互见 [UI 设计说明](DESIGN.md#文件与图片阅读)，预算见 [运行参数与限额](../../docs/limits.md)。

## 设计与主题

设计原则、视觉语义和交互契约见 [DESIGN.md](DESIGN.md)。取值以 [src/globals.css](src/globals.css) 为准。

画布、导航轨道、纸面、信号与状态色统一由 `:root`（默认「澄蓝」）与 `:root[data-palette="warm"]`（「暖纸」）两套 token 控制；两套配色均在 `.dark` 下维护各自的深色 token。品牌标记的界面组件是 [brand-mark.tsx](src/components/brand-mark.tsx)，页面图标是 [brand-mark.svg](public/brand-mark.svg)，极简启动画面使用桌面同源主图标 [app-logo.svg](public/app-logo.svg)。操作图标由统一的内联 SVG 组件渲染，源码入口见[代码地图](../../docs/code-map.md)。

根组件使用 `next-themes` 读取 WebView 本地存储并解析系统明暗主题（默认跟随系统），配色方案由 [theme.ts](src/lib/theme.ts) 读写本地存储并在根元素发布 `data-palette`。应用统一在根元素发布实际配色，手动和系统换色以及方案切换共用颜色过渡，连续切换从当前颜色继续。深色 token 写在 `.dark` 下，不要在组件里再写一套 `dark:` 颜色。

业务界面使用这些 token，例如 `bg-background`、`text-muted-foreground`、`text-state-running`、`bg-signal`。新界面不要写 `gray-*` 或十六进制颜色。计时、轮次、token 和字节数加 `tabular-nums`；命令、路径和代码用 `font-mono`。状态色成对使用文字类与浅底类（`text-state-*` 与 `bg-state-*-soft`）。

## 组件状态目录

开发服务器运行时，在宿主窗口或普通浏览器打开 Vite 地址下的 `/dev/components`，路由在 [app.tsx](src/app.tsx)。页面不连接核心，用 [src/fixtures/](src/fixtures) 里的视图模型夹具逐个列出运行视图和设置列表的状态，供修改组件时回归。生产构建不包含该路由，也不带会话侧栏。

事件夹具中的合成字段见 [w1-sessions.ts](src/fixtures/w1-sessions.ts) 文件头；合成终态如何补写 `summary` 与轮次结束时间写在 [states.ts](src/fixtures/states.ts) 文件头。组件目录用于修改视图时的状态回归。

## 运行组件设置

轨道「运行组件」和设置里的对应分区共用自动化浏览器、语义检索与文字识别的安装、状态、错误、取消和重试。安装操作由核心持久保存，离开设置后仍执行，重新打开读取原操作；网络结果未知时保留安装请求身份，重新提交仍指向同一操作。状态使用生成的契约类型。工作区的未知进程占用先尝试“重试收尾”；用户明确确认相关进程均已结束后，可按当前租约身份释放，迟到请求不会释放新占用。

```bash
node scripts/check-components-settings.cjs
```

脚本运行实际 React 组件，以网络替身覆盖延迟加载、受理响应丢失、身份复用、取消／重试、重新挂载与迟到响应；真实下载、核心重启与窗口交互另在桌面应用检查。

## 检查与构建

```bash
node scripts/check-model-configuration.cjs
node scripts/check-provider-models.cjs
node scripts/check-composer-images.cjs
node scripts/check-task-file-destinations.cjs
node scripts/check-skills-settings.cjs
node scripts/check-effort-slider.cjs
node scripts/check-process-block.cjs
node scripts/check-developer-mode.cjs
node scripts/check-workbench-width.cjs
node scripts/check-evaluation-summary.cjs
node scripts/check-inspector-toolbar.cjs
node scripts/check-font-size-selection.cjs
node scripts/check-voice-toolbar.cjs
node scripts/check-segment-thumb.cjs
node scripts/check-markdown-preview.cjs
node scripts/check-workspace-drafts.cjs
node scripts/check-workspace-preview.cjs
node scripts/check-workspace-tree.cjs
node scripts/check-workspace-changes.cjs
node scripts/check-workspace-undo-dialog.cjs
node scripts/check-workspace-relocate.cjs
node scripts/check-workspace-entries.cjs
node scripts/check-index-governance.cjs
node scripts/check-context-menu.cjs
node scripts/check-danger-dialog.cjs
node scripts/check-surface-actions.cjs
pnpm run lint
pnpm run build
```

`build` 先做类型检查，再输出静态产物到 `dist/`，由桌面构建打进应用。构建与 `pnpm exec tsc --noEmit` 的类型检查会读取 `../contracts/generated` 中的生成类型，契约过期时先在契约目录运行 `pnpm run generate`。当前没有覆盖完整交互的自动化测试套件；lint 和构建不验证完整交互。本地事件观察见下节。涉及事件的修改还需检查实时消息、历史详情、计划更新与工具结果展示。

`check-slash-command-menu.cjs` 挂载实际菜单与圆环，使用 DOM 几何替身检查鼠标高亮不滚动、键盘最小滚动、滚轮位置不回拉、静止指针不抢选择、压缩说明与禁用原因，以及圆环的单层详情和未知态；`check-composer-images.cjs` 另核对关闭后松键不重开、查询变化可重新打开。长列表的实际滚动、锚定、搜索高度与键盘交互仍需在宿主窗口走查。

`check-task-file-destinations.cjs` 用目录和鼠标事件替身挂载双落点组件，检查选目录、放到目录标签、直接拖到输入框、取消和独立对话的单落点。Finder 到 WebView 的事件交接使用桌面运行检查。

`check-font-size-selection.cjs` 挂载外观分区，检查阅读字号预设、方向键、自定义图标与合法值校验、即时生效与持久化、恢复默认、主题图标的可访问名称，以及双套配色方案（澄蓝／暖纸）切换与持久化。`check-workbench-width.cjs` 挂载外观分区的工作台宽度控件，检查预设与自定义、越界就地提示并保留原值、与分隔条共用状态的双向同步，以及视口变窄时上限的变化。`check-inspector-toolbar.cjs` 挂载实际的右侧面板顶栏与文件夹操作组，检查空间充足时直出、变窄时溢出的操作收进半透明 `>>` 菜单且保留收起按钮，以及拉宽后恢复。`check-voice-toolbar.cjs` 挂载实际的语音工具栏与设置语音行，检查各阶段结构、麦克风展开时的占位与测宽、阶段切换的淡出层、减少动态效果分支、回填高亮、设置中本地与远程子行的折叠，以及样式中的动效曲线与 token；胶囊盖住的同组按钮要整组 inert、淡出并在收起后恢复，焦点不能停在被盖住的按钮上，设置里本地与远程子行切换时是同一节点原地折叠。`check-segment-thumb.cjs` 挂载设置分段与公共分段控件，检查滑块贴合选中项的位置与尺寸、切换后跟随、字号放大后重新测量，以及没有选中项时不显示。jsdom 没有布局与 AnimationEvent，宽度用替身、淡出结束直接调用处理器；真实展开手感、录音与转写的端到端行为仍需在宿主窗口走查。

图片输入检查使用实际输入组件、剪贴板提取和草稿模块，替换上传、模型目录与基础 UI；覆盖单次提取不重复、混合文字、部分成功、迟到响应归属、缩略图操作入口、不依赖模型目录发送、多图自动提交和旧模式受理核对。高度、聚焦、悬浮样式与系统剪贴板行为需在宿主窗口核对，不能由组件替身推导。


## 事件观察

安装锁定依赖后，可直接运行本地观察脚本，无需启动开发服务器或宿主。命令脚本检查共用可用性；发送脚本用实际的 `ApiError` 构造模拟响应丢失、网关失败与核心明确拒绝，检查受理读回；工作台脚本通过实际共享查看器检查乱序响应、取消、分段读取版本、换源重置与读取失败，传输、宿主能力及基础 UI 元素为替身，不能替代宿主窗口中的布局和真实核心验收。React renderer 会输出既有弃用提示：

```bash
node scripts/check-event-observability.cjs
node scripts/check-plan-progress.cjs
node scripts/check-chat-progress.cjs
node scripts/check-slash-trigger.cjs
node scripts/check-command-state.cjs
node scripts/check-slash-command-menu.cjs
node scripts/check-send-recovery.cjs
node scripts/check-workbench-recovery.cjs
```

脚本用项目 TypeScript 转译器加载实际的 SSE 解析与 `projectSession`，不复制实现，也不连接产品服务。它检查 LF 逐字节分块（含中文 UTF-8）、非法 JSON 回调、SSE `id` 保留、重连等待上限、按 seq 去重与补齐、calling/called 合并、一轮多个调用成组、失败轮次保留、activity、轮次用时与用量、计划的 `changed`，以及停止、重启中断和请求上限的可读原因。增量检查覆盖增量按 `(run_id, turn, attempt)` 累积且不进入带序号的事件列表、同一 attempt 的助手消息替换临时条目、更大 attempt 或另一轮丢弃旧条目、轮次结束或运行终态后没有临时条目，以及没有 usage 时速度标为估算、有 usage 时按公式计算并扣除推理 token。审批检查覆盖只有审批事件时从事件构造调用条目且不生成提问条目、批准后 pending 与结论合并为一条并写回执行结果、拒绝为 denied（`denied_by=user`）、策略禁止在工具组里为 denied 且没有审批条目，以及停止或 API 重启后审批为 expired、调用为未执行。另将两个当前限制明确打印为 `LIMITATION`：EOF 分派未以空行结束的完整 JSON 尾段，以及 CRLF 恰在 CR/LF 之间分块时丢失事件类型。脚本退出成功表示上述行为与限制得到复现，不表示 SSE 标准符合性、hook 挂载或真实断线恢复已通过。

计划展示检查加载实际投影与组件，用合成事件检查当前步骤与完成数量、稳定身份的改名和重排、计划重置、有效清单与关闭时不挂载弹层、计划条仅在本次运行有计划或计划模式待确认时出现（上一次清单、新运行未写计划、普通运行结束后均不出现）及主动停止的单处表达；历史检查覆盖跨运行归并、无需计划归属隔离、只保留最新清单、多份切换、单份无导航和空态提示；结构化计划检查覆盖 stage/step 关系、稳定顶层分母、schedule 后续标注、缺失成果的部分交付及弹框清单；展示只保留简短标题、描述、任务项和状态，完整目标、范围、解释与成果记录不占用清单，子项不重复计数；不连接模型或产品服务。

`check-chat-progress.cjs` 用真实组件和替身接口检查「本次参考」的角标顺序、直接显示摘录、来源去重、运行详情折叠、失败重试和切换运行后的迟到响应。记忆来源、候选冲突与过渡按[桌面运行检查](../README.md#运行检查)验证。

草稿、预览、文件树、变更与重新定位五个工作区检查脚本加载实际模块（共用 [workspace-loader.cjs](scripts/workspace-loader.cjs)，替换宿主与网络边界）：草稿检查覆盖独立、工作区与会话三类作用域互不覆盖、清理范围、工作区路由解析、会话列表的范围参数（工作区、独立、全部）与工作区可写判断；预览检查覆盖文件夹文件的预览地址、逐段编码、按路径签发并缓存的票据与不提供下载；文件树检查覆盖懒加载合并、刷新保留展开、已消失目录剪枝、符号链接与特殊文件不展开及添加文件的目标目录；重新定位检查覆盖各类失败的文案映射（已绑定、标记属于他处、租约、活动运行、版本不符、400/403、授权失效）；变更检查覆盖外部变更的合并与去抖（路径去重、`refresh` 吞掉路径、受影响目录、预览文件提示）、写入租约提示与占用说明、撤销的默认选择与 `force` 组装（冲突默认不选、不允许覆盖的永不提交、结果合并与再次覆盖）以及撤销入口条件。它们不渲染组件，也不连接核心；面板布局、拖放、原生选择器与真实文件夹需要在宿主窗口走查。

类型检查没有单独的脚本，在本目录执行 `pnpm exec tsc --noEmit`。lint 与生产构建见上一节。

`check-workspace-undo-dialog.cjs` 挂载实际的运行修改提示条、最近修改和撤销窗口，基础 UI、网络与订阅使用替身，检查撤销后结果窗口保持、另一个入口打开时关掉已打开的窗口、以及工作区变为只读或切换运行后清理窗口状态。同时检查脚本文件观察的截断、未知结果、分页与无撤销边界。真实对话框布局与文件结果仍需在宿主窗口核对。

`check-workspace-entries.cjs` 检查文件夹条目操作的名称规则、可用操作集合、版本、租约与冲突文案，并挂载实际的文件树就地输入（改名、根与展开目录的新建草稿、回车、Escape、失焦）与删除确认（取消在前，失败留在弹框内）；基础 UI 与接口使用替身，文件夹的实际删除、改名与撤销由 API 测试覆盖，入口在宿主窗口的操作手感仍需走查。`check-index-governance.cjs` 检查四类索引内容分类、单文件／目录与 Agent 产出的策略切换及文件树右键就地索引菜单，策略持久化和撤回由 API 测试覆盖，宿主窗口内的实际索引页交互仍需走查。

`check-context-menu.cjs` 挂载实际的右键策略（`ContextMenuProvider`、表面与文本编辑），在 jsdom 中检查未接入区域、选中文字、可编辑区域（输入框、文本域、contenteditable，含只读与禁用）、嵌套表面与表面优先于编辑菜单的 `preventDefault`、菜单项、执行结果（粘贴经剪贴板封装并可撤销地插入、剪切、复制、全选），以及关闭后焦点回到原处。`check-danger-dialog.cjs` 挂载危险确认弹框，检查焦点默认在取消、确认为危险样式、提交中 Esc／遮罩／取消都不能关闭、失败说明留在弹框内、成功后关闭。两者的 DOM 替身（布局矩形、contenteditable 判定、execCommand）见 [dom-env.cjs](scripts/dom-env.cjs)；真实 WebView 的选区几何、原生撤销与菜单手感仍需在宿主窗口走查。

`check-surface-actions.cjs` 挂载实际的表面与组件，检查右键菜单项、顺序与动作调用：会话行（打开、重命名、复制标题、删除）、文件树文件与文件夹（预览、添加、显示、复制路径、重命名、删除）、回复正文中嵌套的链接与代码块（最内层取胜）、有选中文字时的复制选中与引用到输入框、用户消息、失败回合的重试、输入框的添加附件与清空，以及没有菜单项的表面透明。回复正文使用真实的 Markdown 组件；会话视图的引用与填回动作、文件夹面板的空白区域与交付文件菜单只做了静态核对，未在此脚本中挂载。

`check-model-configuration.cjs` 覆盖模型与思考选择的恢复、发送传递、会话隔离、字段缺失、迟到详情、同源偏好变化、目录回退和存储失败，以及能力未确认提示不阻塞选择。`check-provider-models.cjs` 挂载实际的提供商编辑器与模型列表，替换网络与基础组件，覆盖目录只读、上游未确认能力的保存、被占用模型不能启用、核心按模型返回的错误定位到对应行、工具检测的支持、拒绝（行内说明原因，由用户确认「关闭工具」后才关闭）与失败三种结论、思考档位校验、目录读取中禁止保存、目录读取失败时仍可保存并提示重试，以及切换启用时的行顺序和长列表搜索。选择与草稿契约见 [UI 设计](DESIGN.md#草稿弹层与视图连续性)；脚本不代替真实刷新与多标签操作。

## skill 输入与设置

独立 Skill 页从全局轨道进入，设置提供跳转。进入时带入当前工作区，顶栏可选择全局或指定工作区。来源侧栏显示计数和待处理事项。状态筛选使用搜索下方的分段控件。「管理来源」弹框承载组与目录开关，组停用时显示目录生效状态。来源筛选按该组呈现条目状态，「全部」使用核心返回的实际生效来源。「扫描问题」弹框汇总问题并按需展示详情，开关和扫描沿用现有核心接口。已安装行使用带状态色的三态菜单，市场用等高卡片展示榜单、搜索、简介与安装落点，并为整页分批补取简介。简介请求失败可重试，旧核心缺少接口时显示版本提示。手动添加的三种方式在同尺寸弹框内校验和预览，确认后发布到应用管理库。关闭编辑使用统一的未保存提示。导入响应未知时沿原操作查询，结果未知时同一输入重试沿用操作身份，明确失败或过期后重新获取。内置 skill 仅可查看和启停；外部引用只移除登记，不删除用户目录。输入框显式选择发送稳定 skill id 与版本。

输入框把所选 skill 显示为正文开头的整段名称，`/技能名 任务`、草稿和受理读回携带 skill ID 与版本；`check-composer-images.cjs` 同时核对快捷输入、无正文保留草稿、选择恢复和相同正文不同 skill 的受理隔离。`check-skills-settings.cjs` 使用实际 skill 设置组件，替换网络、弹层宿主与 Markdown 渲染，覆盖三态更新失败时保留原值、只读边界、包文件阅读与迟到响应隔离、草稿排版与保留、关闭保护、安装重试及详情收尾、直接编写、本地文件分类与选入后自动打开，以及无正文 DELETE 请求头。Markdown 实际渲染、名称选中与预览、菜单的键盘跟随与鼠标独立滚动、来源切换动画、叠层焦点、窄屏布局、社区导航及文件夹、ZIP 与 Markdown 选择需在宿主窗口核对。

### 新增 `scripts/check-*.cjs` 独立检查脚本模板

本目录不引入 Jest/Vitest，新增检查脚本使用项目自带 TypeScript 转译加载真实 `.ts`/`.tsx` 模块，并按需要复用 [dom-env.cjs](scripts/dom-env.cjs) 或 [workspace-loader.cjs](scripts/workspace-loader.cjs) 隔离宿主与网络边界：

```js
/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const React = require('react'), {create, act} = require('react-test-renderer');
const ts = require('typescript'), root = path.resolve(__dirname, '..'), cache = {};
global.IS_REACT_ACT_ENVIRONMENT = true;
// 若需完整 DOM / 选区替身：const {cleanup} = require('./dom-env.cjs');
function load(file) {
  if (cache[file]) return cache[file];
  const exports = (cache[file] = {});
  const code = ts.transpileModule(fs.readFileSync(path.join(root, 'src', file), 'utf8'), {
    compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX},
  }).outputText;
  new Function('require', 'exports', code)((id) => {
    if (id === 'react' || id === 'react/jsx-runtime') return require(id);
    if (id.startsWith('@/')) { /* 按需替换 @/lib/api/* 与基础 UI 组件替身 */ }
    const target = id.startsWith('@/') ? id.slice(2) : path.posix.join(path.posix.dirname(file), id);
    return load(target + (fs.existsSync(path.join(root, 'src', `${target}.ts`)) ? '.ts' : '.tsx'));
  }, exports);
  return exports;
}
```
