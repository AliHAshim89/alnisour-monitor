"""
Field technician on the network map: when a cable is cut (scissors or a fault) or a simulated device fails,
a technician is sent (automatically after a few seconds, or with the "Send technician" button). The page
draws them walking from the van along the cable to the cut, repairing it, and walking back. When the repair
time is over the cable / device is fixed here on the server, so the alarm resolves for everyone.

Jobs are kept in memory only (a restart forgets them; nothing is broken by that).
"""
import secrets
import threading

import builder

DEFAULTS = {"auto": True, "delay_s": 8, "travel_s": 20, "work_s": 10}


def settings(cfg):
    return {**DEFAULTS, **(cfg.get("technician") or {})}


class Dispatcher:
    def __init__(self, monitor):
        self.m = monitor
        self.jobs = {}          # job id -> job
        self.seen = {}          # target -> when it was first seen broken
        self.lock = threading.Lock()

    # ---- what needs a technician right now

    def targets(self, cfg):
        devs = {d["id"]: d for d in cfg.get("devices", [])}
        site = lambda d: d.get("site") or cfg.get("default_site", "Al-Nisour")
        out = {}
        for c in builder.cables(cfg):
            if c["cut"]:
                a = devs[c["a"]]
                b = devs[c["b"]]["name"] if c["b"] in devs else "Internet"
                out["cable:" + c["id"]] = {"target": "cable:" + c["id"], "cable": c["id"], "device": c["a"],
                                           "site": site(a), "kind": c["kind"], "label": f"{a['name']} ↔ {b}"}
        for dev_id, f in self.m.sim.faults.items():
            d = devs.get(dev_id)
            if d and self.m.is_simulated(d, cfg):
                out["device:" + dev_id] = {"target": "device:" + dev_id, "device": dev_id, "site": site(d),
                                           "cable": "up:" + dev_id if f["kind"] == "fiber_cut" and d.get("uplink") else None,
                                           "kind": f["kind"], "label": d["name"]}
        now = self.m.last_poll or 0
        for dev_id, d in devs.items():
            if self.m.degrade.failed(dev_id, now) and dev_id in self.m.sim_ids and "device:" + dev_id not in out:
                out["device:" + dev_id] = {"target": "device:" + dev_id, "device": dev_id, "site": site(d),
                                           "cable": "up:" + dev_id if d.get("uplink") else None,
                                           "kind": "worn_out", "label": d["name"]}
        return out

    # ---- sending and finishing

    def risk_target(self, cfg, target):
        """Preventive visit: a device the prediction says will fail soon ("risk:<device id>")."""
        i = next((i for i in self.m.predictor.items if "risk:" + i["device"] == target and i["risk"] >= 25), None)
        d = next((d for d in cfg.get("devices", []) if i and d["id"] == i["device"]), None)
        if not d:
            return None
        return {"target": target, "device": d["id"], "site": i["site"], "cable": i["cable"], "kind": "preventive",
                "label": d["name"]}

    def dispatch(self, target, by, now, cfg=None):
        cfg = cfg or self.m.config
        t = self.targets(cfg).get(target) or self.risk_target(cfg, target)
        if not t:
            return None, "Nothing to repair there any more"
        with self.lock:
            job = next((j for j in self.jobs.values() if j["target"] == target and j["state"] != "done"), None)
            if job:
                return job, None
            s = settings(cfg)
            job = {**t, "id": secrets.token_hex(4), "by": by, "created": now,
                   "arrive": now + s["travel_s"], "done_at": now + s["travel_s"] + s["work_s"], "state": "travel"}
            self.jobs[job["id"]] = job
        # wake the checks right when the repair is due, so the alarm clears on time
        threading.Timer(job["done_at"] - now + 0.2, self.m.wake_event.set).start()
        self.m.db.audit(by, "technician sent", f"{job['label']} ({job['site']})")
        return job, None

    def tick(self, cfg, now):
        """Called after every check: auto-dispatch, and finish the repairs that are due."""
        s = settings(cfg)
        targets = self.targets(cfg)
        for k in list(self.seen):
            if k not in targets:
                del self.seen[k]
        for k in targets:
            self.seen.setdefault(k, now)
            busy = any(j["target"] == k and j["state"] != "done" for j in self.jobs.values())
            if s["auto"] and not busy and now - self.seen[k] >= s["delay_s"]:
                self.dispatch(k, "auto", now, cfg)
        for j in list(self.jobs.values()):
            if j["state"] != "done" and now >= j["done_at"]:
                self.finish(j, now)
            elif j["state"] == "travel" and now >= j["arrive"]:
                j["state"] = "work"
            if j["state"] == "done" and now - j["finished"] > 30:
                self.jobs.pop(j["id"], None)

    def finish(self, j, now):
        j["state"], j["finished"] = "done", now
        if j["target"].startswith("cable:"):
            cfg = self.m.load_config()
            reply, detail = builder.handle(cfg, {"action": "repair_link", "id": j["cable"]})
            if reply.get("ok"):
                self.m.save_config(cfg)
                self.m.config = cfg
                self.m.db.audit("technician", "repaired cable", detail.replace("repaired cable ", ""))
        else:
            dev = j["device"]
            self.m.sim.inject(dev, "clear", 0, now)
            self.m.degrade.repair(dev, now)
            # the old (worn-out) readings no longer say anything about the new part: learn again from now
            self.m.db.set_kv("repaired:" + dev, now)
            self.m.predictor.next_run = 0
            self.m.db.audit("technician", "preventive maintenance" if j["kind"] == "preventive" else "repaired device",
                            j["label"])
        self.m.wake_event.set()

    def public(self, cfg, now):
        s = settings(cfg)
        targets = self.targets(cfg)
        jobs = [{k: j.get(k) for k in ("id", "target", "cable", "device", "site", "kind", "label", "by",
                                       "created", "arrive", "done_at", "finished", "state")}
                for j in self.jobs.values()]
        busy = {j["target"] for j in jobs if j["state"] != "done"}
        waiting = [{**t, "since": self.seen.get(k, now),
                    "auto_at": self.seen.get(k, now) + s["delay_s"] if s["auto"] else None}
                   for k, t in targets.items() if k not in busy]
        return {"now": now, "auto": s["auto"], "jobs": jobs, "waiting": waiting}
