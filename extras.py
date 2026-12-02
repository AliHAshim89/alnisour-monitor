"""
Extra tools: speed tests, website/service checks, fault prediction, device discovery,
device commands (ping / reboot) and the assistant that answers questions from the live data.
"""
import difflib
import ipaddress
import json
import re
import socket
import ssl
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor

import collectors
import snmp

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AlNisourMonitor/1.0"


# =====================================================================
#  Speed tests (real, from this PC's internet connection)
# =====================================================================

SPEED_TARGETS = {
    # kind: (host for the ping, url to download, upload url or None)
    "general": ("speed.cloudflare.com", "https://speed.cloudflare.com/__down?bytes=10000000",
                "https://speed.cloudflare.com/__up"),
    "youtube": ("www.youtube.com", "https://www.youtube.com/", None),
    "facebook": ("www.facebook.com", "https://www.facebook.com/", None),
    "instagram": ("www.instagram.com", "https://www.instagram.com/", None),
}


def tcp_ping(host, port=443, tries=3):
    """Time to open a TCP connection (ms), the usual 'ping' of speed tests. Returns the best of a few tries."""
    best = None
    for _ in range(tries):
        start = time.perf_counter()
        try:
            with socket.create_connection((host, port), timeout=5):
                ms = (time.perf_counter() - start) * 1000
                best = ms if best is None else min(best, ms)
        except OSError:
            pass
    return round(best, 1) if best is not None else None


def download_mbps(url, seconds=8, repeat=True):
    """Download for up to `seconds` (repeating small pages) and return Mbit/s."""
    total, start = 0, time.perf_counter()
    while time.perf_counter() - start < seconds:
        req = urllib.request.Request(url, headers={"User-Agent": UA, "Cache-Control": "no-cache"})
        with urllib.request.urlopen(req, timeout=20) as r:
            while True:
                chunk = r.read(65536)
                if not chunk:
                    break
                total += len(chunk)
                if time.perf_counter() - start > seconds:
                    break
        if not repeat:
            break
    elapsed = time.perf_counter() - start
    return round(total * 8 / elapsed / 1e6, 2) if elapsed > 0 else None


def upload_mbps(url, size=5_000_000):
    data = b"0" * size
    start = time.perf_counter()
    req = urllib.request.Request(url, data=data, method="POST",
                                 headers={"User-Agent": UA, "Content-Type": "application/octet-stream"})
    urllib.request.urlopen(req, timeout=60).read()
    return round(size * 8 / (time.perf_counter() - start) / 1e6, 2)


class SpeedTester:
    def __init__(self, db):
        self.db = db
        self.running = False
        self.lock = threading.Lock()

    def run_async(self, kind="all"):
        with self.lock:
            if self.running:
                return False
            self.running = True
        threading.Thread(target=self._run, args=(kind,), daemon=True).start()
        return True

    def _run(self, kind):
        try:
            for k in (SPEED_TARGETS if kind == "all" else [kind]):
                self.db.add_speedtest(self.test(k))
        finally:
            self.running = False

    @staticmethod
    def from_client(data, source):
        """A test measured in the viewer's browser or phone (on its own Wi-Fi / mobile data), checked before saving."""
        kind = data.get("kind")
        if kind not in SPEED_TARGETS:
            return None
        num = lambda v: round(float(v), 2) if isinstance(v, (int, float)) and not isinstance(v, bool) and 0 <= v < 100000 else None
        ok = bool(data.get("ok"))
        return {"kind": kind, "clock": time.time(), "down_mbps": num(data.get("down_mbps")), "up_mbps": num(data.get("up_mbps")),
                "ping_ms": num(data.get("ping_ms")), "ok": ok, "error": None if ok else str(data.get("error") or "failed")[:200],
                "network": str(data.get("network") or "")[:120] or None, "source": source}

    @staticmethod
    def test(kind):
        host, down_url, up_url = SPEED_TARGETS[kind]
        t = {"kind": kind, "clock": time.time(), "down_mbps": None, "up_mbps": None, "ping_ms": None,
             "ok": False, "error": None}
        try:
            t["ping_ms"] = tcp_ping(host)
            if t["ping_ms"] is None:
                raise OSError(f"{host} is not reachable")
            # one download each (about 10 MB for the general test, ~1 MB page for the others) to keep data use low
            t["down_mbps"] = download_mbps(down_url, seconds=10, repeat=False)
            if up_url:
                t["up_mbps"] = upload_mbps(up_url, size=2_000_000)
            t["ok"] = True
        except Exception as e:
            t["error"] = str(e)[:200]
        return t


# =====================================================================
#  Website / service monitoring
# =====================================================================

def check_service(url, timeout=10):
    """{"up", "latency_ms", "status", "error"} for one URL (any 2xx/3xx answer counts as up)."""
    start = time.perf_counter()
    try:
        req = urllib.request.Request(url, headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=timeout, context=ssl.create_default_context()) as r:
            r.read(2048)
            code = r.status
        return {"up": code < 400, "latency_ms": round((time.perf_counter() - start) * 1000), "status": code, "error": None}
    except urllib.error.HTTPError as e:
        up = e.code < 500 and e.code not in (404, 410)     # e.g. 401/403 = the site answers, just needs login
        return {"up": up, "latency_ms": round((time.perf_counter() - start) * 1000), "status": e.code,
                "error": None if up else f"HTTP {e.code}"}
    except Exception as e:
        return {"up": False, "latency_ms": None, "status": None, "error": str(getattr(e, "reason", e))[:150]}


