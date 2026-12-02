"""受管 Chromium 的按运行出站策略与本地 HTTP 代理。"""
from __future__ import annotations

import asyncio
import ipaddress
import socket
from contextlib import suppress
from typing import Callable
from urllib.parse import urlsplit

import h11

from app.infrastructure.external.web.public_page import is_public

# Chromium 默认绕过环回代理。这里覆盖默认规则，并关闭非代理的 UDP 路径。
_CHROMIUM_ARGS = (
    "--proxy-bypass-list=<-loopback>",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    "--disable-quic",
    "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
)
_TIMEOUT = 15
_CHUNK = 64 * 1024
_IPV6_TRANSITION = tuple(map(ipaddress.ip_network, ("64:ff9b::/96", "64:ff9b:1::/48", "2002::/16", "2001::/32")))
_HOP_HEADERS = {b"connection", b"keep-alive", b"proxy-connection", b"proxy-authorization",
                b"proxy-authenticate", b"te", b"trailer", b"upgrade", b"transfer-encoding"}


class BrowserNetworkPolicy:
    def __init__(self, run_id: str, allows_run_asset: Callable[[str, str, str], bool] | None = None):
        self.run_id = run_id
        self._allows_run_asset = allows_run_asset

    async def check_navigation(self, url: str) -> None:
        if url != "about:blank":
            await self.destination(url, "GET")

    async def destination(self, url: str, method: str, *, tunnel: bool = False) -> tuple[str, int]:
        if any(ord(char) <= 32 or ord(char) == 127 for char in url) or "\\" in url:
            raise ValueError("浏览器地址含无效字符")
        parts = urlsplit(url)
        host = parts.hostname
        if parts.scheme not in ("http", "https") or not host or "@" in parts.netloc:
            raise ValueError("只允许无认证信息的公开 HTTP(S) 地址及本轮静态预览")
        port = parts.port
        if (not tunnel and port is not None and self._allows_run_asset is not None
                and self._allows_run_asset(self.run_id, url, method)):
            return "127.0.0.1", port

        port = port if port is not None else (443 if parts.scheme == "https" else 80)
        if port == 0:
            raise ValueError("浏览器地址端口无效")
        async with asyncio.timeout(_TIMEOUT):
            records = await asyncio.get_running_loop().getaddrinfo(host, port, type=socket.SOCK_STREAM)
        addresses = list(dict.fromkeys(record[4][0] for record in records))
        if not addresses or any(not _public_ip(address) for address in addresses):
            raise ValueError("浏览器拒绝访问非公开地址")
        return addresses[0], port


def _public_ip(address: str) -> bool:
    ip = ipaddress.ip_address(address)
    return (is_public(address) and not ip.is_multicast and not ip.is_reserved
            and not any(ip in network for network in _IPV6_TRANSITION))


async def _read_event(connection: h11.Connection, reader: asyncio.StreamReader):
    while (event := connection.next_event()) is h11.NEED_DATA:
        async with asyncio.timeout(_TIMEOUT):
            connection.receive_data(await reader.read(_CHUNK))
    return event


