"""
SSL certificate and domain name expiry: an alert 30 days before a website's certificate or its domain runs out.
  - certificate: opens an HTTPS connection and reads the certificate's end date and issuer
  - domain: asks RDAP (the public registry service, https://rdap.org) for the domain's expiry date
Checked every 6 hours (and right after adding a domain).
"""
import datetime
import json
import socket
import ssl
import threading
import time
import urllib.request

DEFAULT_DOMAINS = ["alnisour-monitor.onrender.com", "nuc.edu.iq", "google.com"]
WARN_DAYS, URGENT_DAYS = 30, 7


def cert_info(host, port=443):
    ctx = ssl.create_default_context()
    with socket.create_connection((host, port), timeout=10) as s, ctx.wrap_socket(s, server_hostname=host) as t:
        c = t.getpeercert()
    end = ssl.cert_time_to_seconds(c["notAfter"])
    issuer = dict(x[0] for x in c.get("issuer", ()))
    return {"cert_expires": end, "issuer": issuer.get("organizationName") or issuer.get("commonName", ""),
            "cert_from": ssl.cert_time_to_seconds(c["notBefore"])}


def registered_domain(host):
    parts = host.lower().strip(".").split(".")
    # two-level public suffixes like edu.iq, com.iq, co.uk keep three labels
    if len(parts) >= 3 and parts[-2] in ("edu", "com", "gov", "org", "net", "co", "ac") and len(parts[-1]) == 2:
        return ".".join(parts[-3:])
    return ".".join(parts[-2:])


def domain_expiry(domain):
    req = urllib.request.Request(f"https://rdap.org/domain/{domain}", headers={"Accept": "application/rdap+json",
                                                                              "User-Agent": "Al-Nisour-Monitor"})
    with urllib.request.urlopen(req, timeout=15) as r:
        data = json.load(r)
    for ev in data.get("events", []):
        if ev.get("eventAction") == "expiration":
            return datetime.datetime.fromisoformat(ev["eventDate"].replace("Z", "+00:00")).timestamp()
    return None


class SslWatch:
    def __init__(self, monitor, db):
        self.monitor, self.db = monitor, db
        self.lock = threading.Lock()
        self.results = json.loads(db.get_kv("ssl_results", "{}"))
        self.next = 0

    def domains(self, cfg=None):
        return (cfg or self.monitor.config).get("ssl_domains", DEFAULT_DOMAINS)

    def check(self, host):
        now = time.time()
        r = {"host": host, "checked": now, "error": None}
        try:
            r.update(cert_info(host))
        except Exception as e:
            r["error"] = f"Certificate: {e}"
        dom = registered_domain(host)
        r["domain"] = dom
        try:
            r["domain_expires"] = domain_expiry(dom)
        except Exception as e:
            r["domain_error"] = "the registry does not publish it" if "404" in str(e) else str(e)[:120]
        with self.lock:
            self.results[host] = r
        self.db.set_kv("ssl_results", json.dumps(self.results))
        return r

    def run_due(self, force=False):
        if not force and time.time() < self.next:
            return
        self.next = time.time() + 6 * 3600
        for host in self.domains():
            self.check(host)
        self.monitor.wake_event.set()

    def public(self):
        now = time.time()
        out = []
        with self.lock:
            for host in self.domains():
                r = dict(self.results.get(host) or {"host": host})
                for k in ("cert", "domain"):
                    exp = r.get(k + "_expires")
                    r[k + "_days"] = None if exp is None else int((exp - now) // 86400)
                out.append(r)
        return {"items": out, "warn_days": WARN_DAYS}

    def problems(self, severity):
        out = {}
        for r in self.public()["items"]:
            for k, what in (("cert", "SSL certificate"), ("domain", "Domain name")):
                days = r.get(k + "_days")
                if days is None or days > WARN_DAYS:
                    continue
                sev = severity["high"] if days <= URGENT_DAYS else severity["warning"]
                text = f"{what} of {r['host'] if k == 'cert' else r.get('domain')} " + \
                    (f"expired {-days} days ago" if days < 0 else f"expires in {days} days")
                out[f"net:ssl:{k}:{r['host']}"] = (sev, r["host"], text)
            if r.get("error") and "certificate verify failed" in r["error"].lower():
                out[f"net:ssl:bad:{r['host']}"] = (severity["high"], r["host"], "SSL certificate is not valid")
        return out