# =====================================================================
#  Fault prediction: is a value getting worse and when will it cross the limit?
# =====================================================================

def trend(points):
    """Least-squares slope (per hour) and last value from [(clock, value)]."""
    n = len(points)
    if n < 6:
        return None, None
    t0 = points[0][0]
    xs = [(t - t0) / 3600 for t, _ in points]
    ys = [v for _, v in points]
    mx, my = sum(xs) / n, sum(ys) / n
    sxx = sum((x - mx) ** 2 for x in xs)
    if sxx == 0:
        return None, None
    slope = sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / sxx
    # how well a straight line fits (R²): noise and single spikes give a low value
    ss_tot = sum((y - my) ** 2 for y in ys)
    ss_res = sum((y - (my + slope * (x - mx))) ** 2 for x, y in zip(xs, ys))
    r2 = 1 - ss_res / ss_tot if ss_tot else 0
    return (slope, my + slope * (xs[-1] - mx)) if r2 >= 0.6 else (None, None)


def predict(device, name, metric, points, limit, rising, label, unit, horizon_h=3):
    """A warning if a steady trend reaches `limit` within `horizon_h` hours (but has not crossed it yet)."""
    # readings already past the limit are alarms of their own (short spikes): they must not bend the trend
    points = [(t, v) for t, v in points if (v < limit if rising else v > limit)]
    if points and points[-1][0] < time.time() - 900:
        return None                          # no fresh readings (device down): no prediction
    slope, now_val = trend(points)
    if slope is None:
        return None
    if rising and (slope <= 0 or now_val >= limit):
        return None
    if not rising and (slope >= 0 or now_val <= limit):
        return None
    eta = (limit - now_val) / slope
    if not 0 < eta <= horizon_h:
        return None
    return {"device": device, "device_name": name, "metric": metric, "severity": 2 if eta > 1 else 3,
            "eta_hours": round(eta, 2), "value": round(now_val, 1), "limit": limit,
            "message": f"{label} is getting worse: {now_val:.1f} {unit} now, may reach {limit} {unit} "
                       f"in about {fmt_eta(eta)}"}


def fmt_eta(h):
    return f"{int(h * 60)} min" if h < 1 else f"{h:.1f} h"


# =====================================================================
#  Device discovery (ping sweep + SNMP)
# =====================================================================

SYS_DESCR, SYS_NAME = "1.3.6.1.2.1.1.1.0", "1.3.6.1.2.1.1.5.0"


def guess_type(descr):
    d = (descr or "").lower()
    if "routeros" in d or "mikrotik" in d:
        return "mikrotik"
    if "cisco" in d:
        return "cisco"
    if "camera" in d or "hikvision" in d or "dahua" in d:
        return "camera"
    if "tp-link" in d or "tplink" in d:
        return "power"
    if "windows" in d or "linux" in d:
        return "server"
    return "switch" if descr else "server"


class Discovery:
    def __init__(self):
        self.state = {"running": False, "subnet": None, "found": [], "done": 0, "total": 0, "started": None}

    def start(self, subnet, communities, known_ips):
        if self.state["running"]:
            return False, "A scan is already running"
        try:
            net = ipaddress.ip_network(subnet, strict=False)
        except ValueError:
            return False, "Write the network like 192.168.88.0/24"
        if net.num_addresses > 1024:
            return False, "Network too big (max /22)"
        hosts = [str(h) for h in net.hosts()]
        self.state = {"running": True, "subnet": str(net), "found": [], "done": 0, "total": len(hosts),
                      "started": time.time()}
        threading.Thread(target=self._scan, args=(hosts, communities, set(known_ips)), daemon=True).start()
        return True, None

    def _scan(self, hosts, communities, known):
        def probe(ip):
            up, latency = collectors.ping(ip, 600)
            self.state["done"] += 1
            if not up:
                return
            item = {"ip": ip, "latency": latency, "name": None, "descr": None, "type": "server",
                    "known": ip in known, "snmp_community": None}
            for c in communities:
                try:
                    descr = snmp.get(ip, c, SYS_DESCR)
                    if descr:
                        item.update(descr=str(descr)[:120], name=snmp.get(ip, c, SYS_NAME), snmp_community=c)
                        break
                except Exception:
                    pass
            item["type"] = guess_type(item["descr"])
            try:
                item["name"] = item["name"] or socket.gethostbyaddr(ip)[0]
            except OSError:
                pass
            self.state["found"].append(item)
        try:
            with ThreadPoolExecutor(max_workers=48) as pool:
                list(pool.map(probe, hosts))
        finally:
            self.state["found"].sort(key=lambda x: tuple(int(p) for p in x["ip"].split(".")))
            self.state["running"] = False


def local_subnet():
    """This PC's own network (e.g. 192.168.31.0/24), as the default for discovery."""
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return str(ipaddress.ip_network(ip + "/24", strict=False))
    except OSError:
        return "192.168.1.0/24"


# =====================================================================
#  Device commands: ping and reboot
# =====================================================================

