"""
The devices connected to each site's router (phones, laptops, printers ...):
  - who is connected now: IP, MAC, name, maker, since when            (router clients)
  - a NEW device nobody knows raises "Unknown device on the network"  (approve / ignore it)
  - the IP addresses of each network: used / free and by whom          (IP address table)
  - Wi-Fi signal of every wireless client, alert when it is weak       (Wi-Fi signal)

Real routers (MikroTik): SNMP ARP table + MikroTik wireless registration table (signal), and with an
api_user also the DHCP leases (host names) through the RouterOS API. On the website the PC's agent sends them.
Simulated sites (and the real one while it is not cabled / the agent is away) get realistic made-up clients.
"""
import json
import random
import socket
import threading
import time
import zlib

import extras
import snmp

WEAK_DBM = -75          # weaker than this = "weak signal" alert (back to normal above WEAK_DBM + 3)
GATEWAY_TYPES = ("mikrotik", "router", "cisco", "switch")

OUI = {"F0:18:98": "Apple", "A4:83:E7": "Apple", "8C:79:F5": "Samsung", "5C:E8:EB": "Samsung", "3C:D9:2B": "HP",
       "F8:B1:56": "Dell", "54:EE:75": "Lenovo", "64:CC:2E": "Xiaomi", "44:19:B6": "Hikvision", "50:C7:BF": "TP-Link",
       "A4:34:D9": "Intel", "48:DB:50": "Huawei", "B8:27:EB": "Raspberry Pi", "00:0C:42": "MikroTik",
       "4C:5E:0C": "MikroTik", "00:1B:54": "Cisco", "70:B3:D5": "Epson", "AC:BC:32": "Apple", "DC:A6:32": "Raspberry Pi"}
PEOPLE = ["Ali", "Sara", "Mohammed", "Zainab", "Hassan", "Noor", "Omar", "Fatima", "Yousif", "Maryam", "Karrar",
          "Hiba", "Mustafa", "Ruqaya", "Ahmed", "Dua", "Haider", "Shahad"]
KINDS = [  # (kind, name pattern, maker, wifi?, static ip?)
    ("laptop", "{p}-Laptop", "Lenovo", True, False), ("laptop", "{p}-MacBook", "Apple", True, False),
    ("phone", "iPhone-{p}", "Apple", True, False), ("phone", "Galaxy-A54-{p}", "Samsung", True, False),
    ("phone", "Redmi-Note-{p}", "Xiaomi", True, False), ("pc", "Lab-PC-{n:02d}", "Dell", False, False),
    ("pc", "Office-PC-{n:02d}", "HP", False, False), ("printer", "HP-LaserJet-{d}", "HP", False, True),
    ("camera", "Hikvision-Cam-{n}", "Hikvision", False, True), ("ap", "AP-{d}", "TP-Link", False, True),
    ("tablet", "Tab-{p}", "Huawei", True, False), ("tv", "Smart-TV-{d}", "Samsung", True, True)]
DEPTS = ["Reception", "HR", "Lab", "Dean", "Library", "Finance", "Hall", "IT"]


def vendor(mac):
    mac = (mac or "").upper()
    if len(mac) >= 2 and int(mac[1], 16) & 2:
        return "Random MAC (phone privacy)"
    return OUI.get(mac[:8], "")


def _mac(v):
    """SNMP gives the MAC as text: either 6 raw bytes decoded as UTF-8 or 12 hex digits."""
    if isinstance(v, str):
        raw = bytes.fromhex(v) if len(v) == 12 and all(c in "0123456789abcdef" for c in v) else v.encode("utf-8", "ignore")
        if len(raw) == 6:
            return ":".join("%02X" % b for b in raw)
    return None


# ---------- real routers ----------

