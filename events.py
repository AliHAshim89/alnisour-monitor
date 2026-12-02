"""
Events the devices send by themselves, the moment something happens (instead of waiting for the next check):
  - Syslog (UDP 514): every log line of the MikroTik / Cisco (port down, login, DHCP, errors ...)
  - SNMP traps (UDP 162): linkDown / linkUp / coldStart / authenticationFailure ...
The listener runs on the PC next to the devices (server.py, or agent.bat which forwards them to the website;
the website itself cannot receive UDP). Simulated sites get realistic made-up log lines.
Important events (port down, errors) open a problem for 10 minutes, so they reach the bell and the phone.
"""
import collections
import json
import random
import re
import socket
import threading
import time
import zlib

import snmp

SEV_NAMES = ["emergency", "alert", "critical", "error", "warning", "notice", "info", "debug"]
TRAPS = {"1.3.6.1.6.3.1.1.5.1": "coldStart (device restarted)", "1.3.6.1.6.3.1.1.5.2": "warmStart (device restarted)",
         "1.3.6.1.6.3.1.1.5.3": "linkDown", "1.3.6.1.6.3.1.1.5.4": "linkUp",
         "1.3.6.1.6.3.1.1.5.5": "authenticationFailure (wrong SNMP community)"}
V1_GENERIC = ["coldStart (device restarted)", "warmStart (device restarted)", "linkDown", "linkUp",
              "authenticationFailure (wrong SNMP community)", "egpNeighborLoss", "enterprise"]
ALERT_FOR = 600         # an important event keeps its problem open this long (seconds)


def parse_syslog(data):
    """(severity 0-7, facility, text) from one syslog packet."""
    text = data.decode("utf-8", "replace").strip()
    m = re.match(r"<(\d{1,3})>(.*)", text, re.S)
    pri, text = (int(m.group(1)), m.group(2)) if m else (13, text)
    # drop an RFC 3164 time stamp ("Dec  2 04:10:12 ") if there is one
    text = re.sub(r"^[A-Z][a-z]{2} [ \d]\d \d\d:\d\d:\d\d ", "", text)
    return pri & 7, pri >> 3, text[:500]


def parse_trap(data):
    """(trap name, details) from an SNMP v1 / v2c trap packet, or None."""
    try:
        _, msg, _ = snmp._read(data, 0)
        _, ver, p = snmp._read(msg, 0)
        _, _, p = snmp._read(msg, p)                    # community
        tag, pdu, _ = snmp._read(msg, p)
        binds = []
        if tag == 0xA4:                                 # v1 trap
            _, ent, q = snmp._read(pdu, 0)
            _, _, q = snmp._read(pdu, q)                # agent address
            _, gen, q = snmp._read(pdu, q)
            _, spec, q = snmp._read(pdu, q)
            _, _, q = snmp._read(pdu, q)                # time stamp
            _, vbs, _ = snmp._read(pdu, q)
            g = int.from_bytes(gen, "big")
            name = V1_GENERIC[g] if g < len(V1_GENERIC) else f"trap {g}"
            if g == 6:
                name = f"enterprise trap {snmp._decode_oid(ent)}.{int.from_bytes(spec, 'big')}"
        elif tag in (0xA7, 0xA6):                       # v2c trap / inform
            _, _, q = snmp._read(pdu, 0)
            _, _, q = snmp._read(pdu, q)
            _, _, q = snmp._read(pdu, q)
            _, vbs, _ = snmp._read(pdu, q)
            name = "trap"
        else:
            return None
        pos = 0
        while pos < len(vbs):
            _, vb, pos = snmp._read(vbs, pos)
            _, oid, r = snmp._read(vb, 0)
            vtag, val, _ = snmp._read(vb, r)
            binds.append((snmp._decode_oid(oid), snmp._value(vtag, val)))
        for oid, val in binds:
            if oid == "1.3.6.1.6.3.1.1.4.1.0":          # snmpTrapOID
                name = TRAPS.get(str(val), str(val))
        port = next((str(v) for o, v in binds if o.startswith(("1.3.6.1.2.1.2.2.1.2.", "1.3.6.1.2.1.31.1.1.1.1."))), "")
        idx = next((str(v) for o, v in binds if o.startswith("1.3.6.1.2.1.2.2.1.1.")), "")
        detail = f"port {port}" if port else f"ifIndex {idx}" if idx else ""
        return name, detail
    except (IndexError, ValueError):
        return None


