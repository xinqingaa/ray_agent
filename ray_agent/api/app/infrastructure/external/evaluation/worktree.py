"""开发态受管 Git Tag Worktree 池：安全检出、规范化 uv.lock 依赖复用与 LRU 清理。"""
from __future__ import annotations

import asyncio
import hashlib
import json
import re
import shutil
import subprocess
import sys
import tomllib
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterable

from app.domain.models.evaluation import EvaluationVersionInfo, WorktreeCacheEntry
from app.infrastructure.external.evaluation.sidecar import CoreVersion, EvaluationExecutionError
from core.paths import RESOURCE_ROOT

TAG_RE = re.compile(r"^v(\d+)\.(\d+)\.(\d+)$")
WORKTREE_LRU_LIMIT = 3
_META_FILE = ".rayagent-eval-worktree.json"


def find_repo_root(start: Path | None = None) -> Path | None:
    if getattr(sys, "frozen", False):
        return None
    cur = (start or RESOURCE_ROOT).resolve()
    for candidate in (cur, *cur.parents):
        if (candidate / ".git").exists():
            return candidate
    return None


def _parse_semver_tag(tag: str) -> tuple[int, int, int] | None:
    match = TAG_RE.fullmatch(tag.strip())
    if not match:
        return None
    return tuple(int(part) for part in match.groups())  # type: ignore[return-value]


def list_semver_tags(repo_root: Path) -> list[str]:
    try:
        output = subprocess.check_output(
            ["git", "tag", "-l"],
            cwd=repo_root,
            stderr=subprocess.DEVNULL,
            text=True,
        )
    except (OSError, subprocess.CalledProcessError):
        return []
    parsed: list[tuple[tuple[int, int, int], str]] = []
    for line in output.splitlines():
        tag = line.strip()
        ver = _parse_semver_tag(tag)
        if ver is not None:
            parsed.append((ver, tag))
    parsed.sort(key=lambda item: item[0], reverse=True)
    return [tag for _, tag in parsed]


def normalized_uv_lock_hash(lock_path: Path) -> str:
    """规范化 uv.lock 哈希：剔除根虚拟包 (source = { virtual = '.' }) 的版本干扰以最大化复用当前 .venv。"""
    data = tomllib.loads(lock_path.read_text(encoding="utf-8"))
    packages = []
    for pkg in data.get("package") or []:
        if isinstance(pkg, dict) and pkg.get("source") == {"virtual": "."}:
            cleaned = {k: v for k, v in pkg.items() if k != "version"}
            packages.append(cleaned)
        else:
            packages.append(pkg)
    normalized = {**data, "package": packages}
    encoded = json.dumps(normalized, sort_keys=True, ensure_ascii=False).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


