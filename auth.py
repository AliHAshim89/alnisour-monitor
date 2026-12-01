"""
Users and login.
  admin  -> sees everything and can change settings
  viewer -> can only look
Passwords are stored hashed (never in plain text) inside config.json.
"""
import hashlib
import json
import secrets
import threading
import time

SESSION_HOURS = 12
DEFAULT_USERS = [("admin", "admin", "admin"), ("viewer", "viewer", "viewer")]


def hash_password(password, salt=None):
    salt = salt or secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), 100_000).hex()
    return salt, digest


def make_user(username, password, role):
    salt, digest = hash_password(password)
    return {"username": username, "role": role, "salt": salt, "hash": digest}


REMEMBER_DAYS = 30


def _key(token):
    """Sessions are saved by a hash of the token, so the database never holds a usable login."""
    return hashlib.sha256((token or "").encode()).hexdigest()


class Auth:
    def __init__(self, monitor):
        self.monitor = monitor
        self.lock = threading.Lock()
        # token hash -> {"username", "role", "expires"}; saved in the database so logins survive restarts
        self.sessions = json.loads(monitor.db.get_kv("sessions", "{}"))
        cfg = monitor.load_config()
        if not cfg.get("users"):
            cfg["users"] = [make_user(*u) for u in DEFAULT_USERS]
            monitor.save_config(cfg)

    def _save(self):
        now = time.time()
        self.sessions = {k: s for k, s in self.sessions.items() if s["expires"] > now}
        self.monitor.db.set_kv("sessions", json.dumps(self.sessions))

    def login(self, username, password, remember=False):
        """Returns (token, seconds the login lasts) or (None, 0)."""
        for u in self.monitor.load_config().get("users", []):
            if u["username"] == username and secrets.compare_digest(
                    hash_password(password, u["salt"])[1], u["hash"]):
                token = secrets.token_urlsafe(32)
                life = REMEMBER_DAYS * 86400 if remember else SESSION_HOURS * 3600
                with self.lock:
                    self.sessions[_key(token)] = {"username": username, "role": u["role"], "expires": time.time() + life}
                    self._save()
                return token, life
        return None, 0

    def user(self, token):
        with self.lock:
            s = self.sessions.get(_key(token))
            if s and s["expires"] > time.time():
                return s
        return None

    def logout(self, token):
        with self.lock:
            self.sessions.pop(_key(token), None)
            self._save()

    def set_password(self, username, password):
        cfg = self.monitor.load_config()
        for u in cfg.get("users", []):
            if u["username"] == username:
                u.update(make_user(username, password, u["role"]))
                self.monitor.save_config(cfg)
                with self.lock:     # sign that user out everywhere
                    for t in [t for t, s in self.sessions.items() if s["username"] == username]:
                        del self.sessions[t]
                    self._save()
                return True
        return False

    def is_default_password(self, username):
        for u in self.monitor.load_config().get("users", []):
            if u["username"] == username:
                return hash_password(username, u["salt"])[1] == u["hash"]
        return False
