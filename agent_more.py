"""
More data the PC agent sends to the website, besides the devices' results (agent.py calls push()):
  - the devices connected to the real routers (netclients.py)          -> /api/agent/lan        every minute
  - Syslog / SNMP traps received on this PC (events.py)                -> /api/agent/events     right away
  - internet quality: ping, jitter, loss (inetq.py)                    -> /api/agent/inet       every minute
  - live port traffic while somebody watches a real device (traffic.py) -> /api/agent/traffic  every second
  - ports & sensors found on the real devices (traffic.py)             -> /api/agent/discovery  every hour
"""
import json
import threading
import time
import urllib.request

import events
import inetq
import insights
import inventory
import netclients
import traffic

last = {}       # what -> when it was last sent
state = {"url": None, "key": None, "cfg": {}, "started": False}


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


def real_devices(cfg, kinds=None):
    return [d for d in cfg.get("devices", []) if d.get("enabled", True) and not d.get("simulated")
            and (kinds is None or d.get("type") in kinds)]


class _Mon:
    """Just enough of the monitor for events.Events on the agent (device names come from config.json)."""
    def __init__(self):
        self.config = {}
        self.wake_event = threading.Event()


class _Kv:
    def get_kv(self, key, default=None):
        return default

    def set_kv(self, key, value):
        pass


def forward_event(ev):
    if state["url"]:
        post(state["url"], state["key"], "/api/agent/events", {"events": [ev]})


def traffic_loop():
    """Ask the website every few seconds which real device somebody is watching; send its traffic every second."""
    tr = traffic.Traffic(_Mon(), _Kv())
    watch = []
    while True:
        try:
            cfg = state["cfg"]
            samples = {}
            for d in real_devices(cfg):
                if d["id"] in watch:
                    ports = tr.real_sample(d, time.time())
                    if ports is not None:
                        samples[d["id"]] = ports
            watch = post(state["url"], state["key"], "/api/agent/traffic", {"samples": samples}).get("watch", [])
        except Exception:
            watch = []
        time.sleep(1 if watch else 5)


def start(url, key, cfg):
    state.update(url=url, key=key, cfg=cfg)
    if state["started"]:
        return
    state["started"] = True
    mon = _Mon()
    mon.config = cfg
    ev = events.Events(mon, _Kv())
    ev.listen(forward=forward_event)
    print(time.strftime("%H:%M:%S"), " Syslog (UDP 514):", ev.listening.get("syslog"), "· SNMP traps (UDP 162):", ev.listening.get("trap"))
    threading.Thread(target=traffic_loop, daemon=True).start()


def push(url, key, cfg, results):
    stamp = time.strftime("%H:%M:%S")
    start(url, key, cfg)
    if due("lan", 60):
        routers = [d for d in real_devices(cfg, ("mikrotik",)) if (results.get(d["id"]) or {}).get("reachable")]
        if routers:
            try:
                data = {d["id"]: netclients.collect_router(d) for d in routers}
                post(url, key, "/api/agent/lan", {"routers": data})
                print(stamp, f" Sent the connected devices of {len(data)} router(s)")
            except Exception as e:
                print(stamp, " Could not send the connected devices:", e)
    if due("inet", 60):
        try:
            post(url, key, "/api/agent/inet", {"results": inetq.measure_all()})
        except Exception as e:
            print(stamp, " Could not send the internet quality:", e)
    if due("path", 600):
        try:
            post(url, key, "/api/agent/path", {"hops": insights.traceroute()})
        except Exception as e:
            print(stamp, " Could not send the internet path:", e)
    if due("discovery", 3600):
        devs = [d for d in real_devices(cfg, ("mikrotik", "cisco", "switch", "router")) if (results.get(d["id"]) or {}).get("reachable")]
        if devs:
            try:
                post(url, key, "/api/agent/discovery", {"devices": {d["id"]: traffic.discover(d) for d in devs}})
                post(url, key, "/api/agent/topology", {"devices": {d["id"]: inventory.read_neighbors(d) for d in devs}})
            except Exception as e:
                print(stamp, " Could not send the ports, sensors & neighbours:", e)
