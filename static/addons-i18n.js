// Arabic for the texts of addons.js / login 2-step / api.html / label.html (loaded right after i18n.js)
window.addAR && window.addAR({
  "Code from Google Authenticator": "الرمز من Google Authenticator",
  "Enter the 6-digit code from Google Authenticator": "اكتب الرمز المكون من 6 أرقام من تطبيق Google Authenticator",
  "Wrong code. Check the time on your phone and try again": "الرمز غلط. تأكد من ساعة الموبايل وجرب مرة ثانية",
  "Wrong username or password": "اسم المستخدم أو كلمة المرور غلط",
  "Too many wrong passwords. Try again in 10 minutes.": "محاولات غلط كثيرة. جرب بعد 10 دقائق.",
  "Start again: press “Turn on” to get a new QR code": "ابدأ من جديد: اضغط «تشغيل» حتى يطلعلك QR جديد",
  "Wrong code. Type the 6 digits the app shows now": "الرمز غلط. اكتب الـ 6 أرقام اللي يعرضها التطبيق هسه",
  "Type the code from the app, or your password": "اكتب الرمز من التطبيق، أو كلمة المرور مالتك",
  "Only the admin can do this": "بس المدير يكدر يسوي هذا", "No such user": "المستخدم غير موجود",
  "2-step login is off": "الدخول بخطوتين مطفأ", "Numbers only": "أرقام فقط",
  "Only the admin can change settings": "بس المدير يكدر يغير الإعدادات",
  "Log in": "دخول", "Username": "اسم المستخدم", "Password": "كلمة المرور", "Remember me for 30 days": "تذكرني 30 يوم",
  "Connected devices": "الأجهزة المتصلة", "Devices connected to the routers": "الأجهزة المتصلة بالراوترات",
  "Only on simulated sites": "بس بالمواقع الوهمية", "Nothing to change": "ماكو شي يتغير",
  "Device events": "أحداث الأجهزة", "Syslog and SNMP traps sent by the devices": "Syslog و SNMP traps من الأجهزة",
  "Internet quality": "جودة الإنترنت", "Ping, jitter and packet loss over time": "البنگ والتذبذب وفقدان الحزم مع الوقت",
  "Only on simulated devices": "بس على الأجهزة الوهمية",
}, [
  [/^Device event: /g, "حدث من الجهاز: "], [/^Bad internet quality to /g, "جودة إنترنت سيئة إلى "], [/% loss$/g, "% فقدان"],
  [/^Unknown device on the network: /g, "جهاز غير معروف على الشبكة: "], [/^Weak Wi-Fi signal: /g, "إشارة واي فاي ضعيفة: "],
  [/\(no name\)|\bno name\b/g, "بدون اسم"],
]);
