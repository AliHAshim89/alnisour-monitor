"""
Network builder (Map tab): add devices from a palette, connect them with cables and cut / repair cables.

Cables live in config.json:
  - a device's "uplink" is one cable (kind in "uplink_kind", cut when "uplink_cut" is true);
  - every other cable is in "links": {"id", "a", "b", "kind": "lan" | "fiber" | "power", "cut": bool}.
The simulated devices follow the cables:
  - a cut network cable (or a device that is down) cuts off everything that was reached only through it;
  - a device fed by power cables is off when all of its power sources are off.
"""
import re
import secrets

KINDS = ("lan", "fiber", "power")

# what can be dropped on the map, with what each kind checks
TEMPLATES = {
    "cisco": {"name": "Cisco Switch", "checks": ["ping", "ports", "fiber", "temperature"], "snmp": True},
    "switch": {"name": "Switch", "checks": ["ping", "ports"], "snmp": True},
    "mikrotik": {"name": "MikroTik Router", "checks": ["ping", "ports", "temperature"], "snmp": True},
    "tower": {"name": "Tower", "checks": ["ping", "temperature"]},
    "ap": {"name": "Access Point", "checks": ["ping"]},
    "server": {"name": "Server", "checks": ["ping", "temperature"]},
    "camera": {"name": "IP Camera", "checks": ["ping", "camera"]},
    "power_national": {"name": "Main Power Sensor", "type": "power", "checks": ["ping", "power"], "source": "national"},
    "power_generator": {"name": "Generator Sensor", "type": "power", "checks": ["ping", "power"], "source": "generator"},
    "ups": {"name": "UPS", "checks": ["ping"]},
}


# ready-made groups: device kinds, then cables (from, to (None = Internet), kind) by position in the list
TEMPLATE_GROUPS = {
    "tower_site": {"name": "Tower site",
                   "devices": ["tower", "cisco", "mikrotik", "power_national", "power_generator"],
                   "cables": [(2, None, "fiber"), (1, 2, "lan"), (0, 1, "fiber"),
                              (3, 1, "lan"), (4, 1, "lan"), (0, 3, "power"), (0, 4, "power"),
                              (1, 3, "power"), (1, 4, "power"), (2, 3, "power"), (2, 4, "power")]},
    "small_office": {"name": "Small office",
                     "devices": ["mikrotik", "switch", "ap", "camera", "power_national"],
                     "cables": [(0, None, "fiber"), (1, 0, "lan"), (2, 1, "lan"), (3, 1, "lan"),
                                (4, 1, "lan"), (0, 4, "power"), (1, 4, "power")]},
    "power_room": {"name": "Power room",
                   "devices": ["power_national", "power_generator", "ups"],
                   "cables": [(2, 0, "power"), (2, 1, "power")]},
}


def site_of(cfg, d):
    return d.get("site") or cfg.get("default_site", "Al-Nisour")


def cables(cfg):
    """Every cable on the map: the uplinks plus the extra links."""
    devs = {d["id"]: d for d in cfg.get("devices", [])}
    out = []
    for d in devs.values():
        up = d.get("uplink")
        if up and (up == "internet" or up in devs):
            kind = d.get("uplink_kind") or (
                "fiber" if "fiber" in d.get("checks", []) and "fiber" in devs.get(up, {}).get("checks", []) else "lan")
            out.append({"id": "up:" + d["id"], "a": d["id"], "b": up, "kind": kind,
                        "cut": bool(d.get("uplink_cut")), "uplink": True})
    for l in cfg.get("links", []):
        if l.get("a") in devs and (l.get("b") in devs or l.get("b") == "internet"):
            out.append({"id": l["id"], "a": l["a"], "b": l["b"], "kind": l.get("kind", "lan"),
                        "cut": bool(l.get("cut")), "uplink": False})
    return out


