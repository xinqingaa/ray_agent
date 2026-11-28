"""构建输入身份与语义化版本解析；只哈希显式产品输入，不读取运行配置或凭据。"""
import hashlib
import json
import os
import subprocess
import sys
import tomllib
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
INPUTS = ('app', 'core', 'alembic', 'alembic.ini', 'pyproject.toml', 'uv.lock', 'sidecar.py', 'rayagent-core.spec',
          'build_identity.py', 'resources', 'scripts/prepare_tool_runtimes.py')


def _pyproject_version(root: Path = ROOT) -> str:
    try:
        data = tomllib.loads((root / 'pyproject.toml').read_text(encoding='utf-8'))
        return str((data.get('project') or {}).get('version') or '0.0.0')
    except (OSError, tomllib.TOMLDecodeError):
        return '0.0.0'


def _git_state(root: Path = ROOT) -> tuple[str | None, bool | None]:
    revision, dirty = os.getenv('BUILD_REVISION') or None, os.getenv('BUILD_DIRTY') or None
    if revision is None:
        try:
            revision = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=root, stderr=subprocess.DEVNULL, text=True).strip()
            dirty_text = subprocess.check_output(['git', 'status', '--porcelain'], cwd=root, stderr=subprocess.DEVNULL, text=True)
            dirty = str(bool(dirty_text)).lower()
        except (OSError, subprocess.CalledProcessError):
            pass
    return revision, {'true': True, 'false': False}.get(dirty)


def _exact_tag(root: Path = ROOT) -> str | None:
    try:
        return subprocess.check_output(
            ['git', 'describe', '--tags', '--exact-match', 'HEAD'],
            cwd=root, stderr=subprocess.DEVNULL, text=True,
        ).strip() or None
    except (OSError, subprocess.CalledProcessError):
        return None


def fingerprint(root=ROOT):
    files = []
    for name in INPUTS:
        path = root / name
        files.extend(p for p in path.rglob('*') if p.is_file()) if path.is_dir() else files.append(path)
    digest = hashlib.sha256()
    for path in sorted(files, key=lambda p: p.relative_to(root).as_posix()):
        if not path.is_file() or '__pycache__' in path.parts or path.suffix in ('.pyc', '.pyo'):
            continue
        rel = path.relative_to(root).as_posix()
        digest.update(f'{rel}\0{hashlib.sha256(path.read_bytes()).hexdigest()}\n'.encode())
    return digest.hexdigest()


def read_manifest(root: Path = ROOT):
    try:
        return json.loads((root / 'build-manifest.json').read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return {'service': 'api'}


def manifest():
    revision, dirty = _git_state(ROOT)
    return dict(service='api', algorithm='sha256-path-content-v1', fingerprint=fingerprint(),
                revision=revision, dirty=dirty,
                built_at=datetime.now(timezone.utc).isoformat())


def app_version_payload(root: Path = ROOT) -> dict:
    """独立打包版本文件载荷，避免污染严格校验的 BuildIdentity 握手清单。"""
    revision, dirty = _git_state(root)
    return {
        'app_version': _pyproject_version(root),
        'revision': revision,
        'dirty': dirty,
    }


def read_app_version(root: Path = ROOT) -> dict:
    try:
        data = json.loads((root / 'app-version.json').read_text(encoding='utf-8'))
        if isinstance(data, dict) and data.get('app_version'):
            return data
    except (OSError, ValueError):
        pass
    return {'app_version': _pyproject_version(root)}


def version_descriptor(root: Path = ROOT, *, frozen: bool | None = None) -> dict:
    """返回评测与诊断使用的版本描述：开发态未精准落在 release tag 上自动附加 -dev。"""
    is_frozen = getattr(sys, 'frozen', False) if frozen is None else frozen
    manifest_data = read_manifest(root)
    if is_frozen:
        ver_data = read_app_version(root)
        app_version = str(ver_data.get('app_version') or _pyproject_version(root))
        dirty = manifest_data.get('dirty')
        if dirty is None:
            dirty = ver_data.get('dirty')
        revision = manifest_data.get('revision') or ver_data.get('revision')
        is_release_tag = dirty is False
        label = f'v{app_version}' if is_release_tag else f'v{app_version}-dev'
        fp = manifest_data.get('fingerprint')
    else:
        app_version = _pyproject_version(root)
        revision, dirty = _git_state(root)
        exact = _exact_tag(root) if dirty is False else None
        is_release_tag = (dirty is False) and (exact == f'v{app_version}')
        label = f'v{app_version}' if is_release_tag else f'v{app_version}-dev'
        fp = manifest_data.get('fingerprint') or fingerprint(root)
    return {
        'label': label,
        'app_version': app_version,
        'is_release_tag': is_release_tag,
        'revision': revision[:7] if isinstance(revision, str) and len(revision) >= 7 else revision,
        'dirty': dirty,
        'fingerprint': fp[:8] if isinstance(fp, str) and len(fp) >= 8 else fp,
    }


if __name__ == '__main__':
    data = json.dumps(manifest(), indent=2) + '\n'
    if '--write' in sys.argv:
        (ROOT / 'build-manifest.json').write_text(data)
    else:
        print(data, end='')
