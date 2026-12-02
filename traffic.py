"""
Live traffic of every port, updated every second (in / out, Mbps), and the automatic discovery of a
device's ports and sensors when it is added (SNMP walk).
  - live traffic is only read while somebody watches that device (a page asks /api/traffic every second);
    on the website the PC's agent reads the real device and sends the numbers, simulated devices are made up.
  - discovery runs by itself for every device that was never discovered, and again with the 🔍 button.
"""
import math
import random
import threading
import time

import snmp

IF_NAME = "1.3.6.1.2.1.31.1.1.1.1"          # ifName
IF_DESCR = "1.3.6.1.2.1.2.2.1.2"
IF_TYPE = "1.3.6.1.2.1.2.2.1.3"
IF_HIGHSPEED = "1.3.6.1.2.1.31.1.1.1.15"    # Mbps
IF_OPER = "1.3.6.1.2.1.2.2.1.8"             # 1 up, 2 down
IF_ALIAS = "1.3.6.1.2.1.31.1.1.1.18"
IN_OCT = "1.3.6.1.2.1.31.1.1.1.6"           # ifHCInOctets (64 bit)
OUT_OCT = "1.3.6.1.2.1.31.1.1.1.10"
SENSORS = [  # (OID table, what, unit, divide by)
    ("1.3.6.1.4.1.14988.1.1.3.10", "Temperature", "°C", 10), ("1.3.6.1.4.1.14988.1.1.3.11", "CPU temperature", "°C", 10),
    ("1.3.6.1.4.1.14988.1.1.3.8", "Voltage", "V", 10), ("1.3.6.1.4.1.14988.1.1.3.17", "Fan", "rpm", 1),
    ("1.3.6.1.4.1.9.9.13.1.3.1.3", "Temperature", "°C", 1), ("1.3.6.1.4.1.9.9.91.1.1.1.1.4", "Sensor (SFP / DOM)", "", 1),
    ("1.3.6.1.2.1.25.3.3.1.2", "CPU load", "%", 1)]
IF_TYPES = {6: "Ethernet", 71: "Wi-Fi", 53: "virtual", 24: "loopback", 131: "tunnel", 209: "bridge", 135: "VLAN", 161: "bond"}


def discover(dev):
    """{"ports": [...], "sensors": [...], "error"} read with SNMP."""
    ip, com = dev["ip"], dev.get("snmp_community") or "public"
    try:
        names = snmp.walk(ip, com, IF_NAME, 300) or snmp.walk(ip, com, IF_DESCR, 300)
    except (snmp.SnmpError, OSError) as e:
        return {"ports": [], "sensors": [], "error": f"No SNMP answer: {e}"}
    def table(oid):
        try:
            return snmp.walk(ip, com, oid, 300)
        except (snmp.SnmpError, OSError):
            return {}
    types, speeds, oper, alias = table(IF_TYPE), table(IF_HIGHSPEED), table(IF_OPER), table(IF_ALIAS)
    ports = [{"index": i, "name": str(n), "type": IF_TYPES.get(types.get(i), str(types.get(i, ""))),
              "speed": speeds.get(i), "up": oper.get(i) == 1, "alias": str(alias.get(i) or "")}
             for i, n in sorted(names.items(), key=lambda kv: int(kv[0]) if kv[0].isdigit() else 0)]
    sensors = []
    for oid, what, unit, div in SENSORS:
        for idx, v in table(oid).items():
            if isinstance(v, int):
                sensors.append({"name": what + (f" {idx}" if idx not in ("0", "") else ""), "value": round(v / div, 1), "unit": unit})
    return {"ports": ports, "sensors": sensors[:40], "error": None}


def simulated_ports(dev):
    t, name = dev.get("type", ""), dev.get("name", "").lower()
    if t == "mikrotik":
        ports = [("ether1", "Ethernet", 1000, "WAN · internet"), *[(f"ether{i}", "Ethernet", 100, "") for i in range(2, 6)],
                 ("wlan1", "Wi-Fi", 300, "Wi-Fi 2.4 GHz"), ("bridge", "bridge", None, "LAN bridge")]
        sensors = [("Temperature", 41.5, "°C"), ("Voltage", 24.1, "V"), ("CPU load", 7, "%")]
    elif t in ("cisco", "switch"):
        n = 48 if "48" in name else 24
        ports = [(f"Fa0/{i}", "Ethernet", 100, "") for i in range(1, n + 1)] + [("Gi0/1", "Ethernet", 1000, "uplink · fiber"),
                                                                                 ("Gi0/2", "Ethernet", 1000, "SFP"), ("Vlan1", "VLAN", None, "management")]
        sensors = [("Temperature", 38.0, "°C"), ("Sensor (SFP / DOM) Gi0/1 RX", -7.4, "dBm"), ("Sensor (SFP / DOM) Gi0/1 temp", 35.2, "°C")]
    else:
        ports = [("eth0", "Ethernet", 100, "")]
        sensors = []
    rnd = random.Random(dev["id"])
    return {"ports": [{"index": str(i + 1), "name": p, "type": ty, "speed": sp, "alias": al,
                       "up": ty != "Ethernet" or i < 3 or rnd.random() < 0.55} for i, (p, ty, sp, al) in enumerate(ports)],
            "sensors": [{"name": s, "value": v, "unit": u} for s, v, u in sensors], "error": None}


