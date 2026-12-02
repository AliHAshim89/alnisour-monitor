"""
Start the program:   python server.py
Then open:           http://127.0.0.1:8080
"""
import base64
import hmac
import json
import mimetypes
import os
import re
import secrets
import socket
import threading
import time
import urllib.parse
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import addons
import alerts
import builder
import cloud
import extras
from auth import Auth
from db import Database
from face import FaceWatcher
from tunnel import Tunnel
from monitor import Monitor

BASE = os.path.dirname(os.path.abspath(__file__))
STATIC = os.path.join(BASE, "static")

os.makedirs(os.path.join(BASE, "data"), exist_ok=True)
cloud.apply_env(os.path.join(BASE, "config.json"))      # website only: passwords and keys from its secrets
db = Database(os.path.join(BASE, "data", "netmonitor.db"))
monitor = Monitor(os.path.join(BASE, "config.json"), db)
if cloud.ROLE == "server":
    monitor.inbox = cloud.Inbox()
auth = Auth(monitor)
face = FaceWatcher(BASE, db, lambda: monitor.config)
monitor.face = face
tunnel = Tunnel(BASE, monitor, monitor.config.get("web_port", 8080),
                fixed_url=monitor.config.get("public_url") if cloud.ROLE == "server" else None)
addons.setup(monitor, db, tunnel)
failed_logins = {}      # ip ->[times of wrong passwords], to stop password guessing from the internet
# Windows takes file types from the registry, where .js is sometimes "text/plain": set the right ones here
for _ext, _type in ((".js", "text/javascript"), (".css", "text/css"), (".json", "application/json"),
                    (".svg", "image/svg+xml"), (".mp4", "video/mp4"), (".png", "image/png"), (".ico", "image/x-icon")):
    mimetypes.add_type(_type, _ext)

# files anyone can open without logging in (the login page needs them)
PUBLIC = {"/login.html", "/style.css", "/logo-64.png", "/logo-128.png", "/logo-180.png", "/logo-192.png",
          "/logo-512.png", "/logo.jpg", "/logo.ico", "/manifest.json", "/sw.js", "/i18n.js", "/addons-i18n.js"}


def secrets_token():
    return secrets.token_hex(6)


def describe_device(ua):
    """'Android phone · Chrome' from a browser's User-Agent text."""
    system = ("iPhone" if "iPhone" in ua else "iPad" if "iPad" in ua else
              "Android phone" if "Android" in ua and "Mobile" in ua else "Android tablet" if "Android" in ua else
              "Windows PC" if "Windows" in ua else "Mac" if "Macintosh" in ua else "Linux PC" if "Linux" in ua else "Unknown device")
    browser = ("Edge" if "Edg/" in ua else "Samsung Internet" if "SamsungBrowser" in ua else "Opera" if "OPR/" in ua else
               "Chrome" if "Chrome/" in ua else "Firefox" if "Firefox/" in ua else "Safari" if "Safari/" in ua else "")
    return f"{system} · {browser}" if browser else system


APP_DIR = os.path.join(os.path.dirname(BASE), "android")    # D:\claude\android
if not os.path.isdir(APP_DIR):      # website: deploy_online.py puts the newest APK in ./android
    APP_DIR = os.path.join(BASE, "android")


def latest_app():
    """The newest Android APK, for in-app updates: {versionCode, versionName, file, notes}.
    The Android build writes version.json in APP_DIR on each build:
        {"versionCode": 8, "versionName": "2.6", "file": "Al-Nisour-Monitor-v2.6.apk", "notes": "..."}
    Without it, the highest Al-Nisour-Monitor-v<ver>.apk is used with versionCode 0 (so phones never
    treat it as newer, because its real versionCode is unknown)."""
    info_file = os.path.join(APP_DIR, "version.json")
    if os.path.isfile(info_file):
        try:
            with open(info_file, encoding="utf-8-sig") as f:
                info = json.load(f)
            apk = os.path.join(APP_DIR, os.path.basename(info.get("file", "")))
            if os.path.isfile(apk):
                return {"versionCode": int(info["versionCode"]), "versionName": str(info["versionName"]),
                        "file": apk, "notes": info.get("notes", "")}
        except (ValueError, KeyError, OSError):
            pass
    best, best_ver = None, None
    for name in os.listdir(APP_DIR) if os.path.isdir(APP_DIR) else []:
        m = re.fullmatch(r"Al-Nisour-Monitor-v(\d+(?:\.\d+)*)\.apk", name, re.I)
        if m:
            ver = tuple(int(x) for x in m.group(1).split("."))
            if best_ver is None or ver > best_ver:
                best_ver = ver
                best = {"versionCode": 0, "versionName": m.group(1), "file": os.path.join(APP_DIR, name), "notes": ""}
    return best


