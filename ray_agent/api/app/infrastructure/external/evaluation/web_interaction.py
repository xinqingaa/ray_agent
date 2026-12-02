"""独立验收交付的排班 HTML，浏览器只加载内存中的文档。"""
from __future__ import annotations

import re
from html.parser import HTMLParser
from typing import NamedTuple

from playwright.sync_api import Error, sync_playwright

from app.infrastructure.external.components.local_components import BROWSER_ID, LocalRuntimeComponents, load_component_files
from app.infrastructure.external.execution.env import scrub_env
from core.paths import DataRootMissing, data_root

_NAMES = {"张敏", "李涛", "王琪", "陈远"}
_ORIGIN = "http://evaluation.invalid/"
_CONTROLS = "select, input, button, [role=button], [role=radio], [role=option], [role=combobox], [role=tab]"
_CSP = (
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; "
    "img-src data:; font-src data:; form-action 'none'; base-uri 'none'; sandbox allow-scripts allow-same-origin"
)


class WebCheck(NamedTuple):
    passed: bool
    detail: str


class _HTML(HTMLParser):
    def __init__(self):
        super().__init__()
        self.has_html = self.in_script = self.has_code = self.has_external = False

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        self.has_html |= tag == "html"
        if tag == "script":
            script_type = (attrs.get("type") or "").lower()
            self.in_script = script_type in ("", "module", "text/javascript", "application/javascript")
        for name, value in attrs.items():
            if not value:
                continue
            if name.startswith("on"):
                self.has_code |= bool(value.strip())
            if name in ("src", "href", "poster", "srcset", "action") and not value.strip().lower().startswith(("#", "data:", "mailto:", "tel:")):
                self.has_external = True

    def handle_endtag(self, tag):
        if tag == "script":
            self.in_script = False

    def handle_data(self, data):
        if self.in_script and data.strip():
            self.has_code = True
        if re.search(r"@import\b|url\(\s*['\"]?(?!['\"]?(?:data:|#))[^\s)]+", data, re.I):
            self.has_external = True


def check_static_html(raw: bytes) -> WebCheck:
    parser = _HTML()
    try:
        parser.feed(raw.decode("utf-8-sig"))
        parser.close()
    except (UnicodeDecodeError, ValueError):
        return WebCheck(False, "HTML 无法按 UTF-8 解析")
    if not parser.has_html or parser.has_external:
        return WebCheck(False, "缺少 HTML 根元素或存在未内联资源")
    if not parser.has_code:
        return WebCheck(False, "没有可执行的筛选代码")
    return WebCheck(True, "UTF-8 HTML 已交付且资源内联")


def _state(page):
    # Look at rendered records. Never use raw page source or select option text as evidence.
    records = page.evaluate(
        r"""(names) => {
            const visible = el => {
                if (!el.getClientRects().length || !el.checkVisibility({
                    checkOpacity: true, checkVisibilityCSS: true
                })) return false;
                const rect = el.getBoundingClientRect();
                return rect.right > 0 && rect.bottom > 0 && rect.left < innerWidth;
            };
            const matches = str => names.filter(name => str.includes(name));
            const excluded = 'select, option, button, input, label, script, style, template, h1, h2, h3, h4, h5, h6, output, [role=button], [role=option]';
            const rowSelector = 'tr, [role=row], article, li, [role=listitem]';
            const isRecord = el => visible(el) && /(?:12\s*[-/.月]\s*0?[12]|早班|晚班|待确认|已确认)/.test(el.innerText);
            const recognized = new Set();
            const peers = new Set();
            const records = {};
            const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
            for (let node; (node = walker.nextNode());) {
                let el = node.parentElement;
                if (!el || el.closest(excluded) || !visible(el)) continue;
                const found = matches(node.textContent);
                for (const name of found) {
                    let record = el.closest(rowSelector);
                    if (!record || matches(record.innerText).length !== 1) {
                        record = el;
                        while (record.parentElement && record.parentElement !== document.body
                               && matches(record.parentElement.innerText).length === 1
                               && (el.closest('main, section') ?? document.body).contains(record.parentElement)) {
                            record = record.parentElement;
                        }
                    }
                    if (!isRecord(record)) continue;
                    recognized.add(record);
                    for (const sibling of record.parentElement.children) {
                        if (sibling.tagName === record.tagName && isRecord(sibling) &&
                            !sibling.querySelector('th, select, button, input')) peers.add(sibling);
                    }
                    const pending = [...record.querySelectorAll('*'), record].some(part =>
                        visible(part) && !part.closest(excluded) &&
                        [...part.childNodes].some(child => child.nodeType === Node.TEXT_NODE &&
                            child.textContent.includes('待确认')));
                    records[name] = (records[name] ?? false) || pending;
                }
            }
            return {records, extra: [...peers].some(peer => !recognized.has(peer) && !matches(peer.innerText).length)};
        }""",
        sorted(_NAMES),
    )
    names = set(records["records"])
    if records["extra"]:
        names.add("其他可见记录")
    return names, records["records"].get("李涛", False)