def ping_device(ip, count=4):
    if sys.platform == "win32":
        cmd, flags = ["ping", "-n", str(count), "-w", "1000", ip], 0x08000000
    else:
        cmd, flags = ["ping", "-c", str(count), "-W", "1", ip], 0
    try:
        out = subprocess.run(cmd, capture_output=True, timeout=count * 2 + 5, creationflags=flags).stdout.decode(errors="ignore")
    except Exception as e:
        return {"ok": False, "loss_pct": 100, "rtt_ms": [], "output": str(e)}
    rtts = [float(x) for x in re.findall(r"[=<]\s*(\d+(?:\.\d+)?)\s*ms", out)][:count]
    replies = len(re.findall(r"TTL=", out, re.I))
    return {"ok": replies > 0, "loss_pct": round(100 * (count - replies) / count), "rtt_ms": rtts, "output": out.strip()}


def _mikrotik_word(w):
    b = w.encode()
    n = len(b)
    if n < 0x80:
        head = bytes([n])
    elif n < 0x4000:
        head = (n | 0x8000).to_bytes(2, "big")
    else:
        head = (n | 0xC00000).to_bytes(3, "big")
    return head + b


def _mikrotik_read(sock):
    words = []
    while True:
        first = sock.recv(1)
        if not first:
            raise OSError("connection closed")
        n = first[0]
        if n & 0x80 == 0x00:
            length = n
        elif n & 0xC0 == 0x80:
            length = ((n & 0x3F) << 8) | sock.recv(1)[0]
        else:
            rest = sock.recv(2)
            length = ((n & 0x1F) << 16) | (rest[0] << 8) | rest[1]
        if length == 0:
            return words
        data = b""
        while len(data) < length:
            data += sock.recv(length - len(data))
        words.append(data.decode(errors="ignore"))


def reboot_mikrotik(ip, user, password):
    """RouterOS API (port 8728): login, then /system/reboot."""
    with socket.create_connection((ip, 8728), timeout=8) as s:
        s.sendall(_mikrotik_word("/login") + _mikrotik_word("=name=" + user) +
                  _mikrotik_word("=password=" + password) + b"\x00")
        reply = _mikrotik_read(s)
        if not reply or reply[0] != "!done":
            raise OSError("MikroTik login failed: " + " ".join(reply))
        s.sendall(_mikrotik_word("/system/reboot") + b"\x00")
    return "Reboot command sent to the MikroTik"


def reboot_cisco(ip, password, enable_password):
    """Telnet: log in, enable, reload and confirm."""
    import telnetlib   # in the standard library up to Python 3.12
    t = telnetlib.Telnet(ip, 23, timeout=10)
    t.read_until(b"assword:", 8)
    t.write(password.encode() + b"\n")
    t.read_until(b">", 8)
    t.write(b"enable\n")
    t.read_until(b"assword:", 8)
    t.write(enable_password.encode() + b"\n")
    t.read_until(b"#", 8)
    t.write(b"reload\n")
    out = t.read_until(b"confirm]", 8)
    if b"Save?" in out or b"modified" in out:
        t.write(b"no\n")
        t.read_until(b"confirm]", 8)
    t.write(b"\n")
    t.close()
    return "Reload command sent to the Cisco switch"


# =====================================================================
#  Assistant: answers questions from the live data
# =====================================================================

AR_WORDS = {   # Arabic (Iraqi and standard) words -> English keywords, so questions can be written in Arabic too
    "الطافية": "down", "طافيه": "down", "طافية": "down", "طافي": "down", "طفت": "down", "طفى": "down", "عاطل": "down",
    "واكف": "down", "مقطوع": "down", "شغالة": "up", "شغال": "up",
    "الاعطال": "problems", "أعطال": "problems", "اعطال": "problems", "عطل": "problems", "مشاكل": "problems",
    "مشكلة": "problems", "تنبيهات": "problems", "انذار": "problems", "إنذار": "problems",
    "الكهرباء": "power", "كهرباء": "power", "المولدة": "generator", "مولدة": "generator", "مولد": "generator",
    "الوطنية": "main", "الوطني": "main", "وطني": "main", "بطارية": "battery", "البطارية": "battery", "شحن": "battery",
    "الحرارة": "temperature", "حرارة": "temperature", "حار": "hottest", "اسخن": "hottest", "أسخن": "hottest",
    "ابرد": "coolest", "أبرد": "coolest", "بارد": "coolest",
    "الفايبر": "fiber", "فايبر": "fiber", "الفايير": "fiber", "ليزر": "fiber",
    "نسبة": "uptime", "التشغيل": "uptime", "تشغيل": "uptime", "توفر": "uptime",
    "سرعة": "speed", "السرعة": "speed", "الانترنت": "internet", "انترنت": "internet", "النت": "internet",
    "يوتيوب": "youtube", "فيسبوك": "facebook", "فيس": "facebook", "انستا": "instagram", "انستكرام": "instagram",
    "انستغرام": "instagram",
    "بغداد": "baghdad", "البصرة": "basra", "بصرة": "basra", "سامراء": "samarra", "الموصل": "mosul", "موصل": "mosul",
    "اربيل": "erbil", "أربيل": "erbil", "النجف": "najaf", "نجف": "najaf", "كربلاء": "karbala", "النسور": "al-nisour",
    "الجامعة": "al-nisour", "جامعة": "al-nisour",
    "وضع": "status", "حالة": "status", "شنو": "what", "شلون": "how", "منو": "which", "كم": "how many", "عدد": "count",
    "الخدمات": "services", "خدمات": "services", "الموقع": "website", "المواقع": "sites", "مناطق": "sites", "المناطق": "sites",
    "توقع": "predict", "توقعات": "predict", "تحذير": "predict", "صيانة": "maintenance", "الصيانة": "maintenance",
    "اليوم": "today", "امس": "yesterday", "أمس": "yesterday", "البارحة": "yesterday", "صار": "happened", "حدث": "happened",
    "اسوأ": "worst", "أسوأ": "worst", "احسن": "best", "أحسن": "best", "افضل": "best", "أفضل": "best",
    "اكد": "acknowledged", "أكد": "acknowledged", "تأكيد": "acknowledged", "اكنولج": "acknowledged",
    "مساعدة": "help", "ساعدني": "help", "تكدر": "help", "شتكدر": "help", "اوامر": "help",
    "الاجهزة": "devices", "الأجهزة": "devices", "اجهزة": "devices", "أجهزة": "devices", "جهاز": "device",
    "سويج": "switch", "سويتش": "switch", "راوتر": "router", "كاميرا": "camera", "بنك": "ping", "بنگ": "ping",
}