def apply(cfg, results, fake_ids):
    """Change the simulated results so they follow the cables (power first, then the network)."""
    all_cables = cables(cfg)
    up = lambda i: i == "internet" or bool(results.get(i, {}).get("reachable"))

    def down(dev_id, why):
        r = results.get(dev_id)
        if r and r["reachable"]:
            results[dev_id] = {"reachable": False, "latency": None, "ports": None, "fiber": None,
                               "temperature": None, "error": why}

    # power cables: a device fed by power cables is off when every one of its sources is off
    feeds = {}
    for c in all_cables:
        if c["kind"] != "power":
            continue
        for me, other in ((c["a"], c["b"]), (c["b"], c["a"])):
            feeds.setdefault(me, []).append((other, c["cut"]))
    sources = {d["id"] for d in cfg.get("devices", []) if d.get("type") in ("power", "ups")}
    for dev_id, fed in feeds.items():
        if dev_id in sources or dev_id not in fake_ids:
            continue
        srcs = [(o, cut) for o, cut in fed if o in sources]
        if srcs and not any(up(o) and not cut for o, cut in srcs):
            down(dev_id, "No power: the power cable is cut or its source is off")

    # network cables: what was connected to the internet only through a cut cable / a down device is cut off
    net = [c for c in all_cables if c["kind"] != "power"]

    def reached(use_cut):
        adj = {}
        for c in net:
            if c["cut"] and not use_cut:
                continue
            adj.setdefault(c["a"], []).append(c["b"])
            adj.setdefault(c["b"], []).append(c["a"])
        seen, todo = {"internet"}, ["internet"]
        while todo:
            for n in adj.get(todo.pop(), []):
                if n not in seen:
                    seen.add(n)
                    if use_cut or up(n):        # traffic does not pass through a device that is down
                        todo.append(n)
        return seen
    wired, live = reached(True), reached(False)
    for dev_id in fake_ids - sources:       # a power sensor keeps telling whether its power is on
        if dev_id in wired and dev_id not in live:
            down(dev_id, "Unreachable: a cable on the way is cut or a device before it is down")


def problems(cfg, severity):
    """One problem per cut cable."""
    devs = {d["id"]: d for d in cfg.get("devices", [])}
    out = {}
    for c in cables(cfg):
        if not c["cut"]:
            continue
        a = devs[c["a"]]
        b = devs[c["b"]]["name"] if c["b"] in devs else "Internet"
        label = {"fiber": "Fiber cable", "power": "Power cable"}.get(c["kind"], "LAN cable")
        sev = severity["disaster"] if c["kind"] != "lan" else severity["high"]
        out[f"{a['id']}:cable_cut:{c['id']}"] = (sev, a["name"], f"{label} cut: {a['name']} ↔ {b}")
    return out


def _new_id(cfg, base):
    base = re.sub(r"[^a-z0-9]+", "_", base.lower()).strip("_") or "device"
    ids = {d["id"] for d in cfg.get("devices", [])}
    i = 1
    while f"{base}_{i}" in ids:
        i += 1
    return f"{base}_{i}"


def _new_ip(cfg, site):
    """The next free address in the site's own network (10.x.0.y), or a new network for a new site."""
    used = {d.get("ip") for d in cfg.get("devices", [])}
    nets = {}
    for d in cfg.get("devices", []):
        m = re.fullmatch(r"(\d+\.\d+\.\d+)\.\d+", d.get("ip", ""))
        if m:
            nets.setdefault(site_of(cfg, d), m.group(1))
    prefix = nets.get(site)
    if not prefix:
        n = 11
        while any(p == f"10.{n}.0" for p in nets.values()):
            n += 1
        prefix = f"10.{n}.0"
    for host in range(30, 250):
        if f"{prefix}.{host}" not in used:
            return f"{prefix}.{host}"
    return f"{prefix}.250"


