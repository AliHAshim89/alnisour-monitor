"""
  - device inventory: serial, model, firmware, location, purchase date, warranty end, end-of-life date, notes
    (read from the device with SNMP where it can, the rest typed in); alerts before the warranty ends and
    when a device is past its end of life (no more updates / support)
  - neighbours (LLDP / CDP): which device is cabled to which port, read from the switches; cables the map
    does not have yet can be added with one click (simulated devices report the map's own cables)
  - normal band for the history charts: the usual range of a value at that time of day (last 7 days)
"""
import json
import random
import statistics
import threading
import time

import builder
import snmp

FIELDS = ("serial", "model", "firmware", "location", "purchase", "warranty_end", "eol", "notes")
WARRANTY_DAYS = 60


def _date(s):
    try:
        return time.mktime(time.strptime(str(s), "%Y-%m-%d"))
    except (ValueError, TypeError):
        return None


def snmp_identity(dev):
    """{model, serial, firmware} that the device itself reports."""
    ip, com = dev["ip"], dev.get("snmp_community") or "public"
    out = {}
    for key, oid in (("firmware", "1.3.6.1.2.1.1.1.0"),                  # sysDescr: system and version
                     ("serial", "1.3.6.1.2.1.47.1.1.1.1.11.1"), ("model", "1.3.6.1.2.1.47.1.1.1.1.13.1"),
                     ("serial", "1.3.6.1.4.1.14988.1.1.7.3.0"), ("firmware", "1.3.6.1.4.1.14988.1.1.7.4.0")):
        try:
            v = snmp.get(ip, com, oid)
        except (snmp.SnmpError, OSError):
            v = None
        if not v:
            continue
        if oid == "1.3.6.1.4.1.14988.1.1.7.4.0":                       # MikroTik: the RouterOS version
            out["firmware"] = "RouterOS " + str(v)
        elif key not in out:
            out[key] = str(v).split("\n")[0][:120]
    return out


def simulated_identity(dev):
    """Made-up but realistic inventory for simulated devices (the demo)."""
    rnd = random.Random("inv:" + dev["id"])
    t, now = dev.get("type", ""), time.time()
    day = lambda offset_days: time.strftime("%Y-%m-%d", time.localtime(now + offset_days * 86400))
    if t == "mikrotik":
        model, fw, serial = "RB951Ui-2HnD", "RouterOS 6.49.10", "HCN0" + "".join(rnd.choice("0123456789ABCDEF") for _ in range(8))
    elif t in ("cisco", "switch"):
        model = "WS-C2950-24" if "2950" in dev.get("name", "") else "WS-C2960-24TC-L"
        fw, serial = "IOS 15.0(2)SE11" if "2960" in model else "IOS 12.1(22)EA14", "FOC" + "".join(rnd.choice("0123456789ABCDEFGHJK") for _ in range(8))
    elif t == "power":
        model, fw, serial = "TL-WR840N (power sensor)", "", "22" + str(rnd.randint(10 ** 9, 10 ** 10))
    elif t == "camera":
        model, fw, serial = "DS-2CD1043G0-I", "V5.5.82", "DS" + str(rnd.randint(10 ** 8, 10 ** 9))
    else:
        model, fw, serial = dev.get("type", "device"), "", "SN" + str(rnd.randint(10 ** 6, 10 ** 7))
    bought = -rnd.randint(200, 2400)
    return {"serial": serial, "model": model, "firmware": fw, "purchase": day(bought),
            "warranty_end": day(bought + rnd.choice([365, 730, 1095])),
            "eol": day(rnd.choice([-900, 45, 400, 1500])) if t in ("cisco", "switch") else "",
            "location": rnd.choice(["Server room · rack 1", "Server room · rack 2", "Floor 1 · IT office", "Roof · tower", "Reception"])}


