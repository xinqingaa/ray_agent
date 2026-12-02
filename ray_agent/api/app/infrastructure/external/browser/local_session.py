"""本机自动化浏览器会话：每次运行独立的临时上下文与网络出口。"""
from __future__ import annotations

import asyncio
import logging
from pathlib import Path

from playwright.async_api import async_playwright

from app.domain.external.browser import Browser
from app.domain.external.browser_session import BrowserProfile, BrowserSessionInfo, BrowserSessionState
from app.infrastructure.external.browser.network_policy import BrowserNetworkPolicy, BrowserNetworkProxy
from app.infrastructure.external.browser.playwright_browser import PlaywrightBrowser
from app.infrastructure.external.components.local_components import BROWSER_ID, LocalRuntimeComponents, load_component_files

logger = logging.getLogger(__name__)


class LocalBrowserSession:
    """按需启动受管 Chromium。浏览数据在运行期间保留。"""

    def __init__(self, components: LocalRuntimeComponents, profiles_root: Path, *,
                 network_policy: BrowserNetworkPolicy, download_dir: Path | None = None,
                 executor_factory=None, owner=None) -> None:
        self._components = components
        self._profiles_root = Path(profiles_root)
        self._download_dir = download_dir
        self._info: BrowserSessionInfo | None = None
        self._browser_tool: PlaywrightBrowser | None = None
        self._playwright = None
        self._context = None
        self._chromium = None
        self._network_proxy = BrowserNetworkProxy(network_policy)
        self._executor_factory, self._owner = executor_factory, owner
        self._executor = self._driver_process = None

    def _profile_dir(self, profile: BrowserProfile) -> Path:
        if profile.workspace_id:
            path = self._profiles_root / "workspace" / profile.workspace_id
        else:
            path = self._profiles_root / "session" / (profile.session_id or "unknown")
        return path

    async def start(self, profile: BrowserProfile) -> BrowserSessionInfo:
        status = await self._components.status(BROWSER_ID)
        if status.state.value != "available":
            self._info = BrowserSessionInfo(profile=profile, state=BrowserSessionState.FAILED, headless=True)
            raise RuntimeError(status.error.message if status.error else "浏览器组件不可用，请在设置的运行组件中安装")
        browsers = await self._components.locate(BROWSER_ID)
        self._info = BrowserSessionInfo(profile=profile, state=BrowserSessionState.STARTING, headless=True)
        profile_dir = self._profile_dir(profile)
        download = self._download_dir or (profile_dir / "downloads")
        download.mkdir(parents=True, exist_ok=True)
        try:
            self._playwright = await async_playwright().start()
            if self._executor_factory:
                self._executor = await self._executor_factory()
                # 锁定版本 Playwright 的 Python transport 子进程；登记后 supervisor 同时负责其浏览器子树。
                transport = self._playwright._impl_obj._connection._transport
                registered = await self._executor.register_external(transport._proc.pid, self._owner)
                self._driver_process = registered.process_id
            from app.infrastructure.external.execution.env import build_process_env
            network = await self._network_proxy.start()
            self._chromium = await self._playwright.chromium.launch(
                executable_path=str(browsers / load_component_files()[BROWSER_ID]["executable"]),
                headless=True,
                env=build_process_env(),
                downloads_path=str(download),
                proxy=network["proxy"],
                args=network["args"],
            )
            self._context = await self._chromium.new_context(
                accept_downloads=True,
                viewport={"width": 1280, "height": 720},
                service_workers=network["service_workers"],
            )
            adapter = _ContextBrowser(self._context, network_policy=self._network_proxy.policy)
            if not await adapter.initialize():
                raise RuntimeError("浏览器初始化失败")
            self._browser_tool = adapter
            self._info = BrowserSessionInfo(
                profile=profile, state=BrowserSessionState.READY, headless=True,
                browser_version=self._chromium.version,
            )
            return self._info
        except BaseException:
            try:
                await self.stop()
            finally:
                self._info = self._info.model_copy(update={"state": BrowserSessionState.FAILED})
            raise

    async def info(self) -> BrowserSessionInfo:
        if self._info is None:
            raise RuntimeError("浏览器会话尚未启动")
        return self._info

    async def browser(self) -> Browser:
        if self._browser_tool is None:
            raise RuntimeError("浏览器会话尚未就绪")
        return self._browser_tool

    async def stop(self) -> None:
        await self._network_proxy.close()
        for resource, close in ((self._context, "close"), (self._chromium, "close"), (self._playwright, "stop")):
            if resource is not None:
                try:
                    await getattr(resource, close)()
                except Exception:
                    logger.debug("关闭浏览器资源失败", exc_info=True)
        self._context = self._chromium = self._playwright = self._browser_tool = None
        if self._executor is not None and self._driver_process is not None:
            status = await self._executor.kill_tree(self._driver_process)
            if status.state.value == "lost":
                raise RuntimeError("无法确认浏览器子树已结束")
        self._executor = self._driver_process = None
        if self._info is not None:
            self._info = self._info.model_copy(update={"state": BrowserSessionState.STOPPED})