async def _relay(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
    while data := await reader.read(_CHUNK):
        writer.write(data)
        await writer.drain()


class BrowserNetworkProxy:
    """每个 HTTP 请求重查目标。CONNECT 只隧穿到已核对的公开 IP。"""

    def __init__(self, policy: BrowserNetworkPolicy):
        self.policy = policy
        self._server: asyncio.Server | None = None
        self._connections: set[asyncio.Task] = set()

    async def start(self) -> dict:
        self._server = await asyncio.start_server(self._accept, "127.0.0.1", 0)
        port = self._server.sockets[0].getsockname()[1]
        return {
            "proxy": {"server": f"http://127.0.0.1:{port}"},
            "args": list(_CHROMIUM_ARGS),
            "service_workers": "block",
        }

    async def close(self) -> None:
        server, self._server = self._server, None
        if server is not None:
            server.close()
        connections = tuple(self._connections)
        for task in connections:
            task.cancel()
        await asyncio.gather(*connections, return_exceptions=True)
        if server is not None:
            await server.wait_closed()

    def _accept(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        if self._server is None or not self._server.is_serving():
            writer.close()
            return
        task = asyncio.create_task(self._serve(reader, writer))
        self._connections.add(task)
        task.add_done_callback(self._connections.discard)
        task.add_done_callback(lambda _: writer.close())

    async def _serve(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        incoming = h11.Connection(h11.SERVER)
        upstream = None
        response_started = False
        method = None
        try:
            request = await _read_event(incoming, reader)
            if not isinstance(request, h11.Request):
                return
            method = request.method.decode("ascii")
            target = request.target.decode("ascii")
            tunnel = method == "CONNECT"
            if tunnel:
                authority = urlsplit(f"https://{target}")
                if authority.path or authority.query or authority.fragment or authority.port is None:
                    raise ValueError("无效的 CONNECT 目标")
                url = f"https://{target}"
            else:
                url = target
                if urlsplit(url).scheme != "http":
                    raise ValueError("代理仅接收 HTTP 请求与 CONNECT 隧道")
            address, port = await self.policy.destination(url, method, tunnel=tunnel)
            if address == "127.0.0.1" and any(
                name in {b"transfer-encoding", b"upgrade"} or (name == b"content-length" and value != b"0")
                for name, value in request.headers
            ):
                raise ValueError("静态预览只接受无请求体的 GET/HEAD")
            # DNS 核对和实际连接使用同一个数字地址，避免上游连接重新解析。
            async with asyncio.timeout(_TIMEOUT):
                upstream_reader, upstream = await asyncio.open_connection(address, port, flags=socket.AI_NUMERICHOST)
            if tunnel:
                response_started = True
                writer.write(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                await writer.drain()
                buffered, _ = incoming.trailing_data
                upstream.write(buffered)
                await upstream.drain()
                await self._tunnel(reader, writer, upstream_reader, upstream)
            else:
                await self._send_request(incoming, request, url, reader, upstream)
                response_started = True
                await _relay(upstream_reader, writer)
        except (OSError, ValueError, TimeoutError, h11.ProtocolError):
            if not response_started:
                with suppress(OSError):
                    writer.write(
                        b"HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nContent-Length: 9\r\n"
                        b"X-RayAgent-Network-Blocked: 1\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
                    )
                    if method != "HEAD":
                        writer.write(b"Forbidden")
                    await writer.drain()
        finally:
            if upstream is not None:
                upstream.close()
            writer.close()

    @staticmethod
    async def _send_request(
        incoming: h11.Connection, request: h11.Request, url: str,
        reader: asyncio.StreamReader, upstream: asyncio.StreamWriter,
    ) -> None:
        parts = urlsplit(url)
        path = parts.path or "/"
        if parts.query:
            path += "?" + parts.query
        connection_fields = {
            field.strip().lower()
            for name, value in request.headers if name == b"connection"
            for field in value.split(b",")
        }
        headers = [(name, value) for name, value in request.headers
                   if name not in _HOP_HEADERS | connection_fields | {b"host", b"expect"}]
        if any(name == b"transfer-encoding" for name, _ in request.headers):
            headers.append((b"transfer-encoding", b"chunked"))
        headers += [(b"host", parts.netloc.encode("ascii")), (b"connection", b"close")]
        outgoing = h11.Connection(h11.CLIENT)
        upstream.write(outgoing.send(h11.Request(method=request.method, target=path.encode("ascii"), headers=headers)))
        await upstream.drain()
        while isinstance(event := await _read_event(incoming, reader), h11.Data):
            upstream.write(outgoing.send(h11.Data(data=event.data)))
            await upstream.drain()
        if not isinstance(event, h11.EndOfMessage):
            raise ValueError("代理请求体不完整")
        upstream.write(outgoing.send(h11.EndOfMessage()))
        await upstream.drain()

    @staticmethod
    async def _tunnel(
        reader: asyncio.StreamReader, writer: asyncio.StreamWriter,
        upstream_reader: asyncio.StreamReader, upstream: asyncio.StreamWriter,
    ) -> None:
        pipes = (asyncio.create_task(_relay(reader, upstream)), asyncio.create_task(_relay(upstream_reader, writer)))
        try:
            await asyncio.wait(pipes, return_when=asyncio.FIRST_COMPLETED)
        finally:
            for task in pipes:
                task.cancel()
            await asyncio.gather(*pipes, return_exceptions=True)
