"""
  - internet path (like NetPath): every 10 minutes a traceroute to Google DNS shows each hop on the way and
    how long it takes; a hop that adds a lot of delay (or does not answer) is shown red
  - network health score: 0-100 for every site and for the whole network, from devices down, open problems,
    power, unknown devices and internet quality
  - real weather of every province (Open-Meteo, free, no key), next to the device temperatures and the power
"""
import json
import random
import re
import subprocess
import sys
import threading
import time
import urllib.request

TARGET = "8.8.8.8"
SITE_COORDS = {"Al-Nisour": (33.31, 44.37), "Baghdad": (33.31, 44.37), "Samarra": (34.20, 43.87), "Basra": (30.51, 47.78),
               "Mosul": (36.34, 43.13), "Erbil": (36.19, 44.01), "Najaf": (32.00, 44.34), "Karbala": (32.62, 44.02)}
WEATHER_CODES = {0: ("☀️", "Clear", "صافي"), 1: ("🌤️", "Mostly clear", "صافي غالباً"), 2: ("⛅", "Partly cloudy", "غائم جزئياً"),
                 3: ("☁️", "Cloudy", "غائم"), 45: ("🌫️", "Fog", "ضباب"), 48: ("🌫️", "Fog", "ضباب"), 51: ("🌦️", "Drizzle", "رذاذ"),
                 53: ("🌦️", "Drizzle", "رذاذ"), 55: ("🌦️", "Drizzle", "رذاذ"), 61: ("🌧️", "Rain", "مطر"), 63: ("🌧️", "Rain", "مطر"),
                 65: ("🌧️", "Heavy rain", "مطر غزير"), 80: ("🌦️", "Showers", "زخات"), 81: ("🌧️", "Showers", "زخات"),
                 82: ("⛈️", "Heavy showers", "زخات قوية"), 95: ("⛈️", "Thunderstorm", "عاصفة رعدية"), 96: ("⛈️", "Thunderstorm", "عاصفة رعدية")}


# ---------- internet path ----------

def traceroute(target=TARGET, hops=20):
    """[{"hop", "ip", "rtt" (ms or None), "loss" (%)}] using the system's tracert / traceroute."""
    if sys.platform.startswith("win"):
        cmd = ["tracert", "-d", "-w", "800", "-h", str(hops), target]
        kw = {"creationflags": 0x08000000}           # no black window
    else:
        cmd = ["traceroute", "-n", "-w", "1", "-q", "3", "-m", str(hops), target]
        kw = {}
    out = subprocess.run(cmd, capture_output=True, text=True, timeout=120, **kw).stdout
    rows = []
    for line in out.splitlines():
        m = re.match(r"\s*(\d+)\s+(.*)", line)
        if not m:
            continue
        rest = m.group(2)
        times = [float(x) for x in re.findall(r"<?\s*(\d+(?:\.\d+)?)\s*ms", rest)]
        stars = rest.count("*")
        ip = (re.findall(r"(\d+\.\d+\.\d+\.\d+)", rest) or [None])[-1]
        rows.append({"hop": int(m.group(1)), "ip": ip, "rtt": round(sum(times) / len(times), 1) if times else None,
                     "loss": round(100 * stars / max(1, stars + len(times)))})
    return rows


def simulated_path(faults):
    hops = [("192.168.88.1", "MikroTik (gateway)", 1), ("10.100.0.1", "ISP access", 4), ("185.97.85.1", "ISP Baghdad core", 11),
            ("151.236.31.9", "Iraq backbone", 19), ("62.115.48.20", "Telia · Istanbul", 41), ("80.81.194.168", "DE-CIX · Frankfurt", 58),
            ("72.14.236.1", "Google edge", 60), ("8.8.8.8", "Google DNS", 61)]
    slow = random.randrange(2, 6) if faults and random.random() < 0.2 else None
    out, extra = [], 0
    for i, (ip, name, base) in enumerate(hops):
        if i == slow:
            extra = random.uniform(60, 140)
        lost = 100 if i == 3 and random.random() < 0.15 else 0          # some routers do not answer traceroute
        out.append({"hop": i + 1, "ip": ip, "name": name, "rtt": None if lost else round(base * random.uniform(0.9, 1.15) + extra, 1), "loss": lost})
    return out


def mark(path):
    """Adds "added" (delay this hop adds) and "state" (ok / slow / silent) to each hop."""
    prev = 0
    for h in path:
        if h["rtt"] is None:
            h["added"], h["state"] = None, "silent"
            continue
        h["added"] = round(h["rtt"] - prev, 1)
        h["state"] = "slow" if h["added"] > 40 or h["rtt"] > 150 else "ok"
        prev = max(prev, h["rtt"])
    return path


class Path:
    def __init__(self, monitor):
        self.monitor = monitor
        self.latest, self.source, self.updated, self.history = [], None, 0, []

    def save(self, path, source):
        self.latest, self.source, self.updated = mark(path), source, time.time()
        total = next((h["rtt"] for h in reversed(path) if h["rtt"] is not None), None)
        self.history = (self.history + [{"t": self.updated, "total": total, "slow": sum(h["state"] == "slow" for h in path)}])[-144:]

    def tick(self, measure_here):
        now = time.time()
        if now - self.updated < 600:
            return
        if measure_here:
            try:
                self.save(traceroute(), "pc")
            except Exception as e:
                print("Traceroute:", e)
                self.updated = now
        elif self.source != "pc" or now - self.updated > 1800:
            self.save(simulated_path(self.monitor.config.get("random_demo_faults", True)), "simulated")

    def public(self):
        return {"target": TARGET, "hops": self.latest, "source": self.source, "updated": self.updated, "history": self.history}


