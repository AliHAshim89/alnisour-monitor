"""
Runs Al-Nisour Monitor as a WSGI web app (PythonAnywhere, the free website).
The same request code as server.py is used; only the way requests come in is different.
Web apps there cannot keep a background loop running, so the checks run during requests:
whenever a page, the Android app or agent.bat asks something and the last check is older
than the poll interval, one check is done first.
"""
import email.message
import io
import os
import threading
import time

os.environ.setdefault("NETMONITOR_ROLE", "server")

import server     # noqa: E402  (sets up the database, monitor, logins ...)
from http.server import BaseHTTPRequestHandler     # noqa: E402

poll_lock = threading.Lock()


def poll_if_due():
    cfg = server.monitor.config
    interval = cfg.get("demo_poll_interval_seconds", 5) if cfg.get("demo_mode") else cfg.get("poll_interval_seconds", 30)
    if time.time() - (server.monitor.last_poll or 0) < interval or not poll_lock.acquire(blocking=False):
        return
    try:
        server.monitor.poll_once()
        if server.monitor.last_poll is None or server.monitor.config.get("paused"):
            server.monitor.last_poll = time.time()      # paused: still wait a full interval before looking again
    except Exception as e:
        print("Poll error:", e)
    finally:
        poll_lock.release()


class WsgiHandler(server.Handler):
    """server.Handler without a socket: the answer is collected and handed to WSGI."""

    def __init__(self, environ):
        query = environ.get("QUERY_STRING", "")
        self.path = environ.get("PATH_INFO", "/") + ("?" + query if query else "")
        self.command = environ["REQUEST_METHOD"]
        self.request_version = "HTTP/1.1"
        self.headers = email.message.Message()
        for k, v in environ.items():
            if k.startswith("HTTP_"):
                self.headers[k[5:].replace("_", "-").title()] = v
        for k in ("CONTENT_TYPE", "CONTENT_LENGTH"):
            if environ.get(k):
                self.headers[k.replace("_", "-").title()] = environ[k]
        self.rfile = environ["wsgi.input"]
        self.wfile = io.BytesIO()
        self.client_address = (environ.get("REMOTE_ADDR", ""), 0)
        self.status, self.out_headers = 200, []

    def send_response(self, code, message=None):
        self.status = code

    def send_header(self, keyword, value):
        self.out_headers.append((keyword, str(value)))

    def end_headers(self):
        pass


def application(environ, start_response):
    poll_if_due()
    h = WsgiHandler(environ)
    method = getattr(h, "do_" + h.command, None)
    if method is None:
        start_response("405 Method Not Allowed", [("Content-Length", "0")])
        return [b""]
    method()
    if environ.get("PATH_INFO") == "/api/agent/push" and h.status == 200:
        server.monitor.last_poll = 0        # fresh real-device data: check right away
        poll_if_due()
    reason = BaseHTTPRequestHandler.responses.get(h.status, ("",))[0]
    start_response(f"{h.status} {reason}", h.out_headers)
    return [h.wfile.getvalue()]
