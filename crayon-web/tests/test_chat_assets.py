"""The chat shell must use the edited sources even with an old static tree."""
import os
from pathlib import Path
import runpy
import shutil
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

from fastapi import APIRouter
from fastapi.testclient import TestClient


class ChatAssetsTest(unittest.TestCase):
    def test_stale_static_cannot_shadow_chat_shell(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            static = root / "static"
            static.mkdir()
            shutil.copyfile(Path(__file__).resolve().parents[1] / "app.py", root / "app.py")
            routes = {"/": "index.html", "/static/index.html": "index.html",
                      "/static/app.js": "app.js", "/static/style.css": "style.css"}
            for name in set(routes.values()):
                (root / name).write_bytes(name.encode())
                (static / name).write_bytes(b"stale")
            (static / "crayon.svg").write_bytes(b"icon")

            # Isolate the web app from credentials, database startup and bots.
            modules = ("llm", "gmail_auth", "keystore", "memory", "telegram_bot",
                       "discord_bot", "twilio_wa", "d360_wa", "voice")
            stubs = {name: Mock(router=APIRouter()) for name in modules}
            with patch.dict(sys.modules, stubs), patch.dict(os.environ, {"NEON_DATABASE_URL": ""}), \
                    patch("threading.Thread.start"):
                app = runpy.run_path(str(root / "app.py"))["app"]

            with TestClient(app) as client:
                for url, name in routes.items():
                    with self.subTest(url=url):
                        response = client.get(url)
                        self.assertEqual(response.status_code, 200)
                        self.assertEqual(response.content, name.encode())
                        self.assertEqual(response.headers["cache-control"], "no-cache")
                        if url.startswith("/static/"):
                            self.assertEqual(client.head(url).status_code, 200)
                self.assertEqual(client.get("/static/crayon.svg").content, b"icon")
                self.assertEqual(client.get("/static/app.py").status_code, 404)
