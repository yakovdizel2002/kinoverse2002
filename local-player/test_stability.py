import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

from fastapi.testclient import TestClient
import server
import watch_party
from moderation import Store


class Stability(unittest.TestCase):
    def test_restricted_movie_skips_voice_requests(self):
        from bs4 import BeautifulSoup
        from types import SimpleNamespace

        source = SimpleNamespace(soup=BeautifulSoup(
            '<div id="player"><div class="b-player__restricted"></div></div>', "html.parser"))
        with patch.object(server, "find_title", return_value=source), \
             patch.object(server, "title_payload") as payload, TestClient(server.app) as client:
            response = client.get("/api/stream?title=Restricted")
            self.assertEqual(response.status_code, 404)
            payload.assert_not_called()
        source.soup.select_one("#player").append(source.soup.new_tag("div", id="cdnplayer"))
        self.assertFalse(server.movie_restricted(source))

    def test_source_cooldown(self):
        with patch.object(server.TimedRequests, "retry_at", 0), \
             patch.object(server, "_session") as session, \
             patch.object(server.time, "monotonic", side_effect=[10, 14, 15, 45]):
            call = session.return_value.request
            call.side_effect = [server.requests.Timeout(), "ok"]
            for method in (server.TimedRequests.get, server.TimedRequests.post):
                with self.assertRaises(server.HTTPException) as error:
                    method("https://example.org")
                self.assertEqual(error.exception.status_code, 503)
                self.assertIn("Retry-After", error.exception.headers)
            self.assertEqual(call.call_count, 1)
            self.assertEqual(server.TimedRequests.get("https://example.org"), "ok")

    def test_title_lookup(self):
        class Title:
            ok = True
            type = server.Movie
            names = ["Example"]
            origNames = []
            name = "Example"
            releaseYear = 2020
            translators = {1: {"name": "A"}}

        def search(query):
            time.sleep(.15)
            return [{"title": "Wrong", "url": "wrong"},
                    {"title": "Example", "url": "example-2020"}]

        server._title_cache.clear()
        with patch.object(server, "HdRezkaSearch", return_value=search) as searches, \
             patch.object(server, "HdRezkaApi", return_value=Title()) as pages, \
             TestClient(server.app) as client, ThreadPoolExecutor(8) as pool:
            responses = list(pool.map(lambda _: client.get("/api/title?title=Example&year=2020"), range(8)))
            self.assertTrue(all(r.status_code == 200 for r in responses))
            searches.assert_called_once()
            pages.assert_called_once_with("example-2020")

    def test_race(self):
        calls = []

        class Fake:
            cookies = {}

            def getStream(self, translation):
                calls.append(translation)
                self.cookies["voice"] = translation
                time.sleep({"1": .15, "2": .35, "3": 6.8}[translation])
                assert self.cookies["voice"] == translation
                return translation

        def payload(voice, *args):
            return {"streams": [{"quality": "720", "url": voice + ".mp4"}]}

        info = {"translations": [{"id": str(i)} for i in range(1, 4)]}
        server._stream_cache.clear()
        with patch.object(server, "find_title", return_value=Fake()), \
             patch.object(server, "title_payload", return_value=info), \
             patch.object(server, "stream_payload", payload), \
             patch.object(server, "proxy_video_enabled", return_value=False), \
             TestClient(server.app) as client:
            def read(_):
                r = client.get("/api/stream?title=test&fast=true")
                self.assertEqual(r.status_code, 200, r.text)
                return r.json()

            start = time.monotonic()
            with ThreadPoolExecutor(12) as pool:
                results = list(pool.map(read, range(12)))
            self.assertLess(time.monotonic() - start, 1.5)
            self.assertTrue(all(r["streamUrl"] == "1.mp4" for r in results))
            time.sleep(6.2)
            result = read(0)
            self.assertCountEqual(calls, ["1", "2", "3"])
            self.assertEqual(len(result["mirrors"]), 2)
            self.assertEqual(result["translation"], result["mirrors"][0]["translation"])
            self.assertEqual(result["streamUrl"], result["streams"][0]["url"])

    def test_episode_voice_filter_and_fallback(self):
        calls = []

        class Fake:
            type = server.TVSeries
            url = "https://example.test/series"
            name = "Test"
            translators = {n: {"name": str(n)} for n in (1, 2, 3, 4)}

            @property
            def seriesInfo(self):
                key = next(iter(self.translators))
                if key == 4:
                    raise ValueError("Malformed response")
                return {key: {"episodes": {1: {2 if key == 1 else 1: "episode"}}}}

            def getStream(self, *args, translation):
                calls.append(translation)
                if translation == "2":
                    raise server.requests.HTTPError("503")
                return translation

        def payload(voice, *args):
            return {"streams": [{"quality": "720p", "url": voice + ".mp4"}]}

        server._stream_cache.clear()
        with patch.object(server, "find_title", return_value=Fake()), \
             patch.object(server, "stream_payload", payload), TestClient(server.app) as client:
            info = client.get("/api/title?title=test&serial=true").json()
            self.assertEqual(info["seasons"][0]["voices"]["1"], ["2", "3"])
            for voice in ["1", "2"]:
                res = client.get("/api/stream?title=test&serial=true&season=1&episode=1"
                                 "&fast=true&translation=" + voice)
                self.assertEqual(res.status_code, 200, res.text)
                self.assertEqual(res.json()["translation"], "3")
            self.assertNotIn("1", calls)

    def test_bounded_media_range(self):
        import httpx
        calls = []

        def upstream(request):
            calls.append(request.headers["range"])
            return httpx.Response(206, content=b"x", headers={"Content-Range": "bytes 0-0/1"})

        proxy = httpx.AsyncClient(transport=httpx.MockTransport(upstream))
        with patch.object(server, "_video_client", proxy), \
             patch.object(server, "get_video_url", return_value="https://example.test/test.mp4"), \
             TestClient(server.app) as client:
            for header in ["bytes=0-", "bytes=42-", "bytes=10-20", "bytes=-50"]:
                response = client.get("/api/video/test.mp4", headers={"range": header})
                self.assertEqual(response.status_code, 206)
        self.assertEqual(calls, ["bytes=0-4194303", "bytes=42-4194345", "bytes=10-20", "bytes=-50"])

    def test_reviews(self):
        with tempfile.TemporaryDirectory() as tmp, \
             patch.object(watch_party, "store", Store(tmp + "/moderation.sqlite3")), \
             patch.object(watch_party, "_GUEST_REVIEWS_FILE", tmp + "/reviews.json"), \
             patch.object(watch_party, "_guest_reviews", []), \
             patch.object(watch_party, "_review_ips", {}), TestClient(server.app) as client:
            def send(body):
                return client.post("/api/party/reviews", json={"body":body, "film":"m1"}).status_code
            self.assertEqual(send("Good movie"), 200)
            self.assertEqual(send("Another"), 429)
            watch_party._review_ips.clear()
            self.assertEqual(send("GOOD   MOVIE"), 409)
            self.assertEqual(len(watch_party._load_guest_reviews()), 1)


if __name__ == "__main__":
    unittest.main()