class Events:
    def __init__(self, monitor, db):
        self.monitor, self.db = monitor, db
        self.lock = threading.Lock()
        self.items = collections.deque(json.loads(db.get_kv("events_recent", "[]")), maxlen=800)
        self.listening = {}         # "syslog" / "trap" -> "ok" or the reason it is not listening
        self.saved = 0
        self.next_sim = time.time() + 20

    # ----- store -----
    def add(self, kind, source_ip, severity, text, simulated=False, clock=None):
        cfg = self.monitor.config
        dev = next((d for d in cfg.get("devices", []) if d.get("ip") == source_ip), None)
        ev = {"clock": clock or time.time(), "kind": kind, "ip": source_ip, "device": dev["name"] if dev else source_ip,
              "site": (dev.get("site") if dev else None) or cfg.get("default_site", "Al-Nisour"),
              "severity": severity, "text": text, "simulated": simulated, "important": self.important(severity, text)}
        with self.lock:
            self.items.appendleft(ev)
        if ev["important"]:
            self.monitor.wake_event.set()
        if time.time() - self.saved > 30:
            self.save()
        return ev

    def save(self):
        self.saved = time.time()
        with self.lock:
            recent = list(self.items)[:300]
        self.db.set_kv("events_recent", json.dumps(recent))

    @staticmethod
    def important(severity, text):
        t = text.lower()
        return severity <= 3 or "linkdown" in t or "changed state to down" in t or "link down" in t \
            or "authenticationfailure" in t or "login failure" in t or "restarted" in t

    def public(self, limit=300, site=None):
        with self.lock:
            items = [e for e in self.items if not site or e["site"] == site][:limit]
        return {"items": items, "listening": self.listening}

    def problems(self, severity):
        now, out = time.time(), {}
        with self.lock:
            for e in self.items:
                if now - e["clock"] > ALERT_FOR:
                    break
                if e["important"]:
                    key = f"net:event:{e['device']}:{zlib.crc32(e['text'].encode())}"
                    sev = severity["high"] if e["severity"] <= 2 or "down" in e["text"].lower() else severity["average"]
                    out.setdefault(key, (sev, e["device"], f"Device event: {e['text'][:160]}"))
        return out

    # ----- UDP listeners (PC only) -----
    def listen(self, forward=None):
        """forward(event) is called for every event (the agent sends them to the website)."""
        for kind, port in (("syslog", 514), ("trap", 162)):
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            try:
                s.bind(("0.0.0.0", port))
            except OSError as e:
                self.listening[kind] = f"UDP {port} busy or blocked: {e}"
                s.close()
                continue
            self.listening[kind] = "ok"
            threading.Thread(target=self._serve, args=(s, kind, forward), daemon=True).start()

    def _serve(self, s, kind, forward):
        while True:
            try:
                data, (ip, _) = s.recvfrom(65535)
            except OSError:
                continue
            if kind == "syslog":
                sev, _, text = parse_syslog(data)
            else:
                got = parse_trap(data)
                if not got:
                    continue
                name, detail = got
                sev, text = (3 if name == "linkDown" else 4 if "authentication" in name else 5), f"SNMP trap: {name} {detail}".strip()
            ev = self.add(kind, ip, sev, text)
            if forward:
                try:
                    forward(ev)
                except Exception:
                    pass

    # ----- simulated sites -----
    def simulate(self, now, demo_faults):
        if now < self.next_sim:
            return
        self.next_sim = now + random.uniform(25, 70)
        cfg = self.monitor.config
        sim_ids = getattr(self.monitor, "sim_ids", set())
        devs = [d for d in cfg.get("devices", []) if d.get("enabled", True) and d["id"] in sim_ids
                and d.get("type") in ("mikrotik", "cisco", "switch", "router")]
        if not devs:
            return
        d = random.choice(devs)
        ip = d["ip"]
        net = ".".join(ip.split(".")[:3])
        mac = ":".join("%02X" % random.randint(0, 255) for _ in range(6))
        if d.get("type") == "mikrotik":
            lines = [(6, f"dhcp,info dhcp1 assigned {net}.{random.randint(100, 199)} to {mac}"),
                     (6, f"system,info,account user admin logged in from {net}.10 via winbox"),
                     (6, f"interface,info ether{random.randint(2, 5)} link up (speed 100M, full duplex)"),
                     (5, "wireless,info " + mac + "@wlan1: connected, signal strength " + str(random.randint(-72, -45))),
                     (6, f"dhcp,info dhcp1 deassigned {net}.{random.randint(100, 199)} from {mac}"),
                     (6, "system,info config changed by admin")]
        else:
            port = f"FastEthernet0/{random.randint(1, 24)}"
            lines = [(5, f"%LINEPROTO-5-UPDOWN: Line protocol on Interface {port}, changed state to up"),
                     (6, "%SYS-6-LOGGINGHOST_STARTSTOP: Logging to host 192.168.88.10 started"),
                     (5, "%SYS-5-CONFIG_I: Configured from console by admin on vty0"),
                     (6, f"%DOT1X-6-INFO: {port} authorized")]
        if demo_faults and random.random() < 0.12:
            port = f"FastEthernet0/{random.randint(1, 24)}" if d.get("type") != "mikrotik" else f"ether{random.randint(2, 5)}"
            lines = [(3, f"%LINK-3-UPDOWN: Interface {port}, changed state to down") if d.get("type") != "mikrotik"
                     else (3, f"interface,error {port} link down")]
        sev, text = random.choice(lines)
        self.add("syslog", ip, sev, text, simulated=True, clock=now)

    def inject(self, dev, kind):
        """Demo button: a port goes down on a simulated device (a real-looking trap + syslog line)."""
        port = "ether3" if dev.get("type") == "mikrotik" else "FastEthernet0/7"
        if kind == "trap":
            return self.add("trap", dev["ip"], 3, f"SNMP trap: linkDown port {port}", simulated=True)
        return self.add("syslog", dev["ip"], 3, f"%LINK-3-UPDOWN: Interface {port}, changed state to down"
                        if dev.get("type") != "mikrotik" else f"interface,error {port} link down", simulated=True)