INTENTS = {   # intent -> keywords (English, after the Arabic words were translated)
    "help": ["help", "what can you", "commands", "how to use", "options"],
    "down": ["down", "offline", "dead", "not working", "unreachable", "failed", "failure"],
    "count": ["how many", "count", "number of", "total"],
    "power": ["power", "battery", "generator", "main", "electric", "electricity", "ups"],
    "hottest": ["hottest", "warmest", "hot "],
    "coolest": ["coolest", "coldest", "cool "],
    "temperature": ["temperature", "temp", "heat", "degrees"],
    "fiber": ["fiber", "fibre", "optical", "sfp", "rx power", "dbm", "laser"],
    "speed": ["speed", "internet", "bandwidth", "mbps", "youtube", "facebook", "instagram", "download", "upload"],
    "services": ["service", "website", "web site", "email", "gmail", "google"],
    "predict": ["predict", "forecast", "future", "will fail", "trend", "warning"],
    "maintenance": ["maintenance", "planned", "maint"],
    "history": ["today", "yesterday", "happened", "last hour", "history", "events", "recent"],
    "worst": ["worst", "most problems", "weakest"],
    "best": ["best", "most stable", "strongest"],
    "ack": ["acknowledged", "acknowledge", "ack ", "who confirmed"],
    "uptime": ["uptime", "sla", "availability", "available"],
    "problems": ["problem", "alarm", "fault", "issue", "wrong", "alert", "error"],
    "sites": ["sites", "areas", "regions", "cities", "all sites"],
    "devices": ["devices", "device list", "all devices", "switch", "router", "camera"],
    "status": ["status", "overview", "summary", "how is", "how are", "network", "situation", "state"],
}

EXAMPLES = ["Network status", "Which devices are down?", "What is the status of Basra?", "Power and battery",
            "Which site is the hottest?", "Uptime of Baghdad this week", "Fiber readings", "Speed test results",
            "What happened today?", "Who acknowledged alarms?", "Any fault predicted?", "Planned maintenance",
            "How many devices are there?", "Which site is the worst?", "Websites and services", "Help"]


def _norm(question):
    q = " " + question.lower().replace("؟", " ").replace("?", " ").replace("،", " ").replace(",", " ") + " "
    for ar in sorted(AR_WORDS, key=len, reverse=True):
        q = q.replace(ar, " " + AR_WORDS[ar] + " ")
    return re.sub(r"\s+", " ", q)


def _fuzzy_has(q, word):
    """The word is in the question, or a word of the question is close to it (typos)."""
    if word in q:
        return True
    if " " in word.strip():
        return False
    return bool(difflib.get_close_matches(word.strip(), q.split(), n=1, cutoff=0.84))


