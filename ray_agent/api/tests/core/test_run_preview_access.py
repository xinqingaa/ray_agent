"""按运行签发的预览与受管浏览器出站边界。"""
import asyncio
import hashlib
import os
import socket
from contextlib import suppress
from dataclasses import replace
from pathlib import Path
from urllib.parse import urljoin, urlsplit
from unittest.mock import AsyncMock

import httpx
import pytest
from playwright.async_api import Error as PlaywrightError

from app.application.errors.exceptions import AppException
from app.domain.external.browser_session import BrowserProfile
from app.infrastructure.external.browser.local_session import DeferredBrowserSession, LocalBrowserSession
from app.infrastructure.external.browser.network_policy import BrowserNetworkPolicy, BrowserNetworkProxy
from app.infrastructure.external.components.local_components import BROWSER_ID, LocalRuntimeComponents
from app.infrastructure.external.execution.runtime import stop_run_resources
from app.infrastructure.external.static_preview.server import StaticPreviewServer
from app.interfaces import service_dependencies
from app.interfaces.schemas.static_preview import StaticPreviewMountRequest
from tests.core.test_static_preview import _setup_clients


def directory_request():
    return StaticPreviewMountRequest(kind="root_dir", root_id="root-a", relative_path="site")


def test_run_mount_boundary_and_terminal_cleanup(tmp_path, monkeypatch):
    _, _, service, folder, _ = _setup_clients(tmp_path)
    monkeypatch.setattr(service_dependencies, "get_static_preview_service", lambda: service)

    async def scenario():
        (folder / "表 单.html").write_text("<p>entry</p>")
        single = await service.create_mount(StaticPreviewMountRequest(
            kind="root_file", root_id="root-a", relative_path="表 单.html",
        ), owner_run_id="run-a", owner_preview_id="single")
        directory = await service.create_mount(directory_request(), owner_run_id="run-a", owner_preview_id="dir")
        ui = await service.create_mount(directory_request())
        assert "%20" in single.preview_url
        assert service.allows_run_asset("run-a", single.preview_url + "#section", "HEAD")
        assert not service.allows_run_asset("run-a", urljoin(single.preview_url, "sibling.js"))
        assert not service.allows_run_asset("run-a", single.preview_url.rsplit("/", 1)[0] + "/")
        assert service.allows_run_asset("run-a", urljoin(directory.preview_url, "sub/data.json"))
        for blocked in (
            ui.preview_url, directory.preview_url.replace("127.0.0.1", "localhost"),
            directory.preview_url.replace("127.0.0.1", "user@127.0.0.1"),
            directory.preview_url.replace("127.0.0.1", "@127.0.0.1"),
            directory.preview_url.replace("http:", "https:"),
            directory.preview_url.replace("18991", "18992"),
            directory.preview_url.replace("index.html", "%2e%2e/sibling.js"),
            directory.preview_url.replace("index.html", "sub%2Fdata.json"),
        ):
            assert not service.allows_run_asset("run-a", blocked)
        assert not service.allows_run_asset("run-b", directory.preview_url)
        assert not service.allows_run_asset("run-a", directory.preview_url, "POST")
        assert service.release_preview_mounts("single") == 1
        assert service.release_preview_mounts("single") == 0
        assert not service.allows_run_asset("run-a", single.preview_url)
        assert await stop_run_resources("run-a")
        assert not service.allows_run_asset("run-a", directory.preview_url)
        assert service.get_mount(ui.mount_token) is not None

    asyncio.run(scenario())


def test_release_cancels_inflight_mount(tmp_path, monkeypatch):
    _, _, service, _, _ = _setup_clients(tmp_path)

    async def scenario():
        entered, resume = asyncio.Event(), asyncio.Event()
        original = service._stat

        async def stat(path):
            entered.set()
            await resume.wait()
            return await original(path)

        monkeypatch.setattr(service, "_stat", stat)
        pending = asyncio.create_task(service.create_mount(directory_request(), owner_run_id="run-a"))
        await entered.wait()
        assert service.release_run_mounts("run-a") == 0
        resume.set()
        with pytest.raises(AppException, match="挂载已取消"):
            await pending
        fresh = await service.create_mount(directory_request(), owner_run_id="run-a")
        assert service.allows_run_asset("run-a", fresh.preview_url)

    asyncio.run(scenario())


