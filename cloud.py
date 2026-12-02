"""
Online copy (free website) + the PC "agent".

  On the website (environment variable NETMONITOR_ROLE=server):
    - the simulated devices always run there;
    - the REAL devices get their data from the PC next to them (agent.py) while it is connected;
      while the PC is away they run simulated too, so the website never looks empty.
    - passwords and keys come from the website's secret settings, never from the public files:
        USERS (the PC's users with hashed passwords; or ADMIN_PASSWORD / VIEWER_PASSWORD),
        LINK_KEY (the link_key of the PC's config.json).
  On the PC: agent.py reads the real devices and sends the results to "cloud": {"url": ...} in config.json.
  The agent's key is made from link_key, so both sides know it without typing another secret.
"""
import hashlib
import hmac
import json
import os
import re
import secrets
import threading
import time

import auth

ROLE = os.environ.get("NETMONITOR_ROLE", "")     # "server" on the website, "" on the PC


def agent_key(agent_secret):
    return hmac.new(bytes.fromhex(agent_secret), b"agent-push", hashlib.sha256).hexdigest()


def agent_key_ok(given, cfg):
    # its own secret, not link_key: every logged-in phone (also a viewer) gets link_key to check address messages,
    # and a viewer must not be able to send made-up device data to the website
    sec = cfg.get("agent_secret", "")
    return bool(re.fullmatch(r"[0-9a-f]{64}", sec)) and hmac.compare_digest(str(given), agent_key(sec))


def ensure_agent_secret(config_path):
    """On the PC: the agent's secret in config.json (made once). The website gets it as AGENT_SECRET."""
    with open(config_path, encoding="utf-8") as f:
        cfg = json.load(f)
    if not re.fullmatch(r"[0-9a-f]{64}", cfg.get("agent_secret", "")):
        cfg["agent_secret"] = secrets.token_hex(32)
        with open(config_path, "w", encoding="utf-8") as f:
            json.dump(cfg, f, indent=2, ensure_ascii=False)
    return cfg["agent_secret"]


def apply_env(config_path):
    """On the website: put the secret settings into config.json before the program starts."""
    if ROLE != "server":
        return
    with open(config_path, encoding="utf-8") as f:
        cfg = json.load(f)
    # RENDER_EXTERNAL_URL is set by Render (https://<name>.onrender.com), SPACE_HOST by Hugging Face
    host = os.environ.get("SPACE_HOST")
    url = os.environ.get("PUBLIC_URL") or os.environ.get("RENDER_EXTERNAL_URL") or (f"https://{host}" if host else "")
    if url:
        cfg["public_url"] = url.rstrip("/")
    link = os.environ.get("LINK_KEY", "").strip().lower()
    if re.fullmatch(r"[0-9a-f]{64}", link):
        cfg["link_key"] = link
    else:
        print("LINK_KEY is missing: the Android app link will not work")
    sec = os.environ.get("AGENT_SECRET", "").strip().lower()
    if re.fullmatch(r"[0-9a-f]{64}", sec):
        cfg["agent_secret"] = sec
    else:
        print("AGENT_SECRET is missing: the PC agent (real devices) cannot send data")
    # the alert channel names are secret too (anyone who knows one can read the alerts): not in the public files
    al = cfg.setdefault("alerts", {})
    if os.environ.get("NTFY_TOPIC"):
        al.setdefault("ntfy", {})["topic"] = os.environ["NTFY_TOPIC"].strip()
    if os.environ.get("ESCALATION_TOPIC"):
        al["escalation_topic"] = os.environ["ESCALATION_TOPIC"].strip()
    try:        # USERS: the PC's users list (hashed passwords), so the same passwords work on the website
        users = [u for u in json.loads(os.environ.get("USERS", "[]"))
                 if {"username", "role", "salt", "hash"} <= set(u)]
    except ValueError:
        users = []
    users = users or [auth.make_user(name, os.environ[f"{name.upper()}_PASSWORD"], name)
                      for name in ("admin", "viewer") if os.environ.get(f"{name.upper()}_PASSWORD")]
    if not any(u["username"] == "admin" for u in users):
        pw = secrets.token_urlsafe(9)        # never the default admin/admin on the internet
        users.append(auth.make_user("admin", pw, "admin"))
        print("ADMIN_PASSWORD is missing. Temporary admin password:", pw)
    cfg["users"] = users
    cfg["web_host"] = "0.0.0.0"
    cfg["web_port"] = int(os.environ.get("PORT", cfg.get("web_port", 8080)))
    with open(config_path, "w", encoding="utf-8") as f:
        json.dump(cfg, f, indent=2, ensure_ascii=False)


def _num(v):
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def _clean(r):
    """Only the fields the monitor uses, with the right types (the data comes from the internet)."""
    if not isinstance(r, dict) or not isinstance(r.get("reachable"), bool):
        return None
    ports = [{"name": str(p.get("name", ""))[:40], "up": bool(p.get("up")), "speed": int(_num(p.get("speed")) or 0)}
             for p in (r.get("ports") or [])[:64] if isinstance(p, dict)]
    fiber = [{"port": str(f.get("port", ""))[:40], "rx": _num(f.get("rx")), "temp": _num(f.get("temp"))}
             for f in (r.get("fiber") or [])[:16] if isinstance(f, dict)]
    return {"reachable": r["reachable"], "latency": _num(r.get("latency")),
            "ports": ports if r.get("ports") is not None else None,
            "fiber": fiber if r.get("fiber") is not None else None,
            "temperature": _num(r.get("temperature")),
            "error": str(r["error"])[:200] if r.get("error") else None}


class Inbox:
    """The newest results the PC agent sent for the real devices."""

    def __init__(self):
        self.lock = threading.Lock()
        self.results, self.clock = {}, 0

    def put(self, results, cfg):
        real = {d["id"] for d in cfg.get("devices", []) if not d.get("simulated")}
        clean = {k: c for k, v in (results or {}).items() if k in real and (c := _clean(v))}
        with self.lock:
            self.results, self.clock = clean, time.time()
        return len(clean)

    def get(self, max_age):
        """The results, or None when the PC has not sent anything for max_age seconds."""
        with self.lock:
            return dict(self.results) if time.time() - self.clock <= max_age else None

    def status(self, max_age=120):
        with self.lock:
            return {"connected": time.time() - self.clock <= max_age, "last": self.clock or None,
                    "devices": len(self.results)}
