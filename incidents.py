"""
Incident pages: every outage (a problem of severity Average or worse) gets its own page with a timeline,
and the technician writes the cause, the fix and how to prevent it, plus notes. Together that is the
post-incident report, which can be printed / saved as PDF or downloaded.
Reports are saved in the database (kv "incidents": {problem id: report}).
"""
import json
import threading
import time

FIELDS = ("cause", "fix", "prevention", "impact")


class Incidents:
    def __init__(self, monitor, db):
        self.monitor, self.db = monitor, db
        self.lock = threading.Lock()
        self.reports = {str(k): v for k, v in json.loads(db.get_kv("incidents", "{}")).items()}

    def _save(self):
        self.db.set_kv("incidents", json.dumps(self.reports))

    def _problems(self, limit=400):
        demo = self.monitor.config.get("demo_mode")
        return [p for p in self.db.list_problems(demo, "all", limit) if p["severity"] >= 3 and not p.get("parent")]

    def listing(self):
        out = []
        for p in self._problems():
            r = self.reports.get(str(p["id"]), {})
            out.append({**{k: p.get(k) for k in ("id", "key", "severity", "host", "name", "clock", "r_clock", "ack_by", "ack_clock")},
                        "has_report": any(r.get(k) for k in FIELDS), "notes": len(r.get("notes", [])),
                        "state": r.get("state") or ("closed" if p.get("r_clock") and any(r.get(k) for k in FIELDS) else
                                                    "resolved" if p.get("r_clock") else "open")})
        return out

    def one(self, pid):
        demo = self.monitor.config.get("demo_mode")
        p = self.db.get_problem(int(pid))
        if not p:
            return None
        p = dict(p)
        # the alerts grouped under it (root cause) and what else happened at the same time
        around = self.db.problems_between(demo, p["clock"] - 600, (p.get("r_clock") or time.time()) + 600)
        children = [dict(x) for x in around if x.get("parent") and x["parent"] == p.get("key")]
        nearby = [dict(x) for x in around if x["id"] != p["id"] and x not in children][:30]
        return {"problem": p, "report": self.reports.get(str(pid), {}), "children": children, "nearby": nearby}

    def save(self, pid, data, who):
        pid = str(int(pid))
        with self.lock:
            r = self.reports.setdefault(pid, {"notes": []})
            for k in FIELDS:
                if k in data:
                    r[k] = str(data[k])[:4000]
            if data.get("state") in ("open", "investigating", "resolved", "closed"):
                r["state"] = data["state"]
            if str(data.get("note", "")).strip():
                r.setdefault("notes", []).append({"by": who, "at": time.time(), "text": str(data["note"]).strip()[:2000]})
            r["updated_by"], r["updated"] = who, time.time()
            self._save()
        return r