# ---------- weather ----------

class Weather:
    def __init__(self):
        self.data, self.updated, self.error = {}, 0, None

    def tick(self):
        if time.time() - self.updated < 900:
            return
        self.updated = time.time()
        names = list(SITE_COORDS)
        url = ("https://api.open-meteo.com/v1/forecast?latitude=" + ",".join(str(SITE_COORDS[n][0]) for n in names) +
               "&longitude=" + ",".join(str(SITE_COORDS[n][1]) for n in names) +
               "&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m&timezone=Asia%2FBaghdad")
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Al-Nisour-Monitor"})
            with urllib.request.urlopen(req, timeout=20) as r:
                got = json.load(r)
            got = got if isinstance(got, list) else [got]
            for name, g in zip(names, got):
                c = g.get("current", {})
                ico, en, ar = WEATHER_CODES.get(c.get("weather_code"), ("🌡️", "", ""))
                self.data[name] = {"temp": c.get("temperature_2m"), "humidity": c.get("relative_humidity_2m"),
                                   "wind": c.get("wind_speed_10m"), "code": c.get("weather_code"), "icon": ico, "en": en, "ar": ar,
                                   "time": c.get("time")}
            self.error = None
        except Exception as e:
            self.error = str(e)[:150]

    def public(self, monitor, sites_info):
        cfg = monitor.config
        default_site = cfg.get("default_site", "Al-Nisour")
        power = {s["site"]: s for s in sites_info}
        out = []
        for site in sorted({d.get("site") or default_site for d in cfg.get("devices", [])}):
            temps = [(d["name"], monitor.results.get(d["id"], {}).get("temperature")) for d in cfg.get("devices", [])
                     if (d.get("site") or default_site) == site and d.get("enabled", True)]
            temps = [(n, t) for n, t in temps if isinstance(t, (int, float))]
            hottest = max(temps, key=lambda x: x[1]) if temps else None
            p = power.get(site, {})
            out.append({"site": site, "weather": self.data.get(site), "hottest": {"name": hottest[0], "temp": hottest[1]} if hottest else None,
                        "power": p.get("source"), "on_battery": bool((p.get("battery") or {}).get("on_battery"))})
        return {"items": out, "updated": self.updated, "error": self.error}


# ---------- health score ----------

def health(monitor, db, lan, quality):
    cfg = monitor.config
    default_site = cfg.get("default_site", "Al-Nisour")
    demo = cfg.get("demo_mode")
    devices = [d for d in cfg.get("devices", []) if d.get("enabled", True)]
    site_of = {d["name"]: d.get("site") or default_site for d in devices}
    sites = sorted({d.get("site") or default_site for d in devices})
    problems = [p for p in db.list_problems(demo, "active", 1000) if not p.get("parent")]
    unknown = {}
    for s in lan.public(cfg)["sites"]:
        unknown[s["site"]] = sum(1 for c in s["clients"] if c["online"] and c["status"] == "unknown")
    inet_bad = any(v >= 3 for v in quality.bad.values())
    out = []
    for site in sites:
        devs = [d for d in devices if (d.get("site") or default_site) == site]
        score, why = 100.0, []
        watched = [d for d in devs if d.get("type") != "power"]
        down = [d for d in watched if monitor.results.get(d["id"], {}).get("reachable") is False]
        if watched and down:
            lose = 60 * len(down) / len(watched)
            score -= lose
            why.append([round(lose), f"{len(down)}/{len(watched)} devices down", f"{len(down)}/{len(watched)} أجهزة طافية"])
        mains = [d for d in devs if d.get("power_source") == "national"]
        gens = [d for d in devs if d.get("power_source") == "generator"]
        up = lambda ds: any(monitor.results.get(d["id"], {}).get("reachable") for d in ds)
        if mains and not up(mains):
            if gens and up(gens):
                score -= 5
                why.append([5, "on generator", "على المولدة"])
            else:
                score -= 30
                why.append([30, "no power (battery)", "بدون كهرباء (بطارية)"])
        sp = [p for p in problems if p["host"] == site or site_of.get(p["host"]) == site]
        pen = min(35, sum({5: 20, 4: 8, 3: 3, 2: 1}.get(p["severity"], 0) for p in sp))
        if pen:
            score -= pen
            why.append([pen, f"{len(sp)} open problems", f"{len(sp)} مشاكل مفتوحة"])
        if unknown.get(site):
            score -= min(15, 5 * unknown[site])
            why.append([min(15, 5 * unknown[site]), f"{unknown[site]} unknown device(s)", f"{unknown[site]} جهاز غريب"])
        if site == default_site and inet_bad:
            score -= 10
            why.append([10, "bad internet quality", "جودة إنترنت سيئة"])
        out.append({"site": site, "score": max(0, round(score)), "why": why, "devices": len(devs)})
    total = sum(s["devices"] for s in out) or 1
    overall = round(sum(s["score"] * s["devices"] for s in out) / total)
    return {"overall": overall, "sites": out}
