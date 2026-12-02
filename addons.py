"""
Extra features, kept in their own file so the main files stay small:
  - fuel & electricity cost: liters of diesel and IQD per month, from the generator / main power hours
  - two-step login (Google Authenticator, TOTP) with recovery codes
  - QR labels for the devices (the page is static/label.html; this gives it the address to put in the QR)
  - the documented API (OpenAPI), shown by static/api.html
server.py calls handle_get / handle_post first; they answer (data, code) or None when the path is not theirs.
"""
import base64
import calendar
import hashlib
import hmac
import json
import re
import secrets
import struct
import threading
import time

import alerts
import cloud
import events
import incidents
import inetq
import insights
import inventory
import netclients
import ops
import sslcheck
import traffic as trafficmod
from auth import hash_password

ctx = {}        # monitor, db, tunnel, lan: filled by setup()


def setup(monitor, db, tunnel):
    lan = netclients.Lan(monitor, db)
    ev, quality, traffic = events.Events(monitor, db), inetq.Quality(monitor, db), trafficmod.Traffic(monitor, db)
    ssl_watch, inc = sslcheck.SslWatch(monitor, db), incidents.Incidents(monitor, db)
    flap, inv, topo = ops.Flapping(monitor), inventory.Inventory(monitor, db), inventory.Topology(monitor)
    ctx.update(monitor=monitor, db=db, tunnel=tunnel, lan=lan, events=ev, quality=quality, traffic=traffic,
               ssl=ssl_watch, incidents=inc, flap=flap, inventory=inv, topology=topo,
               path=insights.Path(monitor), weather=insights.Weather())
    threading.Thread(target=slow_loop, daemon=True).start()
    monitor.problem_sources = getattr(monitor, "problem_sources", []) + [lan.problems, ev.problems, quality.problems,
                                                                         ssl_watch.problems, flap.problems, inv.problems]
    monitor.parent_sources = getattr(monitor, "parent_sources", []) + [flap.parents]
    threading.Thread(target=lan.run, daemon=True).start()
    if cloud.ROLE != "server":
        ev.listen()                         # Syslog UDP 514 + SNMP traps UDP 162 on this PC
    threading.Thread(target=live_loop, daemon=True).start()
    threading.Thread(target=quality_loop, daemon=True).start()


def live_loop():
    """Every second: live port traffic; every 15 s: simulated device events; every 30 s: discover new devices."""
    website = cloud.ROLE == "server"
    n = 0
    while True:
        now = time.time()
        try:
            if not ctx["monitor"].config.get("paused"):
                ctx["traffic"].tick(now, website)
                if n % 15 == 0:
                    ctx["events"].simulate(now, ctx["monitor"].config.get("random_demo_faults", True))
                if n % 30 == 5:
                    ctx["traffic"].discover_missing(website)
        except Exception as e:
            print("Live loop:", e)
        n += 1
        time.sleep(max(0.05, 1 - (time.time() - now)))


def slow_loop():
    """Internet path (traceroute, every 10 minutes) and the weather (every 15 minutes)."""
    while True:
        try:
            if not ctx["monitor"].config.get("paused"):
                ctx["weather"].tick()
                ctx["path"].tick(cloud.ROLE != "server")
        except Exception as e:
            print("Path / weather:", e)
        time.sleep(30)


def quality_loop():
    """Internet quality (once a minute) and SSL / domain expiry (every 6 hours)."""
    while True:
        try:
            if not ctx["monitor"].config.get("paused"):
                ctx["quality"].tick(time.time(), cloud.ROLE != "server")
                ctx["ssl"].run_due()
        except Exception as e:
            print("Internet quality / SSL:", e)
        time.sleep(10)


def monitor_is_simulated(dev):
    mon = ctx["monitor"]
    return bool(mon.config.get("demo_mode") or dev.get("simulated") or dev["id"] in getattr(mon, "sim_ids", set()))


def agent_ok(handler):
    return ctx["monitor"].inbox is not None and cloud.agent_key_ok(handler.headers.get("X-Agent-Key", ""), ctx["monitor"].config)