def _ros_print(ip, user, password, command):
    """RouterOS API: list of {field: value} from a print command (e.g. /ip/dhcp-server/lease/print)."""
    with socket.create_connection((ip, 8728), timeout=6) as s:
        s.settimeout(6)
        s.sendall(extras._mikrotik_word("/login") + extras._mikrotik_word("=name=" + user) +
                  extras._mikrotik_word("=password=" + password) + b"\x00")
        reply = extras._mikrotik_read(s)
        if not reply or reply[0] != "!done":
            raise OSError("MikroTik login failed")
        s.sendall(extras._mikrotik_word(command) + b"\x00")
        rows = []
        while True:
            words = extras._mikrotik_read(s)
            if not words or words[0] in ("!done", "!trap", "!fatal"):
                return rows
            if words[0] == "!re":
                rows.append({w.split("=", 2)[1]: w.split("=", 2)[2] for w in words[1:] if w.count("=") >= 2})


def collect_router(dev):
    """{"clients": [...], "error": text or None} read from a real router."""
    ip, community = dev["ip"], dev.get("snmp_community") or "public"
    clients = {}
    try:
        names = snmp.walk(ip, community, "1.3.6.1.2.1.2.2.1.2", 200)             # ifIndex -> interface name
        arp = snmp.walk(ip, community, "1.3.6.1.2.1.4.22.1.2", 2000)             # ifIndex.a.b.c.d -> MAC
    except (snmp.SnmpError, OSError) as e:
        return {"clients": [], "error": f"Router not answering SNMP: {e}"}
    for idx, v in arp.items():
        parts, mac = idx.split("."), _mac(v)
        if len(parts) == 5 and mac and mac != "FF:FF:FF:FF:FF:FF":
            clients[mac] = {"mac": mac, "ip": ".".join(parts[1:]), "iface": names.get(parts[0], ""), "wifi": False}
    try:        # MikroTik wireless registration table: signal strength (dBm) and tx rate, by MAC.ifIndex
        strength = snmp.walk(ip, community, "1.3.6.1.4.1.14988.1.1.1.2.1.3", 500)
        rate = snmp.walk(ip, community, "1.3.6.1.4.1.14988.1.1.1.2.1.8", 500)
    except (snmp.SnmpError, OSError):
        strength, rate = {}, {}
    for idx, sig in strength.items():
        p = idx.split(".")
        if len(p) < 7:
            continue
        mac = ":".join("%02X" % int(x) for x in p[:6])
        c = clients.setdefault(mac, {"mac": mac, "ip": "", "iface": names.get(p[6], "wlan")})
        c.update(wifi=True, signal=int(sig), tx_mbps=round((rate.get(idx) or 0) / 1e6, 1) or None)
    if dev.get("api_user"):     # host names from the DHCP leases
        try:
            for row in _ros_print(ip, dev["api_user"], dev.get("api_password", ""), "/ip/dhcp-server/lease/print"):
                mac = (row.get("mac-address") or "").upper()
                if mac in clients:
                    clients[mac]["hostname"] = row.get("host-name") or row.get("comment") or ""
                elif mac and row.get("status") == "bound":
                    clients[mac] = {"mac": mac, "ip": row.get("address", ""), "hostname": row.get("host-name", ""),
                                    "iface": "dhcp", "wifi": False}
        except OSError:
            pass
    return {"clients": list(clients.values()), "error": None}


def clean_push(data):
    """What the PC agent sends, checked (it comes from the internet)."""
    out = {}
    for rid, r in (data or {}).items() if isinstance(data, dict) else []:
        if not isinstance(r, dict):
            continue
        cl = []
        for c in (r.get("clients") or [])[:600]:
            if isinstance(c, dict) and isinstance(c.get("mac"), str):
                sig = c.get("signal")
                cl.append({"mac": c["mac"][:17].upper(), "ip": str(c.get("ip", ""))[:15], "iface": str(c.get("iface", ""))[:30],
                           "hostname": str(c.get("hostname", ""))[:60], "wifi": bool(c.get("wifi")),
                           "signal": int(sig) if isinstance(sig, (int, float)) and not isinstance(sig, bool) else None,
                           "tx_mbps": c.get("tx_mbps") if isinstance(c.get("tx_mbps"), (int, float)) else None})
        out[str(rid)[:60]] = {"clients": cl, "error": str(r["error"])[:200] if r.get("error") else None}
    return out


