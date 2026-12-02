"""
More data the PC agent sends to the website, besides the devices' results (agent.py calls push()):
  - the devices connected to the real routers (netclients.py)          -> /api/agent/lan
"""
import json
import time
import urllib.request

import netclients

last = {}       # what -> when it was last sent


def post(url, key, path, body):
    req = urllib.request.Request(url + path, data=json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json", "X-Agent-Key": key,
                                          "User-Agent": "Al-Nisour-Monitor-agent"})
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.load(r)


def due(what, seconds):
    now = time.time()
    if now - last.get(what, 0) < seconds:
        return False
    last[what] = now
    return True


def push(url, key, cfg, results):
    stamp = time.strftime("%H:%M:%S")
    if due("lan", 60):
        routers = [d for d in cfg.get("devices", []) if d.get("enabled", True) and not d.get("simulated")
                   and d.get("type") == "mikrotik" and (results.get(d["id"]) or {}).get("reachable")]
        if routers:
            try:
                data = {d["id"]: netclients.collect_router(d) for d in routers}
                post(url, key, "/api/agent/lan", {"routers": data})
                print(stamp, f" Sent the connected devices of {len(data)} router(s)")
            except Exception as e:
                print(stamp, " Could not send the connected devices:", e)
