"""
Demo mode: fake data that looks like real devices, so the dashboard can be
shown without any network equipment. Problems appear and disappear randomly.

Power: the router with "power_source": "national" is up while the national
electricity is on, the one with "generator" is up while the generator runs.
"""
import math
import random
import zlib


def _demo_ports(dev):
    name = dev.get("name", "").lower()
    if dev.get("type") == "mikrotik":
        return {f"ether{i}": 100 for i in range(1, 6)}
    if dev.get("type") == "cisco" and "2950" in name:
        return {f"FastEthernet0/{i}": 100 for i in range(1, 9)}
    if dev.get("type") in ("cisco", "switch"):
        p = {f"GigabitEthernet0/{i}": 1000 for i in (1, 2)}
        p.update({f"FastEthernet0/{i}": 100 for i in range(1, 7)})
        return p
    return {}


def _site_seed(site):
    return zlib.crc32((site or "").encode())


# simulated temperatures follow Iraq's geography: the north is cool, the middle moderate, the south hot
REGION = {"Mosul": "north", "Erbil": "north", "Duhok": "north", "Sulaymaniyah": "north", "Kirkuk": "north",
          "Basra": "south", "Nasiriyah": "south", "Amarah": "south", "Samawah": "south"}
DEVICE_TEMP = {"north": 30.0, "middle": 40.0, "south": 50.0}     # °C, switches / routers
SFP_TEMP = {"north": 21.0, "middle": 25.0, "south": 28.0}        # °C, fiber modules (alert above 30)


def region(site):
    return REGION.get(site, "middle")


