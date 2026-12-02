"""
Sends a message when a problem starts or is resolved.

ntfy: install the free "ntfy" app on the phone and subscribe to the same topic
name that is written in the Settings tab. No account needed.

Telegram: create a bot with @BotFather, put its token and your chat id in the
Settings tab ("Find chat ID" fills the chat id for you).

WhatsApp is sent through CallMeBot (free). It is OFF until you fill it in the
Settings tab (or "alerts" -> "whatsapp" in config.json):
    "enabled": true, "phone": "+9647xxxxxxxxx", "apikey": "..."
How to get the apikey: https://www.callmebot.com/blog/free-api-whatsapp-messages/
"""
import json
import re
import threading
import urllib.error
import urllib.parse
import urllib.request


def send_ntfy(cfg, text, priority=None, action_url=None):
    """Push notification to the free ntfy app (Android / iPhone). Returns (ok, message).
    priority "urgent" makes the phone ring even in silent mode; action_url adds an "Acknowledge" button."""
    problem = any(w in text for w in ("PROBLEM", "DOWN", "OFF", "NO POWER", "BATTERY", "too high", "too low",
                                       "Failed login"))
    headers = {"Title": "Al-Nisour Monitor", "Priority": priority or ("high" if problem else "default"),
               "Tags": "rotating_light" if problem else "white_check_mark"}
    if action_url:
        headers["Actions"] = f"http, Acknowledge, {action_url}, method=POST, clear=true"
    req = urllib.request.Request(
        "https://ntfy.sh/" + urllib.parse.quote(cfg["topic"]), data=text.encode("utf-8"), headers=headers)
    try:
        urllib.request.urlopen(req, timeout=20).read()
        return True, "sent"
    except Exception as e:
        return False, str(e)


def notify_file(config, text, data, filename):
    """ntfy push with a picture attached (e.g. the snapshot of an unknown person). Sent in demo mode too,
    because the camera is real; not sent while paused."""
    nt = config.get("alerts", {}).get("ntfy", {})
    if config.get("paused") or not (nt.get("enabled") and nt.get("topic")):
        return

    def send():
        # the text goes in the address (UTF-8 safe), the picture is the body
        query = urllib.parse.urlencode({"message": text, "title": "Al-Nisour Monitor", "priority": "urgent",
                                        "tags": "rotating_light,camera", "filename": filename})
        req = urllib.request.Request("https://ntfy.sh/" + urllib.parse.quote(nt["topic"]) + "?" + query,
                                     data=data, method="PUT")
        try:
            urllib.request.urlopen(req, timeout=30).read()
        except Exception as e:
            print("Picture alert failed:", e)
    threading.Thread(target=send, daemon=True).start()


def _telegram(token, method, data=None):
    req = urllib.request.Request(
        f"https://api.telegram.org/bot{token}/{method}",
        data=json.dumps(data or {}).encode(), headers={"Content-Type": "application/json"})
    try:
        return json.loads(urllib.request.urlopen(req, timeout=20).read())
    except urllib.error.HTTPError as e:
        return json.loads(e.read() or b"{}")


def send_telegram(cfg, text):
    """Returns (ok, message)."""
    try:
        r = _telegram(cfg["bot_token"], "sendMessage", {"chat_id": cfg["chat_id"], "text": text})
    except Exception as e:
        return False, str(e)
    return bool(r.get("ok")), r.get("description", "sent")


def find_telegram_chats(token):
    """Chats that wrote to the bot recently: [{id, name}]."""
    r = _telegram(token, "getUpdates")
    if not r.get("ok"):
        raise ValueError(r.get("description", "wrong bot token"))
    chats = {}
    for u in r.get("result", []):
        msg = u.get("message") or u.get("my_chat_member") or u.get("channel_post") or {}
        chat = msg.get("chat")
        if chat:
            name = chat.get("title") or " ".join(filter(None, [chat.get("first_name"), chat.get("last_name")]))
            chats[chat["id"]] = {"id": chat["id"], "name": name or str(chat["id"])}
    return list(chats.values())


def send_whatsapp(cfg, text):
    """Returns (ok, message)."""
    url = "https://api.callmebot.com/whatsapp.php?" + urllib.parse.urlencode(
        {"phone": cfg["phone"], "apikey": cfg["apikey"], "text": text})
    try:
        body = urllib.request.urlopen(url, timeout=20).read().decode(errors="ignore")
    except Exception as e:
        return False, str(e)
    reply = re.sub(r"<[^>]+>", " ", body)
    reply = re.sub(r"\s+", " ", reply).strip()[:300]
    ok = "queued" in reply.lower() or "sent" in reply.lower()
    return ok, reply


def _send_in_background(sender, cfg, text, **extra):
    ok, reply = sender(cfg, text, **extra)
    if not ok:
        print("Alert failed:", reply)


def notify_now(config, text):
    """Sends to every enabled channel, also in demo mode (used for real events like logins)."""
    if config.get("paused"):
        return
    alerts = config.get("alerts", {})
    for name, sender, ready in (
            ("ntfy", send_ntfy, lambda c: c.get("topic")),
            ("telegram", send_telegram, lambda c: c.get("bot_token") and c.get("chat_id")),
            ("whatsapp", send_whatsapp, lambda c: c.get("phone") and c.get("apikey"))):
        cfg = alerts.get(name, {})
        if cfg.get("enabled") and ready(cfg):
            threading.Thread(target=_send_in_background, args=(sender, cfg, text), daemon=True).start()