def handle(cfg, data):
    """One builder action. Returns (reply dict, audit text or None). Changes cfg in place."""
    action = data.get("action")
    devs = cfg.setdefault("devices", [])
    links = cfg.setdefault("links", [])
    by_id = {d["id"]: d for d in devs}

    if action == "add_device":
        kind = data.get("kind")
        t = TEMPLATES.get(kind)
        site = str(data.get("site") or "").strip()[:40] or cfg.get("default_site", "Al-Nisour")
        if not t:
            return {"ok": False, "error": "unknown device kind"}, None
        name = str(data.get("name") or "").strip()[:60] or f"{site} {t['name']}"
        dev = {"id": _new_id(cfg, f"{site}_{kind}"), "name": name, "type": t.get("type", kind),
               "ip": str(data.get("ip") or "").strip()[:45] or _new_ip(cfg, site),
               "simulated": True, "checks": list(t["checks"]), "uplink": "", "added_on_map": True}
        if site != cfg.get("default_site", "Al-Nisour"):
            dev["site"] = site
        if t.get("snmp"):
            dev["snmp_community"] = "public"
        if t.get("source"):
            dev["power_source"] = t["source"]
        if kind == "camera":
            dev.update({"camera_url": "", "camera_refresh_seconds": 0})
        devs.append(dev)
        return {"ok": True, "device": dev}, f"added {dev['name']} ({site})"

    if action == "add_template":        # a ready-made group of devices, already cabled
        t = TEMPLATE_GROUPS.get(data.get("template"))
        if not t:
            return {"ok": False, "error": "unknown template"}, None
        made = []
        for kind in t["devices"]:
            reply, _ = handle(cfg, {"action": "add_device", "kind": kind, "site": data.get("site")})
            made.append(reply["device"])
        for i, j, kind in t["cables"]:
            b = "internet" if j is None else made[j]["id"]
            handle(cfg, {"action": "add_link", "a": made[i]["id"], "b": b, "kind": kind})
        return {"ok": True, "devices": made}, f"added template {t['name']} ({data.get('site')})"

    if action == "update_device":
        d = by_id.get(data.get("id"))
        if not d:
            return {"ok": False, "error": "No such device"}, None
        if data.get("name"):
            d["name"] = str(data["name"]).strip()[:60]
        if data.get("ip"):
            d["ip"] = str(data["ip"]).strip()[:45]
        return {"ok": True}, f"renamed {d['name']}"

    if action == "delete_device":
        d = by_id.get(data.get("id"))
        if not d:
            return {"ok": False, "error": "No such device"}, None
        devs.remove(d)
        for o in devs:
            if o.get("uplink") == d["id"]:
                o["uplink"] = ""
                o.pop("uplink_cut", None)
                o.pop("uplink_kind", None)
        cfg["links"] = [l for l in links if d["id"] not in (l.get("a"), l.get("b"))]
        return {"ok": True}, f"deleted {d['name']}"

    if action == "add_link":
        a, b, kind = data.get("a"), data.get("b"), data.get("kind")
        if kind not in KINDS or a not in by_id or not (b in by_id or b == "internet") or a == b:
            return {"ok": False, "error": "Pick two different devices and a cable kind"}, None
        if any({c["a"], c["b"]} == {a, b} and c["kind"] == kind for c in cables(cfg)):
            return {"ok": False, "error": "These two devices are already connected"}, None
        d = by_id[a]
        if b == "internet" and kind != "power" and not d.get("uplink"):
            d.update({"uplink": "internet", "uplink_kind": kind})
            d.pop("uplink_cut", None)
        else:
            links.append({"id": "l" + secrets.token_hex(4), "a": a, "b": b, "kind": kind, "cut": False})
        name_b = by_id[b]["name"] if b in by_id else "Internet"
        return {"ok": True}, f"{kind} cable {d['name']} ↔ {name_b}"

    if action in ("cut_link", "repair_link", "set_link_kind", "delete_link"):
        lid = str(data.get("id", ""))
        if lid.startswith("up:"):
            d = by_id.get(lid[3:])
            if not d or not d.get("uplink"):
                return {"ok": False, "error": "No such cable"}, None
            label = f"{d['name']} ↔ {by_id[d['uplink']]['name'] if d['uplink'] in by_id else 'Internet'}"
            if action == "cut_link":
                d["uplink_cut"] = True
            elif action == "repair_link":
                d.pop("uplink_cut", None)
            elif action == "set_link_kind":
                if data.get("kind") not in KINDS:
                    return {"ok": False, "error": "unknown cable kind"}, None
                d["uplink_kind"] = data["kind"]
            else:
                d["uplink"] = ""
                d.pop("uplink_cut", None)
                d.pop("uplink_kind", None)
        else:
            l = next((l for l in links if l.get("id") == lid), None)
            if not l:
                return {"ok": False, "error": "No such cable"}, None
            label = " ↔ ".join(by_id[x]["name"] if x in by_id else "Internet" for x in (l["a"], l["b"]))
            if action == "cut_link":
                l["cut"] = True
            elif action == "repair_link":
                l["cut"] = False
            elif action == "set_link_kind":
                if data.get("kind") not in KINDS:
                    return {"ok": False, "error": "unknown cable kind"}, None
                l["kind"] = data["kind"]
            else:
                links.remove(l)
        verb = {"cut_link": "cut cable", "repair_link": "repaired cable",
                "set_link_kind": "changed cable kind", "delete_link": "removed cable"}[action]
        return {"ok": True}, f"{verb} {label}"

    return {"ok": False, "error": "unknown action"}, None
