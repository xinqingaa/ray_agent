#!/usr/bin/env python3
"""SVG 技术图静态结构审计与无头 Chromium / cairosvg 渲染预览脚本（仅输出到临时目录）。"""
from __future__ import annotations

import argparse
import os
import re
import shutil
import subprocess
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

SVG_NS = "http://www.w3.org/2000/svg"
URL_REF_RE = re.compile(r"url\(#([^)\s]+)\)")
FLOAT_RE = re.compile(r"[-+]?(?:\d*\.\d+|\d+)")


def _parse_viewbox(raw: str | None) -> tuple[float, float, float, float]:
    if not raw:
        raise ValueError("根 <svg> 缺少 viewBox 属性")
    parts = [float(p) for p in raw.replace(",", " ").split()]
    if len(parts) != 4 or parts[2] <= 0 or parts[3] <= 0:
        raise ValueError(f"非法 viewBox: {raw!r}")
    return parts[0], parts[1], parts[2], parts[3]


def _parse_dim(raw: str | None) -> float | None:
    if not raw:
        return None
    m = FLOAT_RE.match(raw.strip())
    return float(m.group(0)) if m else None


def _strip_ns(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


TRANSLATE_RE = re.compile(r"translate\(\s*([-+]?(?:\d*\.\d+|\d+))(?:\s*[,\s]\s*([-+]?(?:\d*\.\d+|\d+)))?\s*\)")


def _parse_translate(transform: str | None) -> tuple[float, float]:
    if not transform:
        return 0.0, 0.0
    dx, dy = 0.0, 0.0
    for m in TRANSLATE_RE.finditer(transform):
        dx += float(m.group(1))
        if m.group(2) is not None:
            dy += float(m.group(2))
    return dx, dy


def audit_svg(svg_path: Path) -> tuple[tuple[int, int], list[str], list[str]]:
    """执行静态 XML、可访问性、引用完整性与边界检查，返回 ((w, h), errors, warnings)。"""
    errors: list[str] = []
    warnings: list[str] = []
    try:
        tree = ET.parse(svg_path)
    except ET.ParseError as exc:
        return (1600, 900), [f"XML 解析失败: {exc}"], warnings

    root = tree.getroot()
    if _strip_ns(root.tag) != "svg":
        errors.append(f"根标签不是 <svg>: {root.tag}")
        return (1600, 900), errors, warnings

    try:
        vx, vy, vw, vh = _parse_viewbox(root.get("viewBox"))
    except ValueError as exc:
        errors.append(str(exc))
        vx, vy, vw, vh = 0.0, 0.0, 1600.0, 900.0

    w_attr = _parse_dim(root.get("width"))
    h_attr = _parse_dim(root.get("height"))
    if w_attr is None or h_attr is None or w_attr <= 0 or h_attr <= 0:
        errors.append("根 <svg> 必须提供合法正数 width 与 height")

    if root.get("role") != "img":
        errors.append('根 <svg> 必须包含 role="img"')

    title_el = root.find(f"{{{SVG_NS}}}title")
    if title_el is None:
        title_el = root.find("title")
    desc_el = root.find(f"{{{SVG_NS}}}desc")
    if desc_el is None:
        desc_el = root.find("desc")
    if title_el is None or not (title_el.text or "").strip():
        errors.append("缺少非空 <title> 可访问性标题")
    if desc_el is None or not (desc_el.text or "").strip():
        errors.append("缺少非空 <desc> 可访问性描述")

    ids: set[str] = set()
    url_refs: list[tuple[str, str]] = []

    def _walk(elem: ET.Element, ox: float, oy: float) -> None:
        tdx, tdy = _parse_translate(elem.get("transform"))
        cx, cy = ox + tdx, oy + tdy
        el_id = elem.get("id")
        if el_id:
            if el_id in ids:
                errors.append(f"重复 id 定义: {el_id!r}")
            ids.add(el_id)
        for attr_name, attr_val in elem.attrib.items():
            for match in URL_REF_RE.finditer(attr_val):
                url_refs.append((attr_name, match.group(1)))

        tag = _strip_ns(elem.tag)
        if tag == "path":
            d_val = (elem.get("d") or "").strip()
            if not d_val:
                errors.append("存在空 d 属性的 <path>")
        elif tag == "rect":
            rx = _parse_dim(elem.get("x"))
            ry = _parse_dim(elem.get("y"))
            rw = _parse_dim(elem.get("width"))
            rh = _parse_dim(elem.get("height"))
            if None not in (rx, ry, rw, rh):
                assert rx is not None and ry is not None and rw is not None and rh is not None
                ax, ay = cx + rx, cy + ry
                if ax < vx - 2 or ay < vy - 2 or ax + rw > vx + vw + 2 or ay + rh > vy + vh + 2:
                    errors.append(
                        f"<rect> 越出 viewBox ({ax}, {ay}, {rw}, {rh}) vs ({vx}, {vy}, {vw}, {vh})"
                    )
        elif tag == "text":
            tx = _parse_dim(elem.get("x"))
            ty = _parse_dim(elem.get("y"))
            if tx is not None:
                ax = cx + tx
                if ax < vx - 2 or ax > vx + vw + 2:
                    errors.append(f"<text x={ax}> 越出 viewBox 水平范围 [{vx}, {vx + vw}]")
            if ty is not None:
                ay = cy + ty
                if ay < vy - 2 or ay > vy + vh + 2:
                    errors.append(f"<text y={ay}> 越出 viewBox 垂直范围 [{vy}, {vy + vh}]")

        for child in elem:
            _walk(child, cx, cy)

    _walk(root, 0.0, 0.0)

    for attr_name, ref_id in url_refs:
        if ref_id not in ids:
            errors.append(f"{attr_name}=url(#{ref_id}) 引用了不存在的 id")

    # 若本机存在 fireworks-tech-graph 校验脚本，自动串联检查
    fw_candidates = []
    if os.environ.get("FIREWORKS_SKILL_DIR"):
        fw_candidates.append(Path(os.environ["FIREWORKS_SKILL_DIR"]) / "scripts/validate-svg.sh")
    fw_candidates.append(Path.home() / ".codex/skills/fireworks-tech-graph/scripts/validate-svg.sh")
    for validator in fw_candidates:
        if validator.is_file():
            proc = subprocess.run(["bash", str(validator), str(svg_path)], capture_output=True, text=True)
            if proc.returncode != 0:
                warnings.append(f"fireworks validate-svg.sh 提示: {(proc.stdout + proc.stderr).strip()}")
            break

    return (int(round(vw)), int(round(vh))), errors, warnings


def _find_playwright_python() -> str | None:
    """在当前解释器或仓库 api/.venv 中探测带 playwright 的 Python。"""
    candidates = [sys.executable]
    repo_venv = Path(__file__).resolve().parents[3] / "ray_agent/api/.venv/bin/python"
    if repo_venv.is_file() and str(repo_venv) not in candidates:
        candidates.append(str(repo_venv))
    for py in candidates:
        res = subprocess.run(
            [py, "-c", "import playwright.sync_api"],
            capture_output=True,
            text=True,
        )
        if res.returncode == 0:
            return py
    return None


def _render_with_playwright(py_exe: str, tasks: list[tuple[Path, Path, int, int]]) -> None:
    helper = """
import glob, json, sys
from pathlib import Path
from playwright.sync_api import sync_playwright

def launch_browser(p):
    try:
        return p.chromium.launch()
    except Exception:
        pass
    candidates = []
    ms_cache = Path.home() / "Library/Caches/ms-playwright"
    if ms_cache.is_dir():
        candidates.extend(sorted(ms_cache.glob("chromium_headless_shell-*/chrome-*/headless_shell"), reverse=True))
        candidates.extend(sorted(ms_cache.glob("chromium-*/chrome-mac*/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"), reverse=True))
    sys_chrome = Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
    if sys_chrome.is_file():
        candidates.append(sys_chrome)
    for exe in candidates:
        if exe.is_file():
            try:
                return p.chromium.launch(executable_path=str(exe))
            except Exception:
                continue
    return p.chromium.launch(channel="chrome")

tasks = json.loads(sys.argv[1])
with sync_playwright() as p:
    browser = launch_browser(p)
    try:
        for item in tasks:
            svg_path = Path(item["svg"])
            out_path = Path(item["png"])
            w, h = int(item["w"]), int(item["h"])
            page = browser.new_page(viewport={"width": w, "height": h}, device_scale_factor=1)
            svg_text = svg_path.read_text(encoding="utf-8")
            html = (
                "<!doctype html><html><head><meta charset='utf-8'>"
                "<style>html,body{margin:0;padding:0;background:transparent;overflow:hidden;}"
                f"svg{{display:block;width:{w}px;height:{h}px;}}</style>"
                f"</head><body>{svg_text}</body></html>"
            )
            page.set_content(html, wait_until="load")
            page.evaluate("() => document.fonts ? document.fonts.ready : Promise.resolve()")
            out_path.parent.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=str(out_path), clip={"x": 0, "y": 0, "width": w, "height": h})
            page.close()
    finally:
        browser.close()
"""
    import json

    payload = json.dumps(
        [{"svg": str(s), "png": str(o), "w": w, "h": h} for s, o, w, h in tasks],
        ensure_ascii=False,
    )
    proc = subprocess.run([py_exe, "-c", helper, payload], capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"Playwright 渲染失败:\n{proc.stderr or proc.stdout}")


def _render_with_cairosvg(tasks: list[tuple[Path, Path, int, int]]) -> None:
    cli = shutil.which("cairosvg")
    for svg_path, out_path, w, h in tasks:
        out_path.parent.mkdir(parents=True, exist_ok=True)
        if cli:
            proc = subprocess.run(
                [cli, str(svg_path), "-o", str(out_path), "-W", str(w), "-H", str(h)],
                capture_output=True,
                text=True,
            )
            if proc.returncode != 0:
                raise RuntimeError(f"cairosvg CLI 失败: {proc.stderr or proc.stdout}")
        else:
            import cairosvg  # type: ignore[import-not-found]

            cairosvg.svg2png(url=str(svg_path), write_to=str(out_path), output_width=w, output_height=h)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="审计 SVG 结构并渲染 PNG 到临时目录用于目视检查")
    parser.add_argument("target", help="SVG 文件或包含 SVG 的目录")
    parser.add_argument("--out-dir", required=True, help="PNG 渲染输出目录（必须位于临时目录，如 /tmp/...）")
    parser.add_argument("--renderer", choices=("auto", "playwright", "cairosvg"), default="auto")
    args = parser.parse_args(argv)

    target = Path(args.target).resolve()
    out_dir = Path(args.out_dir).resolve()
    if target.is_file():
        svg_files = [target]
    elif target.is_dir():
        svg_files = sorted(target.glob("*.svg"))
    else:
        print(f"目标不存在: {target}", file=sys.stderr)
        return 2

    if not svg_files:
        print(f"未找到 SVG 文件: {target}", file=sys.stderr)
        return 2

    all_ok = True
    tasks: list[tuple[Path, Path, int, int]] = []
    for svg_path in svg_files:
        (w, h), errors, warnings = audit_svg(svg_path)
        for warn in warnings:
            print(f"[WARN] {svg_path.name}: {warn}", file=sys.stderr)
        if errors:
            all_ok = False
            for err in errors:
                print(f"[FAIL] {svg_path.name}: {err}", file=sys.stderr)
        else:
            print(f"[PASS] {svg_path.name}: 静态检查通过 ({w}x{h})")
            tasks.append((svg_path, out_dir / f"{svg_path.stem}.png", w, h))

    if not all_ok:
        return 1

    renderer = args.renderer
    if renderer in ("auto", "playwright"):
        py_pw = _find_playwright_python()
        if py_pw:
            _render_with_playwright(py_pw, tasks)
            for _, png, _, _ in tasks:
                print(f"[RENDER:playwright] {png}")
            return 0
        if renderer == "playwright":
            print("未找到可用的 Playwright Chromium 环境", file=sys.stderr)
            return 1

    try:
        _render_with_cairosvg(tasks)
        for _, png, _, _ in tasks:
            print(f"[RENDER:cairosvg] {png}")
        return 0
    except Exception as exc:
        print(f"渲染失败（Playwright 与 cairosvg 均不可用）: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
