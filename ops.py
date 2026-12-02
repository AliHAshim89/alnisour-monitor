"""
Operations helpers:
  - flapping: a device or port that keeps going down and up (4+ changes in 10 minutes) becomes ONE
    "Unstable (flapping)" alert; its many down / up alerts are folded under it and send nothing of their own
  - MTTA / MTTR: mean time to acknowledge and mean time to repair, from the problems history
  - end-of-shift handover: what happened during the shift, what is still open, and the handover note
"""
import collections
import json
import threading
import time

FLAP_WINDOW, FLAP_CHANGES = 600, 4


class Flapping:
    def __init__(self, monitor):
        self.monitor = monitor
        self.lock = threading.Lock()
        self.last = {}                                  # (device, port or "") -> up?
        self.changes = collections.defaultdict(list)     # (device, port or "") -> [change times]

    def _note(self, key, up, now):
        old = self.last.get(key)
        self.last[key] = up
        if old is not None and old != up:
            self.changes[key].append(now)

    def observe(self):
        """Called before every problem check: remember each up / down change of devices and ports."""
        now = time.time()
        with self.lock:
            for dev_id, r in list(self.monitor.results.items()):
                if r.get("reachable") is not None:
                    self._note((dev_id, ""), bool(r["reachable"]), now)
                for p in r.get("ports") or []:
                    self._note((dev_id, p.get("name", "")), bool(p.get("up")), now)
            for key in list(self.changes):
                self.changes[key] = [t for t in self.changes[key] if now - t < FLAP_WINDOW]
                if not self.changes[key]:
                    del self.changes[key]

    def demo(self, dev_id, port, now):
        """Demo button: a port that went down and up 6 times in the last minutes."""
        with self.lock:
            self.changes[(dev_id, port)] = [now - 300 + i * 50 for i in range(6)]

    def flapping(self):
        with self.lock:
            return {k: list(v) for k, v in self.changes.items() if len(v) >= FLAP_CHANGES}

    def problems(self, severity):
        self.observe()
        names = {d["id"]: d["name"] for d in self.monitor.config.get("devices", [])}
        out = {}
        for (dev_id, port), times in self.flapping().items():
            name = names.get(dev_id, dev_id)
            what = f"port {port} of {name}" if port else name
            out[f"rca:flap:{dev_id}:{port}"] = (severity["high"], name,
                                                f"Unstable (flapping): {what} went down and up {len(times)} times in 10 minutes")
        return out

    def parents(self, problems):
        """The down / up alerts of a flapping device or port are grouped under its one flapping alert."""
        out = {}
        for (dev_id, port) in self.flapping():
            name = next((d["name"] for d in self.monitor.config.get("devices", []) if d["id"] == dev_id), dev_id)
            for key, (_, host, text) in problems.items():
                if key.startswith("rca:") or host != name:
                    continue
                if (not port and key.endswith(":ping")) or (port and port in text):
                    out[key] = f"rca:flap:{dev_id}:{port}"
        return out


def mttr(db, demo, days):
    """Mean time to acknowledge / repair over the last `days` days, overall and per severity and per site."""
    since = time.time() - days * 86400
    rows = [p for p in db.problems_between(demo, since, time.time() + 1) if p["clock"] >= since and not p.get("parent")]

    def calc(items):
        acked = [p["ack_clock"] - p["clock"] for p in items if p.get("ack_clock")]
        fixed = [p["r_clock"] - p["clock"] for p in items if p.get("r_clock")]
        return {"count": len(items), "acked": len(acked), "resolved": len(fixed),
                "mtta": round(sum(acked) / len(acked)) if acked else None,
                "mttr": round(sum(fixed) / len(fixed)) if fixed else None}
    by_sev = {s: calc([p for p in rows if p["severity"] == s]) for s in (5, 4, 3, 2)}
    hosts = collections.defaultdict(list)
    for p in rows:
        hosts[p["host"]].append(p)
    worst = sorted(((h, calc(ps)) for h, ps in hosts.items()), key=lambda x: -(x[1]["mttr"] or 0))[:8]
    return {"days": days, "all": calc(rows), "severity": by_sev, "worst_hosts": [{"host": h, **v} for h, v in worst]}


def handover(monitor, db, incidents, lan, hours):
    demo = monitor.config.get("demo_mode")
    now = time.time()
    start = now - hours * 3600
    during = [p for p in db.problems_between(demo, start, now + 1) if not p.get("parent")]
    opened = [p for p in during if p["clock"] >= start]
    resolved = [p for p in during if p.get("r_clock") and p["r_clock"] >= start]
    still = [p for p in during if not p.get("r_clock")]
    reports = incidents.reports
    need_report = [p for p in resolved if p["severity"] >= 3 and not any(reports.get(str(p["id"]), {}).get(k) for k in ("cause", "fix"))]
    notes = [{"id": pid, "by": n["by"], "at": n["at"], "text": n["text"]} for pid, r in reports.items()
             for n in r.get("notes", []) if n["at"] >= start]
    down = [{"name": d["name"], "site": d.get("site") or monitor.config.get("default_site", "Al-Nisour")}
            for d in monitor.config.get("devices", []) if d.get("enabled", True)
            and monitor.results.get(d["id"], {}).get("reachable") is False]
    unknown = [c for s in lan.public(monitor.config)["sites"] for c in s["clients"] if c["online"] and c["status"] == "unknown"]
    upcoming = [m for m in monitor.config.get("maintenance", []) if m.get("end", 0) > now and m.get("start", 0) < now + 24 * 3600]
    slim = lambda ps: [{k: p.get(k) for k in ("id", "severity", "host", "name", "clock", "r_clock", "ack_by")} for p in ps]
    return {"from": start, "to": now, "hours": hours, "opened": slim(opened), "resolved": slim(resolved), "still_open": slim(still),
            "need_report": slim(need_report), "notes": notes, "down": down, "unknown": len(unknown),
            "maintenance": upcoming, "last": json.loads(db.get_kv("handovers", "[]"))[:5]}


def save_handover(db, who, note, summary):
    items = json.loads(db.get_kv("handovers", "[]"))
    items.insert(0, {"by": who, "at": time.time(), "note": note[:3000],
                     "opened": len(summary["opened"]), "resolved": len(summary["resolved"]), "still_open": len(summary["still_open"])})
    db.set_kv("handovers", json.dumps(items[:50]))
    return items[0]