def handle_open_post(handler, path, data):
    """Requests without a login: what the PC agent sends to the website (checked with the agent key)."""
    if path == "/api/agent/lan":            # {"routers": {router id: {"clients": [...], "error"}}}
        if not agent_ok(handler):
            return {"error": "not allowed"}, 403
        got = netclients.clean_push(data.get("routers"))
        now = time.time()
        for rid, r in got.items():
            ctx["lan"].pushed[rid] = (now, r)
        return {"ok": True, "routers": len(got)}, 200
    if not path.startswith("/api/agent/"):
        return None
    if not agent_ok(handler):
        return {"error": "not allowed"}, 403
    cfg, now = ctx["monitor"].config, time.time()
    real = {d["id"] for d in cfg.get("devices", []) if not d.get("simulated")}
    if path == "/api/agent/events":         # {"events": [{"kind", "ip", "severity", "text", "clock"}]}
        n = 0
        for e in (data.get("events") or [])[:200]:
            if isinstance(e, dict) and e.get("kind") in ("syslog", "trap"):
                sev = e.get("severity") if isinstance(e.get("severity"), int) else 6
                clock = e.get("clock") if isinstance(e.get("clock"), (int, float)) and abs(e["clock"] - now) < 3600 else now
                ctx["events"].add(e["kind"], str(e.get("ip", ""))[:40], max(0, min(7, sev)), str(e.get("text", ""))[:500], clock=clock)
                n += 1
        return {"ok": True, "events": n}, 200
    if path == "/api/agent/inet":           # {"results": {target: {avg, min, max, jitter, loss}}}
        res = {k: {m: v for m, v in r.items() if m in inetq.METRICS and (v is None or isinstance(v, (int, float)))}
               for k, r in (data.get("results") or {}).items() if isinstance(r, dict)}
        ctx["quality"].save(res, "pc", now)
        return {"ok": True}, 200
    if path == "/api/agent/traffic":        # {"samples": {device: {port: [in Mbps, out Mbps]}}} -> {"watch": [...]}
        tr = ctx["traffic"]
        for dev_id, ports in (data.get("samples") or {}).items():
            if dev_id in real and isinstance(ports, dict):
                clean = {str(p)[:40]: [float(v[0]), float(v[1])] for p, v in list(ports.items())[:128]
                         if isinstance(v, list) and len(v) == 2 and all(isinstance(x, (int, float)) for x in v)}
                tr.pushed[dev_id] = now
                tr.add_sample(dev_id, clean, now)
        return {"ok": True, "watch": [d for d in tr.watched() if d in real]}, 200
    if path == "/api/agent/path":           # {"hops": [{"hop", "ip", "rtt", "loss"}]}
        hops = [{"hop": int(h.get("hop", i + 1)), "ip": str(h.get("ip") or "")[:40] or None,
                 "rtt": float(h["rtt"]) if isinstance(h.get("rtt"), (int, float)) else None,
                 "loss": int(h.get("loss", 0)) if isinstance(h.get("loss"), (int, float)) else 0}
                for i, h in enumerate((data.get("hops") or [])[:30]) if isinstance(h, dict)]
        if hops:
            ctx["path"].save(hops, "pc")
        return {"ok": True}, 200
    if path == "/api/agent/topology":       # {"devices": {device: [neighbors]}}
        for dev_id, nb in (data.get("devices") or {}).items():
            if dev_id in real and isinstance(nb, list):
                ctx["topology"].found[dev_id] = {"clock": now, "error": None, "simulated": False, "neighbors": [
                    {k: str(n.get(k, ""))[:80] for k in ("proto", "local_port", "remote_name", "remote_port", "remote_ip")}
                    for n in nb[:100] if isinstance(n, dict)]}
        return {"ok": True}, 200
    if path == "/api/agent/discovery":      # {"devices": {device: {"ports", "sensors", "error"}}}
        for dev_id, res in (data.get("devices") or {}).items():
            if dev_id in real and isinstance(res, dict):
                ctx["traffic"].found[dev_id] = {"ports": (res.get("ports") or [])[:300], "sensors": (res.get("sensors") or [])[:40],
                                                "error": res.get("error"), "clock": now, "simulated": False}
        return {"ok": True}, 200
    return None


# ---------- fuel & electricity cost ----------

FUEL_DEFAULTS = {"diesel_price_iqd": 750,          # IQD per liter of diesel (gas oil)
                 "liters_per_hour": 6,             # what the generator burns per running hour
                 "electricity_price_iqd_kwh": 80,  # IQD per kWh of main (national) power
                 "site_load_kw": 2}                # what one site's equipment draws


def fuel_settings(cfg):
    s = dict(FUEL_DEFAULTS)
    for k, v in (cfg.get("fuel") or {}).items():
        if k in FUEL_DEFAULTS and isinstance(v, (int, float)) and not isinstance(v, bool):
            s[k] = v
    return s


def fuel_report():
    monitor, db = ctx["monitor"], ctx["db"]
    cfg = monitor.config
    s = fuel_settings(cfg)
    now = time.time()
    lt = time.localtime(now)
    month = time.strftime("%Y-%m", lt)
    month_start = time.mktime((lt.tm_year, lt.tm_mon, 1, 0, 0, 0, 0, 0, -1))
    days_in_month = calendar.monthrange(lt.tm_year, lt.tm_mon)[1]
    demo = cfg.get("demo_mode")
    default_site = cfg.get("default_site", "Al-Nisour")
    sites = {}
    for d in cfg.get("devices", []):
        src = d.get("power_source")
        if "power" not in d.get("checks", []) or not d.get("enabled", True) or src not in ("generator", "national"):
            continue
        days = monitor.uptime_by_day(d["id"], lt.tm_mday)       # day 1 of this month .. today
        hours = sum(x["hours"] for x in days if x["date"].startswith(month))
        samples = db.history(demo, d["id"], "up", month_start)
        first = samples[0][1] if samples else now
        covered = max(now - max(first, month_start), 0) / 86400      # days of this month with data
        projected = hours / covered * days_in_month if covered >= 1 / 24 else None
        site = sites.setdefault(d.get("site") or default_site, {"site": d.get("site") or default_site,
                                                                 "generator_hours": 0, "generator_projected": 0,
                                                                 "main_hours": 0, "main_projected": 0,
                                                                 "covered_days": 0})
        key = "generator" if src == "generator" else "main"
        site[key + "_hours"] += hours
        site[key + "_projected"] += projected if projected is not None else hours
        site["covered_days"] = max(site["covered_days"], covered)
    rows = []
    for site in sites.values():
        liters = site["generator_hours"] * s["liters_per_hour"]
        liters_p = site["generator_projected"] * s["liters_per_hour"]
        kwh = site["main_hours"] * s["site_load_kw"]
        kwh_p = site["main_projected"] * s["site_load_kw"]
        rows.append({**{k: round(v, 2) if isinstance(v, float) else v for k, v in site.items()},
                     "liters": round(liters, 1), "fuel_cost": round(liters * s["diesel_price_iqd"]),
                     "liters_projected": round(liters_p), "fuel_cost_projected": round(liters_p * s["diesel_price_iqd"]),
                     "kwh": round(kwh, 1), "electricity_cost": round(kwh * s["electricity_price_iqd_kwh"]),
                     "electricity_cost_projected": round(kwh_p * s["electricity_price_iqd_kwh"])})
    rows.sort(key=lambda r: -r["fuel_cost"])
    total = {k: round(sum(r[k] for r in rows), 1) for k in
             ("generator_hours", "liters", "fuel_cost", "liters_projected", "fuel_cost_projected",
              "main_hours", "kwh", "electricity_cost", "electricity_cost_projected")}
    return {"month": month, "days_in_month": days_in_month, "day": lt.tm_mday, "settings": s,
            "sites": rows, "total": total}


