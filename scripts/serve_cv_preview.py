"""Serve the local screenshot CV preview and its image-to-JSON endpoint."""

import argparse
import json
import math
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from PIL import Image
from recognize_screenshot import Config, UnsupportedScreenshot, WEIGHTS, load_detector, recognize


PAGE = Path(__file__).with_name("cv_preview.html")
MAX_IMAGE_BYTES = 20 * 1024 * 1024


class PreviewHandler(BaseHTTPRequestHandler):
    def send_body(self, status, content_type, body):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def send_json(self, status, data):
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_body(status, "application/json; charset=utf-8", body)

    def do_GET(self):
        if urlsplit(self.path).path == "/":
            self.send_body(200, "text/html; charset=utf-8", PAGE.read_bytes())
        else:
            self.send_json(404, {"error": "找不到页面。"})

    def do_POST(self):
        target = urlsplit(self.path)
        if target.path != "/api/recognize":
            self.send_json(404, {"error": "找不到识别接口。"})
            return

        params = parse_qs(target.query)
        scene = params.get("scene", ["auto"])[0]
        try:
            length = int(self.headers.get("Content-Length", "0"))
            confidence = float(params["conf"][0]) if "conf" in params else None
            slot_conf = float(params["slot_conf"][0]) if "slot_conf" in params else None
        except ValueError:
            self.send_json(400, {"error": "图片长度或置信度格式无效。"})
            return
        if scene not in {"auto", "battle", "report"} or any(
            value is not None and (not math.isfinite(value) or not 0 <= value <= 1)
            for value in (confidence, slot_conf)
        ):
            self.send_json(400, {"error": "场景或置信度无效。"})
            return
        if length < 1 or length > MAX_IMAGE_BYTES:
            self.send_json(413, {"error": "请选择大小在 20 MB 以内的图片。"})
            return

        try:
            with Image.open(BytesIO(self.rfile.read(length))) as source:
                if source.width * source.height > 25_000_000:
                    self.send_json(413, {"error": "图片超过 2500 万像素。"})
                    return
                source.load()
                with self.server.inference_lock:
                    config = Config(scene=scene, detection_conf=confidence, slot_conf=slot_conf)
                    result = recognize(source, self.server.model, config)
        except UnsupportedScreenshot as error:
            self.send_json(422, {"error": str(error)})
            return
        except (OSError, Image.DecompressionBombError):
            self.send_json(400, {"error": "无法读取图片。请尝试 PNG、JPEG 或 WebP。"})
            return
        except Exception as error:
            self.log_error("recognition failed: %s", error)
            self.send_json(500, {"error": "识别失败，请查看本地服务日志。"})
            return
        self.send_json(200, result)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8774)
    parser.add_argument("--weights", type=Path, default=WEIGHTS, help="Override the default shared detector.")
    args = parser.parse_args()
    with ThreadingHTTPServer(("127.0.0.1", args.port), PreviewHandler) as server:
        server.model = load_detector(args.weights)
        server.inference_lock = threading.Lock()
        print(f"CV preview ready at http://127.0.0.1:{args.port}/", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