def answer(question, ctx):
    """The built-in assistant (works offline). ctx: status, sites, sla, problems (active), events_today,
    events_yesterday, acked, maintenance, predictions, speed, services. Every answer comes from that live data."""
    q = _norm(question)
    devs = [d for d in ctx["status"]["devices"] if d["enabled"]]
    sites = {s["site"]: s for s in ctx["sites"]}
    sla = ctx["sla"]
    active = ctx["problems"]
    sev = {1: "Information", 2: "Warning", 3: "Average", 4: "High", 5: "Disaster"}
    src = {"national": "main power", "generator": "the generator", "none": "BATTERY (no main power, no generator)",
           "": "no power sensors"}
    demo = " (demo data)" if ctx["status"]["demo_mode"] else ""
    now = time.time()

    def dur(since):
        s = int(now - since) if since else 0
        return f"{s // 86400}d {s // 3600 % 24}h" if s >= 86400 else f"{s // 3600}h {s // 60 % 60}m" if s >= 3600 else f"{s // 60}m {s % 60}s"

    def hhmm(t):
        return time.strftime("%H:%M", time.localtime(t))

    def site_down(s, d):
        return d["reachable"] is False and not (d["power_source"] == "generator" and s["source"] == "national")

    def site_text(name):
        s = sites[name]
        sd = [d for d in devs if d["site"] == name]
        down = [d for d in sd if site_down(s, d)]
        t = f"📍 {name}: running on {src[s['source']]}"
        if s.get("source_since"):
            t += f" for {dur(s['source_since'])}"
        if s.get("battery") and s["source"] == "none":
            t += f", battery {round(s['battery']['percent'])}%"
        t += f". {len(sd) - len(down)}/{len(sd)} devices up."
        if down:
            t += " Down: " + ", ".join(f"{d['name']} ({d['ip']}, {dur(d['since'])})" for d in down) + "."
        temps = [d["temperature"] for d in sd if d.get("temperature") is not None]
        if temps:
            t += f" Temperature {max(temps)} °C."
        p = [x for x in active if x["host"] in [d["name"] for d in sd] + [name]]
        t += (" Active problems: " + "; ".join(f"{x['host']}: \x01{x['name']}\x02" for x in p[:6]) + ".") if p else " No active problems."
        u = sla["sites"].get(name, {})
        if u.get("d7") is not None:
            t += f" Uptime 7 days {u['d7']}%, 30 days {u['d30']}%."
        return t

    def dev_text(d):
        u = sla["devices"].get(d["id"], {})
        t = f"🖧 {d['name']} ({d['ip']}, {d['site']}) is {'UP' if d['reachable'] else 'DOWN'} for {dur(d['since'])}"
        if d.get("latency") is not None:
            t += f", ping {d['latency']} ms"
        if d.get("temperature") is not None:
            t += f", temperature {d['temperature']} °C"
        for f in d.get("fiber") or []:
            t += f", fiber {f['port']} RX {f['rx']} dBm"
        if u.get("d7") is not None:
            t += f". Uptime 7 days {u['d7']}%, 30 days {u['d30']}%"
        p = [x for x in active if x["host"] == d["name"]]
        return t + ". " + ("Problems: " + "; ".join("\x01" + x["name"] + "\x02" for x in p) if p else "No active problems") + "."

    # what is the question about?
    words = q.split()
    named_sites = [n for n in sites if n.lower() in q or difflib.get_close_matches(n.lower(), words, n=1, cutoff=0.8)]
    named_devs = [d for d in devs if d["name"].lower() in q or d["ip"] in q]
    intents = [i for i, kws in INTENTS.items() if any(_fuzzy_has(q, k) for k in kws)]
    has = lambda i: i in intents

    if has("help"):
        return ("I answer from the live data. You can ask (in English or Arabic):\n"
                + "\n".join(f"• {e}" for e in EXAMPLES))

    if named_devs and not has("history"):
        return "\n".join(dev_text(d) for d in named_devs[:4])

    if named_sites:
        lines = []
        for n in named_sites:
            if has("uptime") and not has("status"):
                u = sla["sites"].get(n, {})
                lines.append(f"{n}: uptime 7 days {u.get('d7')}%, 30 days {u.get('d30')}%")
            elif has("power") and not has("status"):
                s = sites[n]
                t = f"{n}: {src[s['source']]}" + (f" for {dur(s['source_since'])}" if s.get("source_since") else "")
                if s.get("battery"):
                    t += f", battery {round(s['battery']['percent'])}%"
                lines.append(t)
            elif has("temperature") and not has("status"):
                t = [d for d in devs if d["site"] == n and d.get("temperature") is not None]
                lines += [f"{d['name']}: {d['temperature']} °C" for d in t] or [f"{n}: no temperature sensors."]
            elif has("fiber") and not has("status"):
                lines += [f"{d['name']} {f['port']}: RX {f['rx']} dBm, SFP {f['temp']} °C"
                          for d in devs if d["site"] == n for f in (d.get("fiber") or [])] or [f"{n}: no fiber modules."]
            elif has("down") and not has("status"):
                down = [d for d in devs if d["site"] == n and site_down(sites[n], d)]
                lines.append(f"{n}: " + (", ".join(f"{d['name']} down for {dur(d['since'])}" for d in down) if down
                                          else "all devices are up ✅"))
            else:
                lines.append(site_text(n))
        return "\n".join(lines)

    if has("history"):
        when = "yesterday" if has("history") and "yesterday" in q else "today"
        events = ctx["events_yesterday" if when == "yesterday" else "events_today"]
        if not events:
            return f"Nothing happened {when} ✅"
        bad = [e for e in events if e["severity"] >= 4]
        lines = [f"{when.capitalize()}: {len(events)} event(s), {len(bad)} serious (High/Disaster)."]
        for e in sorted(events, key=lambda e: (-e["severity"], e["clock"]))[:12]:
            lines.append(f"  {hhmm(e['clock'])} [{sev[e['severity']]}] {e['host']}: \x01{e['name']}\x02"
                         + (f" (fixed {hhmm(e['r_clock'])})" if e.get("r_clock") else " (still open)"))
        return "\n".join(lines)

    if has("ack"):
        acked = ctx["acked"]
        if not acked:
            return "Nobody acknowledged an alarm recently."
        return "Recent acknowledgements:\n" + "\n".join(
            f"  {hhmm(a['ack_clock'])} {a['ack_by']} → {a['host']}: \x01{a['name']}\x02" for a in acked[:10])

    if has("hottest") or has("coolest"):
        rows = []
        for n in sites:
            temps = [d["temperature"] for d in devs if d["site"] == n and d.get("temperature") is not None]
            if temps:
                rows.append((sum(temps) / len(temps), n))
        if not rows:
            return "No temperature sensors report data."
        rows.sort(reverse=has("hottest"))
        return (f"{'Hottest' if has('hottest') else 'Coolest'} site: {rows[0][1]} ({rows[0][0]:.1f} °C).\n"
                + "\n".join(f"  {n}: {t:.1f} °C" for t, n in rows))

    if has("worst") or has("best"):
        rows = [(v["d7"], n) for n, v in sla["sites"].items() if v.get("d7") is not None]
        if not rows:
            return "Not enough history yet."
        rows.sort(reverse=has("best"))
        n = rows[0][1]
        open_p = len([p for p in active if p["host"] in [d["name"] for d in devs if d["site"] == n] + [n]])
        return (f"{'Best' if has('best') else 'Worst'} site this week: {n} (uptime {rows[0][0]}%, {open_p} active problems).\n"
                + "\n".join(f"  {n2}: {u}%" for u, n2 in rows))

    if has("count"):
        up = sum(1 for d in devs if d["reachable"])
        return (f"{len(devs)} devices in {len(sites)} sites: {up} up, {len(devs) - up} down. "
                f"{len(active)} active problems. {len(ctx['services'])} websites/services watched.")

    if has("down"):
        down = [d for d in devs if d["reachable"] is False and d["power_source"] != "generator"]
        if not down:
            return "All devices are up ✅"
        return f"{len(down)} device(s) are down:\n" + "\n".join(
            f"  {d['name']} ({d['ip']}, {d['site']}) for {dur(d['since'])}" for d in down)

    if has("predict"):
        msg = "message_ar" if ctx.get("arabic") else "message"
        return "\n".join(f"🔮 {p.get(msg) or p['message']}" for p in ctx["predictions"]) or \
            "No trend predicts a fault in the next hours ✅"

    if has("maintenance"):
        items = [m for m in ctx["maintenance"] if m.get("end", 0) > now]
        if not items:
            return "No maintenance planned."
        return "Planned maintenance:\n" + "\n".join(
            f"  {m['target'].replace('device:', '').replace('site:', '')}: "
            f"{time.strftime('%Y-%m-%d %H:%M', time.localtime(m['start']))} → {hhmm(m['end'])}"
            f"{' (active now)' if m['start'] <= now else ''} {m.get('note', '')}" for m in items)

    if has("power"):
        lines = []
        for name, s in sites.items():
            if s["source"]:
                t = f"{name}: {src[s['source']]}" + (f" for {dur(s['source_since'])}" if s.get("source_since") else "")
                if s.get("battery") and (s["source"] == "none" or s["battery"]["percent"] < 99.5):
                    t += f" (battery {round(s['battery']['percent'])}%)"
                lines.append(t)
        return "\n".join(lines) or "No power sensors."

    if has("uptime"):
        return "Uptime last 7 / 30 days:\n" + "\n".join(
            f"  {n}: {v['d7']}% / {v['d30']}%" for n, v in sla["sites"].items() if v.get("d7") is not None)

    if has("temperature"):
        t = sorted([d for d in devs if d.get("temperature") is not None], key=lambda d: -d["temperature"])
        return "\n".join(f"{d['name']} ({d['site']}): {d['temperature']} °C" for d in t) or "No temperature sensors report data."

    if has("fiber"):
        lines = [f"{d['name']} {f['port']}: RX {f['rx']} dBm, SFP {f['temp']} °C" for d in devs for f in (d.get("fiber") or [])]
        return "\n".join(lines) or "No fiber modules report data."

    if has("speed"):
        lines = []
        for k, t in ctx["speed"].items():
            lines.append(f"{k}: " + ((f"{t['down_mbps']} Mbps down" + (f", {t['up_mbps']} Mbps up" if t.get("up_mbps") else "")
                                      + f", ping {t['ping_ms']} ms") if t["ok"] else f"failed ({t['error']})")
                         + f" · {hhmm(t['clock'])}")
        return "\n".join(lines) or "No speed test has run yet. Open the Speed Test tab and press Run now."

    if has("services"):
        return "\n".join(f"{s['name']}: {'UP' if s['up'] else 'DOWN' if s['up'] is False else '…'}"
                         + (f", {s['latency_ms']} ms" if s.get("latency_ms") else "") for s in ctx["services"]) \
            or "No services are configured."

    if has("problems"):
        if not active:
            return "No active problems ✅"
        return f"{len(active)} active problem(s):\n" + "\n".join(
            f"  [{sev[p['severity']]}] {p['host']}: \x01{p['name']}\x02" for p in sorted(active, key=lambda p: -p["severity"])[:15])

    if has("sites"):
        return "\n".join(site_text(n) for n in sites)

    if has("devices"):
        return "\n".join(f"{'🟢' if d['reachable'] else '🔴'} {d['name']} · {d['ip']} · {d['site']}" for d in devs)

    if has("status") or not q.strip():
        up = sum(1 for d in devs if d["reachable"])
        dark = [n for n, s in sites.items() if s["source"] == "none"]
        lines = [f"Network now{demo}: {up}/{len(devs)} devices up, {len(active)} active problems, {len(sites)} sites."]
        if dark:
            lines.append("⚠️ On battery: " + ", ".join(dark))
        lines += [f"  [{sev[p['severity']]}] {p['host']}: \x01{p['name']}\x02" for p in sorted(active, key=lambda p: -p["severity"])[:5]]
        return "\n".join(lines)

    # not understood: suggest the closest questions instead of giving up
    close = difflib.get_close_matches(question.strip(), EXAMPLES, n=3, cutoff=0.2) or EXAMPLES[:4]
    return ("I'm not sure what you mean. Did you mean:\n" + "\n".join(f"• {c}" for c in close)
            + "\n(Write 'help' to see everything I can answer.)")


