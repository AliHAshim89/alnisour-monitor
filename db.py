"""
SQLite storage: the problems history and the normal speed of every port.
"""
import os
import sqlite3
import threading
import time


class Database:
    def __init__(self, path):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        self.conn = sqlite3.connect(path, check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self.lock = threading.Lock()
        with self.lock, self.conn:
            self.conn.executescript("""
                CREATE TABLE IF NOT EXISTS problems (
                    id       INTEGER PRIMARY KEY AUTOINCREMENT,
                    key      TEXT NOT NULL,
                    demo     INTEGER NOT NULL,
                    severity INTEGER NOT NULL,
                    host     TEXT NOT NULL,
                    name     TEXT NOT NULL,
                    clock    REAL NOT NULL,      -- when the problem started
                    r_clock  REAL                -- when it was resolved (NULL = still active)
                );
                CREATE INDEX IF NOT EXISTS idx_problems_open ON problems(demo, r_clock);
                CREATE TABLE IF NOT EXISTS history (
                    demo   INTEGER NOT NULL,
                    device TEXT NOT NULL,
                    metric TEXT NOT NULL,        -- up, latency, temp, speed, rx, sfp_temp
                    item   TEXT NOT NULL,        -- port name ('' for the whole device)
                    clock  REAL NOT NULL,
                    value  REAL NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_history ON history(demo, device, metric, clock);
                CREATE TABLE IF NOT EXISTS map_positions (
                    device TEXT PRIMARY KEY,
                    x REAL NOT NULL,
                    y REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS logins (
                    clock    REAL NOT NULL,
                    username TEXT NOT NULL,
                    ip       TEXT NOT NULL,
                    device   TEXT NOT NULL,
                    ok       INTEGER NOT NULL      -- 1 = logged in, 0 = wrong password
                );
                CREATE TABLE IF NOT EXISTS notif_reads (
                    username   TEXT NOT NULL,
                    problem_id INTEGER NOT NULL,
                    PRIMARY KEY (username, problem_id)
                );
                CREATE TABLE IF NOT EXISTS audit (
                    clock    REAL NOT NULL,
                    username TEXT NOT NULL,
                    action   TEXT NOT NULL,
                    detail   TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS speedtests (
                    kind      TEXT NOT NULL,       -- general, youtube, facebook, instagram
                    clock     REAL NOT NULL,
                    down_mbps REAL,
                    up_mbps   REAL,
                    ping_ms   REAL,
                    ok        INTEGER NOT NULL,
                    error     TEXT,
                    network   TEXT,
                    source    TEXT
                );
                CREATE TABLE IF NOT EXISTS face_events (
                    clock   REAL NOT NULL,
                    unknown INTEGER NOT NULL,    -- unknown faces in the picture
                    faces   INTEGER NOT NULL,    -- all faces in the picture
                    image   TEXT NOT NULL,       -- file in data/intruders
                    source  TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS kv (
                    key   TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS port_baseline (
                    demo   INTEGER NOT NULL,
                    device TEXT NOT NULL,
                    port   TEXT NOT NULL,
                    speed  INTEGER NOT NULL,
                    PRIMARY KEY (demo, device, port)
                );
            """)

            cols = [r[1] for r in self.conn.execute("PRAGMA table_info(problems)")]
            if "ack_by" not in cols:      # added later: who acknowledged a problem, and when
                self.conn.execute("ALTER TABLE problems ADD COLUMN ack_by TEXT")
                self.conn.execute("ALTER TABLE problems ADD COLUMN ack_clock REAL")
            if "parent" not in cols:      # added later: the root-cause problem this one is grouped under
                self.conn.execute("ALTER TABLE problems ADD COLUMN parent TEXT")
            cols = [r[1] for r in self.conn.execute("PRAGMA table_info(speedtests)")]
            if "network" not in cols:     # added later: tests run in the viewer's browser / phone, on its own network
                self.conn.execute("ALTER TABLE speedtests ADD COLUMN network TEXT")    # ISP · city
                self.conn.execute("ALTER TABLE speedtests ADD COLUMN source TEXT")     # server, browser, android

    # ----- small saved values (battery levels, secrets) -----

    def get_kv(self, key, default=None):
        with self.lock:
            row = self.conn.execute("SELECT value FROM kv WHERE key=?", (key,)).fetchone()
        return row[0] if row else default

    def set_kv(self, key, value):
        with self.lock, self.conn:
            self.conn.execute("INSERT OR REPLACE INTO kv VALUES (?,?)", (key, str(value)))

    # ----- problems -----

    def ack_problem(self, problem_id, who, clock):
        with self.lock, self.conn:
            cur = self.conn.execute("UPDATE problems SET ack_by=?, ack_clock=? WHERE id=? AND ack_by IS NULL",
                                    (who, clock, problem_id))
        return cur.rowcount > 0

    def get_problem(self, problem_id):
        with self.lock:
            row = self.conn.execute("SELECT * FROM problems WHERE id=?", (problem_id,)).fetchone()
        return dict(row) if row else None

    def open_problems(self, demo):
        with self.lock:
            rows = self.conn.execute(
                "SELECT * FROM problems WHERE demo=? AND r_clock IS NULL", (int(demo),)).fetchall()
        return {r["key"]: dict(r) for r in rows}

    def add_problem(self, demo, key, severity, host, name, clock):
        with self.lock, self.conn:
            cur = self.conn.execute(
                "INSERT INTO problems(key, demo, severity, host, name, clock) VALUES (?,?,?,?,?,?)",
                (key, int(demo), severity, host, name, clock))
        return cur.lastrowid

    def set_parent(self, problem_id, parent):
        with self.lock, self.conn:
            self.conn.execute("UPDATE problems SET parent=? WHERE id=?", (parent, problem_id))

    def set_problem_text(self, problem_id, severity, name):
        with self.lock, self.conn:
            self.conn.execute("UPDATE problems SET severity=?, name=? WHERE id=?", (severity, name, problem_id))

    def resolve_problem(self, problem_id, clock):
        with self.lock, self.conn:
            self.conn.execute("UPDATE problems SET r_clock=? WHERE id=?", (clock, problem_id))

    def list_problems(self, demo, status="all", limit=200):
        sql = "SELECT * FROM problems WHERE demo=?"
        if status == "active":
            sql += " AND r_clock IS NULL"
        elif status == "resolved":
            sql += " AND r_clock IS NOT NULL"
        sql += " ORDER BY clock DESC LIMIT ?"
        with self.lock:
            rows = self.conn.execute(sql, (int(demo), limit)).fetchall()
        return [dict(r) for r in rows]

    def problems_between(self, demo, start, end):
        """Problems that were active at any moment between start and end."""
        with self.lock:
            rows = self.conn.execute(
                "SELECT * FROM problems WHERE demo=? AND clock<? AND (r_clock IS NULL OR r_clock>=?) "
                "ORDER BY clock", (int(demo), end, start)).fetchall()
        return [dict(r) for r in rows]

    # ----- history (for charts, power hours and reports) -----

    def add_history(self, rows):
        """rows: [(demo, device, metric, item, clock, value)]"""
        with self.lock, self.conn:
            self.conn.executemany("INSERT INTO history VALUES (?,?,?,?,?,?)", rows)

    def history(self, demo, device, metric, since, until=None):
        with self.lock:
            rows = self.conn.execute(
                "SELECT item, clock, value FROM history WHERE demo=? AND device=? AND metric=? "
                "AND clock>=? AND clock<? ORDER BY clock",
                (int(demo), device, metric, since, until or 1e12)).fetchall()
        return [(r["item"], r["clock"], r["value"]) for r in rows]

    def last_change(self, demo, device, up):
        """When did the device last switch to its current up/down state (from saved history)?"""
        with self.lock:
            row = self.conn.execute(
                "SELECT MAX(clock) FROM history WHERE demo=? AND device=? AND metric='up' AND value!=?",
                (int(demo), device, int(up))).fetchone()
            other = row[0]
            row = self.conn.execute(
                "SELECT MIN(clock) FROM history WHERE demo=? AND device=? AND metric='up' AND value=? AND clock>?",
                (int(demo), device, int(up), other or 0)).fetchone()
        return row[0]

    def has_history(self, demo, device):
        with self.lock:
            return self.conn.execute("SELECT 1 FROM history WHERE demo=? AND device=? LIMIT 1",
                                     (int(demo), device)).fetchone() is not None

    def purge_history(self, older_than):
        with self.lock, self.conn:
            self.conn.execute("DELETE FROM history WHERE clock<?", (older_than,))

    # ----- bell notifications (which problems each user has already seen) -----

    def read_ids(self, username, ids):
        if not ids:
            return set()
        with self.lock:
            rows = self.conn.execute(
                f"SELECT problem_id FROM notif_reads WHERE username=? AND problem_id IN ({','.join('?' * len(ids))})",
                [username, *ids]).fetchall()
        return {r[0] for r in rows}

    def mark_read(self, username, ids):
        with self.lock, self.conn:
            self.conn.executemany("INSERT OR IGNORE INTO notif_reads VALUES (?,?)", [(username, int(i)) for i in ids])

    # ----- unknown-person events (camera) -----

    def add_face_event(self, clock, unknown, faces, image, source):
        with self.lock, self.conn:
            self.conn.execute("INSERT INTO face_events VALUES (?,?,?,?,?)", (clock, unknown, faces, image, source))

    def face_events(self, limit=50):
        with self.lock:
            rows = self.conn.execute("SELECT * FROM face_events ORDER BY clock DESC LIMIT ?", (limit,)).fetchall()
        return [dict(r) for r in rows]

    # ----- speed tests -----

    def add_speedtest(self, t):
        with self.lock, self.conn:
            self.conn.execute("INSERT INTO speedtests (kind, clock, down_mbps, up_mbps, ping_ms, ok, error, network, source) "
                              "VALUES (?,?,?,?,?,?,?,?,?)",
                              (t["kind"], t["clock"], t["down_mbps"], t["up_mbps"], t["ping_ms"], int(t["ok"]), t["error"],
                               t.get("network"), t.get("source", "server")))

    def speedtests(self, limit=100):
        with self.lock:
            rows = self.conn.execute("SELECT * FROM speedtests ORDER BY clock DESC LIMIT ?", (limit,)).fetchall()
        return [dict(r, ok=bool(r["ok"])) for r in rows]

    def latest_speedtests(self):
        with self.lock:
            rows = self.conn.execute(
                "SELECT * FROM speedtests s WHERE clock = (SELECT MAX(clock) FROM speedtests WHERE kind = s.kind)").fetchall()
        return {r["kind"]: dict(r, ok=bool(r["ok"])) for r in rows}

    # ----- audit log: who changed what, and when -----

    def audit(self, username, action, detail=""):
        with self.lock, self.conn:
            self.conn.execute("INSERT INTO audit VALUES (?,?,?,?)", (time.time(), username, action, str(detail)[:500]))

    def list_audit(self, limit=200):
        with self.lock:
            rows = self.conn.execute("SELECT * FROM audit ORDER BY clock DESC LIMIT ?", (limit,)).fetchall()
        return [dict(r) for r in rows]

    # ----- login history -----

    def add_login(self, clock, username, ip, device, ok):
        with self.lock, self.conn:
            self.conn.execute("INSERT INTO logins VALUES (?,?,?,?,?)", (clock, username, ip, device, int(ok)))

    def list_logins(self, limit=100):
        with self.lock:
            rows = self.conn.execute("SELECT * FROM logins ORDER BY clock DESC LIMIT ?", (limit,)).fetchall()
        return [dict(r) for r in rows]

    # ----- network map -----

    def map_positions(self):
        with self.lock:
            rows = self.conn.execute("SELECT * FROM map_positions").fetchall()
        return {r["device"]: [r["x"], r["y"]] for r in rows}

    def save_map_positions(self, positions):
        with self.lock, self.conn:
            self.conn.executemany("INSERT OR REPLACE INTO map_positions VALUES (?,?,?)",
                                  [(k, float(v[0]), float(v[1])) for k, v in positions.items()])

    # ----- port speed baseline -----

    def baselines(self, demo, device):
        with self.lock:
            rows = self.conn.execute(
                "SELECT port, speed FROM port_baseline WHERE demo=? AND device=?",
                (int(demo), device)).fetchall()
        return {r["port"]: r["speed"] for r in rows}

    def set_baseline(self, demo, device, port, speed):
        with self.lock, self.conn:
            self.conn.execute(
                "INSERT OR REPLACE INTO port_baseline(demo, device, port, speed) VALUES (?,?,?,?)",
                (int(demo), device, port, speed))

    def reset_baselines(self, demo):
        with self.lock, self.conn:
            self.conn.execute("DELETE FROM port_baseline WHERE demo=?", (int(demo),))
