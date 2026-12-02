"""
Smart root-cause alerts: when several devices go down together, find the one thing that most likely caused it
(a cut cable, a device on the way that is down, or a power outage at the site) and send ONE alert for it, with the
affected devices grouped under it instead of one alert per device.

It uses the cables drawn on the Map (LAN / fiber / power, see builder.py) and the power sensors of each site:
  - a device fed by power cables whose sources are all off  -> "power outage at <site>";
  - a device fed by power cables of which one is cut        -> that power cable;
  - otherwise the shortest cable path from the Internet to the device is followed and the first cut cable,
    or the first device on the way that is itself down, is the cause (followed back to its own cause);
  - devices that are not on the map: when every device of a site is down, the cause is the whole site
    (its power or its internet line).
"""
import builder

DOWN_SUFFIXES = (":ping", ":camera", ":power")


def _site(cfg, d):
    return d.get("site") or cfg.get("default_site", "Al-Nisour")


def analyse(cfg, devices, results, problems, severity):
    """Returns (root problems {key: (sev, host, text)}, parents {child key: root key}, info {root key: {...}})."""
    devs = {d["id"]: d for d in devices}
    is_up = lambda i: i == "internet" or bool(results.get(i, {}).get("reachable"))
    sources = {i for i, d in devs.items() if d.get("type") in ("power", "ups") or d.get("power_source")}
    down = [i for i, d in devs.items() if i in results and not results[i]["reachable"] and i not in sources]
    down_key = {}           # device id -> the key of its "device is down" problem
    for i in down:
        k = next((i + s for s in DOWN_SUFFIXES if i + s in problems), None)
        if k:
            down_key[i] = k
    if not down_key:
        return {}, {}, {}

    all_cables = builder.cables(cfg)
    cable_key = {}          # cable id -> the key of its "cable cut" problem
    for k in problems:
        if ":cable_cut:" in k:
            cable_key[k.split(":cable_cut:", 1)[1]] = k
    cable_by_id = {c["id"]: c for c in all_cables}

    # power cables: who feeds whom
    feeds = {}
    for c in all_cables:
        if c["kind"] == "power":
            for me, other in ((c["a"], c["b"]), (c["b"], c["a"])):
                if other in sources:
                    feeds.setdefault(me, []).append((other, c))

    # network cables (cut ones too): shortest path from the Internet to every device
    adj = {}
    for c in all_cables:
        if c["kind"] != "power":
            adj.setdefault(c["a"], []).append((c["b"], c))
            adj.setdefault(c["b"], []).append((c["a"], c))
    came_from, todo = {"internet": None}, ["internet"]
    while todo:
        nxt = []
        for n in todo:
            for m, c in adj.get(n, []):
                if m not in came_from:
                    came_from[m] = (n, c)
                    nxt.append(m)
        todo = nxt

    # sites where both main power and the generator are off
    no_power_sites = {k.split(":", 2)[2] for k in problems if k.startswith("power:none:")}

    memo = {}

    def cause(dev_id, depth=0):
        """("cable", cable id) | ("device", device id) | ("power", site) | ("site", site) | None for a device that is up."""
        if dev_id in memo:
            return memo[dev_id]
        memo[dev_id] = None         # guards against loops
        d = devs.get(dev_id)
        result = None
        fed = feeds.get(dev_id, [])
        if fed and not any(is_up(s) and not c["cut"] for s, c in fed):
            cut = [c for s, c in fed if c["cut"] and is_up(s)]
            result = ("cable", cut[0]["id"]) if len(cut) == 1 else ("power", _site(cfg, d))
        elif dev_id in came_from and depth < 50:
            # walk from the Internet towards the device: the first broken thing on the way
            path, n = [], dev_id
            while came_from[n]:
                prev, c = came_from[n]
                path.append((prev, c))
                n = prev
            for prev, c in reversed(path):
                if prev != "internet" and not is_up(prev):
                    result = cause(prev, depth + 1) or ("device", prev)
                    break
                if c["cut"]:
                    result = ("cable", c["id"])
                    break
        if result is None and d and _site(cfg, d) in no_power_sites and dev_id not in came_from:
            result = ("power", _site(cfg, d))
        memo[dev_id] = result
        return result

    groups = {}             # cause -> [device ids]
    for i in down_key:
        c = cause(i)
        if c is None:
            c = ("device", i)
        groups.setdefault(c, []).append(i)

    # devices not on the map: a whole site down at once
    for site in {_site(cfg, devs[i]) for i in down_key}:
        own = [i for i, d in devs.items() if _site(cfg, d) == site and i not in sources and i in results]
        lone = [i for i in own if groups.get(("device", i)) == [i] and i not in came_from and not feeds.get(i)]
        if len(lone) >= 2 and len(lone) == len(own):
            for i in lone:
                groups.pop(("device", i))
            groups[("power" if site in no_power_sites else "site", site)] = lone

    roots, parents, info = {}, {}, {}
    for (kind, ref), affected in groups.items():
        children = [down_key[i] for i in affected]
        if kind == "cable" and ref in cable_key:
            children.append(cable_key[ref])
        if len(children) < 2:
            continue            # a single device on its own: its normal alert is enough
        names = [devs[i]["name"] for i in affected if i != ref]
        if kind == "cable":
            c = cable_by_id[ref]
            ends = " ↔ ".join(devs[x]["name"] if x in devs else "Internet" for x in (c["a"], c["b"]))
            label = {"fiber": "Fiber cable", "power": "Power cable"}.get(c["kind"], "LAN cable")
            host, text = ends, f"{label} cut ({ends})"
        elif kind == "device":
            host = devs[ref]["name"]
            text = f"{host} is down, the devices behind it are cut off"
        elif kind == "power":
            host, text = ref, f"Power outage at {ref}"
        else:
            host, text = ref, f"Whole site {ref} unreachable (its power or internet line)"
        key = f"rca:{kind}:{ref}"
        sev = max([problems[k][0] for k in children] + [severity["high"]])
        n = len(names) if kind == "device" else len(affected)      # a down device: the ones cut off behind it
        roots[key] = (sev, host, f"Likely cause: {text} · {n} device{'s' if n != 1 else ''} affected")
        for k in children:
            parents[k] = key
        info[key] = {"kind": kind, "ref": ref, "host": host, "cause": text, "devices": affected, "names": names,
                     "cable": ref if kind == "cable" else None}
    return roots, parents, info