AR_REPLY = [   # the built-in answers in Arabic: phrase-by-phrase (names, numbers and IPs stay as they are)
    ("I answer from the live data. You can ask (in English or Arabic):", "أجاوب من البيانات الحية. تكدر تسألني (بالعربي أو الإنجليزي):"),
    ("I'm not sure what you mean. Did you mean:", "ما فهمت قصدك بالضبط. تقصد:"),
    ("(Write 'help' to see everything I can answer.)", "(اكتب «مساعدة» حتى تشوف كل الأسئلة.)"),
    ("Hottest site:", "أسخن منطقة:"), ("Coolest site:", "أبرد منطقة:"),
    ("Best site this week:", "أفضل منطقة هذا الأسبوع:"), ("Worst site this week:", "أسوأ منطقة هذا الأسبوع:"),
    ("Nothing happened today", "ما صار شي اليوم"), ("Nothing happened yesterday", "ما صار شي أمس"),
    ("Today:", "اليوم:"), ("Yesterday:", "أمس:"), ("event(s)", "حدث"), ("serious (High/Disaster)", "خطيرة"),
    ("(still open)", "(بعده مفتوح)"), ("fixed", "انحل"),
    ("Recent acknowledgements:", "آخر التأكيدات:"), ("Nobody acknowledged an alarm recently.", "محد أكد إنذار مؤخراً."),
    ("devices in", "جهاز في"), ("websites/services watched", "مواقع/خدمات مراقبة"),
    ("Planned maintenance:", "الصيانة المجدولة:"), ("No maintenance planned.", "ماكو صيانة مجدولة."),
    ("(active now)", "(شغالة هسة)"), ("Not enough history yet.", "ماكو تاريخ كافي بعد."), ("No power sensors.", "ماكو حساسات كهرباء."),
    ("No active problems ✅", "ماكو مشاكل حالية ✅"), ("No active problems.", "ماكو مشاكل حالية."),
    ("Temperature", "الحرارة"), ("uptime", "نسبة التشغيل"),
    ("running on BATTERY (no main power, no generator)", "يعمل على البطارية (لا كهرباء وطنية ولا مولدة)"),
    ("running on main power", "يعمل على الكهرباء الوطنية"), ("running on the generator", "يعمل على المولدة"),
    ("running on no power sensors", "لا توجد حساسات كهرباء"),
    ("BATTERY (no main power, no generator)", "البطارية (لا وطنية ولا مولدة)"),
    ("main power", "الكهرباء الوطنية"), ("the generator", "المولدة"),
    ("devices up", "أجهزة شغالة"), ("device(s) are down:", "أجهزة طافية:"), ("All devices are up", "كل الأجهزة شغالة"),
    ("Active problems:", "المشاكل الحالية:"), ("active problem(s):", "مشاكل حالية:"), ("No active problems", "لا توجد مشاكل حالية"),
    ("active problems", "مشاكل حالية"), ("Problems:", "المشاكل:"), ("Down:", "الطافية:"),
    ("Uptime last 7 / 30 days:", "نسبة التشغيل آخر 7 / 30 يوم:"), ("Uptime 7 days", "نسبة التشغيل 7 أيام"),
    ("30 days", "30 يوم"), ("battery", "البطارية"), (" for ", " منذ "), ("is UP", "شغال"), ("is DOWN", "طافي"),
    ("ping", "بنگ"), ("temperature", "الحرارة"), ("fiber", "فايبر"), ("Network now", "الشبكة الآن"),
    ("(demo data)", "(بيانات تجريبية)"), ("sites", "مواقع"), ("On battery:", "على البطارية:"),
    ("No temperature sensors report data.", "لا توجد قراءات حرارة."), ("No fiber modules report data.", "لا توجد قراءات فايبر."),
    ("No speed test has run yet. Open the Speed Test tab and press Run now.", "لم يُجرَ فحص سرعة بعد. افتح تبويب Speed Test واضغط Run now."),
    ("Mbps down", "ميگابت تحميل"), ("Mbps up", "ميگابت رفع"), ("failed", "فشل"),
    ("No services are configured.", "لا توجد خدمات مضافة."), ("UP", "شغال"), ("DOWN", "طافي"),
    ("No trend predicts a fault in the next hours", "لا يوجد توقع لعطل في الساعات القادمة"),
    ("is getting worse:", "تسوء تدريجياً:"), ("now, may reach", "الآن، وقد تصل إلى"), ("in about", "خلال حوالي"),
    ("Ask me about a site (e.g. Basra), a device or IP, power, uptime, temperature, fiber, speed or services.",
     "اسألني عن منطقة (مثلاً البصرة)، أو جهاز أو IP، أو الكهرباء، أو نسبة التشغيل، أو الحرارة، أو الفايبر، أو السرعة، أو الخدمات."),
]


