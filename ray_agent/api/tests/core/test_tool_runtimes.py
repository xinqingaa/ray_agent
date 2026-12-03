"""普通解释器归档发布：校验失败不暴露半成品，真实固定 Python 独立加载自己的库。"""
import json
import os
import subprocess
import sys

import pytest

from app.infrastructure.external.execution.env import scrub_env
from app.infrastructure.external.execution import tool_runtimes
from app.infrastructure.external.execution.tool_runtimes import digest, install
from core.paths import RESOURCE_ROOT


@pytest.mark.skipif(os.getenv('RAY_TEST_TOOL_RUNTIMES') != '1', reason='显式启用准备过的真实工具运行时')
def test_real_archives_publish_independent_python_and_recover_corruption(tmp_path):
    source = RESOURCE_ROOT / 'build/tool-runtime-archives'
    spec = json.loads((source / 'manifest.json').read_text())
    identity = 'test-fixed-runtime'
    bins = install(source, spec, tmp_path, identity)
    env = scrub_env(runtime_bin_dirs=bins)
    version = subprocess.check_output([str(bins[0] / 'python3'), '-I', '-c',
        'import sys,ssl,sqlite3,venv,openpyxl,pptx,docx,pypdf,PIL,lxml,xlsxwriter; print(sys.version.split()[0]); print(6*7)'], text=True, env=env)
    assert version.splitlines() == ['3.12.12', '42']
    loaded = subprocess.run([str(bins[0] / 'python3'), '-c', 'print(42)'],
                            env={**env, 'DYLD_PRINT_LIBRARIES': '1'}, text=True, capture_output=True, check=True)
    libraries = [line for line in loaded.stderr.splitlines() if 'libpython3.12.dylib' in line]
    assert libraries and all(str(tmp_path / identity / 'python/lib') in line for line in libraries)
    assert subprocess.check_output([str(bins[1] / 'node'), '-e', 'console.log(process.versions.node)'],
                                   text=True, env=env).strip() == '22.20.0'
    # 损坏当前解释器后重新验证归档并原子替换，旧损坏版本退出 PATH。
    (bins[0] / 'python3.12').write_bytes(b'corrupted')
    assert install(source, spec, tmp_path, identity) == bins
    assert digest(bins[0] / 'python3.12') == spec['runtimes']['python']['files']['bin/python3.12']
    assert not list(tmp_path.glob('.prepare-*'))


def test_corrupt_archive_never_publishes_runtime(tmp_path):
    source = tmp_path / 'source'
    source.mkdir()
    (source / 'bad.tar.gz').write_bytes(b'incomplete')
    spec = {'runtimes': {'python': {'archive': 'bad.tar.gz', 'sha256': '0' * 64}}}
    with pytest.raises(RuntimeError, match='归档校验失败'):
        install(source, spec, tmp_path / 'data', 'target')
    assert not (tmp_path / 'data/target').exists()
    assert not list((tmp_path / 'data').glob('.prepare-*'))


def test_development_runtime_checks_revision_and_imports(tmp_path, monkeypatch, caplog):
    monkeypatch.setattr(tool_runtimes, 'RESOURCE_ROOT', tmp_path)
    assert tool_runtimes.runtime_bin_dirs() == []
    root = tmp_path / 'build/tool-runtimes'
    python_bin, node_bin = root / 'python/bin', root / 'node/bin'
    python_bin.mkdir(parents=True)
    node_bin.mkdir(parents=True)
    (python_bin / 'python3').symlink_to(sys.executable)
    (node_bin / 'node').touch()
    manifest = tmp_path / 'resources/tool_runtime_manifest.json'
    manifest.parent.mkdir()
    expected = {'python': {'version': sys.version.split()[0], 'bundle_revision': 'office-1', 'verify_imports': ['json']}}
    manifest.write_text(json.dumps(expected))
    prepared = root / 'manifest.json'
    prepared.write_text(json.dumps({'python': {'bundle_revision': 'old'}}))

    probes = []
    real_check_output = subprocess.check_output

    def check_output(argv, **kwargs):
        probes.append(argv)
        return real_check_output(argv, **kwargs)

    monkeypatch.setattr(tool_runtimes.subprocess, 'check_output', check_output)
    assert tool_runtimes.runtime_bin_dirs() == [node_bin]
    assert 'bundle_revision 为 old，预期 office-1' in caplog.text
    assert probes[0][:4] == [str(python_bin / 'python3'), '-I', '-B', '-c']
    assert tool_runtimes.runtime_bin_dirs() == [node_bin]
    assert len(probes) == 1

    prepared.write_text(json.dumps(expected))
    assert tool_runtimes.runtime_bin_dirs() == [python_bin, node_bin]
    expected['python']['verify_imports'].append('missing_office_module_for_test')
    manifest.write_text(json.dumps(expected))
    error = tool_runtimes.development_python_runtime_error()
    assert error and '无法导入 missing_office_module_for_test' in error
    assert 'uv run --locked python scripts/prepare_tool_runtimes.py' in caplog.text
    assert tool_runtimes.runtime_bin_dirs() == [node_bin]
    assert len(probes) == 3

    stat = python_bin.stat()
    os.utime(python_bin, ns=(stat.st_atime_ns, stat.st_mtime_ns + 1_000_000_000))
    assert tool_runtimes.runtime_bin_dirs() == [node_bin]
    assert len(probes) == 4
