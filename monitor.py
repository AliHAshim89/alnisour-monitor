"""
The brain of the program: every few seconds it collects data from all devices
(real or demo), decides which problems exist, and saves them in the database.
"""
import hashlib
import hmac
import json
import os
import secrets
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import alerts
import builder
import collectors
import extras
import predict
import rootcause
import technician
import snmp
from simulator import Simulator

# Same severity names and order as Zabbix
SEVERITY = {"information": 1, "warning": 2, "average": 3, "high": 4, "disaster": 5}
SEVERITY_NAME = {v: k.capitalize() for k, v in SEVERITY.items()}


STATIC_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")
FIBER_CUT_DBM = -40      # RX at or below this = no light = the fiber is cut


def fmt_duration(sec):
    sec = int(max(0, sec))
    h, m = sec // 3600, sec // 60 % 60
    return f"{h}h {m}m" if h else f"{m}m {sec % 60}s" if m else f"{sec}s"


class Monitor:
    def __init__(self, config_path, db):
        self.config_path = config_path
        self.db = db
        self.sim = Simulator()
        self.lock = threading.Lock()
        self.wake_event = threading.Event()
        self.results = {}
        self.changed = {}        # device id -> time when up/down last changed
        self.last_poll = None
        self.last_demo = None
        self.seeded = set()
        self.history_saved = {}  # device id -> last time its history was written
        self.batteries = {}      # "battery:<demo>:<site>" -> {level, updated, since, mode, on_battery}
        self.reminded = {}       # problem id -> last reminder time
        self.escalated = set()   # problem ids already escalated
        self.forced_keys = set() # problems whose alerts go to the phone even in demo mode
        self.speed = extras.SpeedTester(db)
        self.discovery = extras.Discovery()
        self.services = {}       # service id -> {"up", "latency_ms", "since", "error", "checked"}
        self.predictions = []
        self.next_services = self.next_predict = 0
        self.degrade = predict.Degrader(db)      # demo: a few links slowly get worse (so predictions have work)
        self.predictor = predict.Predictor(db)   # risk score, time to failure and reasons per device
        self.tech = technician.Dispatcher(self)  # technician sent to cut cables / failed devices on the map
        self.face = None         # FaceWatcher, set by server.py
        self.sla_cache = {}
        self.inbox = None        # cloud.Inbox on the website: real-device data sent by the PC (agent.py)
        self.sim_ids = set()     # devices simulated in the last check
        self.rca_info = {}       # "rca:..." problem key -> the likely cause and the devices it took down
        self.config = self.load_config()

    # ----- config -----

    def load_config(self):
        with open(self.config_path, encoding="utf-8") as f:
            return json.load(f)

    def save_config(self, cfg):
        with open(self.config_path, "w", encoding="utf-8") as f:
            json.dump(cfg, f, indent=2, ensure_ascii=False)
        self.wake_event.set()

    # ----- main loop -----

    def run(self):
        while True:
            try:
                self.poll_once()
            except Exception as e:
                print("Poll error:", e)
            cfg = self.config
            interval = cfg.get("demo_poll_interval_seconds", 5) if cfg.get("demo_mode") \
                else cfg.get("poll_interval_seconds", 30)
            self.wake_event.wait(interval)
            self.wake_event.clear()

    def poll_once(self):
        cfg = self.config = self.load_config()
        if cfg.get("paused"):
            # "Live alerts & activity" is OFF (Settings): everything stays frozen, no checks, no alerts
            return
        demo = bool(cfg.get("demo_mode"))
        devices = [d for d in cfg.get("devices", []) if d.get("enabled", True)]

        # demo mode: every device is fake. Otherwise only devices marked "simulated" are fake.
        fake = [d for d in devices if demo or d.get("simulated")]
        real = [d for d in devices if not (demo or d.get("simulated"))]
        pushed = None
        if real and self.inbox is not None:     # website: the PC next to the real devices sends their data
            pushed = self.inbox.get(3 * cfg.get("poll_interval_seconds", 30) + 30)
            if pushed is None:                  # PC not connected: the real devices run simulated meanwhile
                fake, real = fake + real, []
        self.sim_ids = {d["id"] for d in fake}
        now = time.time()
        for d in fake:      # fill a week of fake history the first time we see a fake device
            if (demo, d["id"]) not in self.seeded:
                self.seeded.add((demo, d["id"]))
                if not self.db.has_history(demo, d["id"]):
                    self.db.add_history(self.sim.seed_history(d, int(demo), now))
        self.degrade.backfill(cfg, demo, self.sim_ids, now)
        results = self.sim.poll(fake, now, random_faults=cfg.get("random_demo_faults", True))
        self.degrade.apply(cfg, results, self.sim_ids, now)
        if pushed is not None:
            results.update({d["id"]: pushed[d["id"]] for d in real if d["id"] in pushed})
        elif real:
            with ThreadPoolExecutor(max_workers=8) as pool:
                results.update(zip([d["id"] for d in real], pool.map(collectors.poll_device, real)))
        builder.apply(cfg, results, self.sim_ids)     # cut cables / power cables on the map
        self.save_history(demo, results, now)
        if demo == self.last_demo:
            self.power_events(devices, results, cfg, now)

        with self.lock:
            if demo != self.last_demo:      # switched between demo and real: start fresh
                self.results, self.changed = {}, {}
            for dev_id, r in results.items():
                old = self.results.get(dev_id)
                if old is None:     # first check since the program started: look in the saved history
                    self.changed[dev_id] = self.db.last_change(demo, dev_id, r["reachable"]) or now
                elif old["reachable"] != r["reachable"]:
                    self.changed[dev_id] = now
            self.results = results
            self.last_poll = now
            self.last_demo = demo

        self.update_batteries(devices, results, cfg, demo, now)
        self.check_services(cfg, now)
        self.update_predictions(devices, cfg, demo, now)
        self.schedule_speedtest(cfg, now)
        problems = self.find_problems(devices, results, cfg, demo)
        problems.update(self.extra_problems(cfg))
        problems.update(builder.problems(cfg, SEVERITY))
        roots, parents, self.rca_info = rootcause.analyse(cfg, devices, results, problems, SEVERITY)
        problems.update(roots)
        for source in getattr(self, "parent_sources", []):     # addons.py: e.g. down / up alerts under one flapping alert
            try:
                parents.update(source(problems))
            except Exception as e:
                print("Parent source failed:", e)
        self.sync_problems(demo, problems, cfg, now, parents)
        self.remind_unacknowledged(demo, cfg, now)
        self.weekly_report(cfg, now)
        self.tech.tick(cfg, now)

    # ----- websites / services, speed tests, predictions -----

    DEFAULT_SERVICES = [{"id": "google", "name": "Google", "url": "https://www.google.com"},
                        {"id": "gmail", "name": "Gmail (email)", "url": "https://mail.google.com"}]

    def service_list(self, cfg=None):
        cfg = cfg or self.config
        return cfg.get("services", self.DEFAULT_SERVICES)

    def check_services(self, cfg, now):
        """HTTP/HTTPS check of every website/service once a minute (in the background)."""
        if now < self.next_services:
            return
        self.next_services = now + cfg.get("service_check_seconds", 60)

        def run(svc):
            r = extras.check_service(svc["url"])
            old = self.services.get(svc["id"])
            r["since"] = old["since"] if old and old["up"] == r["up"] else now
            r["checked"] = now
            self.services[svc["id"]] = r
            self.db.add_history([(0, "svc:" + svc["id"], "up", "", now, 1 if r["up"] else 0)] +
                                ([(0, "svc:" + svc["id"], "latency", "", now, r["latency_ms"])] if r["latency_ms"] else []))
        for svc in self.service_list(cfg):
            threading.Thread(target=run, args=(svc,), daemon=True).start()

    def services_status(self):
        out = []
        for svc in self.service_list():
            s = self.services.get(svc["id"], {})
            out.append({"id": svc["id"], "name": svc["name"], "url": svc["url"], "up": s.get("up"),
                        "latency_ms": s.get("latency_ms"), "since": s.get("since"), "error": s.get("error"),
                        "checked": s.get("checked")})
        return out

    def schedule_speedtest(self, cfg, now):
        st = cfg.get("speedtest", {})
        if not st.get("enabled", True) or os.environ.get("NETMONITOR_ROLE") == "server":
            return      # on the website it would only measure the data centre; viewers' devices run the tests there
        last = max((t["clock"] for t in self.db.latest_speedtests().values()), default=0)
        if now - last >= st.get("every_minutes", 60) * 60:
            self.speed.run_async("all")

    def update_predictions(self, devices, cfg, demo, now):
        """Every minute: risk score, time to failure and reasons per device, learned from its history (predict.py)."""
        self.predictor.run(cfg, demo, devices, self.results, now)
        self.predictions = self.predictor.legacy()
    def extra_problems(self, cfg):
        problems = {}
        for s in self.services_status():
            if s["up"] is False:
                problems[f"svc:{s['id']}:down"] = (SEVERITY["high"], s["name"], f"Website/service down: {s['error'] or 'no answer'}")
        st = cfg.get("speedtest", {})
        for kind, t in self.db.latest_speedtests().items():
            name = {"general": "Internet", "youtube": "YouTube", "facebook": "Facebook", "instagram": "Instagram"}.get(kind, kind)
            if not t["ok"]:
                problems[f"speed:{kind}:fail"] = (SEVERITY["average"], name, f"Speed test failed: {t['error']}")
            elif t["down_mbps"] is not None and t["down_mbps"] < st.get("min_mbps", {}).get(kind, 5 if kind == "general" else 2):
                problems[f"speed:{kind}:slow"] = (SEVERITY["warning"], name, f"Slow internet: {t['down_mbps']} Mbps download")
        if self.face and self.face.status()["alert_active"]:     # an unknown person was seen in the last 2 minutes
            problems["cam:intruder"] = (SEVERITY["disaster"], "Camera", "Unknown person detected")
        problems.update(self.predictor.problems(SEVERITY))     # high failure risk (opens at 55 %)
        for source in getattr(self, "problem_sources", []):    # more checks added by addons.py (unknown devices ...)
            try:
                problems.update(source(SEVERITY))
            except Exception as e:
                print("Problem source failed:", e)
        return problems

    # ----- battery (when national power and generator are both off) -----

    def site_power(self, devices, results, site):
        """'national', 'generator', 'none', or '' when the site has no power lines."""
        default_site = self.config.get("default_site", "Al-Nisour")
        lines = [d for d in devices if (d.get("site") or default_site) == site and d.get("power_source")]
        up = lambda src: any(results.get(d["id"], {}).get("reachable") for d in lines if d["power_source"] == src)
        if not lines:
            return ""
        return "national" if up("national") else "generator" if up("generator") else "none"

    def update_batteries(self, devices, results, cfg, demo, now):
        """Battery level per site: drains while there is no power, charges when power is back.
        Real sites: estimated from the time on battery, or read from a UPS over SNMP if one is set
        in config.json -> "sites" -> "<site>" -> "ups": {"ip": "...", "community": "..."}."""
        default_site = cfg.get("default_site", "Al-Nisour")
        bcfg = cfg.get("battery", {})
        for site in {d.get("site") or default_site for d in devices}:
            power = self.site_power(devices, results, site)
            if not power:
                continue
            key = f"battery:{int(demo)}:{site}"
            b = self.batteries.get(key)
            site_cfg = cfg.get("sites", {}).get(site, {})
            runtime = site_cfg.get("battery_runtime_hours", bcfg.get("runtime_hours", 4))
            if b is None:
                saved = self.db.get_kv(key)
                b = json.loads(saved) if saved else {"level": 100.0, "updated": now, "since": None}
                if not saved and power == "none":
                    # first time we see this site: it has been on battery since its power lines went off
                    lines = [d["id"] for d in devices if (d.get("site") or default_site) == site and d.get("power_source")]
                    since = max(self.changed.get(i, now) for i in lines)
                    b.update(since=since, level=max(0.0, 100 - (now - since) / 3600 * 100 / runtime))
                self.batteries[key] = b
            charge = site_cfg.get("battery_charge_hours", bcfg.get("charge_hours", 3))
            hours = min(now - b["updated"], 600) / 3600       # a long gap = program was off, don't guess
            if power == "none":
                b["level"] = max(0.0, b["level"] - hours * 100 / runtime)
                b["since"] = b["since"] or now
            else:
                b["level"] = min(100.0, b["level"] + hours * 100 / charge)
                b["since"] = None
            b["updated"] = now
            site_devs = [d for d in devices if (d.get("site") or default_site) == site]
            b["mode"] = "simulated" if demo or all(d.get("simulated") for d in site_devs) else "estimated"
            ups = site_cfg.get("ups") or {}
            if b["mode"] == "estimated" and ups.get("ip"):
                try:   # UPS-MIB upsEstimatedChargeRemaining (percent)
                    v = snmp.get(ups["ip"], ups.get("community", "public"), "1.3.6.1.2.1.33.1.2.4.0")
                    if isinstance(v, int):
                        b["level"], b["mode"] = float(v), "ups"
                except Exception:
                    pass
            b["on_battery"] = power == "none"
            if now - b.get("saved", 0) > 60 or power == "none":
                b["saved"] = now
                self.db.set_kv(key, json.dumps(b))

    def battery(self, site):
        return self.batteries.get(f"battery:{int(bool(self.config.get('demo_mode')))}:{site}")

    # ----- planned maintenance (no alerts while it lasts) -----

    @staticmethod
    def in_maintenance(cfg, dev_id, site, now=None):
        now = now or time.time()
        for m in cfg.get("maintenance", []):
            if m.get("start", 0) <= now <= m.get("end", 0) and m.get("target") in (
                    "all", f"device:{dev_id}", f"site:{site}"):
                return True
        return False

    # ----- acknowledgement (problems that need a person to confirm they saw it) -----

    @staticmethod
    def needs_ack(key):
        return key.startswith(("power:none", "battery:"))

    def ack_token(self, problem_id):
        secret = self.db.get_kv("ack_secret")
        if not secret:
            secret = secrets.token_hex(16)
            self.db.set_kv("ack_secret", secret)
        return hmac.new(secret.encode(), str(problem_id).encode(), hashlib.sha256).hexdigest()[:24]

    def ack_url(self, cfg, problem_id):
        base = cfg.get("public_url", "").rstrip("/")
        return f"{base}/api/ack/{problem_id}/{self.ack_token(problem_id)}" if base else None

    def acknowledge(self, problem_id, who):
        p = self.db.get_problem(problem_id)
        if not p or not self.db.ack_problem(problem_id, who, time.time()):
            return False
        self.db.audit(who, "acknowledged", f"{p['host']}: {p['name']}")
        alerts.notify(self.config, f"✅ Acknowledged by {who}\n{p['host']}: {p['name']}",
                      force=self.config.get("alerts", {}).get("simulated_site_alerts", True))
        return True

    def remind_unacknowledged(self, demo, cfg, now):
        al = cfg.get("alerts", {})
        every = al.get("ack_reminder_minutes", 5) * 60
        escalate_after = al.get("escalate_minutes", 5) * 60
        for key, p in self.db.open_problems(demo).items():
            # escalation: nobody acknowledged in time -> one urgent "ESCALATED" push, to the escalation
            # topic if one is set in Settings (e.g. the team leader's phone), otherwise to the normal topic
            if self.in_maintenance(cfg, None, p["host"], now) or self.in_maintenance(
                    cfg, next((d["id"] for d in cfg.get("devices", []) if d["name"] == p["host"]), None), None, now):
                continue
            if (self.needs_ack(key) and not p.get("ack_by") and p["id"] not in self.escalated
                    and escalate_after <= now - p["clock"] < escalate_after + 600):   # not old ones after a restart
                self.escalated.add(p["id"])
                esc_cfg = json.loads(json.dumps(cfg))
                topic = al.get("escalation_topic", "").strip()
                if topic:
                    esc_cfg.setdefault("alerts", {}).setdefault("ntfy", {}).update(topic=topic, enabled=True)
                mins = int((now - p["clock"]) // 60)
                alerts.notify(esc_cfg, f"🚨 ESCALATED · not acknowledged for {mins} min\n{p['host']}: {p['name']}\n"
                                       f"👉 Please check and acknowledge",
                              priority="urgent", action_url=self.ack_url(cfg, p["id"]),
                              force=al.get("simulated_site_alerts", True))
            if self.needs_ack(key) and not p.get("ack_by") and now - self.reminded.get(p["id"], p["clock"]) >= every:
                self.reminded[p["id"]] = now
                self.notify_problem(cfg, key, p["host"], p["name"], now, None, problem_id=p["id"], reminder=True)

    # ----- bell notifications -----

    @staticmethod
    def target(key):
        """Where in the app a problem can be seen: {"tab", "site"?, "device"?}."""
        parts = key.split(":")
        if key.startswith(("power:none:", "battery:")):
            return {"tab": "power", "site": parts[-1]}
        if key.startswith("svc:"):
            return {"tab": "services", "service": parts[1]}
        if key.startswith("cam:"):
            return {"tab": "cam"}
        if key.startswith("rca:"):
            return {"tab": "map", "rca": key}
        if key.startswith("speed:"):
            return {"tab": "speedtest", "kind": parts[1]}
        if ":predict:" in key:
            return {"tab": "dashboard", "device": parts[0]}
        dev = parts[0]
        if key.endswith(":power"):
            return {"tab": "power", "device": dev}
        if ":speed:" in key:
            return {"tab": "ports", "device": dev}
        if ":rx_" in key or ":opt_temp:" in key:
            return {"tab": "fiber", "device": dev}
        if key.endswith(":temp"):
            return {"tab": "temperature", "device": dev}
        if key.endswith(":camera"):
            return {"tab": "cam", "device": dev}
        return {"tab": "dashboard", "device": dev}

    def notifications(self, username, limit=50):
        rows = self.db.list_problems(self.config.get("demo_mode"), "all", limit * 3)
        # problems grouped under a root cause are not listed one by one: the root-cause item names them
        children = {}
        for p in rows:
            if p.get("parent"):
                children.setdefault(p["parent"], []).append(p["host"])
        rows = [p for p in rows if not p.get("parent")][:limit]
        read = self.db.read_ids(username, [p["id"] for p in rows])
        items = [{"id": p["id"], "severity": p["severity"], "host": p["host"], "name": p["name"],
                  "clock": p["clock"], "r_clock": p["r_clock"], "ack_by": p.get("ack_by"),
                  "ack_clock": p.get("ack_clock"), "needs_ack": self.needs_ack(p["key"]),
                  "read": p["id"] in read, "target": self.target(p["key"]),
                  "affected": sorted(set(children.get(p["key"], []))) if p["key"].startswith("rca:") else None}
                 for p in rows]
        return {"unread": sum(not i["read"] for i in items),
                "unacknowledged": sum(i["needs_ack"] and not i["ack_by"] and not i["r_clock"] for i in items),
                "items": items}

    # ----- history -----

    def save_history(self, demo, results, now):
        """Keeps one sample per minute per device (and every up/down change right away)."""
        rows = []
        for dev_id, r in results.items():
            old = self.results.get(dev_id)
            changed = old is not None and old["reachable"] != r["reachable"]
            if not changed and now - self.history_saved.get(dev_id, 0) < 60:
                continue
            self.history_saved[dev_id] = now
            add = lambda metric, item, value: rows.append((int(demo), dev_id, metric, item, now, value))
            add("up", "", 1 if r["reachable"] else 0)
            if r.get("latency") is not None:
                add("latency", "", r["latency"])
            if r.get("temperature") is not None:
                add("temp", "", r["temperature"])
            for p in r.get("ports") or []:
                if p["up"]:
                    add("speed", p["name"], p["speed"])
            for f in r.get("fiber") or []:
                if f["rx"] is not None:
                    add("rx", f["port"], f["rx"])
                if f["temp"] is not None:
                    add("sfp_temp", f["port"], f["temp"])
        if rows:
            self.db.add_history(rows)
        if now - self.history_saved.get("_purge", 0) > 3600:
            self.history_saved["_purge"] = now
            self.db.purge_history(now - 31 * 86400)   # keep one month

    def history(self, device, metric, hours, points=300):
        """Chart data: {item: [[time, value], ...]}, averaged into at most `points` buckets."""
        now = time.time()
        since = now - hours * 3600
        size = hours * 3600 / points
        buckets = {}
        for item, clock, value in self.db.history(self.config.get("demo_mode"), device, metric, since):
            b = buckets.setdefault(item, {}).setdefault(int((clock - since) // size), [0, 0, 0])
            b[0] += clock
            b[1] += value
            b[2] += 1
        return {item: [[round(s[0] / s[2]), round(s[1] / s[2], 2)] for _, s in sorted(bs.items())]
                for item, bs in buckets.items()}

    def uptime_by_day(self, device, days):
        """Hours the device was up on each of the last `days` days (local time)."""
        today = time.mktime(time.localtime()[:3] + (0, 0, 0, 0, 0, -1))
        start = today - (days - 1) * 86400
        now = time.time()
        samples = self.db.history(self.config.get("demo_mode"), device, "up", start - 900)
        hours = {}
        for i, (_, t, v) in enumerate(samples):
            end = samples[i + 1][1] if i + 1 < len(samples) else now
            end = min(end, t + 900)      # a gap means the program was off: don't count it
            t = max(t, start)
            while v and t < end:         # split the period at midnight
                day = time.mktime(time.localtime(t)[:3] + (0, 0, 0, 0, 0, -1))
                piece = min(end, day + 86400) - t
                key = time.strftime("%Y-%m-%d", time.localtime(day))
                hours[key] = hours.get(key, 0) + piece / 3600
                t += piece
        out = []
        for i in range(days):
            key = time.strftime("%Y-%m-%d", time.localtime(start + i * 86400 + 3600))
            out.append({"date": key, "hours": round(hours.get(key, 0), 2)})
        return out

    def uptime_percent(self, device, days):
        """Percent of the time the device was up in the last `days` days (only counting time with data)."""
        now = time.time()
        samples = self.db.history(self.config.get("demo_mode"), device, "up", now - days * 86400)
        up = total = 0.0
        for i, (_, t, v) in enumerate(samples):
            end = samples[i + 1][1] if i + 1 < len(samples) else now
            piece = min(end - t, 900)        # a gap means the program was off: don't count it
            total += piece
            up += piece if v else 0
        return round(up / total * 100, 2) if total else None

    def sla(self):
        """Uptime % per device and per site for 7 and 30 days. Cached for 5 minutes (it reads a lot of history)."""
        cached = self.sla_cache.get(bool(self.config.get("demo_mode")))
        if cached and time.time() - cached[0] < 300:
            return cached[1]
        default_site = self.config.get("default_site", "Al-Nisour")
        devices, sites = {}, {}
        for d in self.config.get("devices", []):
            if not d.get("enabled", True):
                continue
            row = {"name": d["name"], "site": d.get("site") or default_site,
                   "d7": self.uptime_percent(d["id"], 7), "d30": self.uptime_percent(d["id"], 30)}
            devices[d["id"]] = row
            # site uptime = average of its network devices (Main/Generator power lines are left out:
            # a generator that is off is normal, and power cuts have their own Power page)
            kind = "power" if d.get("power_source") else "net"
            sites.setdefault(row["site"], {"net": [], "power": []})[kind].append(row)
        site_rows = {}
        for site, groups in sites.items():
            use = groups["net"] or groups["power"]
            def avg(k):
                vals = [r[k] for r in use if r[k] is not None]
                return round(sum(vals) / len(vals), 2) if vals else None
            site_rows[site] = {"d7": avg("d7"), "d30": avg("d30")}
        result = {"devices": devices, "sites": site_rows}
        self.sla_cache[bool(self.config.get("demo_mode"))] = (time.time(), result)
        return result

    def power_summary(self, days=7, site=None):
        result = []
        default_site = self.config.get("default_site", "Al-Nisour")
        for d in self.config.get("devices", []):
            if site and (d.get("site") or default_site) != site:
                continue
            if "power" in d.get("checks", []) and d.get("enabled", True):
                result.append({"id": d["id"], "name": d["name"], "source": d.get("power_source", ""),
                               "days": self.uptime_by_day(d["id"], days)})
        return result

    def report(self, date, days=1):
        """Everything the report page needs, for `days` days ending on `date` (YYYY-MM-DD, local time).
        days=1 is the daily report, days=7 the weekly one."""
        last = time.mktime(time.strptime(date, "%Y-%m-%d"))
        start, end = last - (days - 1) * 86400, last + 86400
        dates = {time.strftime("%Y-%m-%d", time.localtime(start + i * 86400 + 3600)) for i in range(days)}
        demo = self.config.get("demo_mode")
        days_back = max(1, int((time.time() - start) // 86400) + 1)
        devices = []
        for d in self.config.get("devices", []):
            if not d.get("enabled", True):
                continue
            hours = sum(x["hours"] for x in self.uptime_by_day(d["id"], days_back) if x["date"] in dates)
            sla = self.sla()["devices"].get(d["id"], {})
            devices.append({"name": d["name"], "ip": d["ip"], "type": d.get("type"),
                            "site": d.get("site") or self.config.get("default_site", "Al-Nisour"),
                            "power_source": d.get("power_source", ""),
                            "up_hours": round(hours, 2),
                            "sla7": sla.get("d7"), "sla30": sla.get("d30")})
        return {"date": date, "days": days, "start": start, "demo_mode": bool(demo), "devices": devices,
                "sites_sla": self.sla()["sites"], "problems": self.db.problems_between(demo, start, end)}

    def weekly_report(self, cfg, now):
        """Once a week (default Sunday 08:00) push a summary of the last 7 days to the phone,
        with a link to the printable weekly report (Print -> Save as PDF)."""
        wr = cfg.get("weekly_report", {})
        if not wr.get("enabled", True):
            return
        lt = time.localtime(now)
        if lt.tm_wday != wr.get("weekday", 6) or lt.tm_hour < wr.get("hour", 8):
            return
        week = time.strftime("%Y-%m-%d", lt)
        if self.db.get_kv("weekly_sent") == week:
            return
        self.db.set_kv("weekly_sent", week)
        rep = self.report(week, 7)
        sev = {}
        for p in rep["problems"]:
            sev[p["severity"]] = sev.get(p["severity"], 0) + 1
        sla = "\n".join(f"  {s}: {v['d7']}%" for s, v in rep["sites_sla"].items() if v.get("d7") is not None)
        link = cfg.get("public_url", "").rstrip("/") + f"/report.html?date={week}&days=7&lang={cfg.get('language', 'en')}"
        text = (f"📊 Weekly report · last 7 days\n{len(rep['problems'])} problems "
                f"({sev.get(5, 0)} disaster, {sev.get(4, 0)} high)\nUptime per site:\n{sla}\n📄 PDF: {link}")
        alerts.notify(cfg, text, force=True)
        self.db.audit("system", "weekly report sent", week)

    # ----- problem rules -----

    def find_problems(self, devices, results, cfg, demo):
        th = cfg.get("thresholds", {})
        rx_red = th.get("fiber_rx_red_dbm", -30)
        rx_yellow = th.get("fiber_rx_yellow_dbm", -14)
        opt_temp = th.get("optical_temp_c", 30)
        dev_temp = th.get("device_temp_c", 60)
        problems = {}   # key -> (severity, host, text)

        # power lines, per site: the generator being off is normal while national power is on
        default_site = cfg.get("default_site", "Al-Nisour")
        site_of = lambda d: d.get("site") or default_site

        def source_up(site, src):
            ups = [results[d["id"]]["reachable"] for d in devices
                   if d.get("power_source") == src and site_of(d) == site and d["id"] in results]
            return any(ups) if ups else None
        generator_on = {}
        for site in {site_of(d) for d in devices}:
            national, generator_on[site] = source_up(site, "national"), source_up(site, "generator")
            if national is False and generator_on[site] is False:
                problems[f"power:none:{site}"] = (SEVERITY["disaster"], site,
                                                  "Running on battery: main power and generator are both off")
                b = self.battery(site)
                low = cfg.get("battery", {}).get("low_percent", 20)
                if b and b["level"] <= low:
                    problems[f"battery:low:{site}"] = (SEVERITY["disaster"], site, f"Battery low: {low}% or less left")

        for d in devices:
            r = results.get(d["id"])
            if r is None:
                continue
            host, checks, key = d["name"], d.get("checks", []), d["id"]
            # per-device alert thresholds (Device page) override the general ones (Settings)
            own = d.get("thresholds") or {}
            rx_red = own.get("fiber_rx_red_dbm", th.get("fiber_rx_red_dbm", -30))
            rx_yellow = own.get("fiber_rx_yellow_dbm", th.get("fiber_rx_yellow_dbm", -14))
            opt_temp = own.get("optical_temp_c", th.get("optical_temp_c", 30))
            dev_temp = own.get("device_temp_c", th.get("device_temp_c", 60))

            if not r["reachable"] and d.get("power_source") in ("national", "generator"):
                if d["power_source"] == "national":
                    problems[f"{key}:power"] = (SEVERITY["average"], host, "Main power cut: running on generator"
                                                if generator_on.get(site_of(d)) else "Main power cut")
                continue
            if not r["reachable"]:
                if "power" in checks:
                    problems[f"{key}:power"] = (SEVERITY["disaster"], host, "Power off: device is not reachable")
                elif "camera" in checks:
                    problems[f"{key}:camera"] = (SEVERITY["high"], host, "Camera offline: no ping reply")
                else:
                    problems[f"{key}:ping"] = (SEVERITY["high"], host, "Unavailable by ICMP ping")
                continue

            if r.get("ports"):
                normal = self.db.baselines(demo, key)
                for p in r["ports"]:
                    if not p["up"] or not p["speed"]:
                        continue
                    base = normal.get(p["name"])
                    if base is None or p["speed"] > base:
                        self.db.set_baseline(demo, key, p["name"], p["speed"])
                    elif p["speed"] < base:
                        problems[f"{key}:speed:{p['name']}"] = (
                            SEVERITY["average"], host,
                            f"Port {p['name']} speed dropped from {base} to {p['speed']} Mbps")

            for f in r.get("fiber") or []:
                if f["rx"] is not None and f["rx"] <= FIBER_CUT_DBM:      # no light at all
                    problems[f"{key}:fiber_cut:{f['port']}"] = (
                        SEVERITY["disaster"], host, f"Fiber Cut on {f['port']} (no light, {f['rx']} dBm)")
                elif f["rx"] is not None and f["rx"] <= rx_red:
                    problems[f"{key}:rx_low:{f['port']}"] = (
                        SEVERITY["high"], host, f"Fiber {f['port']}: RX power too low ({f['rx']} dBm)")
                elif f["rx"] is not None and f["rx"] >= rx_yellow:
                    problems[f"{key}:rx_high:{f['port']}"] = (
                        SEVERITY["warning"], host, f"Fiber {f['port']}: RX power too high ({f['rx']} dBm)")
                if f["temp"] is not None and f["temp"] > opt_temp:
                    problems[f"{key}:opt_temp:{f['port']}"] = (
                        SEVERITY["warning"], host, f"Fiber {f['port']}: SFP temperature high ({f['temp']} °C)")

            if r.get("temperature") is not None and r["temperature"] > dev_temp:
                problems[f"{key}:temp"] = (
                    SEVERITY["high"], host, f"High temperature: {r['temperature']} °C (limit {dev_temp} °C)")

        return problems

    def sync_problems(self, demo, current, cfg, now, parents=None):
        """parents: {problem key: "rca:..." key}. A problem grouped under a root cause sends no alert of its own:
        the one root-cause alert names all of them."""
        parents = parents or {}
        opened = self.db.open_problems(demo)
        for key, (sev, host, text) in current.items():
            parent = parents.get(key)
            p = opened.get(key)
            if p is None:
                pid = self.db.add_problem(demo, key, sev, host, text, now)
                if parent:
                    self.db.set_parent(pid, parent)
                self.reminded[pid] = now
                if not parent:
                    self.notify_problem(cfg, key, host, text, now, None, problem_id=pid)
            elif key.startswith("rca:") and (p["name"] != text or p["severity"] != sev):
                self.db.set_problem_text(p["id"], sev, text)       # more / fewer devices affected
            elif p.get("parent") != parent:
                self.db.set_parent(p["id"], parent)
                if not parent:      # no longer explained by a root cause but still a problem: announce it on its own
                    self.notify_problem(cfg, key, p["host"], p["name"], now, None, problem_id=p["id"])
        for key, p in opened.items():
            if key not in current:
                self.db.resolve_problem(p["id"], now)
                if not p.get("parent"):
                    self.notify_problem(cfg, key, p["host"], p["name"], now, now - p["clock"])

    # ----- phone notifications -----

    @staticmethod
    def category(key):
        if key.startswith("rca:"):
            return "root_cause"
        if key.startswith("battery:"):
            return "battery"
        if key.startswith("svc:"):
            return "services"
        if key.startswith("speed:"):
            return "speed"
        if key.startswith("net:"):
            return "network"
        if ":predict:" in key:
            return "prediction"
        if key.startswith("power:none") or key.endswith(":power"):
            return "power"
        if key.endswith((":ping", ":camera")):
            return "device"
        for part, cat in ((":fiber_cut:", "fiber_cut"), (":cable_cut:", "cable_cut"), (":rx_high:", "fiber_high"), (":rx_low:", "fiber_low"),
                          (":speed:", "ports"),
                          (":opt_temp:", "temperature")):
            if part in key:
                return cat
        return "temperature" if key.endswith(":temp") else "other"

    def wants(self, cfg, cat):
        if cat == "battery":
            cat = "power"
        if cat == "cable_cut":
            cat = "fiber_cut"
        defaults = {"device": True, "power": True, "fiber_cut": True, "fiber_high": True, "fiber_low": True,
                    "ports": False, "temperature": True, "services": True, "speed": True, "prediction": True, "root_cause": True,
                    "network": True, "other": False}
        return cfg.get("alerts", {}).get("categories", {}).get(cat, defaults.get(cat, False))

    def notify_problem(self, cfg, key, host, text, now, duration, problem_id=None, reminder=False):
        """duration is None when the problem starts, otherwise how long it lasted."""
        cat = self.category(key)
        if cat == "power" and not key.startswith(("power:none", "battery:")):
            return      # national/generator on/off is sent by power_events()
        if key.startswith("cam:"):
            return      # the camera sends its own notification, with the picture
        if not self.wants(cfg, cat):
            return
        dev = next((d for d in cfg.get("devices", []) if d["name"] == host), None)
        site_devs = [d for d in cfg.get("devices", []) if (d.get("site") or cfg.get("default_site", "Al-Nisour")) == host]
        if self.in_maintenance(cfg, dev["id"] if dev else None, host if site_devs else (dev or {}).get("site"), now):
            return      # planned maintenance: no alerts
        # a whole site going dark (e.g. Erbil, Samarra) and the demo faults (fiber cut, overheat, failure) are always
        # pushed to the phone, even simulated / in demo mode, unless "simulated_site_alerts" is off in Settings
        site_dark = (self.needs_ack(key) or (dev and dev["id"] in self.sim.faults) or key in self.forced_keys
                     or ":cable_cut:" in key or key.startswith("rca:")) and \
            cfg.get("alerts", {}).get("simulated_site_alerts", True)
        site_dark = site_dark or key.startswith(("svc:", "speed:"))    # websites and internet speed are always real
        if site_dark and duration is None:
            self.forced_keys.add(key)            # so the "back to normal" message is sent too
        elif duration is not None:
            self.forced_keys.discard(key)
        if not site_dark and not cfg.get("demo_mode") and (
                (dev and self.is_simulated(dev, cfg)) or (site_devs and all(self.is_simulated(d, cfg) for d in site_devs))):
            return      # other simulated alerts never go to the phone when watching the real network
        ip = dev["ip"] if dev else ""
        where = f"{host} ({ip})" if ip else host
        when = time.strftime("%H:%M", time.localtime(now))
        priority = action = None
        if duration is None:
            title = {"device": "🔴 Device DOWN",
                     "power": "🚨 SITE DOWN · RUNNING ON BATTERY",
                     "battery": "🪫 BATTERY LOW",
                     "fiber_cut": "✂️ FIBER CUT",
                     "cable_cut": "✂️ CABLE CUT",
                     "fiber_high": "🟡 Fiber RX too high",
                     "fiber_low": "🔴 Fiber RX too low",
                     "temperature": "🌡️ HIGH TEMPERATURE",
                     "services": "🌐 WEBSITE / SERVICE DOWN",
                     "speed": "🐢 INTERNET SPEED",
                     "prediction": "🔮 FAULT PREDICTED",
                     "root_cause": "🧭 ROOT CAUSE FOUND"}.get(cat, "🔴 PROBLEM")
            msg = f"{title}\n{where}\n{text}\n🕒 {when}"
            if cat == "root_cause":
                info = self.rca_info.get(key, {})
                names = info.get("names", [])
                msg = (f"{title}\n{text}\n📍 Affected: " + ", ".join(names[:12])
                       + (f" +{len(names) - 12}" if len(names) > 12 else "") + f"\n🕒 {when}")
            if cat in ("fiber_cut", "cable_cut", "device", "root_cause"):
                priority = "urgent"
            if cat in ("power", "battery"):
                b = self.battery(host)
                if b:
                    estimated = " (estimated)" if b.get("mode") == "estimated" else ""
                    runtime = cfg.get("sites", {}).get(host, {}).get(
                        "battery_runtime_hours", cfg.get("battery", {}).get("runtime_hours", 3))
                    left = round(b["level"] / 100 * runtime * 60)
                    msg += f"\n🔋 Battery {round(b['level'])}%{estimated} · about {left // 60}h {left % 60}m left"
            if problem_id and self.needs_ack(key):
                priority, action = "urgent", self.ack_url(cfg, problem_id)
                msg = ("⏰ REMINDER · NOT ACKNOWLEDGED\n" if reminder else "") + msg + "\n👉 Needs acknowledgement"
        else:
            title = {"device": "🟢 Device UP",
                     "power": "✅ Power is back",
                     "battery": "🔋 Battery OK",
                     "fiber_cut": "🟢 Fiber repaired · light is back",
                     "cable_cut": "🟢 Cable replaced · link is back",
                     "temperature": "🟢 Temperature back to normal",
                     "services": "🟢 Website / service is back",
                     "speed": "🟢 Internet speed OK",
                     "prediction": "🟢 Trend back to normal",
                     "fiber_high": "🟢 Fiber RX back to normal",
                     "fiber_low": "🟢 Fiber RX back to normal",
                     "root_cause": "🟢 Root cause fixed · devices are back"}.get(cat, "🟢 RESOLVED")
            msg = f"{title}\n{where}\nWas: {text}\n🕒 {when} · ⏱ lasted {fmt_duration(duration)}"
        alerts.notify(cfg, msg, priority=priority, action_url=action, force=site_dark)

    def power_events(self, devices, results, cfg, now):
        """A notification every time national power or the generator goes off or comes back."""
        if not self.wants(cfg, "power"):
            return
        for d in devices:
            src = d.get("power_source")
            old, new = self.results.get(d["id"]), results.get(d["id"])
            if src not in ("national", "generator") or not old or not new or old["reachable"] == new["reachable"]:
                continue
            if self.is_simulated(d, cfg) and not cfg.get("demo_mode"):
                continue    # no phone alerts for simulated sites while watching the real network
            if self.in_maintenance(cfg, d["id"], d.get("site") or cfg.get("default_site", "Al-Nisour"), now):
                continue
            lasted = fmt_duration(now - self.changed.get(d["id"], now))
            when = time.strftime("%H:%M", time.localtime(now))
            if src == "national":
                title = "⚡ Main power ON" if new["reachable"] else "⚡ Main power OFF"
            else:
                title = "🔌 Generator ON" if new["reachable"] else "🔌 Generator OFF"
            site = d.get("site") or cfg.get("default_site", "Al-Nisour")
            alerts.notify(cfg, f"{title}\n📍 {site} · {d['name']}\n🕒 {when} · ⏱ previous state lasted {lasted}")

    # ----- data for the web page -----

    def is_simulated(self, d, cfg=None):
        cfg = cfg or self.config
        return bool(cfg.get("demo_mode") or d.get("simulated") or d["id"] in self.sim_ids)

    def snapshot(self):
        cfg = self.config
        with self.lock:
            results, changed, last_poll = dict(self.results), dict(self.changed), self.last_poll
        devices = []
        for d in cfg.get("devices", []):
            r = results.get(d["id"], {})
            devices.append({
                "id": d["id"], "name": d["name"], "type": d.get("type"), "ip": d["ip"],
                "checks": d.get("checks", []), "enabled": d.get("enabled", True),
                "simulated": self.is_simulated(d, cfg),
                "uplink": d.get("uplink", ""), "power_source": d.get("power_source", ""),
                "site": d.get("site") or cfg.get("default_site", "Al-Nisour"),
                "maintenance": self.in_maintenance(cfg, d["id"], d.get("site") or cfg.get("default_site", "Al-Nisour")),
                "fault": self.sim.faults.get(d["id"], {}).get("kind") if self.is_simulated(d, cfg) else None,
                "thresholds": d.get("thresholds") or {},
                "camera_url": d.get("camera_url", ""),
                "camera_refresh_seconds": d.get("camera_refresh_seconds", 0),
                "reachable": r.get("reachable"), "latency": r.get("latency"),
                "ports": r.get("ports"), "fiber": r.get("fiber"),
                "temperature": r.get("temperature"), "error": r.get("error"),
                "since": changed.get(d["id"]),
            })
        return {"demo_mode": bool(cfg.get("demo_mode")), "paused": bool(cfg.get("paused")),
                "alarm_sound": cfg.get("alarm_sound", True),
                # changes when the page files change: open tabs reload themselves to get the new version
                "ui_version": int(max(os.path.getmtime(os.path.join(STATIC_DIR, f)) for f in os.listdir(STATIC_DIR)
                                      if f.endswith((".js", ".css", ".html")))),
                "paused_by": cfg.get("paused_by"), "paused_at": cfg.get("paused_at"),
                "show_sim_tag": cfg.get("show_sim_tag", True),
                "last_poll": last_poll, "default_site": cfg.get("default_site", "Al-Nisour"),
                "thresholds": cfg.get("thresholds", {}), "devices": devices,
                "cables": builder.cables(cfg),
                "technicians": self.tech.public(cfg, time.time()),
                "risks": [{k: i[k] for k in ("device", "site", "cable", "risk", "level", "eta_hours", "kind",
                                              "headline_en", "headline_ar")}
                          for i in self.predictor.public() if i["risk"] >= 25],
                # smart alerts: what most likely took several devices down at once (shown on the map)
                "root_causes": [dict(v, key=k) for k, v in self.rca_info.items()]}

    def sites(self):
        """Every site with its current power source and how long it has been like that."""
        snap = self.snapshot()
        order, groups = [], {}
        for d in snap["devices"]:
            if d["enabled"]:
                if d["site"] not in groups:
                    order.append(d["site"])
                groups.setdefault(d["site"], []).append(d)
        open_problems = self.db.open_problems(snap["demo_mode"])
        out = []
        for site in order:
            devs = groups[site]
            nat = [d for d in devs if d["power_source"] == "national"]
            gen = [d for d in devs if d["power_source"] == "generator"]
            nat_up = next((d for d in nat if d["reachable"]), None)
            gen_up = next((d for d in gen if d["reachable"]), None)
            if nat_up:
                source, since = "national", nat_up["since"]
            elif gen_up:
                source, since = "generator", gen_up["since"]
            elif nat or gen:
                source = "none"
                since = max([d["since"] or 0 for d in nat + gen]) or None
            else:
                source, since = "", None
            b = self.battery(site)
            runtime = self.config.get("sites", {}).get(site, {}).get(
                "battery_runtime_hours", self.config.get("battery", {}).get("runtime_hours", 3))
            battery = {"percent": round(b["level"], 1), "on_battery": bool(b.get("on_battery")),
                       "on_battery_since": b.get("since"), "mode": b.get("mode", "estimated"),
                       "runtime_hours": runtime,
                       # a full battery lasts `runtime` hours, so what is left lasts this long
                       "remaining_minutes": round(b["level"] / 100 * runtime * 60) if b.get("on_battery") else None
                       } if b else None
            alarms = [{"problem_id": p["id"], "name": p["name"], "since": p["clock"],
                       "acknowledged": bool(p.get("ack_by")), "ack_by": p.get("ack_by"), "ack_at": p.get("ack_clock")}
                      for k, p in open_problems.items() if self.needs_ack(k) and k.endswith(":" + site)]
            out.append({"site": site, "source": source, "source_since": since, "battery": battery, "alarms": alarms,
                        "devices": [{k: d[k] for k in ("id", "name", "ip", "type", "power_source", "simulated",
                                                       "reachable", "since")} for d in devs]})
        return out
