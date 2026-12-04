# RayAgent 1.0.1 发版评估与后续路线讨论稿

> **状态：规划讨论草稿（尚未正式立项）**  
> **基准与验证范围**：本稿基于仓库 HEAD `80ee32f` 的源码静态核对、`dev-core/rayagent.db`（41 个会话 / 65 次运行 / 17 份交付对象）只读分析、历史 QA 报告交叉核对，以及基于分发归档 `office-1`（Python 3.12.12）的离线出件实测整理。  
> **未验证范围**：未在当前 HEAD 上跑全量构建与单测、未构建并验签 Apple Silicon `.app` 整包、未调用付费大模型。离线实测在 Codex 沙箱内运行，其中 `qlmanage` 与受管 Chromium 打印报错受沙箱拦截，实际桌面环境表现仍待真机核验。本文记录的代码事实与建议仅供后续拍板与立项参考，尚未落地的新能力均属规划建议。

---

## 一、用户想法与关注焦点

1. **首期聚焦日常办公协作**：重点评估文件整理、Word（DOCX）、PPT（PPTX）、Excel（XLSX/CSV）、PDF 等日常工作流是否达到“能帮人协作”的可用水平。
2. **生成文档支持人工编辑**：Agent 生成的 Word / Excel / PPT / PDF 目前在 RayAgent 内只能查看（PPTX 甚至暂不可预览），最后一步往往仍需人工微调；希望补上编辑或回流能力，避免只能反复让 AI 重改。
3. **先用真实 case 验证 Word / PDF**：现有数据中 Word 与 PDF 交付样本较少，计划先多跑一批真实日常 case 观察实际表现，再决定补齐策略。
4. **对外正式发布的安全护栏**：面向外部用户发布前，补齐权限控制、备份恢复、回收站等轻量、够用的安全策略与护栏，不追求过度重型方案。
5. **规划口径**：暂不估算具体人天工期，先按**优先级与版本号**划分路线，作为后续正式立项的依据。

---

## 二、当前 1.0.1 现状与 Harness 体检快照

### 1. 现行 1.0.1 计划落地情况（HEAD `80ee32f` 静态核对）

对照[v1.0.1 体验重塑与发版缺陷清零计划](v1.0.1-ux-and-release-polish.md)中 1.0.1 范围内的 **25 项**（不含已标为后续的 C Phase 2）：

| 状态 | 数量 | 涵盖条目与现状说明 |
|---|---:|---|
| **已实现** | 12 项 | P0-1（停流保留半截正文与思考）、P0-2（默认窗口并排）、P1-3（预览删除按成功回执还原）、P1-4（显式引用均分 4,000 字预算）、P1-6a（W2 撤销冲突说明）、P1-6b（Shell 改写使旧核验失效）、P1-6c（A1 Excel 公式重算硬检查）、B1（最多两层执行与思考轨）、B3（上传件气泡）、C Phase 1.3（文档/记忆/历史摘要统一编号）、D·S2b（渐进展开）、D·情绪疏导（一句话规则） |
| **部分实现** | 12 项 | **交互细节**：B2（仅撤销与 Shell 变化接入结果 Tag，交付与预览卡未接入）、B5（HTML 合卡兜底规则偏宽）、B6（文件链接缓存缺失效刷新）、B7（缺价格时费用项整个隐藏）、C Phase 1.1（减少动效仅覆盖高亮动画，未覆盖平滑滚动）<br>**稳定性与行为**：P1-1（开发态缺准备清单时可跳过检查）、P1-2 & P1-6d（受管预览进程分配后通用异常回收不完整，`lsof` 探测失败仍可放行）、P1-5（旧会话预设依赖断开后静默降级到默认轮廓）、C Phase 1.2（QA2-09 扫描页事实覆盖仍漏关键时点）、D·S6（无 JD 时未等方向确认即出首题）<br>**门禁脚本**：P0-3（UI 独立检查脚本已扩至 40 支，当前 HEAD 尚未全量重跑） |
| **未实现** | 1 项 | **B4（标题旁与首条消息上的预设标记）**：后端事件已记录 `preset_id`，前端组件未挂载与透传 |

- **版本一致性（代码事实）**：6 份版本清单（`ui/package.json`、`desktop/package.json`、`desktop/tauri.conf.json`、`desktop/Cargo.toml`、`api/pyproject.toml`、`contracts/package.json`）、2 份锁文件（`uv.lock`、`Cargo.lock`）、协议版本（4）/ 事件版本（1）/ 迁移头（`0017_usage_currency`）已全部对齐为 `1.0.1`。
- **发版欠账（案例证据）**：上次全量静态门禁停留在旧提交 `1239456`（后端 27 失败 / 24 错误、UI 脚本 32/39）；当前干净 HEAD 尚未重跑四端门禁（含 40/40 UI 检查、后端清零）与 Apple Silicon `.app` 整包构建及运行后复签。