EXAMPLES_AR = ["شنو وضع الشبكة؟", "منو الأجهزة الطافية؟", "شنو وضع البصرة؟", "وضع الكهرباء والبطارية",
               "شنو أسخن منطقة؟", "شنو أسوأ منطقة؟", "شنو صار اليوم؟", "نسبة التشغيل هذا الأسبوع",
               "نتائج سرعة الانترنت", "اكو توقع عطل؟", "شنو وضع الخدمات؟", "اكو صيانة مجدولة؟", "بنگ 192.168.88.1"]
AR_NAMES = [("Al-Nisour", "النسور"), ("Baghdad", "بغداد"), ("Samarra", "سامراء"), ("Basra", "البصرة"), ("Mosul", "الموصل"),
            ("Erbil", "أربيل"), ("Najaf", "النجف"), ("Karbala", "كربلاء"),
            ("[Disaster]", "[كارثي]"), ("[High]", "[عالي]"), ("[Average]", "[متوسط]"), ("[Warning]", "[تحذير]"),
            ("[Information]", "[معلومة]"), ("general:", "الإنترنت العام:"),
            # problem names
            ("Running on battery: national power and generator are both off", "يعمل على البطارية: الوطنية والمولدة طافيتان"),
            ("Running on battery: main power and generator are both off", "يعمل على البطارية: الوطنية والمولدة طافيتان"),
            ("Main power cut: running on generator", "انقطاع الوطنية: يعمل على المولدة"), ("Main power cut", "انقطاع الوطنية"),
            ("Unavailable by ICMP ping", "لا يرد على البنگ"), ("Camera offline: no ping reply", "الكاميرا طافية: لا ترد على البنگ"),
            ("High temperature", "حرارة عالية"), ("speed dropped from", "نزلت سرعته من"), ("RX power too low", "إشارة RX ضعيفة جداً"),
            ("RX power too high", "إشارة RX قوية جداً"), ("SFP temperature high", "حرارة SFP عالية"), ("Fiber Cut on", "قطع فايبر في"),
            ("Battery low", "البطارية منخفضة"), ("(limit ", "(الحد "), (" to ", " إلى "), ("Port ", "المنفذ "), ("Fiber ", "الفايبر ")]


