"""
Failure prediction ("AI" risk score): learns from each device's own history and says, in plain Arabic and
English, what is likely to fail, how soon, and why.

For every device it looks at the last 1-2 days:
  - fiber RX power (dBm) falling      -> when will it reach the alarm limit?
  - temperature rising                -> when will it reach the device's limit?
  - link drops / port speed drops     -> are they getting more frequent?
  - restarts / power cuts             -> the device keeps going down
  - ping time much higher than normal
Each sign gives a probability of failure; together they make the risk score (0-100 %), the most likely
time to failure and the reasons.

Degrader: in demo / simulated mode a few city links get worse slowly and realistically (Samarra fiber,
Basra overheating, Mosul unstable uplink), so the predictions have something real to find.
"""
import json
import math
import random
import zlib

import simulator

H = 3600
DAY = 86400
FIBER_CUT_DBM = -40
CITY_AR = {"Al-Nisour": "النسور", "Baghdad": "بغداد", "Samarra": "سامراء", "Basra": "البصرة", "Mosul": "الموصل",
           "Erbil": "أربيل", "Najaf": "النجف", "Karbala": "كربلاء"}
LRM = "‎"      # keeps "-26.4" readable inside Arabic text


def ar_place(text):
    for en, ar in CITY_AR.items():
        text = text.replace(en, ar)
    return text


def num(v, digits=1):
    s = f"{v:.{digits}f}"
    return LRM + s if v < 0 else s


# ---------------------------------------------------------------- time to failure in words

def eta_en(h):
    if h is None:
        return ""
    if h < 1:
        return "less than an hour"
    if h < 36:
        n = max(1, round(h))
        return f"{n} hour" + ("s" if n > 1 else "")
    n = max(2, round(h / 24))
    return f"{n} days"


def eta_ar(h):
    if h is None:
        return ""
    if h < 1:
        return "أقل من ساعة"
    if h < 36:
        n = max(1, round(h))
        return {1: "ساعة", 2: "ساعتين"}.get(n, f"{n} ساعات" if n <= 10 else f"{n} ساعة")
    n = max(2, round(h / 24))
    return {2: "يومين"}.get(n, f"{n} أيام" if n <= 10 else f"{n} يوم")


# ---------------------------------------------------------------- maths

def fit(points):
    """Least squares over [(clock, value)]: (slope per hour, value now on the line, R²)."""
    n = len(points)
    if n < 6:
        return None
    t0 = points[0][0]
    xs = [(t - t0) / H for t, _ in points]
    ys = [v for _, v in points]
    mx, my = sum(xs) / n, sum(ys) / n
    sxx = sum((x - mx) ** 2 for x in xs)
    if sxx == 0:
        return None
    slope = sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / sxx
    ss_tot = sum((y - my) ** 2 for y in ys)
    ss_res = sum((y - (my + slope * (x - mx))) ** 2 for x, y in zip(xs, ys))
    r2 = 1 - ss_res / ss_tot if ss_tot else 0
    return slope, my + slope * (xs[-1] - mx), max(0.0, r2)


