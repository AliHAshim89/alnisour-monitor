// More features: fuel & electricity cost (Power tab + Settings), spoken alerts, device QR labels,
// 2-step login (Google Authenticator) and a link to the API page.
(function () {
  const IS_AR = window.LANG === "ar";
  const L = (en, ar) => (IS_AR ? ar : en);
  const post = (url, body) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
                                           body: JSON.stringify(body || {}) }).then((r) => r.json());
  const iqd = (n) => Math.round(n || 0).toLocaleString("en-US") + L(" IQD", " د.ع");
  const num = (n, d) => (n || 0).toLocaleString("en-US", { maximumFractionDigits: d ?? 0 });
  const tabOpen = (name) => typeof currentTab !== "undefined" && currentTab === name;

  // ---------- fuel & electricity cost (Power tab) ----------

  let fuel = null, fuelAt = 0;
  async function loadFuel() {
    fuelAt = Date.now();
    try { fuel = await fetch("/api/fuel").then((r) => r.json()); } catch (e) { return; }
    renderFuel();
  }

  function renderFuel() {
    let box = $("fuel-panel");
    if (!box) {
      box = document.createElement("div");
      box.id = "fuel-panel";
      box.className = "panel";
      $("power-summary").after(box);
    }
    if (!fuel || !fuel.sites) return;
    const s = fuel.settings, tot = fuel.total;
    box.innerHTML = `
      <div class="panel-head"><h2>${L("⛽ Fuel & electricity cost · this month", "⛽ كلفة الكاز والكهرباء · هذا الشهر")} (${esc(fuel.month)})</h2>
        <span class="muted small-text">${L(`${s.liters_per_hour} L/hour · ${num(s.diesel_price_iqd)} IQD/L · ${num(s.electricity_price_iqd_kwh)} IQD/kWh · load ${s.site_load_kw} kW`,
          `${s.liters_per_hour} لتر/ساعة · ${num(s.diesel_price_iqd)} د.ع/لتر · ${num(s.electricity_price_iqd_kwh)} د.ع/كيلوواط · الحمل ${s.site_load_kw} كيلوواط`)}
          ${me.role === "admin" ? `· <button class="link-btn" id="fuel-edit">${L("change prices", "تغيير الأسعار")}</button>` : ""}</span></div>
      <div class="summary">
        <div class="sum" style="border-top-color:var(--sev-3)"><div class="n">${num(tot.generator_hours, 1)}<small> ${L("h", "س")}</small></div><div class="l">${L("Generator ran", "شغل المولدة")}</div></div>
        <div class="sum" style="border-top-color:var(--sev-3)"><div class="n">${num(tot.liters)}<small> ${L("L", "لتر")}</small></div><div class="l">${L("Diesel used", "الكاز المصروف")}</div></div>
        <div class="sum" style="border-top-color:var(--down)"><div class="n" style="font-size:20px">${iqd(tot.fuel_cost)}</div><div class="l">${L("Fuel cost so far", "كلفة الكاز لحد هسه")}</div></div>
        <div class="sum" style="border-top-color:var(--accent)"><div class="n" style="font-size:20px">${iqd(tot.fuel_cost_projected)}</div><div class="l">${L(`Expected for the month (~${num(tot.liters_projected)} L)`, `المتوقع للشهر كله (~${num(tot.liters_projected)} لتر)`)}</div></div>
        <div class="sum" style="border-top-color:var(--ok)"><div class="n" style="font-size:20px">${iqd(tot.electricity_cost)}</div><div class="l">${L(`Main power (${num(tot.kwh)} kWh)`, `الوطنية (${num(tot.kwh)} كيلوواط ساعة)`)}</div></div>
      </div>
      <table style="margin-top:12px"><thead><tr><th>${L("Site", "الموقع")}</th><th>${L("Generator hours", "ساعات المولدة")}</th>
        <th>${L("Diesel (L)", "الكاز (لتر)")}</th><th>${L("Fuel cost", "كلفة الكاز")}</th><th>${L("Expected month", "المتوقع للشهر")}</th>
        <th>${L("Main hours", "ساعات الوطنية")}</th><th>${L("Electricity cost", "كلفة الكهرباء")}</th></tr></thead>
      <tbody>${fuel.sites.map((r) => `<tr><td>${esc(siteName(r.site))}</td><td>${num(r.generator_hours, 1)}</td><td>${num(r.liters, 1)}</td>
        <td><b>${iqd(r.fuel_cost)}</b></td><td class="muted">${iqd(r.fuel_cost_projected)}</td>
        <td>${num(r.main_hours, 1)}</td><td>${iqd(r.electricity_cost)}</td></tr>`).join("")
        || `<tr><td colspan="7" class="empty">${L("No power sensors", "ماكو حساسات كهرباء")}</td></tr>`}</tbody></table>
      <p class="muted small-text">${L("Hours come from the power sensors; “expected” assumes the rest of the month goes like the days measured so far.",
        "الساعات من حساسات الكهرباء؛ «المتوقع» يفترض باقي الشهر يمشي مثل الأيام اللي انقاست لحد هسه.")}</p>`;
    const edit = $("fuel-edit");
    if (edit) edit.onclick = () => {
      document.querySelector('#tabs [data-tab="settings"]').click();
      setTimeout(() => $("fuel-settings") && $("fuel-settings").scrollIntoView({ behavior: "smooth" }), 400);
    };
  }

  // ---------- fuel prices (Settings) ----------

  function settingsPanels() {
    if (!$("tab-settings") || $("fuel-settings")) return;
    const p = document.createElement("div");
    p.className = "panel";
    p.id = "fuel-settings";
    p.innerHTML = `<h2>${L("⛽ Fuel & electricity prices", "⛽ أسعار الكاز والكهرباء")}</h2>
      <p class="muted">${L("Used for the cost card on the Power tab.", "تُستخدم لبطاقة الكلفة بتبويب الكهرباء.")}</p>
      <div class="grid-form">
        <label>${L("Diesel price (IQD per liter)", "سعر الكاز (دينار للتر)")}<input type="number" min="0" id="fu-price"></label>
        <label>${L("Generator burns (liters per hour)", "المولدة تصرف (لتر بالساعة)")}<input type="number" min="0" step="0.1" id="fu-lph"></label>
        <label>${L("Main power price (IQD per kWh)", "سعر الوطنية (دينار للكيلوواط ساعة)")}<input type="number" min="0" id="fu-kwh"></label>
        <label>${L("One site's equipment load (kW)", "حمل أجهزة الموقع الواحد (كيلوواط)")}<input type="number" min="0" step="0.1" id="fu-load"></label>
      </div>
      <p><button class="btn secondary" id="fu-save">${L("Save prices", "حفظ الأسعار")}</button> <span id="fu-msg"></span></p>`;
    $("save-settings").before(p);
    // QR labels for all devices, under the devices table
    const add = $("add-device") && $("add-device").closest(".panel");
    if (add && !$("qr-all")) add.insertAdjacentHTML("beforeend",
      `<p style="margin-top:12px"><a class="btn secondary" id="qr-all" href="label.html?all=1" target="_blank">🏷️ ${L("Print QR labels for all devices", "طباعة ملصقات QR لكل الأجهزة")}</a></p>`);
    $("fu-save").onclick = async () => {
      const r = await post("/api/fuel/settings", { diesel_price_iqd: $("fu-price").value, liters_per_hour: $("fu-lph").value,
                                                   electricity_price_iqd_kwh: $("fu-kwh").value, site_load_kw: $("fu-load").value });
      $("fu-msg").innerHTML = r.ok ? `<span class="up">${L("Saved ✓", "انحفظ ✓")}</span>` : `<span class="down">${esc(t(r.error || "error"))}</span>`;
      if (r.ok) loadFuel();
    };
    fillFuelSettings();
  }
  async function fillFuelSettings() {
    if (!fuel) await loadFuel();
    if (!fuel || !$("fu-price")) return;
    const s = fuel.settings;
    $("fu-price").value = s.diesel_price_iqd; $("fu-lph").value = s.liters_per_hour;
    $("fu-kwh").value = s.electricity_price_iqd_kwh; $("fu-load").value = s.site_load_kw;
  }

  // ---------- spoken alerts ----------

  let speakOn = true;
  try { speakOn = localStorage.getItem("speak") !== "off"; } catch (e) {}
  const SEV_AR = { 2: "تحذير", 3: "تنبيه", 4: "تنبيه مهم", 5: "خطر" };
  const SEV_EN = { 2: "Warning", 3: "Alert", 4: "Important alert", 5: "Disaster" };

  function voice() {
    const vs = speechSynthesis.getVoices();
    return IS_AR ? vs.find((v) => /^ar/i.test(v.lang)) : vs.find((v) => /^en/i.test(v.lang));
  }
  function say(text) {
    if (!("speechSynthesis" in window)) return;
    const u = new SpeechSynthesisUtterance(text);
    u.lang = IS_AR ? "ar-SA" : "en-US";
    const v = voice();
    if (v) u.voice = v;
    u.rate = IS_AR ? 0.95 : 1;
    speechSynthesis.speak(u);
  }
  const allowed = () => speakOn && typeof soundAllowed === "function" && soundAllowed();

  function sentence(p) {
    const host = IS_AR ? siteName(p.host) : p.host;
    const name = String(p.name || "").replace(/[🧭⚡🔌🔋✂️🌡️💥⛔📉]/gu, "");
    return IS_AR ? `${SEV_AR[p.severity] || "تنبيه"}. ${host}. ${trText(name)}`
                 : `${SEV_EN[p.severity] || "Alert"}. ${host}. ${name}`;
  }

  let spokenSeen = null;
  function checkSpeak() {
    if (typeof activeProblems === "undefined" || !status) return;
    if (!allowed() && "speechSynthesis" in window && speechSynthesis.speaking) speechSynthesis.cancel();
    const ids = new Set(activeProblems.map((p) => p.id));
    if (spokenSeen && allowed()) {
      const fresh = activeProblems.filter((p) => !spokenSeen.has(p.id) && p.severity >= 3 && !p.parent)
        .sort((a, b) => b.severity - a.severity);
      fresh.slice(0, 3).forEach((p) => say(sentence(p)));
      if (fresh.length > 3) say(L(`And ${fresh.length - 3} more problems.`, `و ${fresh.length - 3} مشاكل ثانية.`));
    }
    spokenSeen = ids;
  }

  function speakButton() {
    const b = document.createElement("button");
    b.className = "head-btn";
    b.id = "speak-btn";
    const draw = () => {
      b.innerHTML = `<i class="speak-ico">${speakOn ? "🗣️" : "🤐"}</i><span>${L(speakOn ? "Voice on" : "Voice off", speakOn ? "النطق شغال" : "النطق مطفأ")}</span>`;
      b.title = L("Read new alerts aloud (follows the sound switch and the Settings alarm switch)",
                  "قراءة التنبيهات الجديدة بصوت (يتبع زر الصوت ومفتاح الإنذارات بالإعدادات)");
      b.classList.toggle("off", !speakOn);
    };
    draw();
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      speakOn = !speakOn;
      try { localStorage.setItem("speak", speakOn ? "on" : "off"); } catch (err) {}
      draw();
      if (!speakOn) speechSynthesis.cancel();
      else if (allowed()) say(L("Spoken alerts are on.", "التنبيه الصوتي شغال."));
      else say(L("Spoken alerts are on, but sound is off right now.", "التنبيه الصوتي شغال، بس الصوت مطفأ هسه."));
    });
    window.addEventListener("storage", (e) => { if (e.key === "speak") { speakOn = e.newValue !== "off"; draw(); } });
    $("sound-btn").after(b);
  }

  // ---------- QR labels ----------

  function deviceQrButton() {
    if (!tabOpen("device")) return;
    const bar = document.querySelector("#device-page .site-actions");
    const id = $("device-page").dataset.dev;
    if (!bar || !id || bar.querySelector(".qr-btn")) return;
    bar.insertAdjacentHTML("beforeend", `<a class="btn secondary qr-btn" href="label.html?device=${encodeURIComponent(id)}" target="_blank">🏷️ ${L("QR label", "ملصق QR")}</a>`);
  }

  // a scanned label opens /?device=<id>: show that device once the data is here
  const want = new URLSearchParams(location.search).get("device");
  if (want) {
    const wait = setInterval(() => {
      if (!status || !status.devices || typeof openDevice !== "function") return;
      clearInterval(wait);
      if (status.devices.some((d) => d.id === want)) openDevice(want);
      history.replaceState(null, "", "/");
    }, 300);
  }

  // ---------- 2-step login ----------

  let qrLib = null;
  function loadQrLib() {
    return qrLib || (qrLib = new Promise((ok, fail) => {
      const s = document.createElement("script");
      s.src = "https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js";
      s.onload = ok;
      s.onerror = fail;
      document.head.append(s);
    }));
  }
  window.qrSvg = async (text, cell) => {
    await loadQrLib();
    const q = qrcode(0, "M");
    q.addData(text);
    q.make();
    return q.createSvgTag({ cellSize: cell || 4, margin: 2 });
  };

  function modal(html) {
    let m = $("addon-modal");
    if (!m) {
      m = document.createElement("div");
      m.id = "addon-modal";
      m.className = "addon-modal";
      m.addEventListener("click", (e) => { if (e.target === m || e.target.closest("[data-close]")) m.remove(); });
      document.body.append(m);
    }
    m.innerHTML = `<div class="panel addon-box"><button class="icon-btn addon-x" data-close>✕</button>${html}</div>`;
    return m;
  }

  async function twoStep() {
    const st = await fetch("/api/2fa").then((r) => r.json());
    const note = `<p class="muted small-text">${L(
      "Safety: on the monitoring PC itself (http://127.0.0.1:8080) the code is never asked, so you can always get in there. The admin can also turn it off for any user.",
      "للأمان: على حاسبة المراقبة نفسها (http://127.0.0.1:8080) ما ينطلب الرمز أبداً، فدائماً تكدر تدخل منها. والمدير يكدر يطفيه لأي مستخدم.")}</p>` +
      (st.website ? `<p class="warn small-text">${L(
        "Website: a change made here is kept until the website restarts. To keep it for good, set it in the program on the PC, then run رفع-للموقع.",
        "الموقع: التغيير هنا يبقى لحد ما الموقع يعيد التشغيل. حتى يبقى دائماً، سويه من البرنامج على الحاسبة وبعدين شغل رفع-للموقع.")}</p>` : "");
    const others = (st.users || []).filter((u) => u.username !== me.username);
    const adminList = others.length ? `<h3 style="margin-top:14px">${L("Other users", "باقي المستخدمين")}</h3>
      <table><tbody>${others.map((u) => `<tr><td>${esc(u.username)}</td><td>${u.enabled ? `<span class="up">${L("On", "شغال")}</span>` : `<span class="muted">${L("Off", "مطفأ")}</span>`}</td>
        <td>${u.enabled ? `<button class="btn secondary" data-2fa-off="${esc(u.username)}">${L("Turn off", "إطفاء")}</button>` : ""}</td></tr>`).join("")}</tbody></table>` : "";
    const head = `<h2>🔐 ${L("2-step login", "الدخول بخطوتين")} · ${esc(me.username)}</h2>`;
    let m;
    if (!st.enabled) {
      m = modal(`${head}<p>${L("After the password, the login also asks for a 6-digit code from the Google Authenticator app on your phone. Someone who knows the password still cannot get in.",
          "بعد كلمة المرور، الدخول يطلب هم رمز من 6 أرقام من تطبيق Google Authenticator بموبايلك. حتى لو أحد عرف كلمة المرور ما يكدر يدخل.")}</p>
        <p><b class="muted">${L("Now: off", "هسه: مطفأ")}</b></p>
        <button class="btn" id="tf-start">${L("Turn on", "تشغيل")}</button>
        <div id="tf-setup"></div>${note}${adminList}`);
      $("tf-start").onclick = async () => {
        const r = await post("/api/2fa/setup");
        $("tf-start").remove();
        $("tf-setup").innerHTML = `<ol class="steps">
            <li>${L("Install <b>Google Authenticator</b> on your phone (Play Store / App Store).", "نزل تطبيق <b>Google Authenticator</b> على موبايلك (Play Store / App Store).")}</li>
            <li>${L("In the app press <b>+</b> → <b>Scan a QR code</b> and scan this:", "بالتطبيق اضغط <b>+</b> ← <b>مسح رمز QR</b> وامسح هذا:")}
              <div class="tf-qr" id="tf-qr">…</div>
              <div class="muted small-text">${L("Or type this key:", "أو اكتب هذا المفتاح:")} <code dir="ltr">${esc(r.secret.replace(/(.{4})/g, "$1 ").trim())}</code></div></li>
            <li>${L("Type the 6 digits the app shows:", "اكتب الـ 6 أرقام اللي يعرضها التطبيق:")}
              <div class="add-row"><input type="text" id="tf-code" inputmode="numeric" maxlength="6" placeholder="123456" style="max-width:140px">
              <button class="btn" id="tf-ok">${L("Confirm", "تأكيد")}</button> <span id="tf-msg"></span></div></li></ol>`;
        try { $("tf-qr").innerHTML = await qrSvg(r.uri, 5); }
        catch (e) { $("tf-qr").textContent = L("(QR needs internet — type the key instead)", "(الـ QR يحتاج إنترنت — اكتب المفتاح بدله)"); }
        $("tf-code").focus();
        $("tf-ok").onclick = async () => {
          const res = await post("/api/2fa/enable", { code: $("tf-code").value.trim() });
          if (!res.ok) return ($("tf-msg").innerHTML = `<span class="down">${esc(t(res.error))}</span>`);
          showRecovery(res.recovery_codes, true);
        };
      };
    } else {
      m = modal(`${head}<p><b class="up">${L("Now: on ✓", "هسه: شغال ✓")}</b>
          <span class="muted">· ${L(`${st.recovery_left} recovery codes left`, `باقي ${st.recovery_left} رموز احتياطية`)}</span></p>
        <div class="add-row"><input type="text" id="tf-code" inputmode="numeric" maxlength="6" placeholder="${L("code from the app", "الرمز من التطبيق")}" style="max-width:170px">
          <button class="btn secondary" id="tf-new">${L("New recovery codes", "رموز احتياطية جديدة")}</button>
          <button class="btn secondary" id="tf-off">${L("Turn off", "إطفاء")}</button></div>
        <div class="muted small-text">${L("Turning off also works with your password instead of the code.", "الإطفاء يشتغل هم بكلمة المرور بدل الرمز.")}
          <input type="password" id="tf-pw" placeholder="${L("password", "كلمة المرور")}" style="max-width:170px" autocomplete="current-password"></div>
        <span id="tf-msg"></span>${note}${adminList}`);
      $("tf-new").onclick = async () => {
        const res = await post("/api/2fa/recovery", { code: $("tf-code").value.trim() });
        if (!res.ok) return ($("tf-msg").innerHTML = `<span class="down">${esc(t(res.error))}</span>`);
        showRecovery(res.recovery_codes, false);
      };
      $("tf-off").onclick = async () => {
        if (!confirm(L("Turn off 2-step login?", "تطفي الدخول بخطوتين؟"))) return;
        const res = await post("/api/2fa/disable", { code: $("tf-code").value.trim(), password: $("tf-pw").value });
        if (!res.ok) return ($("tf-msg").innerHTML = `<span class="down">${esc(t(res.error))}</span>`);
        twoStep();
      };
    }
    m.querySelectorAll("[data-2fa-off]").forEach((b) => (b.onclick = async () => {
      if (!confirm(L(`Turn off 2-step login for ${b.dataset["2faOff"]}?`, `تطفي الدخول بخطوتين لـ ${b.dataset["2faOff"]}؟`))) return;
      const res = await post("/api/2fa/disable", { username: b.dataset["2faOff"] });
      if (!res.ok) return alert(t(res.error));
      twoStep();
    }));
  }

  function showRecovery(codes, first) {
    modal(`<h2>🔐 ${first ? L("2-step login is on ✓", "الدخول بخطوتين اشتغل ✓") : L("New recovery codes", "رموز احتياطية جديدة")}</h2>
      <p>${L("<b>Save these recovery codes</b> (print them or write them down). If you lose your phone, each code lets you log in once instead of the 6-digit code.",
             "<b>احفظ هذه الرموز الاحتياطية</b> (اطبعها أو اكتبها بورقة). إذا ضاع موبايلك، كل رمز يدخلك مرة وحدة بدل رمز الـ 6 أرقام.")}</p>
      <div class="tf-codes" dir="ltr">${codes.map((c) => `<code>${esc(c)}</code>`).join("")}</div>
      <p><button class="btn secondary" id="tf-copy">${L("Copy", "نسخ")}</button>
        <button class="btn secondary" id="tf-print">${L("Print", "طباعة")}</button>
        <button class="btn" data-close>${L("I saved them", "حفظتها")}</button></p>`);
    $("tf-copy").onclick = () => navigator.clipboard && navigator.clipboard.writeText(codes.join("\n"));
    $("tf-print").onclick = () => {
      const w = window.open("", "_blank");
      w.document.write(`<pre style="font:18px monospace">Al-Nisour Monitor · ${esc(me.username)}\n2-step recovery codes\n\n${codes.join("\n")}</pre>`);
      w.document.close();
      w.print();
    };
  }

  function headerButtons() {
    const b = document.createElement("button");
    b.className = "head-btn";
    b.id = "twofa-btn";
    b.title = L("2-step login (Google Authenticator)", "الدخول بخطوتين (Google Authenticator)");
    b.innerHTML = `<span>🔐 ${L("2-step", "خطوتين")}</span>`;
    b.addEventListener("click", (e) => { e.stopPropagation(); twoStep(); });
    $("logout-btn").before(b);
    const f = document.querySelector("footer");
    if (f) f.insertAdjacentHTML("beforeend", ` · <a href="api.html" target="_blank" class="link-btn">🧩 API</a>`);
  }

  // ---------- start ----------

  speakButton();
  headerButtons();
  setInterval(() => {
    checkSpeak();
    deviceQrButton();
    if (tabOpen("power") && (!$("fuel-panel") || Date.now() - fuelAt > 60000)) {
      if (Date.now() - fuelAt > 5000) loadFuel();
      else if (!$("fuel-panel") && fuel) renderFuel();
    }
    if (tabOpen("settings") && typeof me !== "undefined" && me.role === "admin") settingsPanels();
  }, 1500);
})();