### 2. Harness 工程健康度与薄弱点（`dev.db` 65 次运行全量统计）

- **案例证据**：
  - **终态分布**：`completed` 57 次（87.69%）、`cancelled / user_stop` 5 次（7.69%）、`failed / model_error` 3 次（4.62%，均为 `deepseek-flash` 未配置 API Key）。
  - **工具可靠性**：166 条工具调用回执中，显式 `success=false` 仅 **5/166（3.01%）**；若计入 QA-S8b 中 `shell_execute` 退出码为 1 但外层仍写 `success=true` 的情况，异常率为 **6/166（3.61%）**。
  - **预算与循环**：最大轮数 17（上限 100），未出现死循环或上下文超限崩溃。
  - **交付完整性**：10 次 `deliver_files` 共交付 17 个文件，**17/17 有库记录、有磁盘字节且 SHA-256 一致**。
- **6 个系统性薄弱点（代码事实 + 案例证据）**：
  1. **有合法引用仍答漏关键事实（QA2-09 FAIL 根因）**：初始召回只做一次有界混合检索，缺少同源相邻片段补读与要点覆盖复核。
  2. **Shell 退出失败被 `success=true` 掩盖**：命令返回非零退出码时外层可报成功，且长输出裁剪不保留 `returncode`；开发态缺准备清单仍可能跳过检查。
  3. **确认交付后偶发零工具收尾**：未建计划且未尝试调用交付工具时，收尾守卫缺少纠偏信号（QA2-02 虽已跑通，仍需保留纯讨论与引语反例边界）。
  4. **重复工具调用缺少增量约束**：存在同版本资源重复映射、无新证据的连续搜索/翻页拉高耗时与 Token 的情况。
  5. **旧会话预设依赖断开时静默降级**：新建与切换已校验依赖，但旧会话直接续发仍可回落到默认轮廓；面试预设无 JD 时未先等方向确认。
  6. **受管预览启动异常后清理不完整**：进程分配后的通用异常未走同一进程树回收路径，监听探测失败也可放行。

### 3. 日常办公协作能力矩阵与 `office-1` 离线实测