def national_power_on(t, site=""):
    """A believable national electricity timetable for one site: on/off in 1-3 hour blocks (~14 h a day).
    Every site (city) gets its own timetable."""
    seed = _site_seed(site)
    size = 3600 * (1 + seed % 3)
    block = int((t + seed % size) // size)
    return random.Random(block * 7919 + seed).random() < 0.6


def generator_on(t, site=""):
    """The generator runs while national power is off (sometimes it is off too: fuel, breakdown)."""
    seed = _site_seed(site)
    return not national_power_on(t, site) and random.Random(int(t // 1800) * 31 + seed).random() > 0.12


FAULTS = {"fiber_cut": "Fiber cut", "overheat": "Overheat", "device_down": "Device failure"}


class Simulator:
    def __init__(self):
        self.rnd = random.Random()
        self.state = {}
        self.faults = {}            # device id -> {"kind", "until"}: faults made on purpose (button or random)
        self.next_random_fault = 0

    def inject(self, dev_id, kind, minutes, now):
        if kind == "clear":
            self.faults.pop(dev_id, None)
        else:
            self.faults[dev_id] = {"kind": kind, "until": now + minutes * 60}

    def random_faults(self, devices, now):
        """Every 8-15 minutes, a random fault on a simulated city site (fiber cut, overheat or failure)."""
        if now < self.next_random_fault:
            return
        first = self.next_random_fault == 0
        self.next_random_fault = now + self.rnd.uniform(8, 15) * 60
        if first:
            return
        city = [d for d in devices if d.get("site") and not d.get("power_source") and d["id"] not in self.faults]
        if not city:
            return
        dev = self.rnd.choice(city)
        kinds = ["device_down"]
        if "fiber" in dev.get("checks", []):
            kinds.append("fiber_cut")
        if "temperature" in dev.get("checks", []):
            kinds.append("overheat")
        self.inject(dev["id"], self.rnd.choice(kinds), self.rnd.uniform(3, 8), now)

    def _state(self, dev):
        s = self.state.get(dev["id"])
        if s is None:
            checks = dev.get("checks", [])
            ports = _demo_ports(dev) if "ports" in checks else {}
            fiber_ports = [p for p in ports if p.startswith("Gigabit")] if "fiber" in checks else []
            if dev.get("site"):     # city sites: by region (north cool, middle moderate, south hot)
                temp_base, sfp_base = DEVICE_TEMP[region(dev["site"])], SFP_TEMP[region(dev["site"])]
            else:                   # the university site keeps its own values
                temp_base, sfp_base = (38.0 if dev.get("type") == "cisco" else 45.0), 27.0
            s = self.state[dev["id"]] = {
                "up": True,
                "ports": {p: {"normal": sp, "dropped": 0} for p, sp in ports.items()},
                "fiber": {p: {"rx": -18.0, "temp": sfp_base, "event": None, "left": 0} for p in fiber_ports},
                "temp_base": temp_base, "sfp_base": sfp_base,
                "temp_event": 0,
            }
        return s

    def _power_up(self, dev, t, r):
        src, site = dev.get("power_source"), dev.get("site", "")
        if src == "national":
            return national_power_on(t, site)
        if src == "generator":
            return generator_on(t, site)
        return None

    def poll(self, devices, now, random_faults=True):
        r = self.rnd
        results = {}
        for k in [k for k, f in self.faults.items() if f["until"] < now]:
            del self.faults[k]                   # fault time is over: back to normal
        if random_faults:
            self.random_faults(devices, now)
        for dev in devices:
            s = self._state(dev)
            checks = dev.get("checks", [])
            fault = self.faults.get(dev["id"], {}).get("kind")

            # reachability
            power = self._power_up(dev, now, r) if "power" in checks else None
            if power is not None:
                s["up"] = power
            elif dev.get("site") and not (national_power_on(now, dev["site"]) or generator_on(now, dev["site"])):
                s["up"], s["no_power"] = False, True     # the whole site has no electricity
            elif s.get("no_power"):
                s["up"], s["no_power"] = True, False     # electricity is back
            else:
                p_down = 0.008 if "camera" in checks else 0.003
                if s["up"] and r.random() < p_down:
                    s["up"] = False
                elif not s["up"] and r.random() < 0.3:
                    s["up"] = True
            if fault == "device_down":
                s["up"] = False
                s["was_faulty"] = True
            elif s.pop("was_faulty", False):
                s["up"] = True

            res = {"reachable": s["up"], "latency": round(r.uniform(1, 12), 1) if s["up"] else None,
                   "ports": None, "fiber": None, "temperature": None, "error": None}
            if not s["up"]:
                results[dev["id"]] = res
                continue

            # ports: sometimes a port negotiates a lower speed (1000 -> 100, 100 -> 10)
            if s["ports"]:
                out = []
                for idx, (name, p) in enumerate(s["ports"].items()):
                    if p["dropped"]:
                        p["dropped"] -= 1
                    elif r.random() < 0.004:
                        p["dropped"] = r.randint(3, 10)
                    up = idx != len(s["ports"]) - 1  # last port is unplugged
                    speed = p["normal"] // 10 if p["dropped"] else p["normal"]
                    out.append({"name": name, "up": up, "speed": speed})
                res["ports"] = out

            # fiber: RX power drifts, sometimes too low (red) or too high (yellow)
            if s["fiber"]:
                out = []
                for name, f in s["fiber"].items():
                    if f["left"]:
                        f["left"] -= 1
                        if not f["left"]:
                            f["event"] = None
                    elif r.random() < 0.008:
                        f["event"], f["left"] = r.choice(["low", "high", "hot"]), r.randint(3, 8)
                    f["rx"] = max(-22, min(-16, f["rx"] + r.uniform(-0.4, 0.4)))
                    f["temp"] = max(s["sfp_base"] - 2, min(s["sfp_base"] + 2, f["temp"] + r.uniform(-0.3, 0.3)))
                    rx = {"low": r.uniform(-33, -30.5), "high": r.uniform(-13.8, -12.2)}.get(f["event"], f["rx"])
                    temp = r.uniform(31, 35) if f["event"] == "hot" else f["temp"]
                    if fault == "fiber_cut" and name == next(iter(s["fiber"])):
                        rx = -40.0                       # no light at all: the fiber is cut
                    out.append({"port": name, "rx": round(rx, 2), "temp": round(temp, 1)})
                res["fiber"] = out

            # device temperature
            if "temperature" in checks:
                if s["temp_event"]:
                    s["temp_event"] -= 1
                elif r.random() < 0.006:
                    s["temp_event"] = r.randint(3, 8)
                t = s["temp_base"] + (r.uniform(22, 28) if s["temp_event"] else r.uniform(-1.5, 1.5))
                if fault == "overheat":
                    s["heat"] = min(s.get("heat", 0) + r.uniform(1.5, 3), 40)    # climbs a few degrees each check
                    t = s["temp_base"] + s["heat"]
                else:
                    s["heat"] = 0
                res["temperature"] = round(t, 1)

            results[dev["id"]] = res
        return results

    def seed_history(self, dev, demo, now, days=7, step=600):
        """Fake history for the last few days, so the charts are not empty in a demo."""
        r = random.Random(hash(dev["id"]) & 0xFFFF)
        s = self._state(dev)
        checks = dev.get("checks", [])
        rows = []
        t = now - days * 86400
        while t < now:
            power = self._power_up(dev, t, r) if "power" in checks else None
            up = power if power is not None else r.random() > 0.005
            if power is None and dev.get("site") and not (national_power_on(t, dev["site"]) or generator_on(t, dev["site"])):
                up = False
            rows.append((demo, dev["id"], "up", "", t, 1 if up else 0))
            if up:
                rows.append((demo, dev["id"], "latency", "", t, round(r.uniform(1, 12), 1)))
                daily = math.sin((t % 86400) / 86400 * 2 * math.pi - math.pi / 2)   # warmer at noon
                if "temperature" in checks:
                    spike = 22 if r.random() < 0.004 else 0
                    rows.append((demo, dev["id"], "temp", "", t, round(s["temp_base"] + 4 * daily + r.uniform(-1, 1) + spike, 1)))
                for name, p in s["ports"].items():
                    rows.append((demo, dev["id"], "speed", name, t,
                                 p["normal"] // 10 if r.random() < 0.01 else p["normal"]))
                for name in s["fiber"]:
                    dip = r.uniform(-13, -11) if r.random() < 0.006 else 0
                    rows.append((demo, dev["id"], "rx", name, t, round(-18.5 + 0.8 * daily + r.uniform(-0.4, 0.4) + dip, 2)))
                    rows.append((demo, dev["id"], "sfp_temp", name, t, round(s["sfp_base"] + 2 * daily + r.uniform(-0.3, 0.3), 1)))
            t += step
        return rows