class Inventory:
    def __init__(self, monitor, db):
        self.monitor, self.db = monitor, db
        self.lock = threading.Lock()
        self.items = json.loads(db.get_kv("inventory", "{}"))

    def _sim(self, dev):
        mon = self.monitor
        return bool(mon.config.get("demo_mode") or dev.get("simulated") or dev["id"] in getattr(mon, "sim_ids", set()))

    def get(self, dev):
        saved = self.items.get(dev["id"], {})
        base = simulated_identity(dev) if self._sim(dev) else {}
        return {k: saved.get(k, base.get(k, "")) for k in FIELDS} | {"auto": {k: v for k, v in base.items() if k not in saved}}

    def all(self):
        now = time.time()
        out = []
        for d in self.monitor.config.get("devices", []):
            if not d.get("enabled", True):
                continue
            inv = self.get(d)
            w, e = _date(inv["warranty_end"]), _date(inv["eol"])
            out.append({"id": d["id"], "name": d["name"], "ip": d["ip"], "type": d.get("type", ""),
                        "site": d.get("site") or self.monitor.config.get("default_site", "Al-Nisour"), **inv,
                        "warranty_days": None if w is None else int((w - now) // 86400),
                        "eol_days": None if e is None else int((e - now) // 86400)})
        return out

    def save(self, dev_id, data):
        with self.lock:
            cur = self.items.setdefault(dev_id, {})
            for k in FIELDS:
                if k in data:
                    cur[k] = str(data[k]).strip()[:300]
            self.db.set_kv("inventory", json.dumps(self.items))
        return cur

    def problems(self, severity):
        out = {}
        for r in self.all():        # only around the date (from 30 days after it), so old news does not stay forever
            if r["warranty_days"] is not None and -30 <= r["warranty_days"] <= WARRANTY_DAYS:
                out[f"inv:{r['id']}:warranty"] = (severity["information"], r["name"],
                                                  f"Warranty ended {-r['warranty_days']} days ago" if r["warranty_days"] < 0
                                                  else f"Warranty ends in {r['warranty_days']} days")
            if r["eol_days"] is not None and -30 <= r["eol_days"] <= 90:
                out[f"inv:{r['id']}:eol"] = (severity["warning"], r["name"],
                                             "Past end of life: no more updates or support, plan a replacement" if r["eol_days"] < 0
                                             else f"End of life in {r['eol_days']} days: plan a replacement")
        return out


# ---------- neighbours (LLDP / CDP) ----------

LLDP_REM_NAME, LLDP_REM_PORT, LLDP_LOC_PORT = "1.0.8802.1.1.2.1.4.1.1.9", "1.0.8802.1.1.2.1.4.1.1.7", "1.0.8802.1.1.2.1.3.7.1.3"
CDP_DEV, CDP_PORT, CDP_ADDR = "1.3.6.1.4.1.9.9.23.1.2.1.1.6", "1.3.6.1.4.1.9.9.23.1.2.1.1.7", "1.3.6.1.4.1.9.9.23.1.2.1.1.4"


def read_neighbors(dev):
    ip, com = dev["ip"], dev.get("snmp_community") or "public"
    out = []

    def walk(oid):
        try:
            return snmp.walk(ip, com, oid, 300)
        except (snmp.SnmpError, OSError):
            return {}
    ifname = walk("1.3.6.1.2.1.31.1.1.1.1") or walk("1.3.6.1.2.1.2.2.1.2")
    names, ports, locs = walk(LLDP_REM_NAME), walk(LLDP_REM_PORT), walk(LLDP_LOC_PORT)
    for idx, name in names.items():
        parts = idx.split(".")             # timeMark.localPortNum.remIndex
        local = locs.get(parts[1], parts[1]) if len(parts) >= 3 else ""
        out.append({"proto": "LLDP", "local_port": str(local), "remote_name": str(name), "remote_port": str(ports.get(idx, "")), "remote_ip": ""})
    devs, cports, addrs = walk(CDP_DEV), walk(CDP_PORT), walk(CDP_ADDR)
    for idx, name in devs.items():
        ifidx = idx.split(".")[0]
        a = addrs.get(idx)
        raw = a.encode("utf-8", "ignore") if isinstance(a, str) and len(a.encode("utf-8", "ignore")) == 4 else b""
        out.append({"proto": "CDP", "local_port": str(ifname.get(ifidx, ifidx)), "remote_name": str(name).split(".")[0],
                    "remote_port": str(cports.get(idx, "")), "remote_ip": ".".join(str(b) for b in raw)})
    return out


def _fake_port(dev, n):
    t = dev.get("type", "")
    return f"ether{n % 5 + 1}" if t == "mikrotik" else f"FastEthernet0/{n % 24 + 1}" if t in ("cisco", "switch") else "eth0"


class Topology:
    def __init__(self, monitor):
        self.monitor = monitor
        self.found = {}         # device id -> {"clock", "neighbors": [...], "error", "simulated"}

    def scan(self, dev, is_website):
        cfg = self.monitor.config
        sim = cfg.get("demo_mode") or dev.get("simulated") or dev["id"] in getattr(self.monitor, "sim_ids", set())
        if dev.get("type") not in ("mikrotik", "cisco", "switch", "router"):
            return None
        if sim or is_website:
            by_id = {d["id"]: d for d in cfg.get("devices", [])}
            nb = []
            for n, c in enumerate(builder.cables(cfg)):
                if c.get("kind") == "power" or dev["id"] not in (c["a"], c["b"]):
                    continue
                other = by_id.get(c["b"] if c["a"] == dev["id"] else c["a"])
                if other and other.get("type") not in ("power",):
                    nb.append({"proto": "CDP" if dev.get("type") in ("cisco", "switch") and other.get("type") in ("cisco", "switch") else "LLDP",
                               "local_port": _fake_port(dev, n + 1), "remote_name": other["name"], "remote_port": _fake_port(other, n + 7),
                               "remote_ip": other["ip"]})
            if dev.get("type") in ("cisco", "switch") and random.Random(dev["id"]).random() < 0.6:   # a device nobody put on the map
                nb.append({"proto": "LLDP", "local_port": _fake_port(dev, 19), "remote_name": random.Random(dev["id"]).choice(["AP-Lab", "EAP225-Hall", "Printer-HR"]),
                           "remote_port": "eth0", "remote_ip": ""})
            res = {"neighbors": nb, "error": None, "simulated": True}
        else:
            try:
                res = {"neighbors": read_neighbors(dev), "error": None, "simulated": False}
            except Exception as e:
                res = {"neighbors": [], "error": str(e), "simulated": False}
        res["clock"] = time.time()
        self.found[dev["id"]] = res
        return res

    def public(self, is_website):
        cfg = self.monitor.config
        devs = [d for d in cfg.get("devices", []) if d.get("enabled", True)]
        for d in devs:
            f = self.found.get(d["id"])
            if not f or time.time() - f["clock"] > (600 if f.get("simulated") else 7200):   # real answers: keep 2 h
                self.scan(d, is_website)
        cabled = {frozenset((c["a"], c["b"])) for c in builder.cables(cfg)}
        rows = []
        for d in devs:
            f = self.found.get(d["id"])
            if not f:
                continue
            for n in f["neighbors"]:
                rn, rip = n["remote_name"].lower(), n.get("remote_ip")
                match = next((o for o in devs if o["id"] != d["id"] and (o["name"].lower() == rn or (rip and o["ip"] == rip)
                                                                      or o["name"].lower().replace(" ", "") == rn.replace(" ", ""))), None)
                rows.append({"device": d["id"], "device_name": d["name"], **n, "match": match["id"] if match else None,
                             "match_name": match["name"] if match else None,
                             "on_map": bool(match and frozenset((d["id"], match["id"])) in cabled), "simulated": f["simulated"]})
        seen, out = set(), []
        for r in rows:                      # each cable is seen from both ends: list it once
            k = frozenset((r["device"], r["match"] or r["remote_name"]))
            if k not in seen:
                seen.add(k)
                out.append(r)
        return {"neighbors": out, "errors": {d: f["error"] for d, f in self.found.items() if f.get("error")}}


# ---------- normal band for the charts ----------

def baseline(db, demo, device, metric, hours, days=7):
    """[[time, low, high]]: the usual range (10th-90th percentile) at that time of day over the last `days` days."""
    now = time.time()
    since = now - hours * 3600
    step = max(900, hours * 3600 / 60)
    until = since if hours <= 24 else now          # short charts: learn only from before what is shown
    rows = db.history(demo, device, metric, until - days * 86400, until)
    tod = {}
    for _, clock, value in rows:
        slot = int((clock % 86400) // step)
        tod.setdefault(slot, []).append(value)
    out = []
    t = since
    while t <= now:
        vals = tod.get(int((t % 86400) // step), [])
        if len(vals) >= 5:
            q = statistics.quantiles(vals, n=10)
            out.append([round(t), round(q[0], 2), round(q[-1], 2)])
        t += step
    return out
