"""Date context and search mode isolation. No live web requests."""
import asyncio
import os
from pathlib import Path
import runpy
import sys
import unittest
from types import SimpleNamespace
from datetime import datetime, timezone
from unittest.mock import AsyncMock, Mock, patch
from fastapi import APIRouter
import llm


class SearchContext(unittest.TestCase):
    def test_unknown_timezone_uses_utc(self):
        system = llm.to_messages([], "News?", tz="Invalid/Timezone")[0].content
        today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        self.assertIn(today, system)
        self.assertIn("(UTC)", system)

    def test_local_date_and_news_guidance(self):
        from zoneinfo import ZoneInfo
        try:
            zone = ZoneInfo("Asia/Kolkata")
        except KeyError:
            self.skipTest("No IANA time zone data on this platform")
        system = llm.to_messages([], "News?", tz="Asia/Kolkata")[0].content
        self.assertIn(datetime.now(zone).strftime("%Y-%m-%d"), system)
        self.assertIn("direct article link", system)
        self.assertIn("distinct recent stories", system)

    def test_same_query_in_different_modes_uses_different_results(self):
        modules = ("llm", "gmail_auth", "keystore", "memory", "telegram_bot",
                   "discord_bot", "twilio_wa", "d360_wa", "voice")
        stubs = {name: Mock(router=APIRouter()) for name in modules}
        with patch.dict(sys.modules, stubs), patch.dict(os.environ, {"NEON_DATABASE_URL": ""}), \
                patch("threading.Thread.start"):
            handler = runpy.run_path(str(Path(__file__).resolve().parents[1] / "app.py"))["search"]

        def results(q):
            return [{"url": f"https://example.org/{n}", "title": q} for n in range(3)], True

        def query(focus):
            request = SimpleNamespace(headers={}, client=None, json=AsyncMock(return_value={"q": "News", "focus": focus}))
            return asyncio.run(handler(request))["results"][0]["title"]

        stubs["memory"].identity.return_value = ("test", True)
        search = Mock(side_effect=results)
        with patch.dict(handler.__globals__, {"_do_search": search}):
            self.assertEqual(query(""), "News")
            self.assertIn("site:edu", query("academic"))
            self.assertIn("site:youtube.com", query("video"))
            self.assertEqual(query(""), "News")
            self.assertEqual(search.call_count, 3)
