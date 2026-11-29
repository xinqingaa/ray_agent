---
name: release-and-bundle-gate
description: RayAgent 升版、全量四端验证、Apple Silicon PyInstaller 冻结与 Tauri .app 整包构建验签时使用。防止版本号漏改、锁文件漂移、package_identity 覆盖与破签隐患。
---

# Release And Bundle Gate

RayAgent 由 Python 冻结核心（`rayagent-core`）、共享契约、React 前端与 Tauri 桌面宿主组成。发版与整包构建涉及多个极易漏检的静态与签名边界。

## 1. 版本号与包元数据检查

1. **统一升版工具**：永远通过 `ray_agent/scripts/bump_version.py` 同步 **6 处清单 + 2 处锁文件**：
   - 清单：`api/pyproject.toml`、`ui/package.json`、`contracts/package.json`、`desktop/package.json`、`desktop/tauri.conf.json`、`desktop/Cargo.toml`
   - 锁文件：`api/uv.lock`、`desktop/Cargo.lock`
   ```bash
   python3 ray_agent/scripts/bump_version.py --show
   ```
2. **锁文件严格核对**：升版后必须验证 `cd ray_agent/api && uv lock --check` 与 `cd ray_agent/desktop && cargo check --locked`。
3. **许可与身份文件**：
   - 核对根目录 `LICENSE`、各包 `license` 字段与 `ray_agent/api/resources/THIRD_PARTY_NOTICES.md`；
   - 核对真实 Alembic head（`cd ray_agent/api && uv run --locked alembic heads`）与 `ray_agent/api/resources/package_identity.json` 一致；
   - 确认 `ray_agent/api/rayagent-core.spec` 在遍历 `resources/` 时排除了顶层静态 `package_identity.json`，避免覆盖动态生成的 `identity_path`；
   - 确认 `core/workers.py` 注册的所有子进程入口（`preview-parse`、`execution-supervisor`、`component`、`document-parse`）均已在 `rayagent-core.spec` 的 `hiddenimports` 中打包。

## 2. 四端全量自动化验证矩阵

必须依次实跑（不可用“上次跑过”代替当前验证）：

1. **版本号**：`python3 ray_agent/scripts/bump_version.py --show`
2. **共享契约**：`cd ray_agent/contracts && pnpm run generate && pnpm run check`
3. **后端核心与评测列表**：
   ```bash
   cd ray_agent/api && uv run --locked python -m pytest
   cd ray_agent/api && uv run --locked python -m scripts.eval --list
   ```
4. **前端编译与全部独立检查脚本**：
   ```bash
   cd ray_agent/ui && pnpm run lint && pnpm run build
   cd ray_agent/ui && for f in scripts/check-*.cjs; do node "$f" || exit 1; done
   ```
5. **桌面宿主**：`cd ray_agent/desktop && cargo test`

## 3. Apple Silicon 整包构建与双次验签

1. 执行构建（自动串联 UI 构建、只读工具运行时归档、arm64 `rayagent-whisper` 编译、PyInstaller `rayagent-core` 冻结与 Tauri `.app` 打包）：
   ```bash
   cd ray_agent/desktop && pnpm run build
   ```
2. **整包签名校验**：
   ```bash
   codesign --verify --deep --strict target/release/bundle/macos/RayAgent.app
   ```
3. **产物内部关键文件抽检**（必须读取真实打包结果，不凭源码猜测）：
   - `RayAgent.app/Contents/Resources/rayagent-core/_internal/resources/package_identity.json`（`schema.head_revision` 等于真实 Alembic head）
   - `RayAgent.app/Contents/Resources/rayagent-core/_internal/app-version.json`（`app_version` 等于目标发布版本）
   - `RayAgent.app/Contents/Resources/rayagent-core/_internal/resources/THIRD_PARTY_NOTICES.md`
4. **运行时不破签边界**：所有工具脚本 Python 必须以只读归档随包并在 `<data_root>/runtimes/` 展开，严禁把 `__pycache__` 或可写缓存写入 `.app` 内部；若对 `.app` 做真机试跑，运行后再次执行 `codesign --verify --deep --strict` 确认资源封印未被破坏。

## 4. 诚实边界与安全红线

- 若无网络或本地缓存导致 `prepare_tool_runtimes.py` / `prepare_voice_runtime.py` 失败，如实报告“整包构建因缺少网络/缓存未完成”，严禁绕过校验或谎报通过；
- **严禁在未获用户明确授权时执行 `git commit`、`git tag`、`git push` 或对外发布动作**，最终仅提供待用户核阅的收口命令。