def test_deferred_browser_readiness_shared_with_first_action_and_retries():
    async def scenario():
        profile = BrowserProfile(session_id="s1")
        browser = AsyncMock()
        browser.configure_viewports.side_effect = [RuntimeError("viewports"), None]
        session = AsyncMock()
        session.browser.return_value = browser
        deferred = DeferredBrowserSession(session, profile)
        await deferred.configure_viewports("run-a", {}, AsyncMock())
        with pytest.raises(RuntimeError, match="viewports"):
            await deferred.ensure_ready()
        session.stop.assert_awaited_once()
        await asyncio.gather(deferred.ensure_ready(), deferred.ensure_ready(), deferred.tabs())
        assert session.start.await_count == 2
        browser.tabs.assert_awaited_once()
        await deferred.stop()
        with pytest.raises(RuntimeError, match="会话已结束"):
            await deferred.ensure_ready()

    asyncio.run(scenario())


def test_proxy_rechecks_redirects_and_pins_public_address(tmp_path, monkeypatch):
    _, _, service, _, _ = _setup_clients(tmp_path)

    async def scenario():
        server = StaticPreviewServer(service)
        service._port_provider = lambda: server.port
        await server.start()
        policy = BrowserNetworkPolicy("run-a", service.allows_run_asset)
        proxy = BrowserNetworkProxy(policy)
        public_hits = []

        async def redirect(reader, writer):
            try:
                with suppress(asyncio.IncompleteReadError, ConnectionResetError):
                    public_hits.append(await reader.readuntil(b"\r\n\r\n"))
                    writer.write(b"HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:9000/private\r\n"
                                 b"Content-Length: 0\r\nConnection: close\r\n\r\n")
                    await writer.drain()
            finally:
                writer.close()

        origin = await asyncio.start_server(redirect, "127.0.0.1", 0)
        try:
            mine = await service.create_mount(directory_request(), owner_run_id="run-a")
            other = await service.create_mount(directory_request(), owner_run_id="run-b")
            uri = (await proxy.start())["proxy"]["server"]
            loop = asyncio.get_running_loop()
            resolver = loop.getaddrinfo
            connect = asyncio.open_connection
            checked_connections = []

            async def resolve(host, port, **kwargs):
                if host in ("public.test", "mixed.test"):
                    addresses = ["93.184.216.34"] if host == "public.test" else ["93.184.216.34", "127.0.0.1"]
                    return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, port)) for ip in addresses]
                return await resolver(host, port, **kwargs)

            async def open_pinned(host, port, **kwargs):
                if host == "93.184.216.34":
                    checked_connections.append((host, port, kwargs.get("flags")))
                    return await connect("127.0.0.1", origin.sockets[0].getsockname()[1])
                return await connect(host, port, **kwargs)

            monkeypatch.setattr(loop, "getaddrinfo", resolve)
            monkeypatch.setattr(asyncio, "open_connection", open_pinned)
            await policy.check_navigation("about:blank")
            assert await policy.destination("https://public.test:8443", "GET") == ("93.184.216.34", 8443)
            for url in ("about:blank#test", "file:///tmp/index.html", "ftp://public.test",
                        "http://mixed.test", "http://[::1]", "http://2130706433", "http://224.0.0.1"):
                with pytest.raises(ValueError):
                    await policy.check_navigation(url)
            async with httpx.AsyncClient(proxy=uri, trust_env=False, follow_redirects=True) as client:
                assert (await client.get(mine.preview_url)).status_code == 200
                assert (await client.head(mine.preview_url)).status_code == 200
                assert (await client.get(urljoin(mine.preview_url, "sub/data.json"))).json() == {"items": [1, 2]}
                assert (await client.post(mine.preview_url)).status_code == 403
                assert (await client.get(other.preview_url)).status_code == 403
                assert (await client.get("http://public.test/start")).status_code == 403
                assert checked_connections == [("93.184.216.34", 80, socket.AI_NUMERICHOST)]
                assert b"host: public.test\r\n" in public_hits[0].lower()
                with pytest.raises(httpx.ProxyError):
                    await client.get(mine.preview_url.replace("http:", "https:"))
                assert service.release_run_mounts("run-a") == 1
                assert (await client.get(mine.preview_url)).status_code == 403

            address = urlsplit(uri)
            reader, writer = await asyncio.open_connection(address.hostname, address.port)
            try:
                writer.write(b"CONNECT public.test:443 HTTP/1.1\r\nHost: public.test:443\r\n\r\n")
                await writer.drain()
                tunnel = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), timeout=2)
                assert tunnel.startswith(b"HTTP/1.1 200")
                assert checked_connections[-1] == ("93.184.216.34", 443, socket.AI_NUMERICHOST)

                # 保留打开的隧道，验证关闭代理会同时中断活动连接。
                await asyncio.wait_for(proxy.close(), timeout=2)
                with suppress(ConnectionResetError):
                    assert not await reader.read()
            finally:
                writer.close()
        finally:
            origin.close()
            await origin.wait_closed()
            await proxy.close()
            await server.stop()

    asyncio.run(scenario())


