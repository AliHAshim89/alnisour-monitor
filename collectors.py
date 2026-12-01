"""
Reads data from the REAL devices: ping + SNMP.
Every function returns plain Python data (lists / numbers), the monitor decides
what is a problem.
"""
import re
import subprocess
import sys
import time

import snmp

# Standard SNMP tables (work on Cisco, MikroTik and most switches)
IF_DESCR = "1.3.6.1.2.1.2.2.1.2"
IF_TYPE = "1.3.6.1.2.1.2.2.1.3"
IF_SPEED = "1.3.6.1.2.1.2.2.1.5"          # bits per second
IF_OPER_STATUS = "1.3.6.1.2.1.2.2.1.8"    # 1 = up
ETHERNET_TYPES = (6, 117)                 # ethernetCsmacd, gigabitEthernet

# Cisco
CISCO_TEMP = "1.3.6.1.4.1.9.9.13.1.3.1.3"           # CISCO-ENVMON-MIB temperature
ENT_NAME = "1.3.6.1.2.1.47.1.1.1.1.7"               # ENTITY-MIB names
ENT_SENSOR_TYPE = "1.3.6.1.2.1.99.1.1.1.1"          # 8 = celsius, 14 = dBm
ENT_SENSOR_PRECISION = "1.3.6.1.2.1.99.1.1.1.3"
ENT_SENSOR_VALUE = "1.3.6.1.2.1.99.1.1.1.4"

# MikroTik
MTIK_TEMP = "1.3.6.1.4.1.14988.1.1.3.10.0"          # tenths of a degree
MTIK_GAUGE_NAME = "1.3.6.1.4.1.14988.1.1.3.100.1.2" # RouterOS v7
MTIK_GAUGE_VALUE = "1.3.6.1.4.1.14988.1.1.3.100.1.3"
MTIK_OPT = "1.3.6.1.4.1.14988.1.1.19.1.1"           # SFP table
MTIK_OPT_NAME, MTIK_OPT_TEMP, MTIK_OPT_RX = MTIK_OPT + ".2", MTIK_OPT + ".6", MTIK_OPT + ".10"


def ping(ip, timeout_ms=1000):
    """Returns (reachable, latency_ms)."""
    if sys.platform == "win32":
        cmd = ["ping", "-n", "1", "-w", str(timeout_ms), ip]
        flags = 0x08000000  # do not open a black window
    else:
        cmd = ["ping", "-c", "1", "-W", str(max(1, timeout_ms // 1000)), ip]
        flags = 0
    start = time.time()
    try:
        out = subprocess.run(cmd, capture_output=True, timeout=timeout_ms / 1000 + 2,
                             creationflags=flags).stdout.decode(errors="ignore")
    except Exception:
        return False, None
    if "TTL=" not in out.upper():
        return False, None
    m = re.search(r"[=<]\s*(\d+(?:\.\d+)?)\s*ms", out)
    return True, round(float(m.group(1)), 1) if m else round((time.time() - start) * 1000, 1)


def ports(ip, community):
    names = snmp.walk(ip, community, IF_DESCR)
    types = snmp.walk(ip, community, IF_TYPE)
    speeds = snmp.walk(ip, community, IF_SPEED)
    status = snmp.walk(ip, community, IF_OPER_STATUS)
    result = []
    for idx, name in names.items():
        if types.get(idx) not in ETHERNET_TYPES:
            continue
        result.append({"name": name, "up": status.get(idx) == 1,
                       "speed": round(speeds.get(idx, 0) / 1_000_000)})
    return result


def temperature(ip, community, dev_type):
    if dev_type == "mikrotik":
        v = snmp.get(ip, community, MTIK_TEMP)
        if isinstance(v, int):
            return v / 10
        names = snmp.walk(ip, community, MTIK_GAUGE_NAME)
        values = snmp.walk(ip, community, MTIK_GAUGE_VALUE)
        temps = [values[i] for i, n in names.items() if "temperature" in str(n).lower() and i in values]
        return max(temps) if temps else None
    if dev_type == "cisco":
        temps = [v for v in snmp.walk(ip, community, CISCO_TEMP).values() if isinstance(v, int)]
        return max(temps) if temps else None
    return None


def fiber(ip, community, dev_type):
    """Returns [{port, rx (dBm), temp (C)}] for every SFP module that reports values."""
    sfp = {}
    if dev_type == "mikrotik":
        names = snmp.walk(ip, community, MTIK_OPT_NAME)
        rx = snmp.walk(ip, community, MTIK_OPT_RX)
        temp = snmp.walk(ip, community, MTIK_OPT_TEMP)
        for idx, name in names.items():
            sfp[name] = {"port": name,
                         "rx": rx[idx] / 1000 if isinstance(rx.get(idx), int) else None,
                         "temp": temp.get(idx) if isinstance(temp.get(idx), int) else None}
    elif dev_type == "cisco":
        names = snmp.walk(ip, community, ENT_NAME)
        types = snmp.walk(ip, community, ENT_SENSOR_TYPE)
        precision = snmp.walk(ip, community, ENT_SENSOR_PRECISION)
        values = snmp.walk(ip, community, ENT_SENSOR_VALUE)
        for idx, raw in values.items():
            name = str(names.get(idx, ""))
            value = raw / (10 ** precision.get(idx, 0))
            port = name.split(" ")[0]
            if types.get(idx) == 14 and "receive" in name.lower():
                sfp.setdefault(port, {"port": port, "rx": None, "temp": None})["rx"] = round(value, 2)
            elif types.get(idx) == 8 and "temperature" in name.lower():
                sfp.setdefault(port, {"port": port, "rx": None, "temp": None})["temp"] = round(value, 1)
    return list(sfp.values())


def poll_device(dev):
    """Collects everything we need from one real device."""
    checks = dev.get("checks", [])
    up, latency = ping(dev["ip"])
    result = {"reachable": up, "latency": latency, "ports": None, "fiber": None,
              "temperature": None, "error": None}
    community = dev.get("snmp_community")
    if not up or not community:
        return result
    try:
        if "ports" in checks:
            result["ports"] = ports(dev["ip"], community)
        if "fiber" in checks:
            result["fiber"] = fiber(dev["ip"], community, dev.get("type"))
        if "temperature" in checks:
            result["temperature"] = temperature(dev["ip"], community, dev.get("type"))
    except Exception as e:
        result["error"] = str(e)
    return result
