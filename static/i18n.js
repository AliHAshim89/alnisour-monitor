// Arabic / English. English is the default; the choice is remembered in this browser.
// The page is written in English; in Arabic mode every known English text on the page is replaced
// with its Arabic version (also text that appears later, e.g. after a refresh), and the layout turns RTL.
(function () {
  let lang = "en";
  try { lang = localStorage.getItem("lang") || "en"; } catch (e) {}
  const fromLink = new URLSearchParams(location.search).get("lang");     // e.g. the weekly report link on the phone
  if (fromLink === "ar" || fromLink === "en") lang = fromLink;
  window.LANG = lang;

  const AR = {
    // menu and header
    "Dashboard": "لوحة التحكم", "Power": "الكهرباء", "Port Speed": "سرعة المنافذ", "Fiber": "الفايبر",
    "Temperature": "الحرارة", "cam": "الكاميرات", "History": "السجل البياني", "Map": "خريطة الشبكة",
    "Iraq Map": "خريطة العراق", "Speed Test": "فحص السرعة", "Services": "الخدمات", "Assistant": "المساعد",
    "Settings": "الإعدادات", "DEMO MODE": "وضع تجريبي", "LIVE": "مباشر", "⏸ PAUSED": "⏸ متوقف مؤقتاً",
    "📄 Report": "📄 التقرير", "🖥️ NOC mode": "🖥️ وضع الشاشة الكبيرة", "🌓 Light / Dark": "🌓 فاتح / داكن",
    "🔔 Sound on": "🔔 الصوت شغال", "🔕 Sound off": "🔕 الصوت مطفأ", "Log out": "تسجيل خروج", "⬇️ Install app": "⬇️ تثبيت التطبيق",
    "Search IP, site or device…": "ابحث عن IP أو منطقة أو جهاز…", "Notifications": "الإشعارات", "Mark all as read": "تعليم الكل كمقروء",
    "No notifications": "لا توجد إشعارات", "Nothing found": "لا توجد نتائج", "Waiting for first check...": "بانتظار أول فحص...",
    "Al-Nisour University": "جامعة النسور", "Al-Nisour Monitor · Graduation project · Al-Nisour University": "Al-Nisour Monitor · مشروع تخرج · جامعة النسور",
    "Shortcuts:": "اختصارات:", "tabs": "التبويبات", "refresh": "تحديث",
    // dashboard
    "Devices up": "أجهزة شغالة", "Devices down": "أجهزة طافية", "Disaster": "كارثي", "High": "عالي", "Average": "متوسط",
    "Warning": "تحذير", "Information": "معلومة", "Devices": "الأجهزة", "Problems": "المشاكل", "All": "الكل", "Resolved": "محلولة",
    "Name": "الاسم", "IP": "IP", "Type": "النوع", "Status": "الحالة", "Latency": "زمن الاستجابة", "Since": "منذ",
    "Uptime 7d": "التشغيل 7 أيام", "Uptime 30d": "التشغيل 30 يوم", "Time": "الوقت", "Severity": "الخطورة",
    "Recovery time": "وقت الحل", "Host": "الجهاز", "Problem": "المشكلة", "Duration": "المدة", "Ack": "تأكيد",
    "PROBLEM": "مشكلة", "RESOLVED": "انحلت", "No problems": "لا توجد مشاكل", "Up": "شغال", "Down": "طافي", "Unknown": "غير معروف",
    "Acknowledge": "تأكيد", "⬇ Excel": "⬇ إكسل",
    // power / sites
    "Sites": "المواقع", "⚡ On main power": "⚡ على الوطنية", "🔌 On generator": "🔌 على المولدة", "⛔ No power": "⛔ بدون كهرباء",
    "⚡ Main": "⚡ وطني", "🔌 Generator": "🔌 مولدة", "🔋 Running on battery": "🔋 يعمل على البطارية", "UP": "شغال", "DOWN": "طافي",
    "STANDBY": "احتياط", "Up for": "شغال منذ", "⏱ Down for": "⏱ طافي منذ", "⏱ Off for": "⏱ مطفأة منذ",
    "Power hours per day (last 7 days)": "ساعات الكهرباء يومياً (آخر 7 أيام)", "Date": "التاريخ", "Main": "وطني",
    "Generator": "مولدة", "No power": "بدون كهرباء", "🔋 On battery": "🔋 على البطارية", "⚡ Charging": "⚡ يشحن", "Battery full": "البطارية ممتلئة",
    // ports, fiber, temperature, cam
    "Port": "المنفذ", "Link": "الربط", "Current speed": "السرعة الحالية", "Forget normal speeds (learn again)": "نسيان السرعات الطبيعية (تعلّم من جديد)",
    "Device": "الجهاز", "RX power": "قوة الإشارة RX", "Optical temperature": "حرارة الموديول", "State": "الحالة", "OK": "طبيعي",
    "Signal too weak": "إشارة ضعيفة", "Signal too strong": "إشارة قوية جداً", "Module hot": "الموديول حار", "Normal": "طبيعي",
    "Device is down": "الجهاز طافي", "No SFP data": "لا توجد بيانات SFP",
    "🛡️ Unknown-person alert": "🛡️ تنبيه شخص غريب", "Recent alerts": "آخر التنبيهات", "👤 Add team faces": "👤 إضافة وجوه الفريق",
    "Saved faces": "الوجوه المحفوظة", "No faces saved yet": "لا توجد وجوه محفوظة", "No picture yet": "لا توجد صورة بعد",
    "📸 Take photo": "📸 التقاط صورة", "No unknown person seen yet": "لم يُرَ شخص غريب بعد",
    // history, map, iraq
    "6 hours": "6 ساعات", "24 hours": "24 ساعة", "7 days": "7 أيام", "Network map": "خريطة الشبكة",
    "Iraq · sites status": "العراق · حالة المواقع", "Click a city to open it.": "اضغط على مدينة لفتحها.",
    "All OK (main power)": "كلها طبيعية (وطني)", "On generator": "على المولدة", "Some devices down": "بعض الأجهزة طافية",
    "Site down / on battery": "الموقع طافي / على البطارية",
    // speed test, services
    "🚀 Run all tests now": "🚀 تشغيل كل الفحوصات الآن", "Run now": "شغّل الآن", "Download": "تحميل", "Upload": "رفع", "Ping": "بنگ",
    "Download speed history": "سجل سرعة التحميل", "Recent tests": "آخر الفحوصات", "Test": "الفحص", "Result": "النتيجة",
    "Not tested yet": "لم يُفحص بعد", "🌍 General internet": "🌍 الإنترنت العام", "Tests run automatically every hour from this PC's internet.": "الفحوصات تعمل تلقائياً كل ساعة من إنترنت هذه الحاسبة.",
    "The test runs on the device you are using now, so it measures its own Wi-Fi or mobile data.": "الفحص يشتغل على الجهاز اللي تستخدمه هسه، فيقيس الواي فاي أو بيانات الموبايل مالته.",
    "Your network:": "شبكتك:", "Finding your network…": "دا نعرف شبكتك…", "Measured from": "مكان القياس", "No tests yet": "ماكو فحوصات بعد",
    "Ping…": "بنگ…", "Download…": "تحميل…", "Upload…": "رفع…", "No internet on this device": "ماكو إنترنت على هذا الجهاز",
    "⏳ Testing this device's internet… keep this page open": "⏳ دا نفحص إنترنت هذا الجهاز… خلي الصفحة مفتوحة",
    "Websites & services": "المواقع والخدمات", "Address": "العنوان", "Response": "الاستجابة", "For": "منذ", "Error": "الخطأ", "+ Add": "+ إضافة",
    // assistant
    "🤖 Assistant": "🤖 المساعد", "Send": "إرسال", "Ask in English or Arabic…": "اسأل بالعربي أو الإنجليزي…",
    "Network status": "وضع الشبكة", "Which devices are down?": "منو الأجهزة الطافية؟", "📍 Status of a site…": "📍 وضع منطقة…",
    "Hottest site": "أسخن منطقة", "Worst site": "أسوأ منطقة", "What happened today?": "شنو صار اليوم؟", "❓ What can you answer?": "❓ شنو تكدر تجاوب؟",
    "Power & battery": "الكهرباء والبطارية", "Uptime": "نسبة التشغيل", "Internet speed": "سرعة الإنترنت", "Predictions": "التوقعات",
    "from live data": "من البيانات الحية", "AI mode": "وضع الذكاء الاصطناعي",
    // site / device pages
    "Active problems": "المشاكل الحالية", "Recent events": "آخر الأحداث", "Power now": "الكهرباء الآن", "Uptime 7 days": "التشغيل 7 أيام",
    "Uptime 30 days": "التشغيل 30 يوم", "🗺️ Show on map": "🗺️ عرض على الخريطة", "⚡ Power hours": "⚡ ساعات الكهرباء", "📈 History": "📈 السجل البياني",
    "Temperature & fiber": "الحرارة والفايبر", "Cameras": "الكاميرات", "Recent problems": "آخر المشاكل", "Commands": "الأوامر",
    "📡 Ping": "📡 بنگ", "🔄 Reboot": "🔄 إعادة تشغيل", "Ping now": "البنگ الآن", "Up / Down": "شغال / طافي",
    "Simulate a fault (demo)": "محاكاة عطل (تجريبي)", "✂️ Fiber cut": "✂️ قطع فايبر", "🌡️ Overheat": "🌡️ ارتفاع حرارة",
    "💥 Device failure": "💥 تعطل الجهاز", "✅ Clear": "✅ إزالة", "Alert thresholds for this device": "حدود التنبيه لهذا الجهاز",
    "Save thresholds": "حفظ الحدود", "Ping time (ms)": "زمن البنگ (ms)", "Availability (last 7 days)": "التوفر (آخر 7 أيام)",
    "Temperature (°C)": "الحرارة (°م)", "Fiber RX power (dBm)": "قوة إشارة الفايبر (dBm)", "SFP temperature (°C)": "حرارة SFP (°م)",
    "Port speed (Mbps)": "سرعة المنفذ (Mbps)", "DEMO DATA · simulated device": "بيانات تجريبية · جهاز وهمي",
    // settings
    "General": "عام", "Live alerts & activity": "التنبيهات والنشاط المباشر", "Save": "حفظ", "Saved ✓": "تم الحفظ ✓", "Users": "المستخدمون",
    "Change password": "تغيير كلمة المرور", "Login history": "سجل الدخول", "Audit log": "سجل التغييرات", "Planned maintenance": "الصيانة المجدولة",
    "Weekly report": "التقرير الأسبوعي", "Find devices on the network": "البحث عن أجهزة في الشبكة", "🔍 Scan": "🔍 فحص",
    "Add a device": "إضافة جهاز", "Phone alerts (ntfy app)": "تنبيهات الهاتف (تطبيق ntfy)", "Telegram alerts": "تنبيهات تيليگرام",
    "WhatsApp alerts (CallMeBot)": "تنبيهات واتساب (CallMeBot)", "🌐 Access from anywhere (Cloudflare Tunnel)": "🌐 الوصول من أي مكان (Cloudflare Tunnel)",
    "Assistant · AI mode (optional)": "المساعد · وضع الذكاء الاصطناعي (اختياري)", "+ Plan": "+ جدولة", "User": "المستخدم",
    "Action": "الإجراء", "Details": "التفاصيل", "Result ": "النتيجة", "Start": "البداية", "End": "النهاية", "Note": "ملاحظة", "By": "بواسطة",
    "Target": "الهدف", "On": "مفعّل", "Simulated": "وهمي", "IP address": "عنوان IP", "SNMP community": "SNMP community",
    "Connected to (map)": "مربوط بـ (الخريطة)", "Extra": "إضافي", "Copy": "نسخ", "Planned": "مجدولة", "Done": "انتهت", "🔧 Active": "🔧 شغالة",
    // login
    "Username": "اسم المستخدم", "Password": "كلمة المرور", "Log in": "دخول", "Remember me for 30 days": "تذكرني 30 يوماً",
    "Wrong username or password": "اسم المستخدم أو كلمة المرور خطأ",
    // problems that come from the server
    "Unavailable by ICMP ping": "لا يرد على البنگ", "Camera offline: no ping reply": "الكاميرا طافية: لا ترد على البنگ",
    "Main power cut": "انقطاع الكهرباء الوطنية", "Main power cut: running on generator": "انقطاع الوطنية: يعمل على المولدة",
    "Running on battery: main power and generator are both off": "يعمل على البطارية: الوطنية والمولدة طافيتان",
    "Unknown person detected": "تم رصد شخص غريب",
    // report
    "Daily network report": "تقرير الشبكة اليومي", "Weekly network report": "تقرير الشبكة الأسبوعي", "Summary": "الملخص",
    "Power (hours)": "الكهرباء (ساعات)", "Devices availability": "توفر الأجهزة", "Sites uptime (SLA)": "نسبة تشغيل المواقع (SLA)",
    "Network engineer": "مهندس الشبكة", "Supervisor": "المشرف", "🖨 Print / Save as PDF": "🖨 طباعة / حفظ PDF", "Day:": "اليوم:", "Period:": "الفترة:",
    "Last 7 days": "آخر 7 أيام", "Last 30 days": "آخر 30 يوم", "Power line": "خط الكهرباء", "Router": "الراوتر", "Hours on": "ساعات التشغيل",
    "Site": "المنطقة", "Hours up (day)": "ساعات التشغيل", "Day": "اليوم", "30 days": "30 يوم", "Start ": "البداية", "Printed:": "طُبع:",
  };
  // pieces inside longer texts (numbers and names stay)
  Object.assign(AR, {
    "Exit (Esc)": "خروج (Esc)", "📊 Dashboard": "📊 لوحة التحكم", "tabs ·": "التبويبات ·",
    "Cannot reach the Al-Nisour Monitor server. Is the black window (server.py) still open?": "لا يمكن الوصول لسيرفر Al-Nisour Monitor. هل النافذة السوداء (server.py) لا تزال مفتوحة؟",
    "▶ Turn on (this PC's webcam)": "▶ تشغيل (كاميرا هذه الحاسبة)", "Add a team face — 3 steps": "إضافة وجه من الفريق — 3 خطوات",
    "Write the name and tick the agreement:": "اكتب الاسم وأشّر على الموافقة:", "This person agrees to save their face": "هذا الشخص موافق على حفظ وجهه",
    "Sit in front of this PC's camera and press": "اجلس أمام كاميرا هذه الحاسبة واضغط",
    "— 3 to 5 times (front, a little left, a little right).": "— من 3 إلى 5 مرات (من الأمام، قليلاً يسار، قليلاً يمين).",
    "Optional:": "اختياري:", "see the camera preview": "عرض صورة الكاميرا", "upload a photo instead": "أو ارفع صورة",
    "Download Mbps": "التحميل Mbps", "Upload Mbps": "الرفع Mbps", "Ping ms": "البنگ ms",
    "Checked every minute (HTTP/HTTPS). You get an alert when one goes down.": "تُفحص كل دقيقة (HTTP/HTTPS). يصلك تنبيه عندما يطفى أحدها.",
    "— turn OFF to freeze everything (no alarms, notifications, counters or changes) while presenting": "— أطفئه لتجميد كل شيء (بدون إنذارات أو إشعارات أو عدادات أو تغييرات) أثناء العرض",
    "Alarm sounds (siren and bell ringing) — notifications and the bell list stay on": "أصوات الإنذار (صفارة ورنين الجرس) — الإشعارات وقائمة الجرس تبقى شغالة",
    "Demo mode: make ALL devices fake (no real devices needed)": "الوضع التجريبي: كل الأجهزة وهمية (لا حاجة لأجهزة حقيقية)",
    "Random demo faults on simulated sites (fiber cut, overheat, failure every 8–15 min)": "أعطال تجريبية عشوائية في المواقع الوهمية (قطع فايبر، حرارة، عطل كل 8–15 دقيقة)",
    "Show a small \"SIM\" tag next to simulated devices": "إظهار علامة \"SIM\" صغيرة بجانب الأجهزة الوهمية",
    "Check real devices every (seconds)": "فحص الأجهزة الحقيقية كل (ثانية)", "Fiber RX red at or below (dBm)": "الفايبر أحمر عند أو أقل من (dBm)",
    "Fiber RX yellow at or above (dBm)": "الفايبر أصفر عند أو أعلى من (dBm)", "Optical temperature alert above (°C)": "تنبيه حرارة الموديول فوق (°م)",
    "Device temperature alert above (°C)": "تنبيه حرارة الجهاز فوق (°م)",
    "\"Simulated\" devices show fake data, so you can mix them with your real devices.": "الأجهزة \"الوهمية\" تعرض بيانات مزيفة، حتى تكدر تخلطها مع أجهزتك الحقيقية.",
    "Send a phone notification when a problem starts or is resolved": "إرسال إشعار للهاتف عند بدء مشكلة أو حلها",
    "Also send alerts in demo mode (for testing, many messages)": "إرسال التنبيهات بالوضع التجريبي أيضاً (للتجربة، رسائل كثيرة)",
    "Notify me every time someone logs in (or uses a wrong password)": "نبّهني كل ما أحد يسجل دخول (أو يكتب كلمة مرور خطأ)",
    "Whole site down (e.g. Erbil, Samarra): urgent phone alarm, also for simulated sites and in demo mode": "طفي موقع كامل (مثل أربيل، سامراء): إنذار عاجل للهاتف، حتى للمواقع الوهمية وبالوضع التجريبي",
    "Escalate if nobody acknowledges within (minutes)": "التصعيد إذا ما أحد أكّد خلال (دقيقة)",
    "Escalation topic (e.g. team leader's ntfy topic; empty = same topic)": "قناة التصعيد (مثلاً قناة ntfy لرئيس الفريق؛ فارغ = نفس القناة)",
    "Which alerts to send (start + back to normal)": "أي التنبيهات تُرسل (البداية + الرجوع للطبيعي)", "Device down / up": "الجهاز طافي / شغال",
    "Main power & generator off / on": "الوطنية والمولدة طافية / شغالة", "Fiber RX too high": "إشارة الفايبر عالية جداً",
    "Fiber RX too low": "إشارة الفايبر ضعيفة جداً", "Port speed dropped": "نزول سرعة المنفذ", "Temperature high": "حرارة عالية",
    "Topic name (type the same name in the ntfy app)": "اسم القناة (اكتب نفس الاسم بتطبيق ntfy)", "Send test notification": "إرسال إشعار تجريبي",
    "Send a Telegram message when a problem starts or is resolved": "إرسال رسالة تيليگرام عند بدء مشكلة أو حلها",
    "Bot token (from @BotFather)": "توكن البوت (من @BotFather)", "Find chat ID": "إيجاد Chat ID", "Send test message": "إرسال رسالة تجريبية",
    "Send a WhatsApp message when a problem starts or is resolved": "إرسال رسالة واتساب عند بدء مشكلة أو حلها",
    "Phone number (with country code, e.g. +9647701234567)": "رقم الهاتف (مع رمز الدولة، مثل +9647701234567)", "API key (from CallMeBot)": "مفتاح API (من CallMeBot)",
    "can see everything and change settings.": "يشوف كلشي ويغيّر الإعدادات.", "can only look.": "يشوف فقط.",
    "🛡️ Unknown-person alert (face recognition)": "🛡️ تنبيه شخص غريب (التعرف على الوجه)",
    "Looks at the camera once a second. A face that is not one of the team → picture saved, alarm, bell and a phone notification with the picture. Everything stays on this PC.": "يراقب الكاميرا كل ثانية. أي وجه مو من الفريق ← تنحفظ صورته، إنذار، جرس وإشعار للهاتف مع الصورة. كلشي يبقى على هذه الحاسبة.",
    "Turn on": "تشغيل", "Camera": "الكاميرا", "RTSP address (IP camera)": "عنوان RTSP (كاميرا IP)", "Wait between alerts (seconds)": "الانتظار بين التنبيهات (ثانية)",
    "Team faces are added in the": "وجوه الفريق تنضاف من تبويب", "tab.": ".",
    "Pings every address of the network and asks SNMP what each device is. New devices can be added with one click.": "يعمل بنگ لكل عناوين الشبكة ويسأل SNMP عن نوع كل جهاز. تكدر تضيف الأجهزة الجديدة بضغطة وحدة.",
    "Description (SNMP)": "الوصف (SNMP)",
    "Without a key the assistant answers from the live data by itself. With a Claude API key it also understands any question.": "بدون مفتاح، المساعد يجاوب من البيانات الحية لوحده. ومع مفتاح Claude API يفهم أي سؤال.",
    "Claude API key": "مفتاح Claude API", "Model": "النموذج",
    "During maintenance no alerts are sent for the chosen device or site.": "أثناء الصيانة لا تُرسل تنبيهات للجهاز أو الموقع المختار.",
    "Send a weekly summary to the phone, with a link to the printable PDF report": "إرسال ملخص أسبوعي للهاتف، مع رابط تقرير PDF للطباعة",
    "Hour (0–23)": "الساعة (0–23)", "Open the weekly report now": "فتح التقرير الأسبوعي الآن",
    "Person's name, e.g. Ali": "اسم الشخص، مثلاً علي", "Name, e.g. University website": "الاسم، مثلاً موقع الجامعة",
    "Name, e.g. Core Switch": "الاسم، مثلاً Core Switch", "New password": "كلمة المرور الجديدة", "Note, e.g. replacing the switch": "ملاحظة، مثلاً تبديل السويچ",
    "1 day": "يوم واحد", "7 days (weekly)": "7 أيام (أسبوعي)", "Network report": "تقرير الشبكة", "days": "أيام",
    "To get a PDF: press Print, then choose \"Save as PDF\" as the printer.": "للحصول على PDF: اضغط طباعة، ثم اختر \"Save as PDF\" كطابعة.",
    "Demo mode: this report contains simulated data.": "الوضع التجريبي: هذا التقرير يحتوي بيانات وهمية.",
    "still open": "لا تزال مفتوحة", "No problems on this day 🎉": "لا توجد مشاكل في هذا اليوم 🎉",
    "No power lines configured": "لا توجد خطوط كهرباء مضافة", "Daily report · Al-Nisour Monitor": "التقرير اليومي · Al-Nisour Monitor",
    "Light / Dark": "فاتح / داكن", "Report": "التقرير", "Install app": "تثبيت التطبيق", "NOC mode": "وضع الشاشة الكبيرة",
    "— none —": "— لا شيء —", "Power source: other": "مصدر الكهرباء: آخر", "Internet": "الإنترنت", "Delete device": "حذف الجهاز",
    "Look at the camera and press the 📸 button inside the picture": "باوع للكاميرا واضغط زر 📸 اللي داخل الصورة",
    "— 3 to 5 times (front, a little left, a little right).": "— من 3 إلى 5 مرات (من الأمام، قليلاً يسار، قليلاً يمين).",
    "The camera picture appears here": "صورة الكاميرا تظهر هنا", "Take photo": "التقاط صورة",
    "Face recognition works on the PC next to the camera": "التعرف على الوجه يشتغل على الحاسبة اللي جنب الكاميرا",
    "Open the program on that PC to add the team faces and turn the alert on. Unknown-person alerts still reach your phone and this page.": "افتح البرنامج على هذيك الحاسبة حتى تضيف وجوه الفريق وتشغّل التنبيه. تنبيهات الشخص الغريب توصلك على التلفون وعلى هذي الصفحة.",
    "Face recognition is not set up on this computer yet.": "التعرف على الوجه غير مثبت على هذي الحاسبة بعد.",
    "Did you mean": "تقصد", "devices": "أجهزة", "Ask the assistant": "اسأل المساعد",
    "Administrator": "مدير النظام", "Viewer": "مشاهد", "Daily report (print / PDF)": "التقرير اليومي (طباعة / PDF)",
    "Install Al-Nisour Monitor as an app on this device": "تثبيت Al-Nisour Monitor كتطبيق على هذا الجهاز",
    "Full-screen NOC display that cycles through the sites": "وضع الشاشة الكبيرة يتنقل بين المواقع", "Sound alert on new problems": "تنبيه صوتي للمشاكل الجديدة",
    "Live alerts & activity are OFF (Settings)": "التنبيهات والنشاط متوقفة (الإعدادات)",
    "Sound on": "الصوت شغال", "Sound off": "الصوت مطفأ", "Monitoring": "المراقبة", "Analysis": "التحليل", "System": "النظام",
    "power": "كهرباء", "camera": "كاميرا", "switch": "سويچ", "router": "راوتر",
    "Off — add the team faces first, then press Turn on": "مطفأ — أضف وجوه الفريق أولاً، ثم اضغط تشغيل",
    "Drag a device to move it. Set connections in Settings → Connected to.": "اسحب الجهاز لتحريكه. حدد الربط من الإعدادات ← مربوط بـ.",
    "Glow = temperature:": "التوهج = الحرارة:", "● cool": "● بارد", "● mild": "● معتدل", "● hot": "● حار",
    "Ask anything about the network — in English or Arabic.": "اسأل أي شي عن الشبكة — بالعربي أو الإنجليزي.",
    "The answers come from the live data.": "الأجوبة من البيانات الحية.",
    "Gmail (email)": "Gmail (البريد)", "MikroTik router": "راوتر MikroTik", "Cisco switch (with fiber)": "سويچ Cisco (مع فايبر)",
    "Power sensor (Main / Generator)": "حساس كهرباء (وطني / مولدة)", "not needed": "غير مطلوب", "IP camera": "كاميرا IP",
    "Switch (ports only)": "سويچ (منافذ فقط)", "● Online.": "● متصل.", "Open from any phone or PC, on any network:": "افتحه من أي هاتف أو حاسبة، على أي شبكة:",
    "The address changes only when the PC restarts. Bookmark this fixed page — its newest line is always the current address:": "العنوان يتغير فقط عند إعادة تشغيل الحاسبة. احفظ هذه الصفحة الثابتة — آخر سطر فيها هو العنوان الحالي دائماً:",
    "No scan yet": "لم يتم الفحص بعد", "No maintenance planned": "لا توجد صيانة مجدولة", "system": "النظام",
    "new public address": "عنوان عام جديد", "acknowledged": "تم التأكيد", "resumed live alerts & activity": "شغّل التنبيهات والنشاط",
    "paused live alerts & activity": "أوقف التنبيهات والنشاط", "changed password": "غيّر كلمة المرور", "for user admin": "للمستخدم admin",
    "for user viewer": "للمستخدم viewer", "unknown-person alert off": "أطفأ تنبيه الشخص الغريب", "unknown-person alert on": "شغّل تنبيه الشخص الغريب",
    "unknown person detected": "تم رصد شخص غريب", "face removed": "حُذف وجه", "webcam": "كاميرا الحاسبة",
  });
  // network map builder
  Object.assign(AR, {
    "✋ Move": "✋ تحريك", "🔗 Connect": "🔗 توصيل", "✂️ Cut": "✂️ قص", "🔧 Replace cable": "🔧 تبديل الكيبل", "🗑️ Remove": "🗑️ حذف",
    "🟦 LAN cable": "🟦 كيبل LAN", "💡 Fiber": "💡 فايبر", "⚡ Power cable": "⚡ كيبل كهرباء", "⚡ Power view": "⚡ عرض الكهرباء",
    "Drag devices to arrange them. Click a device to open it.": "اسحب الأجهزة لترتيبها. اضغط على جهاز لفتحه.",
    "Click one device, then another, to connect them with the chosen cable": "اضغط على جهاز ثم على جهاز ثاني حتى توصلهم بالكيبل المختار",
    "Click a cable to cut it": "اضغط على كيبل حتى تقصه", "Click a cut cable to replace it": "اضغط على كيبل مقصوص حتى تبدله",
    "Click a device or a cable to remove it": "اضغط على جهاز أو كيبل حتى تحذفه",
    "Cisco Switch": "سويچ سيسكو", "Switch": "سويچ", "MikroTik Router": "راوتر مايكروتك", "Tower": "برج", "Access Point": "أكسس بوينت",
    "Server": "سيرفر", "IP Camera": "كاميرا IP", "Main Power Sensor": "حساس الكهرباء الوطنية", "Generator Sensor": "حساس المولدة", "UPS": "UPS",
    "Ready templates": "قوالب جاهزة", "Tower site": "موقع برج", "Small office": "مكتب صغير", "Power room": "غرفة الكهرباء",
    "Tower + switch + router + power sensors, already cabled": "برج + سويچ + راوتر + حساسات كهرباء، موصولة جاهزة",
    "Router + switch + access point + camera + power": "راوتر + سويچ + أكسس بوينت + كاميرا + كهرباء",
    "Main power + generator + UPS": "وطنية + مولدة + UPS",
    "All sites": "كل المواقع", "New site": "موقع جديد", "New site name (e.g. Kirkuk)": "اسم الموقع الجديد (مثلاً كركوك)",
    "Click a site to open it.": "اضغط على موقع لفتحه.", "Click a device to open it.": "اضغط على جهاز لفتحه.",
    "Click on the map where it should go.": "اضغط على الخريطة بالمكان اللي تريده بيه.",
    "Drag a device to move it. Double-click to rename. Drag from the palette to add.": "اسحب الجهاز لتحريكه. دبل كلك لتغيير الاسم. اسحب من القائمة للإضافة.",
    "Now click the second device.": "هسه اضغط على الجهاز الثاني.", "Click the first device (Internet counts too).": "اضغط على الجهاز الأول (الإنترنت يُحسب هم).",
    "✂️ Click a cable to cut it.": "✂️ اضغط على كيبل حتى تقصه.", "🔧 Click a red (cut) cable to replace it.": "🔧 اضغط على الكيبل الأحمر (المقصوص) حتى تبدله.",
    "Click a device or a cable to remove it.": "اضغط على جهاز أو كيبل حتى تحذفه.",
    "LAN cable": "كيبل LAN", "Fiber cable": "كيبل فايبر", "Power cable": "كيبل كهرباء", "CUT": "مقصوص",
    "⚡ Main power": "⚡ وطنية", "⛽ Generator": "⛽ مولدة", "🔋 Battery": "🔋 بطارية", "⛔ No power": "⛔ بدون كهرباء", "standby": "احتياط",
    "Empty site: drag devices from the palette or drop a ready template.": "موقع فارغ: اسحب أجهزة من القائمة أو حط قالب جاهز.",
    "No devices on this site yet.": "ماكو أجهزة بهذا الموقع بعد.", "No devices yet": "ماكو أجهزة بعد",
    "Main power": "وطنية", "Battery / UPS": "بطارية / UPS", "Battery": "بطارية", "Working": "شغال", "Speed dropped": "نزلت السرعة",
    "Down / cut": "طافي / مقصوص", "cut cable(s)": "كيبل مقصوص", "devices": "أجهزة", "down": "طافي", "All OK": "كلها طبيعية",
    "Connected": "انربط", "Already cut. Use 🔧 Replace cable to fix it.": "مقصوص أصلاً. استخدم 🔧 تبديل الكيبل حتى تصلحه.",
    "Cable cut: watch the alarm and the devices behind it.": "انقص الكيبل: شوف الإنذار والأجهزة اللي وراه.",
    "This cable is working.": "هذا الكيبل شغال.", "New cable in place: the link comes back up.": "انحط كيبل جديد: الربط راح يرجع يشتغل.",
    "Remove this cable?": "تحذف هذا الكيبل؟", "Remove device": "حذف الجهاز", "Device name": "اسم الجهاز", "Added": "انضاف",
    "Template added": "انضاف القالب", "Could not save": "ما انحفظ", "Pick two different devices and a cable kind": "اختار جهازين مختلفين ونوع كيبل",
    "These two devices are already connected": "هذين الجهازين موصولين أصلاً", "No such device": "الجهاز غير موجود", "No such cable": "الكيبل غير موجود",
    "network builder": "باني الشبكة",
    "Logged in": "دخل", "Wrong password": "كلمة سر غلط", "Unknown device": "جهاز غير معروف",
    "(this PC)": "(هذه الحاسبة)", "(local network)": "(الشبكة المحلية)", "(internet)": "(الإنترنت)",
    "Camera URL: http://ip/video.mjpg": "رابط الكاميرا: http://ip/video.mjpg",
    "Password must be at least 8 characters": "كلمة السر لازم تكون 8 حروف أو أكثر",
    "Likely cause:": "السبب على الأغلب:", "device affected": "جهاز متأثر", "devices affected": "أجهزة متأثرة",
    "🧭 Root cause": "🧭 سبب العطل", "Affected:": "المتأثرة:",
  });

  // pieces inside longer texts (numbers and names stay)
  const AR_PARTS = [
    // smart root-cause alerts
    [/Likely cause:/g, "السبب على الأغلب:"], [/LAN cable cut \(/g, "انقطاع كيبل LAN ("], [/Fiber cable cut \(/g, "انقطاع كيبل الفايبر ("],
    [/Power cable cut \(/g, "انقطاع كيبل الكهرباء ("], [/Power outage at /g, "انقطاع الكهرباء بموقع "],
    [/Whole site (.+) unreachable \(its power or internet line\)/g, "الموقع $1 كله ما يوصل (الكهرباء أو خط الإنترنت)"],
    [/ is down, the devices behind it are cut off/g, " طافي، والأجهزة اللي وراه انقطعت"],
    [/(\d+) devices affected/g, "$1 أجهزة متأثرة"], [/(\d+) device affected/g, "$1 جهاز متأثر"],
    [/^▸ (\d+) related alerts$/g, "▸ $1 تنبيهات مرتبطة"], [/^▾ (\d+) related alerts$/g, "▾ $1 تنبيهات مرتبطة"],
    [/^LAN cable cut: /g, "انقص كيبل LAN: "], [/^Fiber cable cut: /g, "انقص كيبل الفايبر: "], [/^Power cable cut: /g, "انقص كيبل الكهرباء: "],
    [/Unreachable: a cable on the way is cut or a device before it is down/g, "ما يوصله شي: كيبل بالطريق مقصوص أو جهاز قبله طافي"],
    [/No power: the power cable is cut or its source is off/g, "بدون كهرباء: كيبل الكهرباء مقصوص أو مصدره طافي"],
    [/^Updated\b/g, "آخر تحديث"], [/\bdevices up\b/g, "أجهزة شغالة"],
    [/(\d+)d (\d+)h/g, "$1ي $2س"], [/(\d+)h (\d+)m/g, "$1س $2د"], [/(\d+)m (\d+)s/g, "$1د $2ث"], [/^(\d+)s$/g, "$1ث"],
    [/^Port (\S+) speed dropped from (\d+) to (\d+) Mbps/g, "المنفذ $1 نزلت سرعته من $2 إلى $3 Mbps"],
    [/^Fiber (\S+): /g, "الفايبر $1: "], [/\(limit ([\d.]+ °C)\)/g, "(الحد $1)"],
    [/ · alert above /g, " · تنبيه فوق "], [/\(too weak\)/g, "(ضعيفة جداً)"], [/\(too strong\)/g, "(قوية جداً)"],
    [/^Optical temperature >/g, "حرارة الموديول >"], [/ is not reachable$/g, " لا يمكن الوصول إليه"],
    [/^Main \((.+)\)$/g, "وطني ($1)"], [/^Generator \((.+)\)$/g, "مولدة ($1)"], [/^No power = 24h − both$/g, "بدون كهرباء = 24 ساعة − الاثنين"],
    [/^\(today\)$/g, "(اليوم)"], [/^([\d.]+) h$/g, "$1 ساعة"], [/ · (\d+) unknown$/g, " · $1 غريب"], [/ ▼ dropped$/g, " ▼ نازلة"],
    [/: Running on battery: main power and generator are both off/g, ": يعمل على البطارية: الوطنية والمولدة طافيتان"],
    [/^🌐 Browser/g, "🌐 المتصفح"], [/^📱 App/g, "📱 التطبيق"], [/^🖥️ Monitor PC/g, "🖥️ حاسبة المراقبة"],
    [/📱 Mobile data/g, "📱 بيانات الموبايل"], [/🔌 Cable/g, "🔌 كيبل"], [/^Failed: /g, "فشل: "], [/Could not reach /g, "ما گدرنا نوصل "],
    [/ · IP /g, " · IP "], [/^Unknown$/g, "غير معروف"],
    [/Speed test failed/g, "فشل فحص السرعة"], [/Slow internet/g, "الإنترنت بطيء"], [/Website\/service down/g, "الموقع/الخدمة طافية"],
    [/Fiber Cut on/g, "قطع فايبر في"], [/High temperature/g, "حرارة عالية"], [/speed dropped from/g, "نزلت السرعة من"],
    [/RX power too low/g, "إشارة RX ضعيفة جداً"], [/RX power too high/g, "إشارة RX قوية جداً"], [/SFP temperature high/g, "حرارة SFP عالية"],
    [/Battery low/g, "البطارية منخفضة"], [/Prediction:/g, "توقع:"], [/is getting worse/g, "تسوء تدريجياً"],
    // battery line on the Power tab: "🔋 On battery · simulated · full battery lasts 3 h", "⏳ ~2h 45m left"
    [/^🔋 On battery · /g, "🔋 على البطارية · "], [/^⚡ Charging · /g, "⚡ يشحن · "], [/^Battery full · /g, "البطارية ممتلئة · "],
    [/ · simulated · /g, " · محاكاة · "], [/ · estimated · /g, " · تقديري · "], [/ · from UPS · /g, " · من الـ UPS · "],
    [/full battery lasts ([\d.]+) h$/g, "البطارية المليانة تكفي $1 ساعة"],
    // the ready-made site devices: "Baghdad Main" -> "وطنية بغداد", "Basra Core Switch" -> "سويچ البصرة الرئيسي"
    [/^(Al-Nisour|Baghdad|Samarra|Basra|Mosul|Erbil|Najaf|Karbala) (Main|Generator|Core Switch)$/g,
     (m, city, kind) => kind === "Core Switch" ? `سويچ ${CITIES[city]} الرئيسي` : `${kind === "Main" ? "وطنية" : "مولدة"} ${CITIES[city]}`], [/(\d+)m left$/g, "$1د متبقية"], [/(د) left$/g, "$1 متبقية"],
  ];

  function tr(text) {
    const t = text.trim();
    if (!t) return text;
    if (AR[t]) return text.replace(t, AR[t]);
    let out = text;
    for (const [re, ar] of AR_PARTS) out = out.replace(re, ar);
    return out;
  }

  function translate(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => n.parentElement && !n.parentElement.closest("script,style,code,.no-tr,.msg") ? 1 : 2 });
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const n of nodes) {
      const v = tr(n.nodeValue);
      if (v !== n.nodeValue) n.nodeValue = v;
    }
    root.querySelectorAll && root.querySelectorAll("[placeholder],[title]").forEach((el) => {
      for (const a of ["placeholder", "title"]) {
        const v = el.getAttribute(a);
        if (v && AR[v.trim()]) el.setAttribute(a, AR[v.trim()]);
      }
    });
  }

  window.t = (en) => (lang === "ar" && AR[en]) || en;      // for code that builds text itself
  window.trText = (text) => (lang === "ar" ? tr(text) : text);    // a whole sentence, e.g. a problem name
  window.addAR = (words, parts) => { Object.assign(AR, words); AR_PARTS.push(...(parts || [])); };   // more texts from other files
  const CITIES = { "Al-Nisour": "النسور", Baghdad: "بغداد", Samarra: "سامراء", Basra: "البصرة", Mosul: "الموصل",
                   Erbil: "أربيل", Najaf: "النجف", Karbala: "كربلاء" };
  window.siteName = (s) => (lang === "ar" && CITIES[s]) || s;
  window.SITE_AR = CITIES;                // Arabic city names, also used by the search box in English mode
  AR["Cannot reach the server."] = "لا يمكن الوصول للسيرفر.";
  for (const [en, ar] of Object.entries(CITIES)) AR["📍 " + en] = "📍 " + ar;

  if (lang === "ar") {          // set the direction before the page draws
    document.documentElement.lang = "ar";
    document.documentElement.dir = "rtl";
  }

  function start() {
    document.querySelectorAll("#lang-btn").forEach((b) => ((b.querySelector("span") || b).textContent = lang === "ar" ? "English" : "عربي"));
    document.querySelectorAll(".lang-toggle [data-l]").forEach((s) => s.classList.toggle("on", s.dataset.l === lang));
    if (lang !== "ar") return;
    translate(document.body);
    let pending = false;
    new MutationObserver(() => {
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => { pending = false; translate(document.body); });
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  // the switch button (any element with id="lang-btn")
  document.addEventListener("click", (e) => {
    if (!e.target.closest("#lang-btn, .lang-toggle")) return;
    const next = lang === "ar" ? "en" : "ar";
    try { localStorage.setItem("lang", next); } catch (err) {}
    // phone messages follow the language too (only an admin can change it; on the login page this just fails)
    fetch("/api/language", { method: "POST", headers: { "Content-Type": "application/json" },
                             body: JSON.stringify({ language: next }) }).catch(() => {}).finally(() => location.reload());
  });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
