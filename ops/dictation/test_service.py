import http.client
import json
import threading
import unittest

from service import LANGUAGES, MAX_BYTES, Server


class LocalSpeech(unittest.TestCase):
    def setUp(self):
        self.seen = []
        def infer(raw, lang):
            self.seen.append((len(raw), lang))
            if raw[0] == 1:
                raise RuntimeError("private input")
            return "识别文本 0%"
        self.server = Server(("127.0.0.1", 0), infer)
        self.thread = threading.Thread(target=self.server.serve_forever, args=(0.02,))
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.thread.join()
        self.server.server_close()

    def post(self, size, lang="zh-CN", kind="application/octet-stream", fill=0):
        client = http.client.HTTPConnection(*self.server.server_address, timeout=5)
        try:
            client.request("POST", "/api/dictation", bytes([fill])*size if size<=MAX_BYTES else None,
                           {"Content-Length": str(size), "Content-Type": kind, "X-Cage-Language": lang})
            response = client.getresponse()
            self.assertEqual(response.getheader("Cache-Control"), "no-store")
            return response.status, response.read()
        finally:
            client.close()

    def test_protocol(self):
        for size in [0, 6398, 6401, 9001]:
            self.assertEqual(self.post(size)[0], 400)
        for lang, kind in [("fr", "application/octet-stream"), ("zh-TW", "text/plain")]:
            self.assertEqual(self.post(8000, lang, kind)[0], 415)
        self.assertEqual(self.post(MAX_BYTES+2)[0], 413)
        self.assertEqual(self.seen, [])
        for lang in LANGUAGES:
            for size in [6400, MAX_BYTES]:
                status, body = self.post(size, lang)
                self.assertEqual(status, 200)
                self.assertEqual(json.loads(body), {"text": "识别文本 0%"})
                self.assertEqual(self.seen[-1], (size, lang))
        self.assertEqual(len(self.seen), 6)

    def test_failure_does_not_leak_or_block_retry(self):
        self.assertEqual(self.post(6400, fill=1), (503, b""))
        self.assertEqual(self.post(6400, "en-US")[0], 200)
        self.assertEqual(self.seen, [(6400, "zh-CN"), (6400, "en-US")])