def _ar_times(text):
    """5h 57m -> 5س 57د (only in our own Arabic text)."""
    return re.sub(r"\b(\d+)([dhms])\b", lambda m: m.group(1) + {"d": "ي", "h": "س", "m": "د", "s": "ث"}[m.group(2)], text)


def answer_any_language(question, ctx):
    """Replies in the language of the question (Arabic or English)."""
    arabic = bool(re.search("[؀-ۿ]", question))
    reply = answer(question, dict(ctx, arabic=arabic))
    if arabic and reply.startswith("I answer from the live data."):
        reply = ("أجاوب من البيانات الحية. تكدر تسألني (بالعربي أو الإنجليزي)، مثلاً:\n"
                 + "\n".join(f"• {e}" for e in EXAMPLES_AR))
    if arabic:
        for en, ar in AR_NAMES:     # site names in Arabic everywhere (also inside problem names)
            reply = reply.replace(en, ar)
        reply = _ar_times(reply)
        # translate only our own text: problem names (between \x01 and \x02) stay as they are
        parts = re.split("(\x01[^\x02]*\x02)", reply)
        for i, part in enumerate(parts):
            if not part.startswith("\x01"):
                for en, ar in AR_REPLY:
                    part = part.replace(en, ar)
                parts[i] = part
        reply = "".join(parts)
    return reply.replace("\x01", "").replace("\x02", "")


def ask_claude(api_key, model, question, history, ctx):
    """Optional AI mode (Settings): Claude answers using the same live data as context."""
    system = ("You are the assistant of Al-Nisour Monitor, a network monitoring system of Al-Nisour University. "
              "Answer in the same language as the question (Arabic or English), short and practical, "
              "ONLY from the live data in the JSON below. "
              "If something is not in the data, say you don't know. Data marked demo/simulated is not real.\n\n"
              + json.dumps(ctx, ensure_ascii=False, default=str)[:60000])
    msgs = [{"role": h["role"], "content": h["text"]} for h in (history or [])[-8:]
            if h.get("role") in ("user", "assistant") and h.get("text")]
    msgs.append({"role": "user", "content": question})
    req = urllib.request.Request(
        "https://api.anthropic.com/v1/messages",
        data=json.dumps({"model": model, "max_tokens": 800, "system": system, "messages": msgs}).encode(),
        headers={"x-api-key": api_key, "anthropic-version": "2023-06-01", "content-type": "application/json"})
    try:
        r = json.loads(urllib.request.urlopen(req, timeout=60).read())
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"AI service error {e.code}: {e.read()[:200].decode(errors='ignore')}")
    return "".join(b.get("text", "") for b in r.get("content", []))