class _ContextBrowser(PlaywrightBrowser):
    """在受管上下文内重连页面，沿用已安装的网络出口。"""

    def __init__(self, context, *, network_policy: BrowserNetworkPolicy | None = None) -> None:
        super().__init__(cdp_url="local", network_policy=network_policy)
        self._context = context
        self._listening = False

    async def initialize(self):
        try:
            self.playwright = True  # 占位，cleanup 时不 stop 外部 playwright
            self.browser = self._context.browser or self._context
            if not self._listening:
                self._context.on("page", self._register)
                self._listening = True
            for page in self._context.pages:
                self._register(page)
            await self._refresh_tabs()
            self.page = next((p for p in self._context.pages if not p.is_closed()), None)
            if self.page is None:
                self.page = await self._context.new_page()
            await self._refresh_tabs()
            return True
        except Exception:
            await self.cleanup()
            return False

    async def cleanup(self):
        # 上下文及网络出口由 LocalBrowserSession 管理。
        if self._listening:
            self._context.remove_listener("page", self._register)
            self._listening = False
        self.browser = self.playwright = self.page = None
        self._tabs.clear()
        self._refs.clear()
        self._logs.clear()
        self._log_seq.clear()
        self._stable_tabs.clear()

    async def _refresh_tabs(self):
        # 本机上下文以页对象作为稳定身份。
        for page in list(self._context.pages):
            if not page.is_closed():
                self._register(page)


class DeferredBrowserSession:
    """显式预检和首次浏览器动作共用同一次延迟启动。"""
    def __init__(self, session: LocalBrowserSession, profile: BrowserProfile, on_close=None):
        self.session, self.profile = session, profile
        self._on_close = on_close
        self._lock = asyncio.Lock()
        self._closed = False
        self._adapter = None
        self._viewports = None

    async def browser(self):
        return self

    async def configure_viewports(self, *args):
        self._viewports = args
        if self._adapter:
            await self._adapter.configure_viewports(*args)

    async def restore_viewports(self):
        return await self._adapter.restore_viewports() if self._adapter else []

    async def cleanup(self):
        if self._adapter:
            await self._adapter.cleanup()

    async def stop(self):
        async with self._lock:
            self._closed = True
            await self.session.stop()
            self._adapter = None
            if self._on_close:
                self._on_close()

    async def ensure_ready(self) -> None:
        async with self._lock:
            if self._closed:
                raise RuntimeError("浏览器会话已结束")
            if self._adapter is not None:
                return
            await self.session.start(self.profile)
            try:
                adapter = await self.session.browser()
                if self._viewports:
                    await adapter.configure_viewports(*self._viewports)
            except BaseException:
                await self.session.stop()
                raise
            self._adapter = adapter

    def __getattr__(self, name):
        if name.startswith("_") or not hasattr(PlaywrightBrowser, name):
            raise AttributeError(name)

        async def call(*args, **kwargs):
            await self.ensure_ready()
            return await getattr(self._adapter, name)(*args, **kwargs)

        return call