def buckets(points, size):
    """Averages per `size` seconds: [(clock, value)] (smooths noise and evens out uneven sampling)."""
    out = {}
    for t, v in points:
        b = out.setdefault(int(t // size), [0.0, 0.0, 0])
        b[0] += t
        b[1] += v
        b[2] += 1
    return [(s[0] / s[2], s[1] / s[2]) for _, s in sorted(out.items())]


def p_from_eta(eta_h):
    """Chance that it fails within the next 3 days, from the hours left on the trend."""
    return math.exp(-max(0.0, eta_h) / 90)


# ---------------------------------------------------------------- degrading simulated links

SCENARIOS = [
    # Samarra: the fiber connector gets dirty / the cable bends: RX power falls faster and faster until no light
    {"id": "samarra_fiber", "device": "site_samarra_switch", "kind": "fiber", "days": 5.0, "start": 0.30},
    # Basra: the cooling fan is failing: the switch gets a little hotter every hour until it shuts down
    {"id": "basra_heat", "device": "site_basra_switch", "kind": "heat", "days": 3.0, "start": 0.52},
    # Mosul: a bad patch cord: more and more speed drops and short link drops, then the link dies
    {"id": "mosul_flaps", "device": "site_mosul_switch", "kind": "flaps", "days": 4.0, "start": 0.45},
]
HEALTHY_AFTER_REPAIR_H = 3


class Degrader:
    def __init__(self, db):
        self.db = db
        self.anchor = {}            # scenario id -> when the slow decline started

    def active(self, cfg, fake_ids):
        devs = {d["id"]: d for d in cfg.get("devices", []) if d.get("enabled", True)}
        if not cfg.get("prediction_demo", True):
            return []
        return [(s, devs[s["device"]]) for s in SCENARIOS if s["device"] in devs and s["device"] in fake_ids]

    def start_of(self, s, now):
        a = self.anchor.get(s["id"])
        if a is None:
            saved = self.db.get_kv("degrade:" + s["id"])
            a = float(saved) if saved else now - s["start"] * s["days"] * DAY
            if not saved:
                self.db.set_kv("degrade:" + s["id"], a)
            self.anchor[s["id"]] = a
        return a

    def progress(self, s, t, now=None):
        """0 = healthy ... 1 = failed (stays failed until repaired)."""
        a = self.start_of(s, now or t)
        return max(0.0, (t - a) / (s["days"] * DAY))

    def failed(self, dev_id, now):
        s = next((s for s in SCENARIOS if s["device"] == dev_id), None)
        return bool(s) and self.progress(s, now) >= 1

    def repair(self, dev_id, now):
        """A technician fixed it: healthy for a few hours, then (in the demo) it slowly starts again."""
        for s in SCENARIOS:
            if s["device"] == dev_id:
                a = now + HEALTHY_AFTER_REPAIR_H * H
                self.anchor[s["id"]] = a
                self.db.set_kv("degrade:" + s["id"], a)
                self.db.set_kv("repaired:" + dev_id, now)
                return True
        return False

    @staticmethod
    def _rand(*key):
        return random.Random(zlib.crc32(repr(key).encode())).random()     # same value after a restart

    def values(self, s, dev, t, now):
        """What the degraded readings are at time t: dict with rx / temp / down / speed_drop / latency_add."""
        f = self.progress(s, t, now)
        daily = math.sin((t % DAY) / DAY * 2 * math.pi - math.pi / 2)
        noise = self._rand(s["id"], int(t // 60)) - 0.5
        out = {}
        if s["kind"] == "fiber":
            out["rx"] = FIBER_CUT_DBM if f >= 1 else round(-18.5 + 0.5 * daily - 21.5 * min(f, 1) ** 1.4 + noise * 0.6, 2)
        elif s["kind"] == "heat":
            base = simulator.DEVICE_TEMP[simulator.region(dev.get("site"))]
            out["temp"] = round(base + 1.5 * daily + 13 * min(f, 1) ** 1.3 + noise * 1.2, 1)
            out["down"] = f >= 1            # thermal shutdown
        elif s["kind"] == "flaps":
            per_day = 5 + 150 * min(f, 1) ** 1.6       # on top of the normal (random) drops of every switch
            slot = int(t // 300)            # 5-minute slots
            hit = self._rand(s["id"], "ev", slot) < per_day / 288
            out["speed_drop"] = hit
            out["down"] = f >= 1 or (hit and self._rand(s["id"], "flap", slot) < 0.35 and t % 300 < 25)
            out["latency_add"] = round(30 * min(f, 1) ** 1.5 + abs(noise) * 10 * f, 1)
        return out

    def apply(self, cfg, results, fake_ids, now):
        """Changes this check's simulated readings."""
        for s, dev in self.active(cfg, fake_ids):
            r = results.get(dev["id"])
            if not r or not r.get("reachable"):
                continue
            v = self.values(s, dev, now, now)
            if v.get("down"):
                results[dev["id"]] = {"reachable": False, "latency": None, "ports": None, "fiber": None,
                                      "temperature": None,
                                      "error": "Thermal shutdown" if s["kind"] == "heat" else "Link failed"}
                continue
            if "rx" in v and r.get("fiber"):
                r["fiber"][0]["rx"] = v["rx"]
            if "temp" in v and r.get("temperature") is not None:
                r["temperature"] = v["temp"]
            if v.get("speed_drop") and r.get("ports"):
                p = r["ports"][0]
                p["speed"] = max(10, p["speed"] // 10)
            if v.get("latency_add") and r.get("latency") is not None:
                r["latency"] = round(r["latency"] + v["latency_add"], 1)

    def backfill(self, cfg, demo, fake_ids, now):
        """Rewrites the saved history of the degrading devices once, so the charts and the trend agree."""
        for s, dev in self.active(cfg, fake_ids):
            a = self.start_of(s, now)
            key = f"degrade_fill:{int(demo)}:{s['id']}"
            if self.db.get_kv(key) == str(a):
                continue
            self.db.set_kv(key, a)
            since = now - 3 * DAY
            metric = {"fiber": "rx", "heat": "temp", "flaps": "speed"}[s["kind"]]
            item = "" if metric == "temp" else "GigabitEthernet0/1"
            with self.db.lock, self.db.conn:
                if s["kind"] != "flaps":     # flaps: the extra drops are added on top of the normal ones
                    self.db.conn.execute("DELETE FROM history WHERE demo=? AND device=? AND metric=? AND item=? AND clock>=?",
                                         (int(demo), dev["id"], metric, item, since))
                else:
                    self.db.conn.execute("DELETE FROM history WHERE demo=? AND device=? AND metric='latency' AND clock>=?",
                                         (int(demo), dev["id"], since))
            rows, t = [], since
            port = "GigabitEthernet0/1"
            while t < now - 60:
                v = self.values(s, dev, t, now)
                if s["kind"] == "fiber":
                    rows.append((int(demo), dev["id"], "rx", port, t, v["rx"]))
                elif s["kind"] == "heat" and not v.get("down"):
                    rows.append((int(demo), dev["id"], "temp", "", t, v["temp"]))
                elif s["kind"] == "flaps":
                    if v["speed_drop"]:
                        rows.append((int(demo), dev["id"], "speed", port, t, 100))
                    rows.append((int(demo), dev["id"], "latency", "", t,
                                 round(2 + self._rand("lat", int(t)) * 9 + v["latency_add"], 1)))
                    if v["down"]:
                        rows += [(int(demo), dev["id"], "up", "", t, 0), (int(demo), dev["id"], "up", "", t + 40, 1)]
                t += 300
            self.db.add_history(rows)


# ---------------------------------------------------------------- the predictor

class Predictor:
    def __init__(self, db):
        self.db = db
        self.items = []             # every device's latest result, riskiest first
        self.flagged = set()        # devices with an open prediction alarm (hysteresis)
        self.next_run = 0
        self.updated = None

    def run(self, cfg, demo, devices, results, now, force=False):
        if now < self.next_run and not force:
            return
        self.next_run = now + cfg.get("prediction_seconds", 60)
        th = cfg.get("thresholds", {})
        by_id = {d["id"]: d for d in devices}
        devices = [d for d in devices if d.get("type") != "power" and d.get("enabled", True)]
        # learn what is normal for each kind of device: the middle value of the same type in the whole network
        stats = {d["id"]: self.events(d, demo, now) for d in devices}
        fleet = {}
        for d in devices:
            fleet.setdefault(d.get("type"), []).append(stats[d["id"]])
        med = lambda xs: sorted(xs)[len(xs) // 2]
        normal = {k: {"size": len(v), **{f: med([s[f] for s in v]) for f in ("n24", "n0", "long")}}
                  for k, v in fleet.items()}
        out = []
        for d in devices:
            try:
                item = self.device(d, by_id, th, demo, results.get(d["id"], {}), now,
                                   stats[d["id"]], normal[d.get("type")])
            except Exception as e:      # one bad history must never stop the others
                print("Prediction error", d["id"], e)
                continue
            out.append(item)
        out.sort(key=lambda i: -i["risk"])
        self.items = out
        self.updated = now

    def events(self, d, demo, now):
        """Short link drops (back within 10 min), port speed drops and long outages in the last 2 days."""
        # after a technician's visit the old drops / outages no longer count
        start = max(now - 2 * DAY, float(self.db.get_kv("repaired:" + d["id"]) or 0))
        ups = self.db.history(demo, d["id"], "up", start)
        flaps, long_downs = [], 0
        for i in range(1, len(ups)):
            if ups[i - 1][2] and not ups[i][2]:
                back = next((t for _, t, v in ups[i:] if v), now)
                if back - ups[i][1] < 600:
                    flaps.append(ups[i][1])
                else:
                    long_downs += 1
        drops = set()
        if "ports" in d.get("checks", []):
            speeds = self.db.history(demo, d["id"], "speed", start)
            best = {}
            for item, _, v in speeds:
                best[item] = max(best.get(item, 0), v)
            # the uplink is the fastest port (Gi0/1 on a switch, ether1 on a MikroTik): that is the one that matters
            up_port = min(best, key=lambda p: (-best[p], p)) if best else None
            drops = {int(t // 300) for item, t, v in speeds if item == up_port and v < best[item] * 0.5}
        ev = sorted(flaps + [b * 300 for b in drops])
        return {"events": ev, "n24": sum(t >= now - DAY for t in ev),
                "n0": sum(now - 2 * DAY <= t < now - DAY for t in ev), "long": long_downs}

    def device(self, d, by_id, th, demo, live, now, st, normal):
        own = d.get("thresholds") or {}
        lim = lambda k, dflt: own.get(k, th.get(k, dflt))
        checks = d.get("checks", [])
        repaired = float(self.db.get_kv("repaired:" + d["id"]) or 0)
        since = max(now - 2 * DAY, repaired)
        hist = lambda metric, start=since: self.db.history(demo, d["id"], metric, start)
        site = d.get("site") or "Al-Nisour"
        factors = []
        spark = None

        # 1. fiber light falling
        if "fiber" in checks:
            red = lim("fiber_rx_red_dbm", -30)
            rows = hist("rx", max(since, now - DAY))
            for port in sorted({i for i, _, _ in rows}):
                pts = [(t, v) for i, t, v in rows if i == port and v > FIBER_CUT_DBM]
                if len(pts) < 12 or pts[-1][0] < now - 900:
                    continue
                cur = sum(v for _, v in pts[-5:]) / len(pts[-5:])
                hourly = buckets(pts, 1800)
                f = fit(hourly)
                if not f or cur <= red:
                    continue
                slope, _, r2 = f
                per_day = -slope * 24
                if slope < -0.03 and r2 >= 0.45:
                    eta = (red - cur) / slope
                    p = p_from_eta(eta) * (0.6 + 0.4 * r2)
                    factors.append({
                        "key": "fiber", "p": p, "eta": eta, "metric": "rx", "port": port,
                        "en": f"Fiber RX on {port} is falling {per_day:.1f} dB a day (now {cur:.1f} dBm, alarm at {red} dBm)",
                        "ar": f"إشارة الفايبر على {port} تنزل {per_day:.1f} ديسيبل باليوم "
                              f"(هسه {num(cur)} dBm، والإنذار عند {num(red, 0)})",
                        "fix_en": "Clean or replace the fiber connector, check the cable for sharp bends or damage",
                        "fix_ar": "نظّف أو بدّل كونيكتر الفايبر، وافحص الكيبل من الانحناءات أو الضرر",
                        "conf": r2, "n": len(pts)})
                    spark = spark or self.sparkline(hist("rx", now - 2 * DAY), port, cur, red, slope, eta, now, "dBm")

        # 2. temperature rising
        if "temperature" in checks:
            limit = lim("device_temp_c", 60)
            pts = [(t, v) for _, t, v in hist("temp", max(since, now - DAY))]
            if len(pts) >= 12 and pts[-1][0] > now - 900:
                cur = sum(v for _, v in pts[-5:]) / len(pts[-5:])
                f = fit(buckets(pts, 1800))
                if f and cur < limit:
                    slope, _, r2 = f
                    if slope > 0.04 and r2 >= 0.4:
                        eta = (limit - cur) / slope
                        p = p_from_eta(eta) * (0.6 + 0.4 * r2)
                        factors.append({
                            "key": "heat", "p": p, "eta": eta, "metric": "temp",
                            "en": f"Temperature is rising {slope * 24:.1f} °C a day (now {cur:.0f} °C, limit {limit:.0f} °C)",
                            "ar": f"الحرارة ترتفع {slope * 24:.1f} درجة باليوم (هسه {cur:.0f}°، والحد {limit:.0f}°)",
                            "fix_en": "Check the cooling fan and the air conditioning of the room",
                            "fix_ar": "افحص مروحة التبريد والتكييف بالغرفة",
                            "conf": r2, "n": len(pts)})
                        spark = spark or self.sparkline(hist("temp", now - 2 * DAY), "", cur, limit, slope, eta, now, "°C")
                    elif limit - cur < 4:
                        factors.append({"key": "hot", "p": 0.25, "eta": None, "metric": "temp",
                                        "en": f"Running close to its limit ({cur:.0f} °C of {limit:.0f} °C)",
                                        "ar": f"يشتغل قريب من الحد ({cur:.0f}° من {limit:.0f}°)",
                                        "fix_en": "Check the cooling", "fix_ar": "افحص التبريد", "conf": 0.6, "n": len(pts)})

        # 3. link drops and port speed drops: many more than similar devices, and more every day
        if normal["size"] >= 3:          # needs a few devices of the same kind to know what "normal" is
            n24, n0 = st["n24"], st["n0"]
            extra, extra0 = n24 - normal["n24"], n0 - normal["n0"]
            scale = max(8.0, 1.5 * math.sqrt(normal["n24"] + 1))
            if extra > 2 * scale:
                grow = extra - extra0            # how many more per day than the day before
                eta = (150 - extra) / grow * 24 if grow > scale / 2 and extra < 150 else (6 if extra >= 150 else None)
                p = min(0.85, 1 - math.exp(-extra / 70)) * (1.0 if grow > 0 else 0.6)
                if eta is not None:
                    p = max(p, p_from_eta(eta) * 0.9)
                factors.append({
                    "key": "flaps", "p": p, "eta": eta, "metric": "flaps",
                    "en": f"{n24} link drops / speed drops in 24 h, {extra} more than similar devices "
                          f"(was {n0} the day before)",
                    "ar": f"{n24} انقطاع أو نزول سرعة خلال 24 ساعة، أكثر من الأجهزة المشابهة بـ{extra} "
                          f"(كانت {n0} باليوم اللي قبله)",
                    "fix_en": "Check the uplink cable and port, replace the patch cord",
                    "fix_ar": "افحص كيبل الخط والمنفذ، وبدّل الباتش كورد",
                    "conf": min(1.0, extra / (4 * scale)), "n": len(st["events"])})
                spark = spark or self.event_spark(st["events"], now)

            # 4. long outages / restarts: more than similar devices (power cuts hit every site, that is normal)
            more = st["long"] - normal["long"]
            if more >= 3:
                factors.append({"key": "restarts", "p": min(0.3, 0.08 * more), "eta": None, "metric": "up",
                                "en": f"Went down {st['long']} times in 2 days, {more} more than similar devices",
                                "ar": f"طفى {st['long']} مرات خلال يومين، أكثر من الأجهزة المشابهة بـ{more}",
                                "fix_en": "Check the power supply and the UPS battery",
                                "fix_ar": "افحص الكهرباء وبطارية الـUPS", "conf": 0.7, "n": st["long"]})

        # 5. ping time far above normal
        lat = [(t, v) for _, t, v in hist("latency", now - 2 * DAY)]
        recent = [v for t, v in lat if t >= now - H]
        older = [v for t, v in lat if t < now - DAY]
        if len(recent) >= 5 and len(older) >= 10:
            a, b = sum(recent) / len(recent), sorted(older)[len(older) // 2]
            if a > 2 * b and a - b > 12:
                factors.append({"key": "latency", "p": 0.18, "eta": None, "metric": "latency",
                                "en": f"Ping time is {a / b:.1f}× higher than normal ({a:.0f} ms, normally {b:.0f} ms)",
                                "ar": f"زمن البنگ أعلى من الطبيعي {a / b:.1f} مرة ({a:.0f} ms، الطبيعي {b:.0f} ms)",
                                "fix_en": "Look for errors on the uplink port", "fix_ar": "افحص أخطاء منفذ الخط",
                                "conf": 0.6, "n": len(recent)})

        risk = 1 - math.prod(1 - f["p"] for f in factors) if factors else 0.0
        factors.sort(key=lambda f: -f["p"])
        main = factors[0] if factors else None
        etas = [f["eta"] for f in factors if f["eta"] is not None and f["p"] >= 0.2]
        eta = min(etas) if etas else None
        level = "critical" if risk >= 0.75 else "high" if risk >= 0.5 else "medium" if risk >= 0.25 else "low"
        conf = (sum(f["conf"] * f["p"] for f in factors) / sum(f["p"] for f in factors)) if factors else 1.0
        # which cable on the map it is about: the device's way to the internet for fiber / link problems
        cable = "up:" + d["id"] if d.get("uplink") and main and main["key"] in ("fiber", "flaps", "latency") else None
        head_en, head_ar = self.headline(d, site, main, eta)
        return {"device": d["id"], "device_name": d["name"], "site": site, "risk": round(risk * 100),
                "level": level, "eta_hours": round(eta, 1) if eta is not None else None,
                "eta_en": eta_en(eta), "eta_ar": eta_ar(eta), "confidence": round(conf * 100),
                "headline_en": head_en, "headline_ar": head_ar, "cable": cable,
                "metric": main["metric"] if main else None, "kind": main["key"] if main else None,
                "reasons": [{"key": f["key"], "en": f["en"], "ar": f["ar"], "weight": round(f["p"] * 100)} for f in factors],
                "fix_en": main["fix_en"] if main else "", "fix_ar": main["fix_ar"] if main else "",
                "spark": spark, "reachable": live.get("reachable"), "checked": now}

    @staticmethod
    def headline(d, site, main, eta):
        if not main:
            return "No warning signs", "ما اكو علامات خطر"
        within_en = f" within {eta_en(eta)}" if eta is not None else ""
        within_ar = f" خلال {eta_ar(eta)}" if eta is not None else ""
        k, site_ar, name_ar = main["key"], CITY_AR.get(site, site), ar_place(d["name"])
        if d["name"] == f"{site} Core Switch":
            name_ar = f"السويج الرئيسي في {site_ar}"
        if k == "fiber":
            return f"{site} fiber will likely fail{within_en}", f"فايبر {site_ar} على الأغلب راح يعطل{within_ar}"
        if k in ("heat", "hot"):
            return (f"{d['name']} will likely overheat{within_en}",
                    f"{name_ar} على الأغلب راح توصل حرارته للحد الخطر{within_ar}")
        if k == "flaps":
            return (f"{site} uplink is unstable and will likely go down{within_en}",
                    f"خط {site_ar} غير مستقر وعلى الأغلب راح ينقطع{within_ar}")
        if k == "restarts":
            return f"{d['name']} keeps going down", f"{name_ar} يطفى بشكل متكرر"
        return f"{d['name']} is getting slower", f"{name_ar} صار أبطأ من الطبيعي"

    @staticmethod
    def sparkline(rows, port, cur, limit, slope, eta, now, unit):
        pts = buckets([(t, v) for i, t, v in rows if (not port or i == port) and v > FIBER_CUT_DBM], 3600)
        end = now + min(eta, 96) * H
        return {"points": [[round(t), round(v, 2)] for t, v in pts], "limit": limit, "unit": unit,
                "projection": [[round(now), round(cur, 2)], [round(end), round(cur + slope * min(eta, 96), 2)]]}

    @staticmethod
    def event_spark(events, now):
        per = [0] * 12                       # events per 4 hours, last 2 days
        for t in events:
            i = int((t - (now - 2 * DAY)) // (4 * H))
            if 0 <= i < 12:
                per[i] += 1
        return {"points": [[round(now - 2 * DAY + (i + 0.5) * 4 * H), v] for i, v in enumerate(per)],
                "limit": None, "unit": "events / 4h", "bars": True}

    # ---- what the rest of the program uses

    def public(self, limit=None):
        return self.items[:limit] if limit else self.items

    def legacy(self):
        """The old prediction list (assistant, problems): only the devices with a real risk."""
        out = []
        for i in self.items:
            if i["risk"] < 25:
                continue
            out.append({"device": i["device"], "device_name": i["device_name"], "metric": i["metric"] or "risk",
                        "severity": 4 if i["level"] == "critical" else 3 if i["level"] == "high" else 2,
                        "eta_hours": i["eta_hours"], "value": i["risk"], "limit": 100,
                        "message": f"{i['headline_en']} · risk {i['risk']}% · {i['reasons'][0]['en']}",
                        "message_ar": f"{i['headline_ar']} · نسبة الخطر {i['risk']}٪ · {i['reasons'][0]['ar']}",
                        **{k: i[k] for k in ("risk", "level", "headline_en", "headline_ar", "site", "cable")}})
        return out

    def problems(self, severity):
        """An alarm for high risks: opens at 55 %, closes below 40 % (no flicker around the limit)."""
        out = {}
        for i in self.items:
            on = i["risk"] >= 55 or (i["device"] in self.flagged and i["risk"] >= 40)
            if on and i["reachable"] is not False:
                self.flagged.add(i["device"])
                sev = severity["high"] if i["level"] == "critical" else severity["average"] if i["level"] == "high" \
                    else severity["warning"]
                out[f"{i['device']}:predict:{i['metric']}"] = (
                    sev, i["device_name"], f"Prediction: {i['headline_en']} (risk {i['risk']}%)")
            else:
                self.flagged.discard(i["device"])
        return out
