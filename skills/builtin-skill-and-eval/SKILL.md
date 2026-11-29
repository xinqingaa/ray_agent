---
name: builtin-skill-and-eval
description: 新增或调整 RayAgent 内置 Skill、内置场景预设（ExecutionProfile / 底座依赖），或扩展 suite-v2 评测套件时使用。约束 KV-Cache 前缀预算、通用提示词去个案化、纯内存夹具与双端 100 分权重同步。
---

# Builtin Skill And Eval

RayAgent 将内置通用底座、内置场景预设与 `suite-v2` 评测平台紧耦合为一个可量化闭环。修改任意一侧都必须遵守以下架构不变量。

## 1. 通用边界与 KV-Cache 约束（改动前先核对）

1. **禁止个案污染通用规则**：通用系统提示词、工具说明与基础底座中**严禁写入具体评测题干、样本名词或特定业务场景示例**；所有评测样本只留在 `evaluation_fixtures.py` 与 `evaluation_cases.py`。
2. **保护 12 条内联目录阈值（`SKILL_INLINE_CATALOG_LIMIT = 12`）**：
   - `default_included=True` 的内置包会直接进入默认自由运行目录；超出 12 条会触发两层渐进发现，切分静态前缀；
   - 特定垂直场景预设（如 `preset-interview`、`preset-emotional-support`）默认设 `default_included=False`，仅通过 `/`、`@` 或首页预设卡片激活；
   - 激活预设自身的 `SKILL.md` 正文直接注入 `<active_preset>` 并从 `_ray_skill` 去重（`system_preset_id`），其 `depends_on` 底座则自动预加载为 `_ray_skill` 正文块。
3. **预设字段完整性**：在 `ray_agent/api/app/builtin_skills/registry.py` 中明确定义 `execution_profile`（仅限 `dialogue` / `interactive` / `workspace_task`）、`depends_on`、`default_included`、`default_participate_in_memory`，并确保 `validate_registry()` 无环且总预加载字符数远低于 `skill_active_chars`。

## 2. 扩展或修改 `suite-v2` 评测用例

1. **零二进制夹具入库**：所有测试文档（XLSX/DOCX/PPTX/PDF/HTML/合成 Skill）必须在 `ray_agent/api/app/application/services/evaluation_fixtures.py` 中**确定性纯内存生成**，禁止向 Git 提交真实测试文档或图片二进制。
2. **前后端 100 分权重严格同步**：
   - 后端用例定义与总分权重位于 `ray_agent/api/app/application/services/evaluation_cases.py`（5 组 14 题总计 100 分）；
   - 前端汇总与权重表位于 `ray_agent/ui/src/lib/evaluation-summary.ts`（`DEFAULT_CASE_MAX_SCORE`）；增删或调分必须双端同步。
3. **确定性 L1 核验优先**：每道用例在 `evaluation_cases.py` 使用独立只读解析器（`openpyxl`/`python-pptx`/`pypdf`/HTTP 200 预览探测/事件 Trace 断言）编写确定性 L1 检查；LLM-as-Judge 仅作维度补充，不覆盖 L1 结果。
4. **注意隔离路径陷阱**：`suite-v2` 运行在隔离侧挂子核心，禁止将测试工作区放到 `/private/tmp`（会被 `FolderPolicy` 拦截），应沿用 `evaluation_service.py` 的 `Caches/eval-workspaces` 约定。

## 3. 安全验证门禁（禁止擅自烧钱评测）

- **离线必跑验证**：
  ```bash
  cd ray_agent/api && uv run --locked python -m pytest tests/core/test_presets_and_foundation.py tests/core/test_evaluation.py tests/core/test_eval_script.py
  cd ray_agent/api && uv run --locked python -m scripts.eval --list
  cd ray_agent/ui && node scripts/check-evaluation-summary.cjs
  ```
- **严禁未经用户明确授权运行真实付费批量模型评测**（包括 `scripts.eval` 无 mock 实跑或桌面评测台启动真实模型批次）。若需验证真机表现，先列出预计调用范围与用例，请用户确认后再执行。
