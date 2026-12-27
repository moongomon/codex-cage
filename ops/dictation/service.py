"""Offline inference behind an authenticated reverse proxy on a private network."""
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

RATE = 16000
MAX_BYTES = 60 * RATE * 2
LANGUAGES = {"zh-CN": "zh", "zh-TW": "zh", "en-US": "en"}


class Recognizer:
    def __init__(self, directory):
        import numpy
        import sherpa_onnx
        from opencc import OpenCC

        self.np = numpy
        self.traditional = OpenCC("s2t")
        config = sherpa_onnx.VadModelConfig()
        config.silero_vad.model = f"{directory}/silero_vad.onnx"
        config.silero_vad.min_speech_duration = 0.12
        config.silero_vad.threshold = 0.45
        self.vad = sherpa_onnx.VoiceActivityDetector(config, buffer_size_in_seconds=65)
        self.models = {
            lang: sherpa_onnx.OfflineRecognizer.from_sense_voice(
                model=f"{directory}/model.int8.onnx", tokens=f"{directory}/tokens.txt",
                language=lang, num_threads=3, use_itn=True,
            ) for lang in ("zh", "en")
        }

    def __call__(self, raw, language):
        samples = self.np.frombuffer(raw, dtype="<i2").astype("float32") / 32768.0
        if self.np.max(self.np.abs(samples)) < 0.003:
            return ""
        # Peaks alone also admit clicks and constant noise. Check for speech
        # without trimming soft syllables. Inference is serialized per server.
        try:
            self.vad.accept_waveform(samples)
            self.vad.flush()
            if self.vad.empty():
                return ""
        finally:
            self.vad.reset()
        model = self.models[LANGUAGES[language]]
        stream = model.create_stream()
        stream.accept_waveform(RATE, samples)
        model.decode_stream(stream)
        text = stream.result.text.strip()
        return self.traditional.convert(text) if language == "zh-TW" else text


class Handler(BaseHTTPRequestHandler):
    timeout = 10

    def log_message(self, *args):
        pass

    def reply(self, status, payload=None):
        body = json.dumps(payload).encode() if payload is not None else b""
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if body:
            self.wfile.write(body)

    def do_GET(self):
        self.reply(204 if self.path == "/health" else 404)

    def do_POST(self):
        if self.path != "/api/dictation":
            return self.reply(404)
        lang = self.headers.get("X-Cage-Language")
        if (self.headers.get("Content-Type") != "application/octet-stream"
                or lang not in LANGUAGES or "Transfer-Encoding" in self.headers):
            return self.reply(415)
        size = self.headers.get("Content-Length", "")
        if not size.isascii() or not size.isdecimal() or len(size) > 8:
            return self.reply(400)
        size = int(size)
        if size > MAX_BYTES:
            return self.reply(413)
        if size < RATE * 2 // 5 or size % 2:
            return self.reply(400)
        raw = self.rfile.read(size)
        if len(raw) != size:
            return self.reply(400)
        if not self.server.inference.acquire(timeout=4):
            return self.reply(503)
        try:
            text = self.server.recognize(raw, lang)
        except Exception:
            return self.reply(503)
        finally:
            self.server.inference.release()
        self.reply(200, {"text": text})


class Server(ThreadingHTTPServer):
    def __init__(self, address, recognize):
        self.recognize = recognize
        self.inference = threading.Lock()
        self.slots = threading.BoundedSemaphore(6)
        super().__init__(address, Handler)

    def process_request(self, request, client_address):
        if not self.slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except Exception:
            self.slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.slots.release()

    def handle_error(self, request, client_address):
        # No request details, client addresses or exception data in logs.
        pass


if __name__ == "__main__":
    with Server(("", 8090), Recognizer("/model")) as server:
        server.serve_forever()