# ---------- the store: clients of every site, known / unknown, alerts ----------

class Lan:
    def __init__(self, monitor, db):
        self.monitor, self.db = monitor, db
        self.lock = threading.Lock()
        self.sites = {}         # site -> {"router", "router_ip", "subnet", "source", "error", "updated", "clients": {mac: c}}
        self.sim = {}           # site -> {mac: simulated client state}
        self.pushed = {}        # router id -> (time, {"clients", "error"})   (website: from the PC agent)
        self.next_real = 0
        self.known = json.loads(db.get_kv("lan_known", "{}"))       # mac -> {"name", "by", "at", "action"}
        self.baselined = set(json.loads(db.get_kv("lan_baselined", "[]")))
        self.weak = set()

    # ----- which router serves which site -----
    def gateways(self, cfg):
        default_site = cfg.get("default_site", "Al-Nisour")
        out = {}
        for d in cfg.get("devices", []):
            if not d.get("enabled", True) or d.get("type") not in GATEWAY_TYPES:
                continue
            site = d.get("site") or default_site
            best = out.get(site)
            if best is None or (best.get("type") != "mikrotik" and d.get("type") == "mikrotik"):
                out[site] = d
        return out

    @staticmethod
    def subnet(ip):
        return ".".join(ip.split(".")[:3]) if ip.count(".") == 3 else ""

    # ----- made-up clients for simulated sites -----
    def _sim_site(self, site, gw, now, faults):
        net = self.subnet(gw["ip"])
        st = self.sim.get(site)
        if st is None:
            rnd = random.Random(zlib.crc32(site.encode()))
            st = {}
            used_ips = set()
            for i in range(rnd.randint(11, 20)):
                kind, pat, maker, wifi, static = rnd.choice(KINDS)
                name = pat.format(p=rnd.choice(PEOPLE), n=rnd.randint(1, 30), d=rnd.choice(DEPTS))
                oui = rnd.choice([o for o, v in OUI.items() if v == maker] or list(OUI))
                mac = oui + ":" + ":".join("%02X" % rnd.randint(0, 255) for _ in range(3))
                if kind == "phone" and rnd.random() < 0.35:       # modern phones use a random MAC
                    mac = "%02X" % (rnd.randint(0, 63) * 4 + 2) + ":" + ":".join("%02X" % rnd.randint(0, 255) for _ in range(5))
                host = rnd.randint(40, 70) if static else rnd.randint(100, 199)
                while host in used_ips:
                    host += 1
                used_ips.add(host)
                st[mac] = {"mac": mac, "ip": f"{net}.{host}", "hostname": name, "kind": kind, "wifi": wifi,
                           "iface": "wlan1" if wifi else "ether" + str(rnd.randint(2, 5)),
                           "base": rnd.uniform(-70, -44) if wifi else None, "signal": None,
                           "online": rnd.random() < (0.97 if static else 0.8), "known": True,
                           "since": now - rnd.uniform(0.2, 30) * 3600}
            self.sim[site] = st
        for c in st.values():
            if c.get("leave_at") and now >= c["leave_at"]:
                c["online"], c["leave_at"] = False, None
                c["last_seen"] = now
            if c["kind"] not in ("printer", "camera", "ap") and not c.get("pinned") and random.random() < 0.004:
                c["online"] = not c["online"]                     # people come and go
                if c["online"]:
                    c["since"] = now
                else:
                    c["last_seen"] = now
            if c["wifi"]:
                base = c["base"]
                if c.get("weak_until", 0) > now:
                    base = -84
                sig = (c["signal"] if c["signal"] is not None else base) + random.uniform(-2, 2) + (base - (c["signal"] or base)) * 0.3
                c["signal"] = round(max(-90, min(-35, sig)))
                if not faults and not c.get("weak_until", 0) > now:
                    c["signal"] = max(c["signal"], WEAK_DBM + 4)    # random demo faults off: no weak-signal alerts
                c["tx_mbps"] = round(max(6.5, min(300, 300 + (c["signal"] + 40) * 6)), 1)
        if faults and random.random() < 0.0015:                   # random demo fault: a stranger joins the Wi-Fi
            self.add_stranger(site, now)
        return {"clients": [dict(c) for c in st.values()], "error": None}

    def add_stranger(self, site, now):
        st = self.sim.get(site)
        if st is None:
            return None
        net = self.subnet(next(iter(st.values()))["ip"])
        used = {c["ip"] for c in st.values()}
        host = next((h for h in range(150, 254) if f"{net}.{h}" not in used), 250)
        mac = random.choice(["%02X" % (random.randint(0, 63) * 4 + 2), random.choice(list(OUI))[:2]]) + ":" + \
            ":".join("%02X" % random.randint(0, 255) for _ in range(5))
        name = random.choice(["android-" + "%04x" % random.randint(0, 65535), "DESKTOP-" + "".join(
            random.choice("ABCDEFGHJKLMNPQRSTUVWXYZ0123456789") for _ in range(7)), "", "Galaxy-S23", "iPhone"])
        st[mac] = {"mac": mac, "ip": f"{net}.{host}", "hostname": name, "kind": "unknown", "wifi": True,
                   "iface": "wlan1", "base": random.uniform(-72, -58), "signal": None, "online": True, "known": False,
                   "since": now, "leave_at": now + random.uniform(15, 40) * 60, "pinned": True}
        return mac

    def weaken(self, site, now):
        cands = [c for c in self.sim.get(site, {}).values() if c["wifi"] and c["online"] and c["known"]]
        if cands:
            c = random.choice(cands)
            c["weak_until"] = now + 8 * 60
            return c["mac"]
        return None

    # ----- one round: every site's clients -----
    def tick(self):
        mon = self.monitor
        cfg = mon.config
        if cfg.get("paused"):
            return
        now = time.time()
        demo = bool(cfg.get("demo_mode"))
        faults = cfg.get("random_demo_faults", True)
        role_server = mon.inbox is not None
        real_due = now >= self.next_real
        if real_due:
            self.next_real = now + max(30, cfg.get("poll_interval_seconds", 30) * 2)
        sites = {}
        for site, gw in self.gateways(cfg).items():
            simulated = demo or gw.get("simulated") or gw["id"] in getattr(mon, "sim_ids", set())
            prev = self.sites.get(site, {})
            if role_server and not simulated:
                got = self.pushed.get(gw["id"])
                if got and now - got[0] < 300:
                    data, source = got[1], "real"
                else:
                    data, source = self._sim_site(site, gw, now, faults), "simulated"
            elif simulated:
                data, source = self._sim_site(site, gw, now, faults), "simulated"
            elif real_due:
                data, source = collect_router(gw), "real"
            else:
                sites[site] = prev
                continue
            sites[site] = self._merge(site, gw, data, source, prev, now)
        with self.lock:
            self.sites = sites
        self._update_weak()

    def _merge(self, site, gw, data, source, prev, now):
        old = prev.get("clients", {})
        clients = {}
        for c in data["clients"]:
            mac = c["mac"].upper()
            o = old.get(mac, {})
            online = c.get("online", True)
            clients[mac] = {"mac": mac, "ip": c.get("ip") or o.get("ip", ""), "hostname": c.get("hostname") or o.get("hostname", ""),
                            "vendor": vendor(mac), "kind": c.get("kind", o.get("kind", "")), "wifi": bool(c.get("wifi")),
                            "signal": c.get("signal"), "tx_mbps": c.get("tx_mbps"), "iface": c.get("iface", ""),
                            "online": online,
                            "since": c.get("since") or (o.get("since") if o.get("online") else now),
                            "last_seen": now if online else (c.get("last_seen") or o.get("last_seen")),
                            "sim_known": c.get("known")}
        for mac, o in old.items():          # gone since the last look: keep for a day as "offline"
            if mac not in clients and now - (o.get("last_seen") or now) < 86400:
                clients[mac] = dict(o, online=False, signal=None)
        key = f"{site}|{source}"
        if source == "real" and key not in self.baselined and data["clients"] and not data.get("error"):
            # the first time a real router answers, everything already on it counts as known
            for mac in clients:
                self.known.setdefault(mac, {"name": clients[mac]["hostname"], "by": "first scan", "at": now, "action": "approved"})
            self.baselined.add(key)
            self.db.set_kv("lan_known", json.dumps(self.known))
            self.db.set_kv("lan_baselined", json.dumps(sorted(self.baselined)))
        return {"site": site, "router": gw["name"], "router_id": gw["id"], "router_ip": gw["ip"],
                "subnet": self.subnet(gw["ip"]) + ".0/24", "source": source, "error": data.get("error"),
                "updated": now, "clients": clients}

    def status_of(self, c):
        k = self.known.get(c["mac"])
        if k:
            return k.get("action", "approved")
        return "approved" if c.get("sim_known") else "unknown"

    def _update_weak(self):
        with self.lock:
            for s in self.sites.values():
                for c in s.get("clients", {}).values():
                    key = (s["site"], c["mac"])
                    sig = c.get("signal")
                    if not c["online"] or sig is None:
                        self.weak.discard(key)
                    elif sig < WEAK_DBM:
                        self.weak.add(key)
                    elif sig > WEAK_DBM + 3:
                        self.weak.discard(key)

    # ----- for the monitor's problem list -----
    def problems(self, severity):
        out = {}
        with self.lock:
            for s in self.sites.values():
                for c in s.get("clients", {}).values():
                    if not c["online"]:
                        continue
                    name = c["hostname"] or (self.known.get(c["mac"]) or {}).get("name") or "no name"
                    if self.status_of(c) == "unknown":
                        out[f"net:unknown:{c['mac']}"] = (severity["high"], s["site"],
                                                          f"Unknown device on the network: {name} {c['ip']} ({c['mac']})")
                    if (s["site"], c["mac"]) in self.weak and self.status_of(c) != "ignored":
                        out[f"net:weak:{c['mac']}"] = (severity["warning"], s["site"],
                                                       f"Weak Wi-Fi signal: {name} {c['signal']} dBm")
        return out

    # ----- for the page -----
    def public(self, cfg):
        default_site = cfg.get("default_site", "Al-Nisour")
        with self.lock:
            sites = []
            for s in self.sites.values():
                net = s["subnet"].rsplit(".", 1)[0]
                monitored = [{"ip": d["ip"], "name": d["name"], "type": d.get("type", "")} for d in cfg.get("devices", [])
                             if d.get("enabled", True) and d["ip"].startswith(net + ".")
                             and (d.get("site") or default_site) == s["site"]]
                clients = [dict(c, status=self.status_of(c), label=(self.known.get(c["mac"]) or {}).get("name", ""),
                                weak=(s["site"], c["mac"]) in self.weak) for c in s["clients"].values()]
                clients.sort(key=lambda c: (not c["online"], c["status"] != "unknown", [int(x) for x in c["ip"].split(".")] if c["ip"].count(".") == 3 else [999]))
                sites.append({k: v for k, v in s.items() if k != "clients"} | {"clients": clients, "monitored": monitored})
        sites.sort(key=lambda s: (s["site"] != default_site, s["site"]))
        return {"sites": sites, "weak_dbm": WEAK_DBM}

    def decide(self, mac, action, name, who):
        mac = mac.upper()
        if action == "forget":
            self.known.pop(mac, None)
        else:
            self.known[mac] = {"name": name, "by": who, "at": time.time(), "action": action}
        self.db.set_kv("lan_known", json.dumps(self.known))
        self.monitor.wake_event.set()

    def run(self):
        while True:
            try:
                self.tick()
            except Exception as e:
                print("LAN clients:", e)
            time.sleep(15)
