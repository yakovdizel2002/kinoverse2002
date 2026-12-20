import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

from fastapi.testclient import TestClient
import server
import watch_party


class Stability(unittest.TestCase):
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

    def test_reviews(self):
        with tempfile.TemporaryDirectory() as tmp, \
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
