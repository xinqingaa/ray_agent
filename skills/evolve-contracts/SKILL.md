---
name: evolve-contracts
description: 修改或新增 RayAgent 跨端 HTTP 接口、SSE/持久事件、核心握手契约或前端事件投影时使用。强制执行 Pydantic → OpenAPI/JSON Schema → TypeScript → Rust 严格反序列化与 UI 投影全链路一致。
---

# Evolve Contracts

RayAgent 采用“后端 Pydantic 唯一真相源 → 契约代码生成 → Rust/TS 静态强校验”的跨端契约链。任何单端私改都会导致握手拒绝、构建失败或前端投影错乱。

## 1. 先定分层与版本规则

1. **契约归属**：接口请求/响应/错误/事件 Schema 定义在 `ray_agent/api/app/interfaces/schemas/`，核心握手与状态契约定义在 `ray_agent/api/app/interfaces/schemas/core.py`（或 `scripts/contracts.py` 导出范围）。
2. **协议与事件版本**：
   - `PROTOCOL_VERSION`（当前 `4`）变更条件：新增/修改/删除 `CoreLaunch`、`CoreHandshake` 或宿主关键接口的必填语义、破坏兼容；注意 `desktop/src/contract.rs` 使用 `#[serde(deny_unknown_fields)]`，**在未同步修改 Rust 结构体前，任何未声明字段都会导致握手直接失败**。
   - `EVENT_VERSION`（当前 `1`）变更条件：持久事件负载结构发生破坏性演进；前端投影 `session-projection.ts` 需保持向后兼容旧事件或显式迁移。
   - 打包态展示版本 `app-version.json` 与 `BuildIdentity` 分开，**不要把易变展示字段塞进 `BuildIdentity`**（会破坏 Rust `deny_unknown_fields` 校验）。

## 2. 跨端演进标准流水线

1. **更新 Python 契约与样本**：
   - 修改 `ray_agent/api/app/interfaces/schemas/` 与导出逻辑 `ray_agent/api/scripts/contracts.py`；
   - 若涉及 `CoreLaunch` / `CoreHandshake`，同步更新 `ray_agent/contracts/generated/samples/core-{launch,ready,failed}.json` 样本或导出逻辑（Rust 单测直接用 `include_str!` 校验样本）。
2. **重新生成并校验共享契约**：
   ```bash
   cd ray_agent/contracts && pnpm run generate && pnpm run check
   ```
   禁止手改 `ray_agent/contracts/generated/` 下的 `.json` / `.ts` 文件。
3. **同步桌面宿主（Rust）**：
   - 核对并更新 `ray_agent/desktop/src/contract.rs` 中的结构体、`PROTOCOL_VERSION`、`EVENT_VERSION` 与错误枚举；
   - 注意高精度时间/版本戳（如文件纳秒版本 `modified_ns`）跨 HTTP/JSON 传递给 JS 时**必须序列化为十进制字符串**，不可用 JS `number`（避免超过 `Number.MAX_SAFE_INTEGER` 丢精度）。
4. **同步共享界面（TypeScript + 投影）**：
   - `ray_agent/ui` 消费 `@contracts/*` 必须严格使用 `import type`（零运行时体积）；
   - 若新增或修改持久事件（`title`/`context`/`compact`/`attempt`/`environment`/`run`/`error`/`turn`/`message`/`preview`/`tool`/`approval`/`plan`/`wait`/`done`），同步更新 `ray_agent/ui/src/lib/session-view.ts` 与 `ray_agent/ui/src/lib/session-projection.ts`：
     - `projectSession()` 必须保持**纯函数、无隐式系统时钟依赖**；
     - 保持 `mergeBySeq` 去重排序、按 `runId:turn:attempt` 隔离临时文本增量、`calling`/`called` 调用配对与 `approve`/`reject` 原位合并规则。

## 3. 全链路门禁（缺一不可）

改动完成后按以下顺序全量跑通：

1. `cd ray_agent/contracts && pnpm run check`
2. `cd ray_agent/api && uv run --locked python -m pytest tests/core/test_contracts.py`
3. `cd ray_agent/desktop && cargo test`
4. `cd ray_agent/ui && node scripts/check-event-observability.cjs && pnpm run lint && pnpm run build`