async def _run_exec(cmd: list[str], *, cwd: Path) -> tuple[int, str, str]:
    proc = await asyncio.create_subprocess_exec(
        *cmd,
        cwd=cwd,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    out, err = await proc.communicate()
    return proc.returncode or 0, out.decode("utf-8", errors="replace"), err.decode("utf-8", errors="replace")


def _dir_size(path: Path) -> int:
    total = 0
    for item in path.rglob("*"):
        if item.is_file() and not item.is_symlink():
            try:
                total += item.stat().st_size
            except OSError:
                pass
    return total


def _read_meta(directory: Path) -> dict | None:
    meta_path = directory / _META_FILE
    if not meta_path.is_file():
        return None
    try:
        return json.loads(meta_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def _write_meta(directory: Path, *, tag: str, revision: str) -> None:
    payload = {
        "tag": tag,
        "revision": revision,
        "last_used_at": datetime.now(timezone.utc).isoformat(),
    }
    (directory / _META_FILE).write_text(json.dumps(payload, indent=2), encoding="utf-8")


def list_worktrees(cache_root: Path) -> list[WorktreeCacheEntry]:
    if not cache_root.is_dir():
        return []
    entries: list[WorktreeCacheEntry] = []
    for child in sorted(cache_root.iterdir()):
        if not child.is_dir():
            continue
        meta = _read_meta(child)
        if not meta:
            continue
        try:
            last_used = datetime.fromisoformat(meta["last_used_at"])
        except (KeyError, ValueError):
            last_used = datetime.now(timezone.utc)
        entries.append(WorktreeCacheEntry(
            tag=str(meta.get("tag") or child.name),
            revision=str(meta.get("revision") or ""),
            path=str(child),
            size_bytes=_dir_size(child),
            last_used_at=last_used,
        ))
    entries.sort(key=lambda item: item.last_used_at, reverse=True)
    return entries


async def _evict_lru(cache_root: Path, repo_root: Path, keep: Path, limit: int = WORKTREE_LRU_LIMIT) -> None:
    entries = list_worktrees(cache_root)
    if len(entries) <= limit:
        return
    for entry in entries[limit:]:
        target = Path(entry.path)
        if target.resolve() == keep.resolve():
            continue
        await _run_exec(["git", "worktree", "remove", "--force", str(target)], cwd=repo_root)
        if target.exists():
            shutil.rmtree(target, ignore_errors=True)
    await _run_exec(["git", "worktree", "prune"], cwd=repo_root)


async def ensure_worktree(
    tag: str,
    cache_root: Path,
    repo_root: Path,
    *,
    current_lock: Path | None = None,
    lru_limit: int = WORKTREE_LRU_LIMIT,
) -> CoreVersion:
    if _parse_semver_tag(tag) is None:
        raise EvaluationExecutionError(f"非法基准版本 Tag：{tag}")

    code, sha_out, sha_err = await _run_exec(
        ["git", "rev-parse", "--short=7", f"refs/tags/{tag}^{{commit}}"],
        cwd=repo_root,
    )
    if code != 0 or not sha_out.strip():
        raise EvaluationExecutionError(f"仓库中不存在版本 Tag {tag}：{sha_err.strip() or '未知错误'}")
    short_sha = sha_out.strip()

    cache_root.mkdir(parents=True, exist_ok=True)
    target = cache_root / f"{tag}-{short_sha}"
    if not (target / "ray_agent/api/sidecar.py").is_file():
        if target.exists():
            shutil.rmtree(target, ignore_errors=True)
        add_code, _, add_err = await _run_exec(
            ["git", "worktree", "add", "--detach", str(target), f"refs/tags/{tag}"],
            cwd=repo_root,
        )
        if add_code != 0:
            raise EvaluationExecutionError(f"检出版本 {tag} 工作树失败：{add_err.strip()}")

    api_dir = target / "ray_agent/api"
    sidecar = api_dir / "sidecar.py"
    if not sidecar.is_file():
        raise EvaluationExecutionError(f"历史版本 {tag} 缺少 sidecar.py，无法兼容当前评测协议")

    _write_meta(target, tag=tag, revision=short_sha)
    await _evict_lru(cache_root, repo_root, keep=target, limit=lru_limit)

    wt_lock = api_dir / "uv.lock"
    base_lock = current_lock or (RESOURCE_ROOT / "uv.lock")
    python_exe = sys.executable
    if wt_lock.is_file() and base_lock.is_file():
        if normalized_uv_lock_hash(wt_lock) != normalized_uv_lock_hash(base_lock):
            wt_python = api_dir / ".venv/bin/python"
            if not wt_python.is_file():
                sync_code, _, sync_err = await _run_exec(["uv", "sync", "--locked"], cwd=api_dir)
                if sync_code != 0 or not wt_python.is_file():
                    raise EvaluationExecutionError(f"版本 {tag} 依赖同步失败：{sync_err.strip()}")
            python_exe = str(wt_python)

    return CoreVersion(
        label=tag,
        command=(python_exe, str(sidecar)),
        info=EvaluationVersionInfo(
            label=tag,
            app_version=tag.lstrip("v"),
            is_release_tag=True,
            revision=short_sha,
            dirty=False,
        ),
    )


async def clear_worktrees(cache_root: Path, repo_root: Path | None) -> int:
    if not cache_root.is_dir():
        return 0
    removed = 0
    for child in list(cache_root.iterdir()):
        if child.is_dir():
            if repo_root is not None:
                await _run_exec(["git", "worktree", "remove", "--force", str(child)], cwd=repo_root)
            if child.exists():
                shutil.rmtree(child, ignore_errors=True)
            removed += 1
    if repo_root is not None:
        await _run_exec(["git", "worktree", "prune"], cwd=repo_root)
    return removed