@pytest.mark.skipif(os.environ.get("RAY_TEST_BROWSER") != "1", reason="显式启用受控 Chromium")
def test_real_browser_preview_interaction_and_network_boundary(tmp_path):
    _, _, service, folder, _ = _setup_clients(tmp_path)
    site = folder / "site"
    (site / "表单.html").write_text('''<!doctype html>
        <label>姓名<input id="name"></label><button>保存</button>
        <p id="state">尚未保存</p><script src="form.js"></script>''')
    (site / "form.js").write_text('''
        const state = document.querySelector('#state');
        state.textContent = localStorage.getItem('name') || state.textContent;
        document.querySelector('button').onclick = () => {
            const name = document.querySelector('#name').value;
            state.textContent = name;
            localStorage.setItem('name', name);
        };
    ''')
    (site / "worker.js").write_text("self.onfetch = () => {};")
    paths = [site / "表单.html", site / "form.js", site / "worker.js"]
    fingerprint = [hashlib.sha256(path.read_bytes()).digest() for path in paths]
    component_root = Path(os.environ.get(
        "RAY_TEST_COMPONENTS",
        str(Path.home() / "Library/Application Support/com.rayagent.desktop/dev-core/components"),
    ))
    if not component_root.is_dir() or not (components := LocalRuntimeComponents(component_root)).current(BROWSER_ID):
        pytest.skip("本机受控 Chromium 未安装")

    async def scenario():
        server = StaticPreviewServer(service)
        service._port_provider = lambda: server.port
        await server.start()
        hits = []

        async def private_server(reader, writer):
            hits.append(await reader.readuntil(b"\r\n\r\n"))
            writer.write(b"HTTP/1.1 200 OK\r\nContent-Length: 7\r\nConnection: close\r\n\r\nprivate")
            await writer.drain()
            writer.close()

        core = await asyncio.start_server(private_server, "127.0.0.1", 0)
        local = await asyncio.start_server(private_server, "127.0.0.1", 0)
        core_url = f"http://127.0.0.1:{core.sockets[0].getsockname()[1]}/api/runs"
        local_url = f"http://127.0.0.1:{local.sockets[0].getsockname()[1]}/"
        policy = BrowserNetworkPolicy("run-a", service.allows_run_asset)
        browser = DeferredBrowserSession(LocalBrowserSession(
            components, tmp_path / "profiles", network_policy=policy,
        ), BrowserProfile(session_id="s1"))
        try:
            request = directory_request().model_copy(update={"entry_path": "表单.html"})
            mine = await service.create_mount(request, owner_run_id="run-a")
            other = await service.create_mount(request, owner_run_id="run-b")
            ui = await service.create_mount(request)
            expired = await service.create_mount(request, owner_run_id="run-a")
            service._mounts[expired.mount_token] = replace(service._mounts[expired.mount_token], expires_mono=0)
            await browser.ensure_ready()
            await browser.configure_viewports("run-a", {}, AsyncMock())
            result = await browser.navigate(mine.preview_url, observe="both")
            assert result.success, result.message
            assert "尚未保存" in result.data["content"]
            assert result.data["url"] == mine.preview_url
            tab = result.data["tab_id"]
            field, _ = result.data["interactive_elements"]
            assert (await browser.input("Ray", ref=field["ref"], tab_id=tab)).success
            after_input = await browser.view_page(mode="both", tab_id=tab)
            _, button = after_input.data["interactive_elements"]
            saved = await browser.click(ref=button["ref"], tab_id=tab, observe="text")
            assert saved.success and "Ray" in saved.data["content"]
            desktop = (await browser.console_exec("innerWidth", tab_id=tab)).data["result"]
            mobile = await browser.set_viewport(tab, 390, 844)
            assert mobile.success and mobile.data["innerWidth"] == 390
            refreshed = await browser.navigate(mine.preview_url, observe="text", tab_id=tab)
            assert refreshed.success and "Ray" in refreshed.data["content"]
            restored = await browser.set_viewport(tab, restore=True)
            assert restored.success and restored.data["innerWidth"] == desktop
            assert [hashlib.sha256(path.read_bytes()).digest() for path in paths] == fingerprint
            for target in (other.preview_url, ui.preview_url, expired.preview_url, core_url, local_url):
                assert not (await browser.navigate(target)).success
                assert not (await browser.restart(target)).success
            assert (await browser.restart(mine.preview_url)).success
            page = (await browser.session.browser()).page
            await page.evaluate("navigator.serviceWorker.register('worker.js').catch(() => null)")
            assert not page.context.service_workers

            # 通过无 CSP 的空白页发起请求，验证出口约束独立于静态页的 CSP。
            probe = await page.context.new_page()
            denied_urls = [other.preview_url, expired.preview_url, ui.preview_url, core_url, local_url]
            for target in denied_urls:
                denied = await probe.goto(target)
                assert denied.status == 403 and denied.headers["x-rayagent-network-blocked"] == "1"
            await probe.goto("about:blank")
            for script in (
                """url => { const frame = document.createElement('iframe');
                            frame.src = url; document.body.append(frame); }""",
                """url => { const image = new Image(); image.src = url; document.body.append(image); }""",
                """url => { window.open(url); }""",
            ):
                async with page.context.expect_event("response", predicate=lambda response: response.url == local_url) as event:
                    await probe.evaluate(script, local_url)
                assert (await event.value).status == 403
            websocket = await probe.evaluate("""url => new Promise(resolve => {
                const socket = new WebSocket(url);
                socket.onopen = () => resolve(true);
                socket.onerror = () => resolve(false);
            })""", local_url.replace("http:", "ws:"))
            assert not websocket
            second = LocalBrowserSession(
                components, tmp_path / "profiles", network_policy=BrowserNetworkPolicy("run-b", service.allows_run_asset),
            )
            try:
                await second.start(BrowserProfile(session_id="s1"))
                isolated = await (await second.browser()).navigate(other.preview_url)
                assert isolated.success and "尚未保存" in isolated.data["content"]
            finally:
                await second.stop()
            await browser.session._network_proxy.close()
            with pytest.raises(PlaywrightError):
                await probe.goto(local_url)
            assert not hits
        finally:
            await browser.stop()
            core.close()
            local.close()
            await core.wait_closed()
            await local.wait_closed()
            await server.stop()

    asyncio.run(scenario())
