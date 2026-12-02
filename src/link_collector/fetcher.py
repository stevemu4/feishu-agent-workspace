from __future__ import annotations

import logging
import json
import ipaddress
import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
from urllib.parse import urljoin, urlparse

import requests
import trafilatura

from link_collector.models import FetchResult
from link_collector.retry import retry_call

logger = logging.getLogger(__name__)


class PageFetcher:
    def __init__(self, max_fetch_bytes: int = 8 * 1024 * 1024) -> None:
        self.max_fetch_bytes = max_fetch_bytes

    def fetch(self, url: str) -> FetchResult:
        direct_failure = ""

        try:
            self._assert_public_url(url)
        except Exception as exc:
            return FetchResult(
                url=url,
                title=url,
                text="",
                source_platform=self.detect_platform(url),
                status="抓取失败",
                failure_reason=f"链接安全校验失败：{exc}",
            )

        if self.detect_platform(url) == "小红书":
            try:
                xhs_url = self._resolve_xiaohongshu_share_url(url)
                return retry_call(lambda: self._fetch_xiaohongshu_with_opencli(xhs_url), label="OpenCLI 读取小红书", logger=logger)
            except Exception as opencli_error:
                logger.warning("OpenCLI 读取小红书失败，保存为抓取失败：url=%s，原因=%s", url, opencli_error)
                return FetchResult(
                    url=url,
                    title=url,
                    text="",
                    source_platform="小红书",
                    status="抓取失败",
                    failure_reason=str(opencli_error),
                )

        if self.detect_platform(url) == "公众号":
            try:
                return retry_call(lambda: self._fetch_weixin_with_opencli(url), label="OpenCLI 读取公众号", logger=logger)
            except Exception as opencli_error:
                logger.warning("OpenCLI 读取公众号失败，准备使用通用抓取降级：url=%s，原因=%s", url, opencli_error)

        try:
            return retry_call(lambda: self._fetch_with_trafilatura(url), label="直接抓取网页正文", logger=logger)
        except Exception as direct_error:
            direct_failure = str(direct_error)
            logger.warning("直接抓取失败，准备使用 Jina Reader 降级：url=%s，原因=%s", url, direct_error)

        try:
            return retry_call(lambda: self._fetch_with_jina(url), label="Jina Reader 抓取网页正文", logger=logger)
        except Exception as jina_error:
            logger.exception("网页正文抓取最终失败：url=%s", url)
            failure_reason = direct_failure if "微信公众号触发验证页" in direct_failure else str(jina_error)
            return FetchResult(
                url=url,
                title=url,
                text="",
                source_platform=self.detect_platform(url),
                status="抓取失败",
                failure_reason=failure_reason,
            )

    def _fetch_xiaohongshu_with_opencli(self, url: str) -> FetchResult:
        opencli = self._find_opencli()
        env = os.environ.copy()
        agent_reach_bin = "/Users/fiora/.agent-reach-venv/bin"
        opencli_bin = str(Path(opencli).parent)
        env["PATH"] = f"{opencli_bin}:{agent_reach_bin}:{env.get('PATH', '')}"

        completed = subprocess.run(
            [
                opencli,
                "xiaohongshu",
                "note",
                url,
                "--window",
                "background",
                "--keep-tab",
                "false",
                "-f",
                "json",
            ],
            check=True,
            capture_output=True,
            text=True,
            timeout=120,
            env=env,
        )
        if completed.returncode != 0:
            raise RuntimeError(self._summarize_opencli_error(completed.stdout, completed.stderr))
        fields = self._opencli_fields_to_dict(completed.stdout)
        content = fields.get("content", "").strip()
        if not content:
            raise RuntimeError("OpenCLI 未返回小红书正文")

        title = fields.get("title", "").strip() or url
        parts = [
            f"标题：{title}",
            f"作者：{fields.get('author', '').strip()}",
            f"正文：{content}",
            f"标签：{fields.get('tags', '').strip()}",
            f"点赞：{fields.get('likes', '').strip()}",
            f"收藏：{fields.get('collects', '').strip()}",
            f"评论：{fields.get('comments', '').strip()}",
        ]
        text = "\n".join(part for part in parts if not part.endswith("："))
        return FetchResult(
            url=url,
            title=title,
            text=text,
            source_platform="小红书",
            status="成功",
        )

    def _fetch_weixin_with_opencli(self, url: str) -> FetchResult:
        try:
            return self._fetch_opencli_markdown_article(
                ["weixin", "download", "--url", url, "-f", "json"],
                source_platform="公众号",
            )
        except Exception as weixin_error:
            logger.warning("OpenCLI 公众号专用通道失败，准备尝试通用网页通道：url=%s，原因=%s", url, weixin_error)
            return self._fetch_opencli_markdown_article(
                ["web", "read", "--url", url, "-f", "json"],
                source_platform="公众号",
            )

    def _fetch_opencli_markdown_article(self, command: list[str], source_platform: str) -> FetchResult:
        opencli = self._find_opencli()
        env = os.environ.copy()
        agent_reach_bin = "/Users/fiora/.agent-reach-venv/bin"
        opencli_bin = str(Path(opencli).parent)
        env["PATH"] = f"{opencli_bin}:{agent_reach_bin}:{env.get('PATH', '')}"

        with tempfile.TemporaryDirectory(prefix="link-collector-opencli-") as temp_dir:
            completed = subprocess.run(
                [opencli, *command, "--window", "background", "--keep-tab", "false"],
                check=True,
                capture_output=True,
                text=True,
                timeout=180,
                env=env,
                cwd=temp_dir,
            )
            items = self._load_opencli_json(completed.stdout)
            if not items or not isinstance(items[0], dict):
                raise RuntimeError("OpenCLI 未返回文章信息")

            item = items[0]
            if item.get("status") not in {"success", "ok", None, ""}:
                raise RuntimeError(f"OpenCLI 读取失败：{item.get('status')}")

            saved = str(item.get("saved", "")).strip()
            if not saved:
                raise RuntimeError("OpenCLI 未返回正文文件路径")

            saved_path = Path(saved)
            if not saved_path.is_absolute():
                saved_path = Path(temp_dir) / saved_path
            text = saved_path.read_text(encoding="utf-8").strip()
            if len(text) < 80:
                raise RuntimeError("OpenCLI 未返回足够正文")

            title = str(item.get("title", "")).strip() or self._title_from_markdown(text) or command[-3]
            return FetchResult(
                url=command[-3],
                title=title,
                text=text,
                source_platform=source_platform,
                status="成功",
            )

    def _resolve_xiaohongshu_share_url(self, url: str) -> str:
        host = urlparse(url).netloc.lower()
        if "xhslink.com" not in host:
            return url

        _, resolved_url = self._download_public_url(
            url,
            timeout=20,
            max_bytes=512 * 1024,
            user_agent=(
                "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) "
                "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
            ),
        )
        if resolved_url and resolved_url != url:
            logger.info("小红书短链已展开：%s -> %s", url, resolved_url)
            return resolved_url
        raise RuntimeError("小红书短链未返回完整跳转地址")

    def _fetch_with_trafilatura(self, url: str) -> FetchResult:
        downloaded, _ = self._download_public_url(url)
        if not downloaded:
            raise RuntimeError("网页无法访问或没有返回内容")
        if self.detect_platform(url) == "公众号" and self._looks_like_weixin_captcha(
            downloaded.decode("utf-8", errors="ignore")
        ):
            raise RuntimeError("微信公众号触发验证页，未能读取正文")

        metadata = trafilatura.extract_metadata(downloaded)
        text = trafilatura.extract(
            downloaded,
            include_comments=False,
            include_tables=False,
            favor_recall=True,
        )
        if not text or len(text.strip()) < 80:
            raise RuntimeError("未能抽取到足够正文")

        title = getattr(metadata, "title", "") if metadata else ""
        return FetchResult(
            url=url,
            title=title or url,
            text=text.strip(),
            source_platform=self.detect_platform(url),
            status="成功",
        )

    def _fetch_with_jina(self, url: str) -> FetchResult:
        reader_url = f"https://r.jina.ai/{url}"
        downloaded, _ = self._download_public_url(
            reader_url,
            timeout=30,
            user_agent="FeishuLinkCollector/1.0",
        )
        text = downloaded.decode("utf-8", errors="replace").strip()
        if not text or len(text) < 80:
            raise RuntimeError("Jina Reader 未返回足够正文")

        title = self._title_from_jina_text(text) or url
        return FetchResult(
            url=url,
            title=title,
            text=text,
            source_platform=self.detect_platform(url),
            status="成功",
        )

    def _download_public_url(
        self,
        url: str,
        *,
        timeout: int = 30,
        max_bytes: int | None = None,
        user_agent: str = "FeishuLinkCollector/1.0",
    ) -> tuple[bytes, str]:
        limit = max_bytes or self.max_fetch_bytes
        current_url = url
        for _ in range(6):
            self._assert_public_url(current_url)
            response = requests.get(
                current_url,
                allow_redirects=False,
                timeout=timeout,
                headers={"User-Agent": user_agent},
                stream=True,
            )
            try:
                if response.is_redirect or response.is_permanent_redirect:
                    location = response.headers.get("Location")
                    if not location:
                        raise RuntimeError("网页重定向缺少 Location")
                    current_url = urljoin(current_url, location)
                    continue

                response.raise_for_status()
                content_length = response.headers.get("Content-Length")
                if content_length and int(content_length) > limit:
                    raise RuntimeError(f"网页内容超过大小限制（{limit} 字节）")

                chunks: list[bytes] = []
                total = 0
                for chunk in response.iter_content(chunk_size=64 * 1024):
                    if not chunk:
                        continue
                    total += len(chunk)
                    if total > limit:
                        raise RuntimeError(f"网页内容超过大小限制（{limit} 字节）")
                    chunks.append(chunk)
                return b"".join(chunks), current_url
            finally:
                response.close()

        raise RuntimeError("网页重定向次数过多")

    @staticmethod
    def _assert_public_url(url: str) -> None:
        parsed = urlparse(url)
        if parsed.scheme.lower() not in {"http", "https"}:
            raise ValueError("只允许 http/https 链接")
        if not parsed.hostname:
            raise ValueError("链接缺少主机名")
        if parsed.username or parsed.password:
            raise ValueError("链接不能包含用户名或密码")

        hostname = parsed.hostname.rstrip(".").lower()
        if hostname == "localhost" or hostname.endswith(".localhost") or hostname.endswith(".local"):
            raise ValueError("不允许访问本机或局域网地址")

        try:
            addresses = [ipaddress.ip_address(hostname)]
        except ValueError:
            try:
                infos = socket.getaddrinfo(hostname, parsed.port or 443, type=socket.SOCK_STREAM)
            except socket.gaierror as exc:
                raise ValueError("域名无法解析") from exc
            addresses = list({ipaddress.ip_address(info[4][0]) for info in infos})

        if not addresses or any(not address.is_global for address in addresses):
            raise ValueError("不允许访问私网、回环、链路本地或保留地址")

    @staticmethod
    def _looks_like_weixin_captcha(html: str) -> bool:
        markers = [
            "wappoc_appmsgcaptcha",
            "appmsgcaptcha",
            "poc_token",
            "请完成验证",
            "环境异常",
        ]
        return any(marker in html for marker in markers)

    @staticmethod
    def detect_platform(url: str) -> str:
        host = urlparse(url).netloc.lower()
        if "mp.weixin.qq.com" in host:
            return "公众号"
        if "bilibili.com" in host or "b23.tv" in host:
            return "B站"
        if "xiaohongshu.com" in host or "xhslink.com" in host:
            return "小红书"
        if "douyin.com" in host:
            return "抖音"
        return "网页"

    @staticmethod
    def _title_from_jina_text(text: str) -> str:
        for line in text.splitlines():
            clean = line.strip("# ").strip()
            if clean.startswith("Title:"):
                return clean.removeprefix("Title:").strip()
            if clean and len(clean) <= 80:
                return clean
        return ""

    @staticmethod
    def _title_from_markdown(text: str) -> str:
        for line in text.splitlines():
            clean = line.strip()
            if clean.startswith("# "):
                return clean.removeprefix("# ").strip()
        return ""

    @staticmethod
    def _find_opencli() -> str:
        home = Path.home()
        candidates = [
            home / ".agent-reach-venv/bin/opencli",
            home / ".local/bin/opencli",
            home / ".npm-global/bin/opencli",
            Path("/opt/homebrew/bin/opencli"),
            Path("/usr/local/bin/opencli"),
        ]
        for node_opencli in sorted((home / ".local/node").glob("*/bin/opencli")):
            candidates.append(node_opencli)
        for candidate in candidates:
            if candidate.exists():
                return str(candidate)
        found = shutil.which("opencli")
        if found:
            return found
        raise RuntimeError("未找到 opencli，请先安装 Agent Reach 的 opencli/xiaohongshu 渠道")

    @staticmethod
    def _opencli_fields_to_dict(raw_json: str) -> dict[str, str]:
        loaded = PageFetcher._load_opencli_json(raw_json)
        if not isinstance(loaded, list):
            raise RuntimeError("OpenCLI 返回格式不是字段列表")
        result: dict[str, str] = {}
        for item in loaded:
            if not isinstance(item, dict):
                continue
            field = str(item.get("field", "")).strip()
            value = str(item.get("value", "")).strip()
            if field:
                result[field] = value
        return result

    @staticmethod
    def _load_opencli_json(raw_json: str) -> list:
        raw = raw_json.strip()
        try:
            loaded = json.loads(raw)
        except json.JSONDecodeError:
            start = raw.find("[")
            if start < 0:
                raise RuntimeError("OpenCLI 输出中没有 JSON 列表")
            decoder = json.JSONDecoder()
            loaded, _ = decoder.raw_decode(raw[start:])
        if not isinstance(loaded, list):
            raise RuntimeError("OpenCLI 返回格式不是列表")
        return loaded

    @staticmethod
    def _summarize_opencli_error(stdout: str, stderr: str) -> str:
        combined = "\n".join(part.strip() for part in [stdout, stderr] if part and part.strip())
        if "SECURITY_BLOCK" in combined:
            return "小红书触发风控，当前笔记暂时无法浏览。可以稍后重试，或换一个浏览器登录态。"
        if "当前笔记暂时无法浏览" in combined:
            return "小红书提示当前笔记暂时无法浏览。"
        return combined[:500] or "OpenCLI 未返回可用错误信息"