AR_MESSAGE = [   # phone messages in Arabic, when the program language is Arabic (longest phrases first)
    ("🧭 ROOT CAUSE FOUND", "🧭 تم تحديد سبب العطل"), ("🟢 Root cause fixed · devices are back", "🟢 انحل سبب العطل · الأجهزة رجعت"),
    ("Likely cause:", "السبب على الأغلب:"), ("📍 Affected:", "📍 الأجهزة المتأثرة:"),
    (" is down, the devices behind it are cut off", " طافي، والأجهزة اللي وراه انقطعت"),
    (" unreachable (its power or internet line)", " كله ما يوصل (الكهرباء أو خط الإنترنت)"), ("Whole site ", "الموقع "),
    ("Power outage at", "انقطاع الكهرباء بموقع"), ("Fiber cable cut", "انقطاع كيبل الفايبر"),
    ("LAN cable cut", "انقطاع كيبل LAN"), ("Power cable cut", "انقطاع كيبل الكهرباء"),
    ("devices affected", "أجهزة متأثرة"), ("device affected", "جهاز متأثر"),
    ("🚨 SITE DOWN · RUNNING ON BATTERY", "🚨 الموقع طافي · يعمل على البطارية"), ("⏰ REMINDER · NOT ACKNOWLEDGED", "⏰ تذكير · لم يتم التأكيد"),
    ("🔴 Device DOWN", "🔴 جهاز طافي"), ("🟢 Device UP", "🟢 الجهاز رجع اشتغل"), ("🪫 BATTERY LOW", "🪫 البطارية منخفضة"),
    ("✂️ FIBER CUT", "✂️ قطع فايبر"), ("🟡 Fiber RX too high", "🟡 إشارة الفايبر عالية جداً"), ("🔴 Fiber RX too low", "🔴 إشارة الفايبر ضعيفة جداً"),
    ("🌡️ HIGH TEMPERATURE", "🌡️ حرارة عالية"), ("🌐 WEBSITE / SERVICE DOWN", "🌐 موقع / خدمة طافية"), ("🐢 INTERNET SPEED", "🐢 سرعة الإنترنت"),
    ("🔮 FAULT PREDICTED", "🔮 توقع عطل"), ("🔴 PROBLEM", "🔴 مشكلة"), ("✅ Power is back", "✅ رجعت الكهرباء"), ("🔋 Battery OK", "🔋 البطارية طبيعية"),
    ("🟢 Fiber repaired · light is back", "🟢 تصلح الفايبر · رجعت الإشارة"), ("🟢 Temperature back to normal", "🟢 الحرارة رجعت طبيعية"),
    ("🟢 Website / service is back", "🟢 الموقع / الخدمة رجعت"), ("🟢 Internet speed OK", "🟢 سرعة الإنترنت طبيعية"),
    ("🟢 Trend back to normal", "🟢 القراءات رجعت طبيعية"), ("🟢 Fiber RX back to normal", "🟢 إشارة الفايبر رجعت طبيعية"),
    ("🟢 RESOLVED", "🟢 انحلت"), ("⚡ Main power ON", "⚡ الوطنية اشتغلت"), ("⚡ Main power OFF", "⚡ الوطنية طفت"),
    ("🔌 Generator ON", "🔌 المولدة اشتغلت"), ("🔌 Generator OFF", "🔌 المولدة طفت"),
    ("previous state lasted", "الحالة السابقة استمرت"), ("👉 Needs acknowledgement", "👉 يحتاج تأكيد"), ("Was:", "كانت:"),
    ("lasted", "استمرت"), (" (estimated)", " (تقديري)"), ("🔋 Battery", "🔋 البطارية"), (" left", " متبقي"), ("about ", "حوالي "),
    ("Unavailable by ICMP ping", "لا يرد على البنگ"), ("Running on battery: main power and generator are both off",
                                                     "يعمل على البطارية: الوطنية والمولدة طافيتان"),
    ("High temperature", "حرارة عالية"), ("speed dropped from", "نزلت السرعة من"), ("Battery low", "البطارية منخفضة"),
    ("logged in", "سجّل دخول"), ("wrong password", "كلمة مرور خطأ"),
    ("Al-Nisour:", "النسور:"), ("Baghdad", "بغداد"), ("Samarra", "سامراء"), ("Basra", "البصرة"), ("Mosul", "الموصل"),
    ("Erbil", "أربيل"), ("Najaf", "النجف"), ("Karbala", "كربلاء"),
]


def in_language(config, text):
    if config.get("language") != "ar":
        return text
    for en, ar in AR_MESSAGE:
        text = text.replace(en, ar)
    return re.sub(r"\b(\d+)([dhms])\b", lambda m: m.group(1) + {"d": "ي", "h": "س", "m": "د", "s": "ث"}[m.group(2)], text)


def notify(config, text, priority=None, action_url=None, force=False):
    """force=True also sends in demo mode (used for whole-site-down alarms)."""
    alerts = config.get("alerts", {})
    if config.get("paused"):
        return      # "Live alerts & activity" is OFF
    text = in_language(config, text)
    if config.get("demo_mode") and not alerts.get("send_in_demo_mode") and not force:
        return
    nt = alerts.get("ntfy", {})
    if nt.get("enabled") and nt.get("topic"):
        threading.Thread(target=_send_in_background, args=(send_ntfy, nt, text), daemon=True,
                         kwargs={"priority": priority, "action_url": action_url}).start()
    tg = alerts.get("telegram", {})
    if tg.get("enabled") and tg.get("bot_token") and tg.get("chat_id"):
        threading.Thread(target=_send_in_background, args=(send_telegram, tg, text), daemon=True).start()
    wa = alerts.get("whatsapp", {})
    if wa.get("enabled") and wa.get("phone") and wa.get("apikey"):
        threading.Thread(target=_send_in_background, args=(send_whatsapp, wa, text), daemon=True).start()
