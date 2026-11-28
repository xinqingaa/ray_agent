#!/usr/bin/env python3
"""单仓库多清单语义化版本号同步与发布 Tag 工具（仅使用标准库）。"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
import tomllib
from pathlib import Path

SEMVER_RE = re.compile(r"^(\d+)\.(\d+)\.(\d+)$")
RAY_AGENT_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = RAY_AGENT_ROOT.parent


def _read_json_version(path: Path) -> str:
    return str(json.loads(path.read_text(encoding="utf-8"))["version"])


def _write_json_version(text: str, version: str) -> str:
    updated, count = re.subn(
        r'("version"\s*:\s*")([^"]+)(")',
        rf"\g<1>{version}\g<3>",
        text,
        count=1,
    )
    if count != 1:
        raise ValueError("未找到 JSON version 字段")
    return updated


def _read_toml_package_version(path: Path, section: str) -> str:
    data = tomllib.loads(path.read_text(encoding="utf-8"))
    return str(data[section]["version"])


def _write_toml_package_version(text: str, section: str, version: str) -> str:
    pattern = re.compile(
        rf"(^\[{re.escape(section)}\]\r?\n(?:(?!\[).*\r?\n)*?version\s*=\s*\")([^\"]+)(\")",
        re.MULTILINE,
    )
    updated, count = pattern.subn(rf"\g<1>{version}\g<3>", text, count=1)
    if count != 1:
        raise ValueError(f"未找到 [{section}] version 字段")
    return updated


def _update_uv_lock(text: str, version: str) -> str:
    pattern = re.compile(
        r'(\[\[package\]\]\r?\nname = "api"\r?\nversion = ")([^"]+)("\r?\nsource = \{ virtual = "\." \})',
    )
    updated, count = pattern.subn(rf"\g<1>{version}\g<3>", text, count=1)
    if count != 1:
        raise ValueError('未找到 uv.lock 中的 name = "api" 虚拟包条目')
    return updated


def _update_cargo_lock(text: str, version: str) -> str:
    pattern = re.compile(
        r'(\[\[package\]\]\r?\nname = "rayagent-desktop"\r?\nversion = ")([^"]+)(")',
    )
    updated, count = pattern.subn(rf"\g<1>{version}\g<3>", text, count=1)
    if count != 1:
        raise ValueError('未找到 Cargo.lock 中的 name = "rayagent-desktop" 条目')
    return updated


MANIFEST_SPECS = [
    ("api/pyproject.toml", RAY_AGENT_ROOT / "api/pyproject.toml", "toml", "project"),
    ("ui/package.json", RAY_AGENT_ROOT / "ui/package.json", "json", None),
    ("contracts/package.json", RAY_AGENT_ROOT / "contracts/package.json", "json", None),
    ("desktop/tauri.conf.json", RAY_AGENT_ROOT / "desktop/tauri.conf.json", "json", None),
    ("desktop/Cargo.toml", RAY_AGENT_ROOT / "desktop/Cargo.toml", "toml", "package"),
]

LOCKFILE_SPECS = [
    ("api/uv.lock", RAY_AGENT_ROOT / "api/uv.lock", _update_uv_lock),
    ("desktop/Cargo.lock", RAY_AGENT_ROOT / "desktop/Cargo.lock", _update_cargo_lock),
]


def read_versions(root: Path = RAY_AGENT_ROOT) -> list[tuple[str, str]]:
    specs = [
        ("api/pyproject.toml", root / "api/pyproject.toml", "toml", "project"),
        ("ui/package.json", root / "ui/package.json", "json", None),
        ("contracts/package.json", root / "contracts/package.json", "json", None),
        ("desktop/tauri.conf.json", root / "desktop/tauri.conf.json", "json", None),
        ("desktop/Cargo.toml", root / "desktop/Cargo.toml", "toml", "package"),
    ]
    rows: list[tuple[str, str]] = []
    for label, path, kind, section in specs:
        ver = _read_json_version(path) if kind == "json" else _read_toml_package_version(path, section or "")
        rows.append((label, ver))
    return rows


def parse_semver(version: str) -> tuple[int, int, int]:
    match = SEMVER_RE.fullmatch(version.strip())
    if not match:
        raise ValueError(f"非法 SemVer 版本号: {version!r}，要求格式 X.Y.Z")
    return tuple(int(part) for part in match.groups())  # type: ignore[return-value]


def bump_semver(current: str, mode: str) -> str:
    major, minor, patch = parse_semver(current)
    if mode == "patch":
        return f"{major}.{minor}.{patch + 1}"
    if mode == "minor":
        return f"{major}.{minor + 1}.0"
    if mode == "major":
        return f"{major + 1}.0.0"
    raise ValueError(f"未知递增模式: {mode}")


def plan_updates(version: str, root: Path = RAY_AGENT_ROOT) -> list[tuple[str, Path, str]]:
    parse_semver(version)
    updates: list[tuple[str, Path, str]] = []
    specs = [
        ("api/pyproject.toml", root / "api/pyproject.toml", "toml", "project"),
        ("ui/package.json", root / "ui/package.json", "json", None),
        ("contracts/package.json", root / "contracts/package.json", "json", None),
        ("desktop/tauri.conf.json", root / "desktop/tauri.conf.json", "json", None),
        ("desktop/Cargo.toml", root / "desktop/Cargo.toml", "toml", "package"),
    ]
    for label, path, kind, section in specs:
        raw = path.read_text(encoding="utf-8")
        new_text = _write_json_version(raw, version) if kind == "json" else _write_toml_package_version(raw, section or "", version)
        updates.append((label, path, new_text))

    locks = [
        ("api/uv.lock", root / "api/uv.lock", _update_uv_lock),
        ("desktop/Cargo.lock", root / "desktop/Cargo.lock", _update_cargo_lock),
    ]
    for label, path, fn in locks:
        if path.is_file():
            raw = path.read_text(encoding="utf-8")
            updates.append((label, path, fn(raw, version)))
    return updates


def create_release_tag(version: str, *, repo_root: Path = REPO_ROOT, dry_run: bool = False) -> str:
    parse_semver(version)
    tag = f"v{version}"
    status = subprocess.check_output(["git", "status", "--porcelain"], cwd=repo_root, text=True).strip()
    if status:
        raise RuntimeError("工作区存在未提交改动，无法创建发布 Tag；请先提交全部改动")
    existing = subprocess.check_output(["git", "tag", "-l", tag], cwd=repo_root, text=True).strip()
    if existing == tag:
        raise RuntimeError(f"Git Tag {tag} 已存在")
    if not dry_run:
        subprocess.run(["git", "tag", tag], cwd=repo_root, check=True)
    return tag


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="统一管理 RayAgent 5 处清单与锁文件自包版本号")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--show", action="store_true", help="查看 5 处清单版本号与一致性")
    group.add_argument("--set", metavar="X.Y.Z", help="将全部清单统一设置为指定 SemVer")
    group.add_argument("--patch", action="store_true", help="修订号 +1")
    group.add_argument("--minor", action="store_true", help="次版本号 +1")
    group.add_argument("--major", action="store_true", help="主版本号 +1")
    group.add_argument("--tag", action="store_true", help="在干净工作区上创建 v<X.Y.Z> Tag")
    parser.add_argument("--dry-run", action="store_true", help="只输出计划修改，不写入磁盘或创建 Tag")
    args = parser.parse_args(argv)

    rows = read_versions()
    unique = sorted({ver for _, ver in rows})

    if args.show:
        for label, ver in rows:
            print(f"{label}: {ver}")
        if len(unique) == 1:
            print(f"一致性检查通过: {unique[0]}")
            return 0
        print(f"一致性检查失败: 发现多个版本 {unique}", file=sys.stderr)
        return 1

    if args.tag:
        if len(unique) != 1:
            print(f"5 处清单版本不一致 ({unique})，拒绝打 Tag", file=sys.stderr)
            return 1
        try:
            tag = create_release_tag(unique[0], dry_run=args.dry_run)
        except RuntimeError as exc:
            print(str(exc), file=sys.stderr)
            return 1
        prefix = "[dry-run] 将创建 Tag: " if args.dry_run else "已创建 Tag: "
        print(f"{prefix}{tag}")
        return 0

    if args.set:
        try:
            parse_semver(args.set)
        except ValueError as exc:
            print(str(exc), file=sys.stderr)
            return 2
        target_version = args.set
    else:
        if len(unique) != 1:
            print(f"当前 5 处清单版本不一致 ({unique})，请先用 --set 统一后再递增", file=sys.stderr)
            return 1
        mode = "patch" if args.patch else "minor" if args.minor else "major"
        target_version = bump_semver(unique[0], mode)

    updates = plan_updates(target_version)
    for label, path, new_text in updates:
        if args.dry_run:
            print(f"[dry-run] 将更新 {label} -> {target_version}")
        else:
            path.write_text(new_text, encoding="utf-8")
            print(f"已更新 {label} -> {target_version}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