class Handler(BaseHTTPRequestHandler):
    def send_json(self, data, code=200, headers=None):
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def redirect(self, location):
        self.send_response(302)
        self.send_header("Location", location)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def token(self):
        c = SimpleCookie(self.headers.get("Cookie", ""))
        return c["session"].value if "session" in c else None

    def safely(self, handler):
        """A bad value in a request (e.g. ?limit=abc) gets an error answer instead of a dropped connection."""
        try:
            handler()
        except (ValueError, TypeError, KeyError, AttributeError) as e:
            self.send_json({"error": f"bad request: {e}"}, 400)
        except (ConnectionError, TimeoutError):
            pass                # the browser went away
        except Exception as e:
            self.send_json({"error": f"server error: {e}"}, 500)

    def do_GET(self):
        self.safely(self.handle_get)

    def do_POST(self):
        self.safely(self.handle_post)

    # ----- GET -----

    def handle_get(self):
        url = urllib.parse.urlparse(self.path)
        q = {k: v[0] for k, v in urllib.parse.parse_qs(url.query).items()}
        path = "/index.html" if url.path in ("", "/") else url.path
        user = auth.user(self.token())

        if path == "/api/public-url":            # the current internet address (no login: the app needs it first)
            st = tunnel.status()
            if not user:            # the bookmark holds the secret alert channel name: logged-in people only
                st.pop("bookmark", None)
            return self.send_json(st)
        # in-app updates for the Android app (no login, so it also works before signing in)
        if path == "/api/app/version":
            app = latest_app()
            if not app:
                return self.send_json({"error": "no app found"}, 404)
            return self.send_json({"versionCode": app["versionCode"], "versionName": app["versionName"],
                                   "url": "/app/latest.apk", "size": os.path.getsize(app["file"]),
                                   "notes": app["notes"]})
        if path == "/app/latest.apk":
            app = latest_app()
            if not app:
                return self.send_json({"error": "no app found"}, 404)
            with open(app["file"], "rb") as f:
                body = f.read()
            self.send_response(200)
            self.send_header("Content-Type", "application/vnd.android.package-archive")
            self.send_header("Content-Disposition", f'attachment; filename="Al-Nisour-Monitor-{app["versionName"]}.apk"')
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            self.wfile.write(body)
            return

        if not path.startswith("/api/"):
            if path in PUBLIC:
                return self.send_static(path)
            if not user:        # after logging in, go back to what was opened (e.g. a device QR label)
                nxt = self.path if self.path not in ("/", "/index.html") else ""
                return self.redirect("/login.html" + ("?next=" + urllib.parse.quote(nxt, safe="") if nxt else ""))
            return self.send_static(path)

        if not user:
            return self.send_json({"error": "login required"}, 401)
        demo = monitor.config.get("demo_mode")
        extra = addons.handle_get(path, q, user)        # fuel cost, 2-step login, QR labels, API docs
        if extra:
            return self.send_json(*extra)

        if path == "/api/me":
            return self.send_json({"username": user["username"], "role": user["role"],
                                   "default_password": auth.is_default_password(user["username"])})
        if path == "/api/status":
            return self.send_json(monitor.snapshot())
        if path == "/api/agent":                 # website: is the PC next to the real devices sending data?
            return self.send_json(monitor.inbox.status() if monitor.inbox else {"connected": None})
        if path == "/api/problems":
            limit = min(int(q.get("limit", "200")), 1000)
            return self.send_json(db.list_problems(demo, q.get("status", "all"), limit))
        if path == "/api/history":
            hours = min(max(float(q.get("hours", "24")), 1), 24 * 31)
            return self.send_json(monitor.history(q.get("device", ""), q.get("metric", "temp"), hours))
        if path == "/api/power":
            return self.send_json(monitor.power_summary(min(int(q.get("days", "7")), 31), q.get("site")))
        if path == "/api/notifications":
            data = monitor.notifications(user["username"], min(int(q.get("limit", "50")), 200))
            data["default_password"] = auth.is_default_password(user["username"])
            return self.send_json(data)
        if path == "/api/faces":
            return self.send_json(face.status())
        if path == "/api/faces/events":
            return self.send_json(db.face_events(min(int(q.get("limit", "50")), 200)))
        if path == "/api/faces/frame" or path.startswith("/api/faces/image/"):
            if path == "/api/faces/frame":
                body = face.frame_jpg
            else:
                p = face.snapshot_path(path.rsplit("/", 1)[-1])
                body = open(p, "rb").read() if p else None
            if not body:
                return self.send_json({"error": "no picture"}, 404)
            self.send_response(200)
            self.send_header("Content-Type", "image/jpeg")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
            return
        if path == "/api/speedtest":
            return self.send_json({"running": monitor.speed.running, "latest": db.latest_speedtests(),
                                   "history": db.speedtests(min(int(q.get("limit", "100")), 1000))})
        if path == "/api/services":
            return self.send_json(monitor.services_status())
        if path == "/api/predictions":
            return self.send_json(monitor.predictions)
        if path == "/api/risk":                  # failure prediction: risk score, time to failure, reasons (AR/EN)
            return self.send_json({"updated": monitor.predictor.updated, "items": monitor.predictor.public()})
        if path == "/api/discover":
            st = dict(monitor.discovery.state)
            st["default_subnet"] = extras.local_subnet()
            return self.send_json(st)
        if path == "/api/sla":
            return self.send_json(monitor.sla())
        if path == "/api/sites":
            return self.send_json(monitor.sites())
        if path == "/api/link-key":              # secret for checking the signed address messages (logged-in app)
            return self.send_json({"key": tunnel.link_key()})
        if path == "/api/pause":
            cfg = monitor.config
            return self.send_json({"paused": bool(cfg.get("paused")), "paused_by": cfg.get("paused_by"),
                                   "paused_at": cfg.get("paused_at")})
        if path == "/api/audit":
            if user["role"] != "admin":
                return self.send_json({"error": "admin only"}, 403)
            return self.send_json(db.list_audit(200))
        if path == "/api/report":
            date = q.get("date") or time.strftime("%Y-%m-%d")
            try:
                return self.send_json(monitor.report(date, min(max(int(q.get("days", "1")), 1), 31)))
            except ValueError:
                return self.send_json({"error": "date must look like 2026-11-30"}, 400)
        if path == "/api/map":
            return self.send_json({"positions": db.map_positions()})
        if path == "/api/logins":
            if user["role"] != "admin":
                return self.send_json({"error": "admin only"}, 403)
            return self.send_json(db.list_logins(100))
        if path == "/api/config":
            if user["role"] != "admin":
                return self.send_json({"error": "admin only"}, 403)
            cfg = monitor.load_config()
            cfg.pop("users", None)     # never send password hashes to the page
            return self.send_json(cfg)
        self.send_json({"error": "not found"}, 404)

    # ----- POST -----

    def handle_post(self):
        url = urllib.parse.urlparse(self.path)
        length = int(self.headers.get("Content-Length", 0))
        try:
            data = json.loads(self.rfile.read(length) or b"{}")
        except ValueError:
            return self.send_json({"error": "invalid JSON"}, 400)
        if not isinstance(data, dict):
            return self.send_json({"error": "invalid JSON"}, 400)

        if url.path == "/api/login":
            ip = self.client_ip()
            now = time.time()
            recent = [t for t in failed_logins.get(ip, []) if now - t < 600]
            if len(recent) >= 5 and not ip.startswith("127."):   # 5 wrong passwords in 10 min: wait (not on this PC)
                return self.send_json({"ok": False, "error": "Too many wrong passwords. Try again in 10 minutes."}, 429)
            username = str(data.get("username", "")).strip()[:40]
            second = addons.login_second_step(self, username, str(data.get("password", "")), data.get("code"))
            if second:                              # 2-step login: the code from the phone is missing or wrong
                if data.get("code"):
                    failed_logins[ip] = recent + [now]
                    self.record_login(username + " (wrong 2-step code)", False)
                    time.sleep(1)
                return self.send_json(*second)
            token, life = auth.login(username, str(data.get("password", "")), bool(data.get("remember", True)))
            self.record_login(username, bool(token))
            if not token:
                failed_logins[ip] = recent + [now]
                time.sleep(1)       # slow down password guessing
                return self.send_json({"ok": False, "error": "Wrong username or password"}, 401)
            failed_logins.pop(ip, None)
            # Lax: still logged in when the link is opened from a notification; Max-Age: "Remember me" (30 days)
            cookie = f"session={token}; HttpOnly; SameSite=Lax; Path=/; Max-Age={int(life)}"
            if cloud.ROLE == "server":      # the website is always https: the cookie never travels unencrypted
                cookie += "; Secure"
            return self.send_json({"ok": True}, headers={"Set-Cookie": cookie})
        if url.path == "/api/logout":
            auth.logout(self.token())
            return self.send_json({"ok": True}, headers={"Set-Cookie": "session=; Max-Age=0; Path=/"})

        if url.path == "/api/agent/push":          # website: agent.py on the PC sends the real devices' data
            if monitor.inbox is None or not cloud.agent_key_ok(self.headers.get("X-Agent-Key", ""), monitor.config):
                return self.send_json({"error": "not allowed"}, 403)
            accepted = monitor.inbox.put(data.get("results"), monitor.config)
            if accepted:
                monitor.wake_event.set()
            return self.send_json({"ok": True, "accepted": accepted})
        extra = addons.handle_open_post(self, url.path, data)     # more agent data (router clients, syslog ...)
        if extra:
            return self.send_json(*extra)
        if url.path.startswith("/api/ack/"):       # "Acknowledge" button in the phone notification
            parts = url.path.split("/")
            if len(parts) == 5 and parts[3].isdigit() and hmac.compare_digest(parts[4], monitor.ack_token(int(parts[3]))):
                monitor.acknowledge(int(parts[3]), "phone")
                return self.send_json({"ok": True})
            return self.send_json({"error": "bad link"}, 403)

        user = auth.user(self.token())
        if not user:
            return self.send_json({"error": "login required"}, 401)
        extra = addons.handle_post(url.path, data, user)
        if extra:
            return self.send_json(*extra)
        if url.path == "/api/notifications/read":   # {"ids": [..]} or {"all": true}
            ids = data.get("ids") or []
            if data.get("all"):
                ids = [i["id"] for i in monitor.notifications(user["username"], 200)["items"]]
            db.mark_read(user["username"], ids)
            return self.send_json({"ok": True})
        if url.path == "/api/assistant":           # {"message", "history": [{"role", "text"}]} -> {"reply"}
            return self.send_json(self.assistant(data))
        if url.path == "/api/speedtest/save":       # a test measured on the viewer's own device and network
            t = extras.SpeedTester.from_client(data, "android" if data.get("source") == "android" else "browser")
            if not t:
                return self.send_json({"ok": False, "error": "unknown kind"}, 400)
            db.add_speedtest(t)
            return self.send_json({"ok": True})
        if url.path == "/api/speedtest/run":
            kind = data.get("kind", "all")
            if kind not in ("all", *extras.SPEED_TARGETS):
                return self.send_json({"ok": False, "error": "unknown kind"})
            if cloud.ROLE == "server":    # on the website a server test would measure the data centre, not your network
                return self.send_json({"ok": False, "started": False,
                                       "error": "On the website the test runs on your own device: update the app or use the browser"})
            started = monitor.speed.run_async(kind)
            return self.send_json({"ok": True, "started": started})
        if url.path == "/api/ack":                 # any logged-in user may acknowledge
            ok = monitor.acknowledge(int(data.get("problem_id", 0)), user["username"])
            return self.send_json({"ok": ok, "error": None if ok else "Already acknowledged or not found"})
        if user["role"] != "admin":
            return self.send_json({"error": "Only the admin can change settings"}, 403)

        if url.path == "/api/config":
            if not isinstance(data.get("devices"), list):
                return self.send_json({"error": "devices list is missing"}, 400)
            old = monitor.load_config()
            data["users"] = old.get("users", [])                      # users are changed separately
            for k in ("maintenance", "paused", "paused_by", "paused_at", "language"):   # changed by their own buttons
                if k in old and k not in data:
                    data[k] = old[k]
            changed = [k for k in sorted(set(old) | set(data)) if k != "users" and old.get(k) != data.get(k)]
            monitor.save_config(data)
            db.audit(user["username"], "changed settings", ", ".join(changed) or "no changes")
            return self.send_json({"ok": True})
        if url.path == "/api/password":
            password = str(data.get("password", ""))
            if len(password) < 8:
                return self.send_json({"ok": False, "error": "Password must be at least 8 characters"})
            ok = auth.set_password(str(data.get("username", "")), password)
            if ok:
                db.audit(user["username"], "changed password", f"for user {data.get('username')}")
            return self.send_json({"ok": ok, "error": None if ok else "No such user"})
        if url.path == "/api/faces/enroll":      # {"name", "image": base64 jpeg (empty = PC webcam), "consent": true}
            if not str(data.get("name", "")).strip():
                return self.send_json({"ok": False, "error": "Write the person's name first (step 1)"})
            if not data.get("consent"):
                return self.send_json({"ok": False, "error": "Tick “This person agrees to save their face” first (step 1)"})
            image = str(data.get("image") or "")
            if not image:                           # take the picture with this PC's webcam
                jpg, err = face.capture_webcam()
                if err:
                    return self.send_json({"ok": False, "error": err})
                image = base64.b64encode(jpg).decode()
            ok, msg = face.enroll(str(data.get("name", "")), image)
            if ok:
                db.audit(user["username"], "face enrolled", str(data.get("name"))[:40])
            # send the picture back when the PC took it, so the page can show what the camera saw
            preview = None if data.get("image") else "data:image/jpeg;base64," + image
            return self.send_json({"ok": ok, "message": msg, "error": None if ok else msg, "preview": preview})
        if url.path == "/api/faces/settings":     # {"enabled": bool, "source"?: "webcam"|"rtsp"} from the cam tab
            cfg = monitor.load_config()
            fa = cfg.setdefault("face_alert", {})
            fa["enabled"] = bool(data.get("enabled"))
            if data.get("source") in ("webcam", "rtsp"):
                fa["source"] = data["source"]
            fa.setdefault("source", "webcam")
            monitor.save_config(cfg)
            monitor.config = cfg
            db.audit(user["username"], "unknown-person alert " + ("on" if fa["enabled"] else "off"), fa["source"])
            return self.send_json({"ok": True, "enabled": fa["enabled"]})
        if url.path == "/api/faces/forget":
            face.forget(str(data.get("name", "")))
            db.audit(user["username"], "face removed", str(data.get("name"))[:40])
            return self.send_json({"ok": True})
        m = re.fullmatch(r"/api/devices/([\w.-]+)/(ping|reboot)", url.path)
        if m:                                    # device commands (admin only)
            return self.send_json(self.device_command(m.group(1), m.group(2), user))
        if url.path == "/api/discover":          # {"subnet": "192.168.88.0/24"} starts a scan
            cfg = monitor.load_config()
            communities = list(dict.fromkeys([d.get("snmp_community") for d in cfg["devices"] if d.get("snmp_community")]
                                             + ["public"]))
            ok, err = monitor.discovery.start(data.get("subnet") or extras.local_subnet(), communities,
                                              [d["ip"] for d in cfg["devices"]])
            if ok:
                db.audit(user["username"], "network scan", data.get("subnet") or extras.local_subnet())
            return self.send_json({"ok": ok, "error": err})
        if url.path == "/api/services":          # {"action": "add", name, url} or {"action": "remove", id}
            cfg = monitor.load_config()
            items = cfg.setdefault("services", list(monitor.DEFAULT_SERVICES))
            if data.get("action") == "remove":
                cfg["services"] = [s for s in items if s["id"] != data.get("id")]
                detail = data.get("id")
            else:
                url_ = str(data.get("url", "")).strip()
                if not re.match(r"https?://", url_):
                    return self.send_json({"ok": False, "error": "The address must start with http:// or https://"})
                name = str(data.get("name") or url_)[:60]
                items.append({"id": secrets_token(), "name": name, "url": url_})
                detail = f"{name} {url_}"
            monitor.save_config(cfg)
            monitor.next_services = 0
            db.audit(user["username"], "service " + ("removed" if data.get("action") == "remove" else "added"), detail)
            return self.send_json({"ok": True})
        if url.path == "/api/pause":            # {"paused": true} freezes everything, false resumes
            cfg = monitor.load_config()
            cfg["paused"] = bool(data.get("paused"))
            cfg["paused_by"], cfg["paused_at"] = user["username"], time.time()
            monitor.save_config(cfg)
            monitor.config = cfg
            db.audit(user["username"], "paused live alerts & activity" if cfg["paused"] else "resumed live alerts & activity")
            return self.send_json({"ok": True, "paused": cfg["paused"]})
        if url.path == "/api/language":         # "ar" / "en": phone messages and the report follow it
            cfg = monitor.load_config()
            cfg["language"] = "ar" if data.get("language") == "ar" else "en"
            monitor.save_config(cfg)
            monitor.config = cfg
            return self.send_json({"ok": True, "language": cfg["language"]})
        if url.path == "/api/simulate":         # demo faults, only on simulated devices
            cfg = monitor.load_config()
            dev = next((d for d in cfg["devices"] if d["id"] == data.get("device")), None)
            kind = data.get("kind")
            if not dev or not monitor.is_simulated(dev, cfg):
                return self.send_json({"ok": False, "error": "Faults can only be simulated on simulated devices"})
            if kind not in ("fiber_cut", "overheat", "device_down", "clear"):
                return self.send_json({"ok": False, "error": "unknown fault"})
            monitor.sim.inject(dev["id"], kind, float(data.get("minutes", 5)), time.time())
            db.audit(user["username"], "simulated fault" if kind != "clear" else "cleared simulated fault",
                     f"{dev['name']}: {kind}")
            monitor.wake_event.set()
            return self.send_json({"ok": True})
        if url.path == "/api/maintenance":      # {"action": "add", target, start, end, note} or {"action": "remove", id}
            cfg = monitor.load_config()
            items = cfg.setdefault("maintenance", [])
            if data.get("action") == "remove":
                gone = [m for m in items if m.get("id") == data.get("id")]
                cfg["maintenance"] = [m for m in items if m.get("id") != data.get("id")]
                detail = gone[0]["target"] if gone else data.get("id")
            else:
                try:
                    m = {"id": secrets_token(), "target": str(data["target"]), "start": float(data["start"]),
                         "end": float(data["end"]), "note": str(data.get("note", ""))[:200], "by": user["username"]}
                except (KeyError, ValueError):
                    return self.send_json({"ok": False, "error": "target, start and end are needed"})
                if m["end"] <= m["start"]:
                    return self.send_json({"ok": False, "error": "End must be after start"})
                items.append(m)
                detail = f"{m['target']} {time.strftime('%Y-%m-%d %H:%M', time.localtime(m['start']))} → " \
                         f"{time.strftime('%Y-%m-%d %H:%M', time.localtime(m['end']))} {m['note']}"
            monitor.save_config(cfg)
            db.audit(user["username"], "maintenance " + ("removed" if data.get("action") == "remove" else "planned"), detail)
            return self.send_json({"ok": True})
        if url.path == "/api/device-credentials":   # login details used by the Reboot button
            cfg = monitor.load_config()
            dev = next((d for d in cfg["devices"] if d["id"] == data.get("id")), None)
            if not dev:
                return self.send_json({"ok": False, "error": "No such device"})
            for k in ("api_user", "api_password", "telnet_password", "enable_password"):
                if k in data:
                    if data[k]:
                        dev[k] = str(data[k])
                    else:
                        dev.pop(k, None)
            monitor.save_config(cfg)
            db.audit(user["username"], "changed reboot login details", dev["name"])
            return self.send_json({"ok": True})
        if url.path == "/api/device-thresholds":   # {"id": device id, "thresholds": {...}} ({} = use the general ones)
            cfg = monitor.load_config()
            dev = next((d for d in cfg["devices"] if d["id"] == data.get("id")), None)
            if not dev:
                return self.send_json({"ok": False, "error": "No such device"})
            th = {k: float(v) for k, v in (data.get("thresholds") or {}).items()
                  if k in ("device_temp_c", "fiber_rx_red_dbm", "fiber_rx_yellow_dbm", "optical_temp_c") and v not in ("", None)}
            dev["thresholds"] = th
            monitor.save_config(cfg)
            db.audit(user["username"], "changed device thresholds", f"{dev['name']}: {th or 'general values'}")
            return self.send_json({"ok": True})
        if url.path == "/api/map":
            db.save_map_positions(data.get("positions", {}))
            return self.send_json({"ok": True})
        if url.path == "/api/technician":       # {"target": "cable:<id>" | "device:<id>"} sends one; {"auto": bool}
            if "auto" in data:
                cfg = monitor.load_config()
                cfg.setdefault("technician", {})["auto"] = bool(data["auto"])
                monitor.save_config(cfg)
                monitor.config = cfg
                db.audit(user["username"], "automatic technician " + ("on" if data["auto"] else "off"))
                return self.send_json({"ok": True})
            job, err = monitor.tech.dispatch(str(data.get("target", "")), user["username"], time.time())
            return self.send_json({"ok": bool(job), "error": err, "job": job})
        if url.path == "/api/builder":          # network builder on the map: devices, cables, cut / repair
            cfg = monitor.load_config()
            reply, detail = builder.handle(cfg, data)
            if reply.get("ok"):
                monitor.save_config(cfg)
                monitor.config = cfg
                x, y = data.get("x"), data.get("y")
                if reply.get("device") and isinstance(x, (int, float)) and isinstance(y, (int, float)):
                    db.save_map_positions({reply["device"]["id"]: [x, y]})     # where it was dropped
                db.audit(user["username"], "network builder", detail)
            return self.send_json(reply)
        if url.path == "/api/test-ntfy":
            nt = monitor.load_config().get("alerts", {}).get("ntfy", {})
            if not nt.get("topic"):
                return self.send_json({"ok": False, "reply": "Topic is empty. Save it first."})
            ok, reply = alerts.send_ntfy(nt, "✅ Al-Nisour Monitor test: phone alerts are working!")
            return self.send_json({"ok": ok, "reply": reply})
        if url.path == "/api/telegram-chats":
            token = data.get("bot_token", "").strip()
            try:
                return self.send_json({"ok": True, "chats": alerts.find_telegram_chats(token)})
            except Exception as e:
                return self.send_json({"ok": False, "reply": str(e)})
        if url.path == "/api/test-telegram":
            tg = monitor.load_config().get("alerts", {}).get("telegram", {})
            if not tg.get("bot_token") or not tg.get("chat_id"):
                return self.send_json({"ok": False, "reply": "Bot token or chat ID is empty. Save them first."})
            ok, reply = alerts.send_telegram(tg, "✅ Al-Nisour Monitor test: Telegram alerts are working!")
            return self.send_json({"ok": ok, "reply": reply})
        if url.path == "/api/test-whatsapp":
            wa = monitor.load_config().get("alerts", {}).get("whatsapp", {})
            if not wa.get("phone") or not wa.get("apikey"):
                return self.send_json({"ok": False, "reply": "Phone number or API key is empty. Save them first."})
            ok, reply = alerts.send_whatsapp(wa, "✅ Al-Nisour Monitor test: WhatsApp alerts are working!")
            return self.send_json({"ok": ok, "reply": reply})
        if url.path == "/api/reset-baselines":
            db.reset_baselines(monitor.config.get("demo_mode"))
            return self.send_json({"ok": True})
        self.send_json({"error": "not found"}, 404)

    def assistant(self, data):
        question = str(data.get("message") or data.get("q") or "").strip()[:1000]
        if not question:
            return {"error": "Write a question"}
        snap = monitor.snapshot()
        demo = snap["demo_mode"]
        today = time.mktime(time.localtime()[:3] + (0, 0, 0, 0, 0, -1))
        recent = db.list_problems(demo, "all", 300)
        ctx = {"status": snap, "sites": monitor.sites(), "sla": monitor.sla(),
               "problems": db.list_problems(demo, "active", 100),
               "events_today": db.problems_between(demo, today, time.time() + 1),
               "events_yesterday": db.problems_between(demo, today - 86400, today),
               "acked": sorted([p for p in recent if p.get("ack_by")], key=lambda p: -p["ack_clock"]),
               "maintenance": monitor.load_config().get("maintenance", []),
               "predictions": monitor.predictions, "speed": db.latest_speedtests(),
               "services": monitor.services_status()}
        ai = monitor.load_config().get("assistant", {})
        if ai.get("api_key"):
            try:
                slim = dict(ctx, status={**snap, "devices": [{k: d.get(k) for k in (
                    "name", "ip", "type", "site", "reachable", "since", "latency", "temperature", "fiber",
                    "power_source", "simulated", "fault", "maintenance")} for d in snap["devices"]]})
                return {"reply": extras.ask_claude(ai["api_key"], ai.get("model", "claude-sonnet-5-5"),
                                                   question, data.get("history"), slim), "mode": "ai"}
            except Exception as e:
                return {"reply": extras.answer_any_language(question, ctx) + f"\n\n(AI mode failed: {e})", "mode": "built-in"}
        return {"reply": extras.answer_any_language(question, ctx), "mode": "built-in"}

    def device_command(self, dev_id, action, user):
        cfg = monitor.load_config()
        dev = next((d for d in cfg["devices"] if d["id"] == dev_id), None)
        if not dev:
            return {"ok": False, "message": "No such device"}
        simulated = monitor.is_simulated(dev, cfg)
        db.audit(user["username"], action, f"{dev['name']} ({dev['ip']})")
        if action == "ping":
            if simulated:   # a simulated device has no real address: answer from the simulation
                r = monitor.results.get(dev_id, {})
                up = bool(r.get("reachable"))
                rtts = [round((r.get("latency") or 5) + i * 0.7, 1) for i in range(4)] if up else []
                return {"ok": up, "loss_pct": 0 if up else 100, "rtt_ms": rtts,
                        "output": f"(simulated device) Reply from {dev['ip']}: " + (", ".join(f"{x} ms" for x in rtts) if up else "Request timed out.")}
            return extras.ping_device(dev["ip"])
        # reboot
        if simulated:
            monitor.sim.inject(dev_id, "device_down", 1, time.time())     # goes down ~1 minute, then comes back
            monitor.wake_event.set()
            return {"ok": True, "message": "Simulated reboot: the device will be down for about 1 minute"}
        try:
            if dev.get("type") == "mikrotik" and dev.get("api_user"):
                return {"ok": True, "message": extras.reboot_mikrotik(dev["ip"], dev["api_user"], dev.get("api_password", ""))}
            if dev.get("type") == "cisco" and dev.get("telnet_password"):
                return {"ok": True, "message": extras.reboot_cisco(dev["ip"], dev["telnet_password"],
                                                                   dev.get("enable_password", dev["telnet_password"]))}
        except Exception as e:
            return {"ok": False, "message": f"Reboot failed: {e}"}
        return {"ok": False, "message": "Reboot needs login details for this device: MikroTik api_user/api_password, "
                                        "Cisco telnet_password/enable_password (Device page, Admin only)."}

    def client_ip(self):
        """The visitor's address; through the Cloudflare tunnel it comes in a header."""
        ip = self.client_address[0]
        if cloud.ROLE == "server":      # website: behind Cloudflare + Render's proxy
            # CF-Connecting-IP is set by Cloudflare itself; the first X-Forwarded-For entry can be typed by
            # the visitor, which would let a password guesser dodge the 5-tries lock with a new fake address each time
            if self.headers.get("CF-Connecting-IP"):
                return self.headers["CF-Connecting-IP"].strip()
            if self.headers.get("X-Forwarded-For"):
                return self.headers["X-Forwarded-For"].split(",")[0].strip()
        if ip.startswith("127.") and self.headers.get("CF-Connecting-IP"):
            return self.headers["CF-Connecting-IP"]
        return ip

    def record_login(self, username, ok):
        """Saves the login and sends a phone notification about it."""
        ip = self.client_ip()
        where = ("this PC" if ip.startswith("127.") else
                 "Tailscale (remote)" if ip.startswith("100.") else
                 "local network" if ip.startswith(("192.168.", "10.", "172.")) else "internet")
        device = describe_device(self.headers.get("User-Agent", ""))
        db.add_login(time.time(), username or "?", ip, device, ok)
        cfg = monitor.load_config()
        if not cfg.get("alerts", {}).get("notify_logins", True):
            return
        when = time.strftime("%Y-%m-%d %H:%M")
        if ok:
            text = f"🔐 Login: {username}\n🕒 {when}\n📍 {ip} ({where})\n📱 {device}"
        else:
            text = f"⚠️ Failed login (wrong password) for '{username}'\n🕒 {when}\n📍 {ip} ({where})\n📱 {device}"
        alerts.notify_now(cfg, text)

    def send_static(self, path):
        file = os.path.realpath(os.path.join(STATIC, path.lstrip("/")))
        if not file.startswith(os.path.realpath(STATIC)) or not os.path.isfile(file):
            return self.send_json({"error": "not found"}, 404)
        with open(file, "rb") as f:
            body = f.read()
        ctype = mimetypes.guess_type(file)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype.endswith("javascript"):
            ctype += "; charset=utf-8"
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Frame-Options", "SAMEORIGIN")      # other websites cannot show the app inside theirs
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "same-origin")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass  # keep the window quiet


def main():
    cfg = monitor.config
    host, port = cfg.get("web_host", "127.0.0.1"), cfg.get("web_port", 8080)
    threading.Thread(target=monitor.run, daemon=True).start()
    print(f"Al-Nisour Monitor is running:  http://127.0.0.1:{port}")
    if host == "0.0.0.0":
        try:    # find this PC's address on the Wi-Fi, for phones and other PCs
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s.connect(("8.8.8.8", 80))
            print(f"From a phone on the same Wi-Fi:  http://{s.getsockname()[0]}:{port}")
            s.close()
        except OSError:
            pass
    print("Mode:", "DEMO (fake data)" if cfg.get("demo_mode") else "REAL devices")
    print("Close this window to stop the program.")
    ThreadingHTTPServer((host, port), Handler).serve_forever()


if __name__ == "__main__":
    main()
