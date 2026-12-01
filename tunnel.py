"""
Public address without Tailscale: Cloudflare Tunnel (free, no account).
If data/cloudflared.exe exists, the program starts it, reads the public https address it gets
(https://<random>.trycloudflare.com) and:
  - saves it as "public_url" (used by the Acknowledge buttons in phone notifications),
  - sends it to the phone (ntfy) and to a link channel the Android app reads ("<topic>-link"),
  - shows it in Settings.

The tunnel runs as its OWN process: restarting Al-Nisour Monitor keeps it (and its address).
The address only changes when the PC restarts or the tunnel itself stops.
Fixed page to bookmark: https://ntfy.sh/<topic>-link  (its newest line is always the current address)
"""
import hashlib
import hmac
import json
import os
import re
import secrets
import subprocess
import threading
import time
import urllib.parse
import urllib.request

import alerts

DETACHED = 0x00000008 | 0x00000200 | 0x08000000   # own process, own group, no window: survives the program


class Tunnel:
    def __init__(self, base_dir, monitor, port, fixed_url=None):
        self.fixed_url = fixed_url      # website: its address never changes, no tunnel needed
        data = os.path.join(base_dir, "data")
        self.exe = os.path.join(data, "cloudflared.exe")
        self.log = os.path.join(data, "cloudflared.log")
        self.state_file = os.path.join(data, "tunnel.json")
        self.monitor = monitor
        self.port = port
        self.url = None
        self.error = None
        threading.Thread(target=self.run, daemon=True).start()

    def installed(self):
        return bool(self.fixed_url) or os.path.isfile(self.exe)

    # ----- the cloudflared process -----

    @staticmethod
    def alive(pid):
        try:
            out = subprocess.run(["tasklist", "/FI", f"PID eq {pid}", "/FO", "CSV", "/NH"], capture_output=True,
                                 text=True, creationflags=0x08000000).stdout
            return "cloudflared" in out.lower()
        except Exception:
            return False

    def load_state(self):
        try:
            with open(self.state_file, encoding="utf-8") as f:
                return json.load(f)
        except (OSError, ValueError):
            return {}

    def start_process(self):
        logf = open(self.log, "w", encoding="utf-8")
        p = subprocess.Popen([self.exe, "tunnel", "--url", f"http://127.0.0.1:{self.port}", "--no-autoupdate"],
                             stdout=logf, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, creationflags=DETACHED)
        logf.close()
        return p.pid

    def url_from_log(self):
        try:
            with open(self.log, encoding="utf-8", errors="ignore") as f:
                m = re.findall(r"https://[a-z0-9-]+\.trycloudflare\.com", f.read())
            return m[-1] if m else None
        except OSError:
            return None

    def run(self):
        while True:
            cfg = self.monitor.config
            if self.fixed_url:      # keep the address on the app's link channel (ntfy keeps messages 12 hours)
                self.url, self.error = self.fixed_url, None
                self.publish_link(self.monitor.load_config())
                time.sleep(6 * 3600)
                continue
            # with an online copy ("cloud" url) the website is the public address: no tunnel from this PC
            if not self.installed() or not cfg.get("tunnel", {}).get("enabled", True) or cfg.get("cloud", {}).get("url"):
                self.url = None
                time.sleep(10)
                continue
            try:
                st = self.load_state()
                if st.get("pid") and self.alive(st["pid"]):
                    pid, url = st["pid"], st.get("url") or self.url_from_log()     # the tunnel is still running
                else:
                    pid, url = self.start_process(), None
                    for _ in range(60):                                          # wait up to 60 s for the address
                        time.sleep(1)
                        url = self.url_from_log()
                        if url:
                            break
                if url:
                    with open(self.state_file, "w", encoding="utf-8") as f:
                        json.dump({"pid": pid, "url": url, "since": time.time()}, f)
                    if url != self.monitor.load_config().get("public_url"):
                        self.url = url
                        self.announce()
                    self.url, self.error = url, None
                else:
                    self.error = "No address from Cloudflare yet; trying again"
                # watch it: if it stops, start a new one
                while self.alive(pid):
                    time.sleep(20)
                self.error = "The tunnel stopped; starting it again"
            except Exception as e:
                self.error = str(e)
            self.url = None
            time.sleep(10)

    # ----- telling the phone and the app -----

    def announce(self):
        cfg = self.monitor.load_config()
        cfg["public_url"] = self.url
        self.monitor.save_config(cfg)
        self.monitor.db.audit("system", "new public address", self.url)
        self.publish_link(cfg)
        alerts.notify_now(cfg, f"🌐 Al-Nisour Monitor works from anywhere at:\n{self.url}")

    def link_key(self, cfg=None):
        """Secret shared with the app (after login), so nobody else can post a fake address."""
        cfg = cfg or self.monitor.load_config()
        if not re.fullmatch(r"[0-9a-f]{64}", cfg.get("link_key", "")):
            cfg["link_key"] = secrets.token_hex(32)
            self.monitor.save_config(cfg)
        return cfg["link_key"]

    def publish_link(self, cfg):
        """Machine-readable channel for the Android app: the newest message is the current address,
        signed: '<url> t=<unix seconds> sig=<HMAC-SHA256(key, '<url>|<t>') hex>'."""
        topic = cfg.get("alerts", {}).get("ntfy", {}).get("topic")
        if not topic or not self.url:
            return
        url, t = self.url.rstrip("/"), int(time.time())
        sig = hmac.new(bytes.fromhex(self.link_key(cfg)), f"{url}|{t}".encode(), hashlib.sha256).hexdigest()
        try:
            urllib.request.urlopen(urllib.request.Request(
                "https://ntfy.sh/" + urllib.parse.quote(topic + "-link"), data=f"{url} t={t} sig={sig}".encode(),
                headers={"Title": "Al-Nisour Monitor address", "Tags": "link", "Priority": "min"}), timeout=15).read()
        except Exception as e:
            print("Could not publish the address:", e)

    def status(self):
        topic = self.monitor.config.get("alerts", {}).get("ntfy", {}).get("topic", "")
        return {"installed": self.installed(), "url": self.url, "error": self.error,
                "enabled": self.monitor.config.get("tunnel", {}).get("enabled", True),
                "bookmark": f"https://ntfy.sh/{urllib.parse.quote(topic)}-link" if topic else None}
