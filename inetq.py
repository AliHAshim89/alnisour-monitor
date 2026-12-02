"""
Internet quality all the time (SmokePing style): every minute 10 pings to Google, Cloudflare and Quad9
-> average / lowest / highest time, jitter (how much it jumps) and packet loss, saved for the charts.
Measured from the PC next to the devices (server.py, or agent.bat which sends it to the website): from the
website it would only measure Render's data centre. Without the PC the website shows simulated values.
"""
import random
import statistics
import threading
import time

import extras

TARGETS = [("google", "Google DNS", "8.8.8.8"), ("cloudflare", "Cloudflare", "1.1.1.1"), ("quad9", "Quad9", "9.9.9.9")]
METRICS = ("avg", "min", "max", "jitter", "loss")


def measure(ip, count=10):
    """{avg, min, max, jitter, loss} from `count` pings."""
    r = extras.ping_device(ip, count)
    rtts = r.get("rtt_ms") or []
    loss = float(r.get("loss_pct", 100))
    if not rtts:
        return {"avg": None, "min": None, "max": None, "jitter": None, "loss": 100.0}
    jitter = statistics.mean(abs(a - b) for a, b in zip(rtts, rtts[1:])) if len(rtts) > 1 else 0.0
    return {"avg": round(statistics.mean(rtts), 1), "min": min(rtts), "max": max(rtts),
            "jitter": round(jitter, 1), "loss": round(loss, 1)}


def measure_all():
    out = {}
    threads = []
    for tid, _, ip in TARGETS:
        t = threading.Thread(target=lambda tid=tid, ip=ip: out.__setitem__(tid, measure(ip)), daemon=True)
        t.start()
        threads.append(t)
    for t in threads:
        t.join(30)
    return out


class Quality:
    def __init__(self, monitor, db):
        self.monitor, self.db = monitor, db
        self.latest, self.source, self.updated = {}, None, 0
        self.bad = {}           # target -> minutes in a row with bad quality
        self.sim_state = {tid: {"base": b, "spike": 0} for (tid, _, _), b in zip(TARGETS, (48, 41, 63))}

    def save(self, results, source, now):
        rows = []
        for tid, m in results.items():
            if tid not in {t[0] for t in TARGETS} or not isinstance(m, dict):
                continue
            for k in METRICS:
                v = m.get(k)
                if isinstance(v, (int, float)) and not isinstance(v, bool):
                    rows.append((0, "inet:" + tid, k, source, now, float(v)))
            bad = (m.get("loss") or 0) >= 5 or (m.get("avg") or 0) >= 150
            self.bad[tid] = self.bad.get(tid, 0) + 1 if bad else 0
        if rows:
            self.db.add_history(rows)
        self.latest, self.source, self.updated = results, source, now

    def simulate(self, now):
        out = {}
        evening = 18 <= time.localtime(now).tm_hour <= 23          # busier internet in the evening
        faults = self.monitor.config.get("random_demo_faults", True)
        for tid, st in self.sim_state.items():
            if faults and st["spike"] <= 0 and random.random() < 0.01:
                st["spike"] = random.randint(3, 8)                   # a few bad minutes
            spike = st["spike"] > 0
            st["spike"] -= 1
            base = st["base"] * (1.25 if evening else 1) * (2.6 if spike else 1)
            rtts = [max(5, random.gauss(base, base * (0.25 if spike else 0.08))) for _ in range(10)]
            lost = sum(random.random() < (0.12 if spike else 0.004) for _ in range(10))
            got = rtts[:10 - lost] or [base]
            jitter = statistics.mean(abs(a - b) for a, b in zip(got, got[1:])) if len(got) > 1 else 0
            out[tid] = {"avg": round(statistics.mean(got), 1), "min": round(min(got), 1), "max": round(max(got), 1),
                        "jitter": round(jitter, 1), "loss": round(lost * 10.0, 1)}
        return out

    def tick(self, now, measure_here):
        """Once a minute. measure_here: this is the PC (not the website)."""
        if now - self.updated < 58:
            return
        if measure_here:
            self.save(measure_all(), "pc", now)
        elif self.source != "pc" or now - self.updated > 170:     # website without the PC agent: simulated
            if not self.db.history(0, "inet:" + TARGETS[0][0], "avg", now - 6 * 3600):
                for t in range(int(now - 24 * 3600), int(now - 60), 300):      # first time: a day of history
                    self.save(self.simulate(t), "simulated", t)
            self.save(self.simulate(now), "simulated", now)

    def history(self, hours):
        since = time.time() - hours * 3600
        out = {}
        for tid, name, ip in TARGETS:
            series = {}
            for k in METRICS:
                for item, clock, v in self.db.history(0, "inet:" + tid, k, since):
                    series.setdefault(round(clock), {"t": round(clock), "src": item})[k] = v
            pts = sorted(series.values(), key=lambda p: p["t"])
            step = max(1, len(pts) // 360)                          # at most ~360 points per chart
            out[tid] = {"name": name, "ip": ip, "points": pts[::step]}
        return out

    def public(self, hours):
        return {"latest": self.latest, "source": self.source, "updated": self.updated,
                "targets": [{"id": t, "name": n, "ip": ip} for t, n, ip in TARGETS], "history": self.history(hours)}

    def problems(self, severity):
        out = {}
        if self.source == "simulated" and not self.monitor.config.get("random_demo_faults", True):
            return out
        for tid, name, _ in TARGETS:
            if self.bad.get(tid, 0) >= 3 and time.time() - self.updated < 300:
                m = self.latest.get(tid, {})
                out[f"net:inet:{tid}"] = (severity["warning"], "Internet",
                                          f"Bad internet quality to {name}: {m.get('avg')} ms, {m.get('loss')}% loss")
        return out