| 场景 | 读取 | 生成 | 原位修改 | 自动核验 | 应用内预览 |
|---|---|---|---|---|---|
| **文件整理** | ✅ 列目录与 glob（[file.py](../../ray_agent/api/app/domain/services/tools/file.py#L510-L538)） | ⚠️ 仅单建目录，无整理规则（[registry.py](../../ray_agent/api/app/builtin_skills/registry.py#L15-L234)） | ⚠️ UI 仅单文件改名，批量移动/改名靠 Shell，**不进撤销账本** | ⚠️ 仅区间观察，无批次核对与撤销 | ✅ 目录树浏览 |
| **Word (DOCX)** | ✅ 段落与表格（缺页眉页脚，[worker.py](../../ray_agent/api/app/infrastructure/external/document_parse/worker.py#L190-L209)） | ⚠️ `office-1` 含 `python-docx`，无 Word 写作 Skill，`dev.db` 交付为 **0** | ⚠️ 走 Shell；**离线实测证实**局改 run 仅改 `word/document.xml`，其余 19 部件哈希不变 | ⚠️ 仅基础 XML/字符检查（[verify_office.py](../../ray_agent/api/app/builtin_skills/verification-critique/scripts/verify_office.py#L177-L205)） | ⚠️ 结构化块转 HTML，无原版分页 |
| **Excel (XLSX/CSV)** | ✅ 多表与 CSV（XLSX 读缓存值） | ✅ 预设成熟，QA2-08 已交付真实公式表 | ⚠️ CSV 可受控改写，XLSX 走 Shell | ⚠️ `evaluation_cases.py` 硬检查对单元格条件引用覆盖不足 | ⚠️ 表格可分页显示，**无缓存公式直接显示公式源码**（[file_preview/worker.py](../../ray_agent/api/app/infrastructure/external/file_preview/worker.py#L121-L174)） |
| **PPT (PPTX)** | ⚠️ 仅顶层文本框与表格，漏图表与组合对象 | ✅ 预设成熟，QA2-01 交付 4 页 112 个原生文本框 | ⚠️ 靠 Shell 另存/重写 | ⚠️ 结构脚本查不出视觉遮挡 | ❌ **完全不支持**（[file_preview.py](../../ray_agent/api/app/domain/models/file_preview.py#L20-L35) 返回 `unavailable`） |
| **PDF** | ⚠️ 文本层与扫描提示已有，混合件仍漏扫描页事实（QA2-09） | ⚠️ `office-1` 含 `pypdf`，无 PDF 专项 Skill，`dev.db` 交付为 **0** | ⚠️ **离线实测证实** `pypdf` 可合并/拆页/AcroForm 填表 | ⚠️ 纯图扫描件会因无文本报错 | ✅ PDFium 逐页 PNG |
| **格式互转** | ⚠️ 旧 `.doc` 可经 `textutil` 临时转读 | ⚠️ **离线实测证实**无 Office 时 **DOCX → PDF 保真不可行**（`textutil` 丢页眉/页脚/插图） | ❌ 无跨格式发布入口 | ⚠️ 缺保真核验 | ⚠️ 按输出后缀分派 |

- **`office-1` 离线实测结论（无 LibreOffice / MS Office）**：分发归档 `python.tar.gz`（Python 3.12.12，含 `python-docx`、`openpyxl`、`python-pptx`、`pypdf`、`lxml`、`Pillow`、`XlsxWriter`；不含 `reportlab`、`pdfplumber`、`pandas`、[tool_runtime_manifest.json](../../ray_agent/api/resources/tool_runtime_manifest.json)）**已足够生成可编辑 DOCX/XLSX/PPTX 与处理 PDF 表单**；XLSX 可通过“Python 预计算 + `xlsxwriter` 同时写公式与缓存值”缓解无重算引擎时的预览公式源码问题；中文 PDF 排版在 macOS 上可通过 CoreText 产件，受管 Chromium 打印链路因沙箱拦截未在本轮离线实验中跑通，待实机环境复验。

---

## 三、核心技术问题拆解（讨论归档）

### 1. 文件整理：模型能力够用，缺的是“可撤销执行通道”
- **代码事实**：[file.py](../../ray_agent/api/app/domain/services/tools/file.py) 仅有读写、替换、列目录与查找工具，没有原生 `move_file` / `rename_file` 工具。Agent 只能借 `shell_execute` 跑 `mv`，绕过了 `WorkspaceWriter` 的写前备份与 `file_changes` 撤销账本。
- **建议**：补一个走 [WorkspaceWriter](../../ray_agent/api/app/application/services/workspace_writer.py) 的受控移动/重命名工具（带版本号校验与整批撤销），配合一条轻量约束（批量操作前先列旧/新路径与冲突清单），不必编写重型 Skill。

### 2. Word / PDF 交付：先用真实 case 暴露问题，再按需补 Skill
- **实测证据**：`dev.db` 中 Word/PDF 交付为 0 是测试覆盖盲区所致；`office-1` 离线实测已跑通 DOCX 新建、仅改动 `word/document.xml` 的局改、PDF 合并拆页与 AcroForm 填写读回。
- **建议**：先拿当前版本跑 4–5 个真实日常 case，看模型实际翻车点（如字体乱码、样式丢失、未交付附件）再精准补 Skill 或提示词。建议优先试跑以下 case：
  1. 用现有公司/汇报 DOCX 模板写一份带页眉和表格的会议纪要（核对样式、页眉、原生表格是否保留）。
  2. 对已有合同/方案 DOCX 原位只改两处指定数字和日期（核对非目标段落、页眉与图片是否完好，且修改可撤销）。
  3. 把两份 PDF 按指定页序合并，并提取其中指定页单独交付（核对页序、无缺页、中文文本可提取）。
  4. 为带 AcroForm 表单的 PDF 填写姓名/部门/日期并保存（核对字段读回与预览渲染可见）。
  5. 根据多段材料生成一份可复制中文的排版报告 PDF（通过 HTML → 受管 Chromium 打印或系统排版途径，核对中文逐字提取与版式无遮挡）。

### 3. PPT 预览：轻量结构化预览先行，本机转换器作高保真增强
- **代码事实**：当前 [file_preview.py](../../ray_agent/api/app/domain/models/file_preview.py#L20-L35) 对 `.pptx` 直接返回 `unavailable`。
- **建议**：两步走策略：
  - **基础可用**：后端用 `python-pptx` 提取每页文本框、表格、图片与布局坐标，前端渲染为“结构化逐页预览”，零外部依赖解决“点不开”问题。
  - **高保真增强**：探测用户本机是否安装 LibreOffice 或 Keynote，存在时按需转为 PDF 交由现有 PDFium 逐页渲染；未安装时自动回落到轻量预览并标明。

### 4. 格式互转：明确“可控范围”与“强依赖引擎边界”
- **实测与代码事实**：Markdown / HTML → PDF 走受管 Chromium 无需 Office；Excel ↔ CSV、PDF 拆并/提取纯 Python 可完成。但 **Word → PDF、PPT → PDF、Excel → PDF** 强依赖完整排版引擎（`textutil` 会丢页眉页脚与插图），**PDF → 可编辑 Word** 属于复杂版面重建。
- **建议**：不自研通用转换器；专注做好 HTML/MD → PDF 与表格/PDF 结构化处理，Office 转 PDF 仅在探测到本机 Office/LibreOffice/iWork 时提供并如实告知边界。

### 5. 人工编辑方案与“未安装 Office”兜底
- **代码事实**：右侧 [file-preview.tsx](../../ray_agent/ui/src/components/preview/file-preview.tsx#L249-L314) 当前对所有格式均只读；桌面端已有 `tauri-plugin-opener`（[Cargo.toml](../../ray_agent/desktop/Cargo.toml#L18-L19)）与「在 Finder 中显示」，缺少「用系统默认应用打开」；[file.py](../../ray_agent/api/app/domain/models/file.py#L8) 交付快照缺少 `parent_file_id` 等用户修订字段。
- **技术分水岭**：
  - **PDF 适合 Web 端内嵌编辑**：PDF 为定版格式，不涉及流式重排；Web 端可评估 **EmbedPDF（PDFium WASM，Apache-2.0 协议，兼容本仓 MIT）** 实现批注、签名与 AcroForm 填表保存。
  - **文本类（MD / CSV / HTML / TXT）适合应用内轻量编辑**：纯前端文本编辑器配合共用受管保存链（复用 `WorkspaceWriter` 写前备份与 `manual` 撤销）即可完成。
  - **Office（DOCX / XLSX / PPTX）内嵌编辑成本高且开源选型受限**：完整本地内核（OnlyOffice / Collabora）等于内嵌文档服务器，包体、进程托管与签名复杂度极高；前端轻量核中，Univer 的 XLSX 导入导出属商业 Pro 版，SuperDoc 为 AGPL-3.0 协议（与本仓 MIT 冲突），仅 Eigenpal `docx-editor` 为 Apache-2.0 协议但仍需复杂 OOXML 往返保真验证。
- **最务实组合（L0 外部默认应用打开 + 版本回流）**：工作区文件直接用系统默认应用原位编辑，监听变更提示重新载入（或提供“编辑副本并应用”以保留应用内撤销）；独立对话交付件生成带后缀的可写副本，外部保存后由用户点击「导入为新版本」回流会话。
- **未安装 Office 时的兜底**：macOS 自带 **预览.app**（覆盖 PDF 查看/批注/填表），多数用户机装有免费 **Pages / Numbers / Keynote** 或 WPS；打开前通过系统关联探测，无关联应用时给出清晰引导而非静默报错，同时文本类与 PDF 后续可通过应用内轻量编辑做到零外部软件依赖。

### 6. 安全护栏：“轻量够用”的三条底线
- **现状关键事实**：受控文件写入层有租约、防符号链接逃逸与写前 SHA-256 去重备份（[workspace_writer.py](../../ray_agent/api/app/application/services/workspace_writer.py)、[file_history.py](../../ray_agent/api/app/application/services/file_history.py)），但对外发布仍存在明显薄弱点：
  - UI 删除直接 `unlink` / `rmdir`，**不进 macOS 废纸篓**，且先删盘后入库存在崩溃丢账窗口；
  - 删除工作区确认框（[delete-workspace-dialog.tsx](../../ray_agent/ui/src/components/workspace/delete-workspace-dialog.tsx#L44)）未提示会连带清空所有写前备份；
  - Shell 一旦开启默认放行（[app_config.py](../../ray_agent/api/app/domain/models/app_config.py#L120)），缺少 `rm -rf`、`git reset --hard`、`chmod -R`、`curl | sh` 拦截及 `shell_write_input` 约束；
  - MCP `env`/`headers` 与 A2A `headers` 明文落入 SQLite，模型 Key 明文存 `~/.config/rayagent/config.toml`，工具事件无统一脱敏；
  - 数据根仅有 schema 升级前的单库 SQLite 副本，缺少完整业务数据与附件备份恢复入口。
- **轻量够用设计原则**（不引入重型 OS 沙箱）：
  1. **不丢文件 + 可找回**：写前落账（Pending → Committed）+ 复用现有对象库与 `file_changes` 在「最近修改」旁增加分页「已删除」应用内回收站（设天数与容量配额，普通移除工作区保留恢复记录）。
  2. **不静默乱删/乱改**：对 Shell 危险命令模式与高危外发（第三方 Skill 安装、覆盖写、浏览器表单提交/JS）在工具层加轻量二次确认，冻结展示目标路径与范围。
  3. **不泄露密钥 + 数据可搬迁**：敏感凭据迁入 macOS Keychain，日志/事件/导出做基础脱敏；设置页提供静止态「立即备份（DB + objects + sessions + skills）」与独占态校验恢复。

---

## 四、建议分版本与优先级路线（不含工期）

### v1.0.1 · 内部定版（收口现行分支，不加新大特性）
- **P0（必须完成）**：
  - 清零[v1.0.1 计划](v1.0.1-ux-and-release-polish.md)剩余交互缺口（B4 预设标记、B2/B5/B6/B7 收尾）与失败路径（P1-1、P1-2、P1-5、P1-6d）；
  - 修通 QA2-09（扫描页事实漏答）与面试预设无 JD 先确认；
  - 在干净 HEAD 上跑通四端门禁（后端失败清零、UI 40/40 检查）并完成 Apple Silicon `.app` 整包构建与运行后复签。

### v1.0.2 · 日常办公协作与“可人工编辑”版
- **P0（核心体验闭环）**：
  - **L0 外部应用打开 + 交付副本回流**：支持工作区原件默认应用打开与外部变更刷新，支持交付件可写副本打开并「导入为新版本」，探测无默认应用时给出清晰引导；
  - **受控文件移动/重命名工具**：让 Agent 整理文件夹走 `WorkspaceWriter` 账本，可预演、可一键撤销；
  - **XLSX 公式缓存补齐**：生成时写入预计算缓存并修复评测器公式引用判定，消除预览显示公式源码问题；
  - **Word / PDF 真实 case 实测与按需补齐**：先跑批真实 case，按暴露出的问题补最小 Skill 或提示规则。
- **P1（体验完善）**：
  - **PPTX 应用内轻量预览**（结构化逐页展示，本机有 Keynote/LibreOffice 时可选高保真渲染）；
  - **文本类内嵌编辑**（MD / CSV / HTML / TXT 在右侧面板直接修改并接入共用写前备份保存链）。

### v1.1.0 · 对外发布 · 轻量安全护栏版
- **P0（对外发布底线，轻量够用）**：
  - **防误删 + 应用内回收站**：删除先落账再删盘；复用现有对象库增加分页「已删除」回收站（带保留天数与容量上限）；移除工作区时明确提示并默认保留可恢复记录；
  - **Shell 高危命令轻量确认**：开启本机执行时，对 `rm -rf`、`git reset --hard`、`chmod -R`、`curl | sh` 等危险模式与交互输入增加强制确认；
  - **凭据 Keychain 化与脱敏**：模型 Key 与 MCP/A2A 认证头/环境变量迁入 macOS Keychain，日志与事件入库做基础密钥脱敏；
  - **数据根一键备份 / 恢复**：设置页支持静止态加密归档导出与独占态校验恢复。
- **P1（进阶能力与加固）**：
  - **Web 端 PDF 批注与填表**（评估 Apache-2.0 的 EmbedPDF）；
  - **高危外发硬审批与监听强校验**：第三方 Skill 安装、浏览器外发/JS、覆盖写入按需 `ask`；动态预览无法正向证明仅绑 `127.0.0.1` 则拒绝；
- **P2（远期再议）**：
  - 完整本地 Office 内核（OnlyOffice / Collabora）、OS 级 Shell 沙箱、Apple Developer ID 签名公证与自动更新（对应 [PLAN.md](../../PLAN.md) P10）。

---

## 五、待拍板决策清单

- [ ] **是否先锁死 v1.0.1 范围**：即仅收口现行计划欠账、QA2-09 与整包门禁验签，不把新功能塞进 1.0.1。
- [ ] **Word / PDF 实测 case 定稿**：确认是否先按本文第三节第 2 点的 5 个 case 跑一轮真实模型结果，作为 v1.0.2 补齐依据。
- [ ] **文档编辑路线确认**：确认是否采用“L0 外部默认应用回流（Office 全格式）+ L1 文本类应用内编辑 + v1.1.0 Web 端 PDF 批注”的组合。
- [ ] **工作区移除与回收站策略确认**：删除工作区时默认保留撤销/回收记录（仅手动彻底清理才删备份），回收站采用应用内视图（而非混入系统废纸篓）。
- [ ] **对外发布前安全门槛确认**：是否将 v1.1.0 的 4 项 P0 安全护栏作为面向外部用户发布（非内部包）的前置准出条件。