def _controls(page):
    return page.locator(_CONTROLS).evaluate_all(r"""elements => elements.map(el => ({
        tag: el.tagName, type: el.type, value: el.value, min: el.min, max: el.max,
        visible: el.getClientRects().length > 0 && el.checkVisibility({checkVisibilityCSS: true}),
        label: [el.getAttribute('aria-label'), el.title, el.placeholder,
            ...((el.getAttribute('aria-labelledby') ?? '').split(/\s+/).map(id => document.getElementById(id)?.innerText)),
            ...Array.from(el.labels ?? [], label => label.innerText),
            el.tagName === 'SELECT' ? '' : el.innerText, el.tagName === 'INPUT' ? el.value : ''].filter(Boolean).join(' '),
        options: Array.from(el.options ?? [], option => ({text: option.text, value: option.value, disabled: option.disabled}))
    }))""")


def _actions(page, target: str):
    reset = target == "reset"
    if reset:
        matches = lambda text: bool(re.search(r"清除|重置|全部|不限|所有|all|reset|clear", text, re.I))
    elif target == "12-02":
        matches = lambda text: bool(re.search(r"(?<!\d)12\s*[-/.月]\s*0?2(?!\d)", text))
    else:
        matches = lambda text: target in text
    for index, control in enumerate(_controls(page)):
        if not control["visible"]:
            continue
        locator = page.locator(_CONTROLS).nth(index)
        if control["tag"] == "SELECT":
            for option in control["options"]:
                if not option["disabled"] and (matches(option["text"]) or matches(option["value"]) or (reset and not option["value"])):
                    yield lambda loc=locator, value=option["value"]: loc.select_option(value, timeout=750)
        elif control["type"] in ("date", "text", "search") and (control["tag"] == "INPUT"):
            label = control["label"]
            is_date = control["type"] == "date" or bool(re.search(r"日期|date", label, re.I))
            is_status = bool(re.search(r"状态|status", label, re.I))
            if reset and (is_date or is_status):
                value = ""
            elif target == "12-02" and is_date:
                seed = control["value"] or control["min"] or control["max"] or "2026"
                value = f"{seed[:4]}-12-02" if control["type"] == "date" else target
            elif target == "待确认" and is_status:
                value = target
            else:
                continue
            yield lambda loc=locator, val=value: (loc.fill(val, timeout=750), loc.press("Tab", timeout=750))
        elif matches(control["label"]):
            yield lambda loc=locator: loc.click(timeout=750)


def _apply(page, target, expected):
    for action in _actions(page, target):
        try:
            action()
            for _ in range(8):
                names, pending = _state(page)
                if names == expected and (target != "待确认" or pending):
                    return True
                page.wait_for_timeout(50)
        except Error:
            continue
    return False


def _launch_chromium(chromium):
    launch_options = []
    try:
        root = data_root().components
        current = LocalRuntimeComponents(root).current(BROWSER_ID) if root.is_dir() else None
        if current:
            launch_options.append({"executable_path": str(current[0] / load_component_files()[BROWSER_ID]["executable"])})
    except (DataRootMissing, OSError, KeyError, ValueError):
        pass
    launch_options.extend(({}, {"channel": "chrome"}))
    for options in launch_options:
        try:
            return chromium.launch(
                headless=True, timeout=10000, env=scrub_env(),
                args=["--proxy-server=http://127.0.0.1:1", "--proxy-bypass-list=<-loopback>",
                      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"],
                **options,
            )
        except Error:
            continue
    return None


def verify_shift_interaction(raw: bytes) -> WebCheck:
    static = check_static_html(raw)
    if not static.passed:
        return static
    try:
        with sync_playwright() as playwright:
            browser = _launch_chromium(playwright.chromium)
            if browser is None:
                return WebCheck(False, "unknown: Chromium 不可用")
            try:
                context = browser.new_context(service_workers="block", accept_downloads=False)
                def route_request(route):
                    if route.request.url == _ORIGIN and route.request.resource_type == "document":
                        route.fulfill(body=raw, content_type="text/html; charset=utf-8",
                                      headers={"Content-Security-Policy": _CSP})
                    else:
                        route.abort()
                context.route("**/*", route_request)
                context.route_web_socket("**/*", lambda socket: socket.close())
                page = context.new_page()
                page.goto(_ORIGIN, wait_until="domcontentloaded", timeout=5000)
                for _ in range(8):
                    if _state(page) == (_NAMES, True):
                        break
                    page.wait_for_timeout(50)
                else:
                    return WebCheck(False, "初始可见记录未包含四人及李涛的待确认状态")
                if not _apply(page, "12-02", {"王琪", "陈远"}):
                    return WebCheck(False, "日期筛选 12-02 未仅显示王琪和陈远")
                if not _apply(page, "reset", _NAMES):
                    return WebCheck(False, "清除日期筛选后未恢复四人")
                if not _apply(page, "待确认", {"李涛"}):
                    return WebCheck(False, "状态筛选未仅显示李涛及其待确认状态")
                if not _apply(page, "reset", _NAMES):
                    return WebCheck(False, "清除状态筛选后未恢复四人")
                return WebCheck(True, "日期与状态筛选均改变可见记录，清除后恢复四人")
            finally:
                browser.close()
    except Error:
        return WebCheck(False, "unknown: 浏览器未能完成交付页面核验")