# ---------- two-step login (TOTP, Google Authenticator) ----------

pending = {}            # username -> (secret, made at): a code must be checked before it is switched on
used_steps = {}         # username -> last 30-second step used, so one code cannot be used twice
lock = threading.Lock()
ISSUER = "Al-Nisour Monitor"


def _hotp(secret, counter):
    key = base64.b32decode(secret + "=" * (-len(secret) % 8), casefold=True)
    h = hmac.new(key, struct.pack(">Q", counter), hashlib.sha1).digest()
    o = h[-1] & 15
    return "%06d" % ((struct.unpack(">I", h[o:o + 4])[0] & 0x7FFFFFFF) % 1000000)


def check_totp(secret, code, username=None):
    """True when the 6-digit code fits now (or 30 s before / after, for a phone clock that is a little off)."""
    if not re.fullmatch(r"\d{6}", code or ""):
        return False
    step = int(time.time() // 30)
    for s in (step, step - 1, step + 1):
        if hmac.compare_digest(_hotp(secret, s), code):
            with lock:
                if username and used_steps.get(username, -1) >= s:
                    return False            # already used
                if username:
                    used_steps[username] = s
            return True
    return False


def _hash_code(code):
    return hashlib.sha256(code.replace("-", "").lower().encode()).hexdigest()


def _new_recovery():
    codes = ["-".join(secrets.token_hex(2) for _ in range(3)) for _ in range(8)]     # e.g. 3f9a-0c21-b7e4
    return codes, [_hash_code(c) for c in codes]


def _find_user(cfg, username):
    return next((u for u in cfg.get("users", []) if u["username"] == username), None)


def is_this_pc(handler):
    """A login on the monitoring PC itself (not through the tunnel, not on the website): never locked out."""
    return (cloud.ROLE != "server" and handler.client_address[0].startswith("127.")
            and not handler.headers.get("CF-Connecting-IP"))


def login_second_step(handler, username, password, code):
    """Before the normal login. None = go on; otherwise (answer, http code) to send instead."""
    monitor = ctx["monitor"]
    cfg = monitor.load_config()
    u = _find_user(cfg, username)
    if not u or not u.get("totp_secret") or is_this_pc(handler):
        return None
    if not secrets.compare_digest(hash_password(password, u["salt"])[1], u["hash"]):
        return None                         # wrong password: the normal login answers that
    code = re.sub(r"[\s]", "", str(code or ""))
    if not code:
        return {"ok": False, "need_code": True,
                "error": "Enter the 6-digit code from Google Authenticator"}, 401
    if check_totp(u["totp_secret"], code, username):
        return None
    h = _hash_code(code)
    if h in u.get("totp_recovery", []):         # a recovery code works once
        u["totp_recovery"] = [x for x in u["totp_recovery"] if x != h]
        monitor.save_config(cfg)
        ctx["db"].audit(username, "used a 2-step recovery code", f"{len(u['totp_recovery'])} left")
        return None
    return {"ok": False, "need_code": True, "error": "Wrong code. Check the time on your phone and try again"}, 401


def twofa_status(user):
    cfg = ctx["monitor"].load_config()
    u = _find_user(cfg, user["username"]) or {}
    out = {"enabled": bool(u.get("totp_secret")), "recovery_left": len(u.get("totp_recovery", [])),
           "website": cloud.ROLE == "server"}
    if user["role"] == "admin":
        out["users"] = [{"username": x["username"], "role": x["role"], "enabled": bool(x.get("totp_secret"))}
                        for x in cfg.get("users", [])]
    return out


def twofa_post(path, data, user):
    monitor, db = ctx["monitor"], ctx["db"]
    name = user["username"]
    if path == "/api/2fa/setup":            # a new secret, shown as a QR; not on until a code is checked
        secret = base64.b32encode(secrets.token_bytes(20)).decode().rstrip("=")
        with lock:
            pending[name] = (secret, time.time())
        label = f"{ISSUER}:{name}".replace(" ", "%20")
        uri = f"otpauth://totp/{label}?secret={secret}&issuer=Al-Nisour%20Monitor&digits=6&period=30"
        return {"ok": True, "secret": secret, "uri": uri}
    if path == "/api/2fa/enable":           # {"code"}: the first code from the phone switches it on
        with lock:
            secret, made = pending.get(name, (None, 0))
        if not secret or time.time() - made > 900:
            return {"ok": False, "error": "Start again: press “Turn on” to get a new QR code"}
        if not check_totp(secret, str(data.get("code", "")).strip()):
            return {"ok": False, "error": "Wrong code. Type the 6 digits the app shows now"}
        cfg = monitor.load_config()
        u = _find_user(cfg, name)
        if not u:
            return {"ok": False, "error": "No such user"}
        codes, hashes = _new_recovery()
        u["totp_secret"], u["totp_recovery"] = secret, hashes
        monitor.save_config(cfg)
        with lock:
            pending.pop(name, None)
        db.audit(name, "2-step login turned on")
        return {"ok": True, "recovery_codes": codes}
    if path == "/api/2fa/recovery":         # {"code"}: new recovery codes (the old ones stop working)
        cfg = monitor.load_config()
        u = _find_user(cfg, name)
        if not u or not u.get("totp_secret"):
            return {"ok": False, "error": "2-step login is off"}
        if not check_totp(u["totp_secret"], str(data.get("code", "")).strip(), name):
            return {"ok": False, "error": "Wrong code. Type the 6 digits the app shows now"}
        codes, u["totp_recovery"] = _new_recovery()
        monitor.save_config(cfg)
        db.audit(name, "new 2-step recovery codes")
        return {"ok": True, "recovery_codes": codes}
    if path == "/api/2fa/disable":          # own account: {"code" or "password"}; admin: {"username"} for anyone
        cfg = monitor.load_config()
        target = str(data.get("username") or name)
        if target != name and user["role"] != "admin":
            return {"ok": False, "error": "Only the admin can do this"}
        u = _find_user(cfg, target)
        if not u:
            return {"ok": False, "error": "No such user"}
        if target == name:
            code, pw = str(data.get("code", "")).strip(), str(data.get("password", ""))
            ok = (u.get("totp_secret") and check_totp(u["totp_secret"], code, name)) or \
                 (pw and secrets.compare_digest(hash_password(pw, u["salt"])[1], u["hash"]))
            if not ok:
                return {"ok": False, "error": "Type the code from the app, or your password"}
        u.pop("totp_secret", None)
        u.pop("totp_recovery", None)
        monitor.save_config(cfg)
        db.audit(name, "2-step login turned off", f"for user {target}")
        return {"ok": True}
    return None


# ---------- QR labels ----------

def labels():
    monitor, tunnel = ctx["monitor"], ctx["tunnel"]
    cfg = monitor.load_config()
    # a QR must open from any phone: the website address, else the internet (tunnel) address
    base = cfg.get("public_url") if cloud.ROLE == "server" else ((cfg.get("cloud") or {}).get("url") or tunnel.url)
    default_site = cfg.get("default_site", "Al-Nisour")
    return {"base_url": (base or "").rstrip("/"),
            "devices": [{"id": d["id"], "name": d["name"], "ip": d["ip"], "type": d.get("type", ""),
                         "site": d.get("site") or default_site} for d in cfg.get("devices", []) if d.get("enabled", True)]}


# ---------- the documented API ----------

# (method, path, group, English, Arabic, query/body fields, admin only)
API = [
    ("POST", "/api/login", "Login", "Log in. Answers a session cookie. With 2-step login also send \"code\".",
     "تسجيل الدخول. يرجع كوكي الجلسة. إذا الدخول بخطوتين شغال أرسل \"code\" هم.",
     {"username": "admin", "password": "…", "remember": True, "code": "123456"}, False),
    ("POST", "/api/logout", "Login", "Log out.", "تسجيل خروج.", None, False),
    ("GET", "/api/me", "Login", "Who is logged in, and the role (admin / viewer).", "منو داخل وصلاحيته (مدير / مشاهد).", None, False),
    ("GET", "/api/2fa", "Login", "2-step login state for this account.", "حالة الدخول بخطوتين لهذا الحساب.", None, False),
    ("POST", "/api/2fa/setup", "Login", "New secret + QR address for Google Authenticator.", "سر جديد ورابط QR لتطبيق Google Authenticator.", None, False),
    ("POST", "/api/2fa/enable", "Login", "Turn 2-step login on with the first code; answers 8 recovery codes.",
     "تشغيل الدخول بخطوتين بأول رمز؛ يرجع 8 رموز احتياطية.", {"code": "123456"}, False),
    ("POST", "/api/2fa/disable", "Login", "Turn it off (code or password; the admin can do it for any user).",
     "إطفاءه (بالرمز أو كلمة المرور؛ المدير يكدر لأي مستخدم).", {"code": "123456", "username": "viewer"}, False),
    ("GET", "/api/status", "Monitoring", "Live state of every device (up/down, ping, temperature, fiber, ports, power).",
     "الحالة الحية لكل جهاز (شغال/طافي، البنگ، الحرارة، الفايبر، المنافذ، الكهرباء).", None, False),
    ("GET", "/api/problems", "Monitoring", "Problems list.", "قائمة المشاكل.", {"status": "all | active | resolved", "limit": 200}, False),
    ("POST", "/api/ack", "Monitoring", "Acknowledge a problem.", "تأكيد استلام مشكلة.", {"problem_id": 12}, False),
    ("GET", "/api/history", "Monitoring", "Chart data of one device.", "بيانات الرسم البياني لجهاز.",
     {"device": "mikrotik", "metric": "temp | latency | up | rx | speed", "hours": 24}, False),
    ("GET", "/api/sites", "Monitoring", "Every site with its power, battery and alarms.", "كل المواقع مع الكهرباء والبطارية والإنذارات.", None, False),
    ("GET", "/api/sla", "Monitoring", "Uptime percent per device and site (7 and 30 days).", "نسبة التشغيل لكل جهاز وموقع (7 و30 يوم).", None, False),
    ("GET", "/api/risk", "Monitoring", "Failure prediction: risk score and reasons.", "توقع الأعطال: درجة الخطر والأسباب.", None, False),
    ("GET", "/api/notifications", "Monitoring", "The bell list.", "قائمة الجرس.", {"limit": 50}, False),
    ("GET", "/api/power", "Power", "Power hours per day.", "ساعات الكهرباء يومياً.", {"days": 7, "site": "Baghdad"}, False),
    ("GET", "/api/fuel", "Power", "Diesel liters and cost (IQD) this month, and main power cost.",
     "لترات الكاز وكلفتها (دينار) هذا الشهر، وكلفة الوطنية.", None, False),
    ("POST", "/api/fuel/settings", "Power", "Diesel price, liters per hour, kWh price, site load.",
     "سعر الكاز، لتر بالساعة، سعر الكيلوواط، حمل الموقع.",
     {"diesel_price_iqd": 750, "liters_per_hour": 6, "electricity_price_iqd_kwh": 80, "site_load_kw": 2}, True),
    ("GET", "/api/lan", "Network", "Devices connected to each router: IP, MAC, name, maker, Wi-Fi signal, known / unknown.",
     "الأجهزة المتصلة بكل راوتر: IP، MAC، الاسم، الشركة، إشارة الواي فاي، معروف / غريب.", None, False),
    ("POST", "/api/lan/decide", "Network", "Approve, ignore or forget a device.", "قبول أو تجاهل أو نسيان جهاز.",
     {"mac": "8C:79:F5:12:34:56", "action": "approved | ignored | forget", "name": "Ali's phone"}, True),
    ("POST", "/api/lan/simulate", "Network", "Demo: a stranger joins, or a weak Wi-Fi signal (simulated sites).",
     "تجربة: جهاز غريب يدخل، أو إشارة واي فاي ضعيفة (المواقع الوهمية).", {"site": "Baghdad", "kind": "stranger | weak"}, True),
    ("GET", "/api/events", "Network", "Syslog lines and SNMP traps the devices sent by themselves.",
     "سطور Syslog و SNMP traps اللي الأجهزة ترسلها وحدها.", {"site": "Baghdad", "limit": 300}, False),
    ("POST", "/api/events/simulate", "Network", "Demo: a port-down event on a simulated device.", "تجربة: حدث منفذ طافي على جهاز وهمي.",
     {"device": "site_baghdad_switch", "kind": "trap | syslog"}, True),
    ("GET", "/api/inet", "Internet", "Internet quality: ping, jitter and loss to Google / Cloudflare / Quad9 every minute.",
     "جودة الإنترنت: البنگ والتذبذب والفقدان لـ Google / Cloudflare / Quad9 كل دقيقة.", {"hours": 6}, False),
    ("GET", "/api/traffic", "Devices", "Live traffic of every port (in / out Mbps, one sample per second).",
     "الترافك اللحظي لكل منفذ (داخل / طالع Mbps، قراءة كل ثانية).", {"device": "mikrotik"}, False),
    ("GET", "/api/discovery", "Devices", "Ports and sensors found on a device (SNMP walk).", "المنافذ والحساسات اللي انكشفت بالجهاز (SNMP walk).",
     {"device": "mikrotik"}, False),
    ("POST", "/api/discovery", "Devices", "Discover the ports and sensors again.", "اكتشاف المنافذ والحساسات من جديد.", {"device": "mikrotik"}, True),
    ("POST", "/api/agent/events", "Agent", "The PC forwards Syslog / traps.", "الحاسبة ترسل Syslog / traps.", {"events": []}, False),
    ("POST", "/api/agent/inet", "Agent", "The PC sends its internet quality.", "الحاسبة ترسل جودة الإنترنت.", {"results": {}}, False),
    ("POST", "/api/agent/traffic", "Agent", "The PC sends live traffic; answers which devices are watched.",
     "الحاسبة ترسل الترافك اللحظي؛ يرجع الأجهزة اللي أحد دا يشوفها.", {"samples": {}}, False),
    ("POST", "/api/agent/lan", "Agent", "The PC agent sends the routers' connected devices (header X-Agent-Key).",
     "الوكيل يرسل الأجهزة المتصلة بالراوترات (هيدر X-Agent-Key).", {"routers": {}}, False),
    ("GET", "/api/labels", "Devices", "Devices and the address the QR labels open.", "الأجهزة والعنوان اللي تفتحه ملصقات QR.", None, False),
    ("POST", "/api/devices/{id}/ping", "Devices", "Ping a device now.", "بنگ لجهاز هسه.", None, True),
    ("POST", "/api/devices/{id}/reboot", "Devices", "Reboot a device.", "إعادة تشغيل جهاز.", None, True),
    ("GET", "/api/speedtest", "Internet", "Speed test results.", "نتائج فحص السرعة.", {"limit": 100}, False),
    ("GET", "/api/services", "Internet", "Websites & services check.", "فحص المواقع والخدمات.", None, False),
    ("GET", "/api/ssl", "Internet", "SSL certificate and domain expiry of the watched websites.", "انتهاء شهادات SSL والنطاقات للمواقع المراقبة.", None, False),
    ("POST", "/api/ssl", "Internet", "Add or remove a watched domain.", "إضافة أو حذف نطاق مراقَب.", {"action": "add | remove", "host": "example.com"}, True),
    ("GET", "/api/incidents", "Reports", "Every outage with its report state.", "كل انقطاع مع حالة تقريره.", None, False),
    ("GET", "/api/incident", "Reports", "One incident: timeline, related alerts, report and notes.", "حادثة وحدة: التسلسل، التنبيهات المرتبطة، التقرير والملاحظات.", {"id": 12}, False),
    ("POST", "/api/incident", "Reports", "Write the cause, fix, prevention, impact or add a note.", "كتابة السبب، الحل، الوقاية، التأثير أو إضافة ملاحظة.",
     {"id": 12, "cause": "…", "fix": "…", "prevention": "…", "impact": "…", "state": "closed", "note": "…"}, False),
    ("GET", "/api/path", "Internet", "Internet path hop by hop (traceroute to Google DNS every 10 min); slow hops marked.",
     "مسار الإنترنت قفزة بقفزة (traceroute لـ Google DNS كل 10 دقائق)؛ القفزات البطيئة معلّمة.", None, False),
    ("GET", "/api/health", "Monitoring", "Network health score 0-100 per site and overall, with the reasons.",
     "درجة صحة الشبكة من 0 إلى 100 لكل موقع وللكل، مع الأسباب.", None, False),
    ("GET", "/api/weather", "Power", "Real weather of every province next to the hottest device and the power source.",
     "الطقس الحقيقي لكل محافظة جنب أحر جهاز ومصدر الكهرباء.", None, False),
    ("GET", "/api/inventory", "Devices", "Inventory of every device: serial, model, firmware, warranty, end of life.",
     "جرد كل جهاز: الرقم التسلسلي، الموديل، النظام، الضمان، نهاية العمر.", None, False),
    ("POST", "/api/inventory", "Devices", "Change a device's inventory fields.", "تعديل بيانات جرد جهاز.",
     {"id": "cisco2960", "serial": "FOC1234X0AB", "warranty_end": "2027-06-30", "eol": "2026-10-31"}, True),
    ("POST", "/api/inventory/read", "Devices", "Read model / serial / firmware from the device (SNMP).", "قراءة الموديل / الرقم / النظام من الجهاز (SNMP).", {"id": "cisco2960"}, True),
    ("GET", "/api/topology", "Network", "Neighbours found with LLDP / CDP, and which cables the map is missing.",
     "الجيران اللي انكشفوا بـ LLDP / CDP، والكيبلات الناقصة بالخريطة.", None, False),
    ("POST", "/api/topology/scan", "Network", "Ask every switch for its neighbours again.", "اسأل كل سويچ عن جيرانه من جديد.", None, True),
    ("GET", "/api/baseline", "Monitoring", "Normal range of a value at each time of day (last 7 days), for the shaded band on charts.",
     "المدى الطبيعي لقيمة بكل وقت من اليوم (آخر 7 أيام)، للمنطقة المظللة بالرسوم.", {"device": "cisco2960", "metric": "latency", "hours": 24}, False),
    ("GET", "/api/mttr", "Reports", "MTTA / MTTR: average time to acknowledge and to repair (overall, per severity, worst hosts).",
     "MTTA / MTTR: معدل وقت الاستلام ووقت الإصلاح (الكل، حسب الخطورة، أسوأ الأجهزة).", {"days": 30}, False),
    ("GET", "/api/handover", "Reports", "End-of-shift summary: new, fixed and still-open problems, notes, devices down.",
     "ملخص نهاية الشفت: المشاكل الجديدة والمحلولة والمفتوحة، الملاحظات، الأجهزة الطافية.", {"hours": 8}, False),
    ("POST", "/api/handover", "Reports", "Save the handover note (and send it to the phone).", "حفظ ملاحظة التسليم (وإرسالها للموبايل).",
     {"hours": 8, "note": "…", "send": True}, False),
    ("GET", "/api/flapping", "Monitoring", "Devices / ports going down and up again and again right now.", "الأجهزة / المنافذ اللي دا تطفى وتشتغل هسه.", None, False),
    ("POST", "/api/flap/demo", "Monitoring", "Demo: a flapping port on a simulated device.", "تجربة: منفذ متذبذب على جهاز وهمي.",
     {"device": "cisco2960", "port": "FastEthernet0/7"}, True),
    ("GET", "/api/dashboard", "Settings", "This user's dashboard layout.", "ترتيب لوحة التحكم لهذا المستخدم.", None, False),
    ("POST", "/api/dashboard", "Settings", "Save or reset this user's dashboard layout.", "حفظ أو إرجاع ترتيب لوحة التحكم.", {"layout": {}, "reset": False}, False),
    ("GET", "/api/report", "Reports", "Daily / weekly report data.", "بيانات التقرير اليومي / الأسبوعي.", {"date": "2026-12-01", "days": 1}, False),
    ("POST", "/api/assistant", "Reports", "Ask the assistant (Arabic or English).", "اسأل المساعد (عربي أو إنجليزي).", {"message": "شنو وضع الشبكة؟"}, False),
    ("GET", "/api/config", "Settings", "All settings (without passwords).", "كل الإعدادات (بدون كلمات المرور).", None, True),
    ("POST", "/api/config", "Settings", "Save all settings.", "حفظ كل الإعدادات.", {"devices": []}, True),
    ("POST", "/api/pause", "Settings", "Pause / resume live alerts.", "إيقاف / تشغيل التنبيهات الحية.", {"paused": True}, True),
    ("POST", "/api/maintenance", "Settings", "Plan or remove maintenance.", "جدولة أو حذف صيانة.",
     {"action": "add", "target": "Baghdad", "start": 1764600000, "end": 1764603600, "note": "…"}, True),
    ("GET", "/api/audit", "Settings", "Audit log.", "سجل التغييرات.", None, True),
    ("GET", "/api/logins", "Settings", "Login history.", "سجل الدخول.", None, True),
    ("POST", "/api/agent/push", "Agent", "The PC agent sends the real devices' results (header X-Agent-Key).",
     "الوكيل على الحاسبة يرسل نتائج الأجهزة الحقيقية (هيدر X-Agent-Key).", {"results": {}}, False),
]


def openapi(base_url=""):
    paths = {}
    for method, path, group, en, ar, fields, admin in API:
        op = {"tags": [group], "summary": en, "description": ar + ("\n\nAdmin only · للمدير فقط" if admin else ""),
              "x-admin": admin, "responses": {"200": {"description": "JSON"}, "401": {"description": "login required"}}}
        if fields and method == "GET":
            op["parameters"] = [{"name": k, "in": "query", "example": v, "schema": {"type": "string"}} for k, v in fields.items()]
        elif fields:
            op["requestBody"] = {"content": {"application/json": {"example": fields}}}
        if "{id}" in path:
            op.setdefault("parameters", []).append({"name": "id", "in": "path", "required": True, "schema": {"type": "string"}})
        paths.setdefault(path, {})[method.lower()] = op
    return {"openapi": "3.0.3",
            "info": {"title": "Al-Nisour Monitor API", "version": "1.0",
                     "description": "Every screen of the program reads these addresses. Log in first (cookie \"session\")."},
            "servers": [{"url": base_url or "/"}],
            "components": {"securitySchemes": {"session": {"type": "apiKey", "in": "cookie", "name": "session"}}},
            "security": [{"session": []}], "paths": paths}


# ---------- requests ----------

def handle_get(path, q, user):
    if path == "/api/fuel":
        return fuel_report(), 200
    if path == "/api/2fa":
        return twofa_status(user), 200
    if path == "/api/labels":
        return labels(), 200
    if path == "/api/openapi.json":
        return openapi(), 200
    if path == "/api/lan":
        return ctx["lan"].public(ctx["monitor"].config), 200
    if path == "/api/events":
        return ctx["events"].public(min(int(q.get("limit", "300")), 800), q.get("site")), 200
    if path == "/api/inet":
        return ctx["quality"].public(min(max(float(q.get("hours", "6")), 1), 24 * 7)), 200
    if path == "/api/traffic":
        return ctx["traffic"].public(q.get("device", "")), 200
    if path == "/api/ssl":
        return ctx["ssl"].public(), 200
    if path == "/api/path":
        return ctx["path"].public(), 200
    if path == "/api/health":
        return insights.health(ctx["monitor"], ctx["db"], ctx["lan"], ctx["quality"]), 200
    if path == "/api/weather":
        return ctx["weather"].public(ctx["monitor"], ctx["monitor"].sites()), 200
    if path == "/api/inventory":
        return ctx["inventory"].all(), 200
    if path == "/api/topology":
        return ctx["topology"].public(cloud.ROLE == "server"), 200
    if path == "/api/baseline":
        return inventory.baseline(ctx["db"], ctx["monitor"].config.get("demo_mode"), q.get("device", ""), q.get("metric", "latency"),
                                  min(max(float(q.get("hours", "24")), 1), 24 * 31)), 200
    if path == "/api/mttr":
        return ops.mttr(ctx["db"], ctx["monitor"].config.get("demo_mode"), min(max(int(q.get("days", "30")), 1), 365)), 200
    if path == "/api/handover":
        return ops.handover(ctx["monitor"], ctx["db"], ctx["incidents"], ctx["lan"], min(max(float(q.get("hours", "8")), 1), 72)), 200
    if path == "/api/flapping":
        return {"items": [{"device": d, "port": p, "changes": len(t)} for (d, p), t in ctx["flap"].flapping().items()]}, 200
    if path == "/api/incidents":
        return ctx["incidents"].listing(), 200
    if path == "/api/incident":
        got = ctx["incidents"].one(int(q.get("id", "0")))
        return (got, 200) if got else ({"error": "not found"}, 404)
    if path == "/api/dashboard":
        return json.loads(ctx["db"].get_kv("dash:" + user["username"], "null") or "null") or {}, 200
    if path == "/api/discovery":
        tr, dev_id = ctx["traffic"], q.get("device", "")
        dev = next((d for d in ctx["monitor"].config.get("devices", []) if d["id"] == dev_id), None)
        if not dev:
            return {"error": "No such device"}, 404
        return tr.found.get(dev_id) or tr.discover_now(dev, cloud.ROLE == "server"), 200
    return None


def handle_post(path, data, user):
    if path.startswith("/api/2fa/"):
        r = twofa_post(path, data, user)
        return (r, 200) if r is not None else ({"error": "not found"}, 404)
    if path == "/api/handover":             # {"hours", "note", "send": bool}: save the handover (and send it to the phone)
        mon = ctx["monitor"]
        hours = min(max(float(data.get("hours", 8)), 1), 72)
        summary = ops.handover(mon, ctx["db"], ctx["incidents"], ctx["lan"], hours)
        item = ops.save_handover(ctx["db"], user["username"], str(data.get("note", "")), summary)
        ctx["db"].audit(user["username"], "shift handover", f"{len(summary['still_open'])} still open")
        sent = None
        if data.get("send"):
            text = (f"🔁 Shift handover by {user['username']} ({hours:g} h)\n"
                    f"New problems: {len(summary['opened'])} · fixed: {len(summary['resolved'])} · still open: {len(summary['still_open'])}\n"
                    + "".join(f"• {p['host']}: {p['name']}\n" for p in summary["still_open"][:8])
                    + (f"📝 {item['note']}" if item["note"] else ""))
            try:
                alerts.notify_now(mon.load_config(), text)
                sent = True
            except Exception:
                sent = False
        return {"ok": True, "saved": item, "sent": sent}, 200
    if path in ("/api/inventory", "/api/inventory/read", "/api/topology/scan"):
        if user["role"] != "admin":
            return {"error": "Only the admin can change settings"}, 403
        cfg = ctx["monitor"].config
        if path == "/api/topology/scan":
            for d in cfg.get("devices", []):
                if d.get("enabled", True):
                    ctx["topology"].scan(d, cloud.ROLE == "server")
            return {"ok": True}, 200
        dev = next((d for d in cfg.get("devices", []) if d["id"] == data.get("id")), None)
        if not dev:
            return {"ok": False, "error": "No such device"}, 200
        if path == "/api/inventory/read":   # model / serial / firmware from the device itself (SNMP, on the PC)
            if cloud.ROLE == "server" or monitor_is_simulated(dev):
                return {"ok": False, "error": "Reading from the device works in the program on the PC, with a real device"}, 200
            try:
                got = inventory.snmp_identity(dev)
            except Exception as e:
                return {"ok": False, "error": f"No SNMP answer: {e}"}, 200
            if not got:
                return {"ok": False, "error": "No SNMP answer"}, 200
            ctx["inventory"].save(dev["id"], got)
            ctx["db"].audit(user["username"], "inventory read from device", dev["name"])
            return {"ok": True, "read": got}, 200
        ctx["inventory"].save(dev["id"], data)
        ctx["db"].audit(user["username"], "inventory changed", dev["name"])
        return {"ok": True}, 200
    if path == "/api/flap/demo":            # {"device", "port"}: demo on a simulated device
        if user["role"] != "admin":
            return {"error": "Only the admin can change settings"}, 403
        dev = next((d for d in ctx["monitor"].config.get("devices", []) if d["id"] == data.get("device")), None)
        if not dev or not monitor_is_simulated(dev):
            return {"ok": False, "error": "Only on simulated devices"}, 200
        ctx["flap"].demo(dev["id"], str(data.get("port", ""))[:40], time.time())
        ctx["monitor"].wake_event.set()
        ctx["db"].audit(user["username"], "simulated flapping", f"{dev['name']} {data.get('port', '')}")
        return {"ok": True}, 200
    if path == "/api/dashboard":            # {"layout": {...}} saves this user's dashboard; {"reset": true} forgets it
        key = "dash:" + user["username"]
        layout = None if data.get("reset") else data.get("layout")
        if layout is not None and (not isinstance(layout, dict) or len(json.dumps(layout)) > 20000):
            return {"ok": False, "error": "bad request"}, 200
        ctx["db"].set_kv(key, json.dumps(layout))
        return {"ok": True}, 200
    if path == "/api/incident":             # {"id", cause, fix, prevention, impact, state, note}: any logged-in user
        if not ctx["db"].get_problem(int(data.get("id", 0))):
            return {"ok": False, "error": "not found"}, 200
        r = ctx["incidents"].save(data["id"], data, user["username"])
        ctx["db"].audit(user["username"], "incident report", f"#{data['id']}" + (" + note" if data.get("note") else ""))
        return {"ok": True, "report": r}, 200
    if path in ("/api/ssl", "/api/ssl/check"):
        if user["role"] != "admin":
            return {"error": "Only the admin can change settings"}, 403
        sw = ctx["ssl"]
        if path == "/api/ssl":              # {"action": "add" | "remove", "host"}
            host = re.sub(r"^https?://", "", str(data.get("host", "")).strip().lower()).split("/")[0].split(":")[0]
            if not re.fullmatch(r"[a-z0-9.-]+\.[a-z]{2,}", host):
                return {"ok": False, "error": "Write a domain like example.com"}, 200
            monitor = ctx["monitor"]
            cfg = monitor.load_config()
            items = cfg.setdefault("ssl_domains", list(sslcheck.DEFAULT_DOMAINS))
            if data.get("action") == "remove":
                cfg["ssl_domains"] = [h for h in items if h != host]
            elif host not in items:
                items.append(host)
            monitor.save_config(cfg)
            monitor.config = cfg
            ctx["db"].audit(user["username"], "SSL watch " + ("removed" if data.get("action") == "remove" else "added"), host)
            if data.get("action") != "remove":
                threading.Thread(target=sw.check, args=(host,), daemon=True).start()
            return {"ok": True}, 200
        threading.Thread(target=sw.run_due, args=(True,), daemon=True).start()
        return {"ok": True}, 200
    if path in ("/api/discovery", "/api/events/simulate"):
        if user["role"] != "admin":
            return {"error": "Only the admin can change settings"}, 403
        dev = next((d for d in ctx["monitor"].config.get("devices", []) if d["id"] == data.get("device")), None)
        if not dev:
            return {"ok": False, "error": "No such device"}, 200
        if path == "/api/discovery":
            res = ctx["traffic"].discover_now(dev, cloud.ROLE == "server")
            ctx["db"].audit(user["username"], "discovered ports & sensors", dev["name"])
            return dict(res, ok=True), 200
        if not monitor_is_simulated(dev):
            return {"ok": False, "error": "Only on simulated devices"}, 200
        ev = ctx["events"].inject(dev, "trap" if data.get("kind") == "trap" else "syslog")
        ctx["db"].audit(user["username"], "simulated device event", f"{dev['name']}: {ev['text']}")
        return {"ok": True}, 200
    if path in ("/api/lan/decide", "/api/lan/simulate") and user["role"] != "admin":
        return {"error": "Only the admin can change settings"}, 403
    if path == "/api/lan/decide":           # {"mac", "action": approved | ignored | forget, "name"}
        action, mac = data.get("action"), str(data.get("mac", "")).upper()
        if action not in ("approved", "ignored", "forget") or len(mac) != 17:
            return {"ok": False, "error": "bad request"}, 200
        name = str(data.get("name", ""))[:60]
        ctx["lan"].decide(mac, action, name, user["username"])
        ctx["db"].audit(user["username"], {"approved": "approved network device", "ignored": "ignored network device",
                                           "forget": "forgot network device"}[action], f"{mac} {name}")
        return {"ok": True}, 200
    if path == "/api/lan/simulate":         # {"site", "kind": "stranger" | "weak"}  (demo, simulated sites)
        lan, now = ctx["lan"], time.time()
        site = str(data.get("site", ""))
        if site not in lan.sim:
            return {"ok": False, "error": "Only on simulated sites"}, 200
        mac = lan.add_stranger(site, now) if data.get("kind") == "stranger" else lan.weaken(site, now)
        lan.tick()
        ctx["monitor"].wake_event.set()
        ctx["db"].audit(user["username"], "simulated network event", f"{site}: {data.get('kind')}")
        return {"ok": bool(mac), "mac": mac}, 200
    if path == "/api/fuel/settings":
        if user["role"] != "admin":
            return {"error": "Only the admin can change settings"}, 403
        monitor = ctx["monitor"]
        cfg = monitor.load_config()
        new = {}
        for k in FUEL_DEFAULTS:
            try:
                v = float(data.get(k))
            except (TypeError, ValueError):
                return {"ok": False, "error": "Numbers only"}, 200
            if not 0 <= v <= 10_000_000:
                return {"ok": False, "error": "Numbers only"}, 200
            new[k] = v
        cfg["fuel"] = new
        monitor.save_config(cfg)
        monitor.config = cfg
        ctx["db"].audit(user["username"], "changed fuel & electricity prices",
                        ", ".join(f"{k}={v:g}" for k, v in new.items()))
        return {"ok": True, "settings": new}, 200
    return None