def read_counters(dev):
    ip, com = dev["ip"], dev.get("snmp_community") or "public"
    names = snmp.walk(ip, com, IF_NAME, 300) or snmp.walk(ip, com, IF_DESCR, 300)
    ins, outs = snmp.walk(ip, com, IN_OCT, 300), snmp.walk(ip, com, OUT_OCT, 300)
    return {str(names.get(i, i)): (ins.get(i, 0), outs.get(i, 0)) for i in names}


class Traffic:
    def __init__(self, monitor, db):
        self.monitor, self.db = monitor, db
        self.lock = threading.Lock()
        self.watch = {}         # device id -> watched until
        self.samples = {}       # device id -> deque-like list of {"t", "ports": {name: [in_mbps, out_mbps]}}
        self.prev = {}          # device id -> (time, counters)
        self.pushed = {}        # device id -> time the agent last sent numbers
        self.found = {}         # device id -> discovery result (+ "clock", "simulated")
        self.sim_phase = {}

    # ----- live traffic -----
    def want(self, dev_id):
        with self.lock:
            self.watch[dev_id] = time.time() + 15

    def watched(self):
        now = time.time()
        with self.lock:
            return [d for d, until in self.watch.items() if until > now]

    def add_sample(self, dev_id, ports, now=None):
        now = now or time.time()
        with self.lock:
            lst = self.samples.setdefault(dev_id, [])
            lst.append({"t": now, "ports": ports})
            del lst[:-120]          # the last 2 minutes

    def sim_sample(self, dev, now):
        found = self.found.get(dev["id"]) or {}
        ports = [p for p in found.get("ports", []) if p.get("up") and p.get("type") in ("Ethernet", "Wi-Fi")] or \
            [p for p in simulated_ports(dev)["ports"] if p["up"] and p["type"] in ("Ethernet", "Wi-Fi")]
        out = {}
        for i, p in enumerate(ports[:12]):
            cap = (p.get("speed") or 100) * (0.35 if i == 0 else 0.12)
            ph = self.sim_phase.setdefault((dev["id"], p["name"]), random.uniform(0, 6.3))
            wave = 0.55 + 0.35 * math.sin(now / 9 + ph) + 0.1 * math.sin(now / 2.3 + ph * 2)
            burst = random.random() < 0.06
            down = max(0.01, cap * wave * random.uniform(0.8, 1.2) * (2.2 if burst else 1))
            out[p["name"]] = [round(min(down, p.get("speed") or 1000), 2), round(down * random.uniform(0.08, 0.3), 2)]
        return out

    def real_sample(self, dev, now):
        cur = read_counters(dev)
        prev = self.prev.get(dev["id"])
        self.prev[dev["id"]] = (now, cur)
        if not prev or now - prev[0] <= 0:
            return None
        dt, out = now - prev[0], {}
        for name, (i, o) in cur.items():
            pi, po = prev[1].get(name, (i, o))
            di, do = (i - pi) % 2**64, (o - po) % 2**64
            out[name] = [round(di * 8 / dt / 1e6, 3), round(do * 8 / dt / 1e6, 3)]
        return out

    def tick(self, now, is_website):
        cfg = self.monitor.config
        sim_ids = getattr(self.monitor, "sim_ids", set())
        for dev_id in self.watched():
            dev = next((d for d in cfg.get("devices", []) if d["id"] == dev_id), None)
            if not dev:
                continue
            simulated = cfg.get("demo_mode") or dev.get("simulated") or dev_id in sim_ids
            if is_website and not simulated:
                if now - self.pushed.get(dev_id, 0) < 6:
                    continue                        # the PC agent sends the real numbers
                simulated = True
            try:
                ports = self.sim_sample(dev, now) if simulated else self.real_sample(dev, now)
            except (snmp.SnmpError, OSError):
                ports = None
            if ports is not None:
                self.add_sample(dev_id, ports, now)

    def public(self, dev_id):
        self.want(dev_id)
        with self.lock:
            lst = list(self.samples.get(dev_id, []))
        cfg = self.monitor.config
        dev = next((d for d in cfg.get("devices", []) if d["id"] == dev_id), {})
        simulated = bool(cfg.get("demo_mode") or dev.get("simulated") or dev_id in getattr(self.monitor, "sim_ids", set()))
        live = not simulated and time.time() - self.pushed.get(dev_id, 0) < 6 if self.monitor.inbox is not None else not simulated
        return {"device": dev_id, "samples": lst, "simulated": not live}

    # ----- discovery -----
    def discover_now(self, dev, is_website):
        cfg = self.monitor.config
        simulated = cfg.get("demo_mode") or dev.get("simulated") or dev["id"] in getattr(self.monitor, "sim_ids", set())
        if dev.get("type") not in ("mikrotik", "cisco", "switch", "router"):
            res = {"ports": [], "sensors": [], "error": None, "note": "no SNMP on this kind of device"}
        elif simulated or is_website:
            res = simulated_ports(dev)
            simulated = True
        else:
            res = discover(dev)
        res.update(clock=time.time(), simulated=bool(simulated))
        with self.lock:
            self.found[dev["id"]] = res
        return res

    def discover_missing(self, is_website):
        """New devices (never discovered) are discovered by themselves."""
        for d in self.monitor.config.get("devices", []):
            if d.get("enabled", True) and d["id"] not in self.found:
                self.discover_now(d, is_website)
