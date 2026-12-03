"""随包正常解释器以只读归档分发，首次执行时校验并原子展开到数据根。"""
from __future__ import annotations

import asyncio
import fcntl
import hashlib
import json
import logging
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
import uuid
from functools import lru_cache
from pathlib import Path

from app.infrastructure.external.execution.env import scrub_env
from core.paths import RESOURCE_ROOT, data_root

logger = logging.getLogger(__name__)
_PREPARE_COMMAND = 'uv run --locked python scripts/prepare_tool_runtimes.py'
_IMPORT_PROBE = '''
import importlib
import json
import sys

failed = []
for module in sys.argv[1:]:
    try:
        importlib.import_module(module)
    except Exception:
        failed.append(module)
print(json.dumps([sys.version.split()[0], failed]))
'''


def digest(path: Path) -> str:
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def descriptor() -> tuple[Path, dict, str]:
    source = RESOURCE_ROOT / 'tool-runtime-archives'
    raw = (source / 'manifest.json').read_bytes()
    return source, json.loads(raw), hashlib.sha256(raw).hexdigest()


@lru_cache(maxsize=1)
def _check_development_python(root: Path, _fingerprint: tuple) -> str | None:
    errors = []
    try:
        expected = json.loads((RESOURCE_ROOT / 'resources/tool_runtime_manifest.json').read_bytes())['python']
        version, revision, imports = expected['version'], expected['bundle_revision'], expected['verify_imports']
    except (OSError, ValueError, KeyError, TypeError) as exc:
        errors.append(f'无法读取预期清单（{exc}）')
    else:
        try:
            prepared = json.loads((root / 'manifest.json').read_bytes())['python']
            if prepared.get('bundle_revision') != revision:
                errors.append(f"bundle_revision 为 {prepared.get('bundle_revision') or '(缺失)'}，预期 {revision}")
        except FileNotFoundError:
            pass
        except (OSError, ValueError, KeyError, AttributeError, TypeError) as exc:
            errors.append(f'无法读取准备记录（{exc}）')

        executable = root / 'python/bin/python3'
        if not executable.is_file():
            errors.append(f'缺少解释器 {executable}')
        else:
            try:
                output = subprocess.check_output(
                    [str(executable), '-I', '-B', '-c', _IMPORT_PROBE, *imports],
                    env=scrub_env(), stderr=subprocess.PIPE, text=True, timeout=10,
                )
                actual, failed = json.loads(output.splitlines()[-1])
                if actual != version:
                    errors.append(f'Python 版本为 {actual}，预期 {version}')
                if failed:
                    errors.append(f'无法导入 {", ".join(failed)}')
            except (OSError, subprocess.SubprocessError, ValueError, IndexError, TypeError) as exc:
                errors.append(f'Python 校验失败（{exc}）')
    if errors:
        error = f'开发态 Python 工具运行时不可用：{"；".join(errors)}。请在 API 目录运行 {_PREPARE_COMMAND}'
        logger.warning('%s', error)
        return error
    return None


def development_python_runtime_error() -> str | None:
    """查询本地 Python 的校验错误，未准备时返回缺失状态。"""
    root = RESOURCE_ROOT / 'build/tool-runtimes'
    python = root / 'python'
    if not python.is_dir():
        return '开发态 Python 工具运行时尚未准备'

    def fingerprint(path: Path, *, manifest: bool = False) -> int | str | None:
        try:
            return digest(path) if manifest else path.stat().st_mtime_ns
        except OSError:
            return None

    return _check_development_python(root, (
        fingerprint(root), fingerprint(python), fingerprint(python / 'bin'),
        fingerprint(python / 'bin/python3'),
        tuple(fingerprint(path) for path in sorted(python.glob('lib/python*/site-packages'))),
        fingerprint(RESOURCE_ROOT / 'resources/tool_runtime_manifest.json', manifest=True),
        fingerprint(root / 'manifest.json', manifest=True),
    ))


def runtime_bin_dirs() -> list[Path]:
    if not getattr(sys, 'frozen', False):
        root = RESOURCE_ROOT / 'build/tool-runtimes'
        bins = []
        if development_python_runtime_error() is None:
            bins.append(root / 'python/bin')
        if (root / 'node/bin/node').is_file():
            bins.append(root / 'node/bin')
        return bins
    source, spec, identity = descriptor()
    if not all((source / item['archive']).is_file() for item in spec['runtimes'].values()):
        return []
    root = data_root().runtimes / identity
    return [root / name / 'bin' for name in ('python', 'node')]


def install(source: Path, spec: dict, root: Path, identity: str) -> list[Path]:
    """只安装随包受信归档；重复／并发启动复用完整版本，半成品不会进入 PATH。"""
    root.mkdir(parents=True, exist_ok=True)
    target = root / identity
    def valid():
        try:
            return (target / '.ready').read_text() == identity and all(
                digest(target / name / path) == expected
                for name, item in spec['runtimes'].items() for path, expected in item['files'].items())
        except OSError:
            return False
    with (root / '.install.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if not valid():
            staging = Path(tempfile.mkdtemp(prefix='.prepare-', dir=root))
            try:
                for name, item in spec['runtimes'].items():
                    archive = source / item['archive']
                    if digest(archive) != item['sha256']:
                        raise RuntimeError(f'随包 {name} 归档校验失败，请重新安装应用')
                    with tarfile.open(archive) as bundle:
                        bundle.extractall(staging, filter='data')
                    for path, expected in item['files'].items():
                        if digest(staging / name / path) != expected:
                            raise RuntimeError(f'{name} 运行时文件校验失败')
                python_bin = staging / 'python/bin'
                for alias in ('python', 'python3'):
                    path = python_bin / alias
                    path.unlink(missing_ok=True)
                    path.symlink_to('python3.12')
                env = scrub_env(runtime_bin_dirs=[python_bin, staging / 'node/bin'])
                extra_imports = [
                    mod for mod in (spec['runtimes']['python'].get('verify_imports') or [])
                    if isinstance(mod, str) and mod.isidentifier()
                ]
                py_imports = ','.join(['sys', 'ssl', 'sqlite3', 'venv', *extra_imports])
                checks = [('python', ['-I', '-c', f'import {py_imports}; print(sys.version.split()[0])']),
                          ('node', ['-e', 'console.log(process.versions.node)'])]
                for name, args in checks:
                    item = spec['runtimes'][name]
                    actual = subprocess.check_output([str(staging / name / item['executable']), *args],
                                                     env=env, text=True, timeout=30).strip()
                    if actual != item['version']:
                        raise RuntimeError(f'{name} 版本校验失败: {actual}')
                (staging / '.ready').write_text(identity)
                if target.exists():
                    # 不删除可能仍被旧进程使用的 inode；损坏版本退出 PATH 后留待数据根清理。
                    target.rename(root / ('.invalid-' + uuid.uuid4().hex))
                os.replace(staging, target)
            finally:
                shutil.rmtree(staging, ignore_errors=True)
    return [target / name / 'bin' for name in ('python', 'node')]


async def ensure_tool_runtimes() -> list[Path]:
    if not getattr(sys, 'frozen', False):
        return await asyncio.to_thread(runtime_bin_dirs)
    source, spec, identity = descriptor()
    return await asyncio.to_thread(install, source, spec, data_root().runtimes, identity)
