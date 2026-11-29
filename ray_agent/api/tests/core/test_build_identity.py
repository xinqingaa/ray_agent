import json
import subprocess
import sys
from pathlib import Path

from build_identity import app_version_payload, fingerprint, manifest, version_descriptor


def test_api_fingerprint_tracks_inputs_and_excludes_runtime_secrets(tmp_path):
    (tmp_path / 'app').mkdir()
    code = tmp_path / 'app/example.py'
    code.write_text('a=1')
    first = fingerprint(tmp_path)
    (tmp_path / '.env').write_text('SECRET=do-not-hash')
    (tmp_path / 'config.yaml').write_text('private config')
    (tmp_path / 'README.md').write_text('docs')
    (tmp_path / 'app/__pycache__').mkdir()
    (tmp_path / 'app/__pycache__/cache.pyc').write_bytes(b'cache')
    assert fingerprint(tmp_path) == first
    code.write_text('a=2')
    assert fingerprint(tmp_path) != first


def test_manifest_preserves_strict_build_identity_keys():
    assert set(manifest()) == {'service', 'algorithm', 'fingerprint', 'revision', 'dirty', 'built_at'}


def test_version_descriptor_and_app_version_payload(tmp_path, monkeypatch):
    (tmp_path / 'pyproject.toml').write_text('[project]\nname = "api"\nversion = "0.0.1"\n', encoding='utf-8')
    (tmp_path / 'build-manifest.json').write_text(
        json.dumps({'service': 'api', 'fingerprint': 'abcdef123456', 'revision': '1234567890', 'dirty': False}),
        encoding='utf-8',
    )
    (tmp_path / 'app-version.json').write_text(json.dumps({'app_version': '0.0.1', 'dirty': False}), encoding='utf-8')

    frozen_clean = version_descriptor(tmp_path, frozen=True)
    assert frozen_clean['label'] == 'v0.0.1' and frozen_clean['is_release_tag'] is True
    assert frozen_clean['revision'] == '1234567' and frozen_clean['fingerprint'] == 'abcdef12'

    (tmp_path / 'build-manifest.json').write_text(
        json.dumps({'service': 'api', 'fingerprint': 'abcdef123456', 'revision': '1234567890', 'dirty': True}),
        encoding='utf-8',
    )
    frozen_dirty = version_descriptor(tmp_path, frozen=True)
    assert frozen_dirty['label'] == 'v0.0.1-dev' and frozen_dirty['is_release_tag'] is False

    # 开发态：有精确 Tag 且干净 -> v0.0.1；脏或无精确 Tag -> v0.0.1-dev
    monkeypatch.setattr('build_identity._git_state', lambda _root: ('deadbeef1234', False))
    monkeypatch.setattr('build_identity._exact_tag', lambda _root: 'v0.0.1')
    dev_tag = version_descriptor(tmp_path, frozen=False)
    assert dev_tag['label'] == 'v0.0.1' and dev_tag['is_release_tag'] is True

    monkeypatch.setattr('build_identity._git_state', lambda _root: ('deadbeef1234', True))
    dev_dirty = version_descriptor(tmp_path, frozen=False)
    assert dev_dirty['label'] == 'v0.0.1-dev' and dev_dirty['is_release_tag'] is False

    monkeypatch.setattr('build_identity._git_state', lambda _root: ('deadbeef1234', False))
    monkeypatch.setattr('build_identity._exact_tag', lambda _root: None)
    dev_untagged = version_descriptor(tmp_path, frozen=False)
    assert dev_untagged['label'] == 'v0.0.1-dev' and dev_untagged['is_release_tag'] is False

    payload = app_version_payload(tmp_path)
    assert payload['app_version'] == '0.0.1'


def test_bump_version_script_show_and_dry_run():
    import tomllib
    script = Path(__file__).resolve().parents[3] / 'scripts/bump_version.py'
    pyproject = Path(__file__).resolve().parents[2] / 'pyproject.toml'
    current = str(tomllib.loads(pyproject.read_text(encoding='utf-8'))['project']['version'])
    major, minor, patch = (int(p) for p in current.split('.'))
    next_patch = f'{major}.{minor}.{patch + 1}'

    show = subprocess.run([sys.executable, str(script), '--show'], capture_output=True, text=True, check=True)
    assert f'一致性检查通过: {current}' in show.stdout
    assert 'desktop/package.json:' in show.stdout
    dry = subprocess.run([sys.executable, str(script), '--patch', '--dry-run'], capture_output=True, text=True, check=True)
    assert f'[dry-run] 将更新 api/pyproject.toml -> {next_patch}' in dry.stdout
    assert f'[dry-run] 将更新 desktop/package.json -> {next_patch}' in dry.stdout

