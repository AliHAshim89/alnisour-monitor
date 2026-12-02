// Internet path hop by hop (Internet quality tab), network health score (Dashboard), scrolling event ticker
// (bottom of the screen), real weather per province (Temperature and Power tabs) and the first-login tour.
(function () {
  const IS_AR = window.LANG === "ar";
  const L = (en, ar) => (IS_AR ? ar : en);
  const tabOpen = (n) => typeof currentTab !== "undefined" && currentTab === n;
  const scoreCls = (s) => (s >= 90 ? "up" : s >= 75 ? "ok2" : s >= 50 ? "warn" : "down");
  const scoreWord = (s) => (s >= 90 ? L("Excellent", "ممتازة") : s >= 75 ? L("Good", "جيدة") : s >= 50 ? L("Fair", "مقبولة") : L("Poor", "سيئة"));
  const scoreColor = (s) => (s >= 90 ? "var(--ok)" : s >= 75 ? "#8bd35b" : s >= 50 ? "var(--sev-3)" : "var(--down)");

  // ---------- internet path ----------

  let path = null, pathAt = 0;
  async function loadPath() {
    pathAt = Date.now();
    try { path = await fetch("/api/path").then((r) => r.json()); } catch (e) { return; }
    drawPath();
  }
  function drawPath() {
    if (!tabOpen("quality") || !path) return;
    let p = $("path-panel");
    if (!p) {
      p = document.createElement("div");
      p.className = "panel";
      p.id = "path-panel";
      $("quality-page").before(p);
    }
    const hops = path.hops || [];
    const slow = hops.filter((h) => h.state === "slow");
    const node = (h, i) => `<div class="np-hop ${h.state}" title="${esc(h.ip || "?")}${h.name ? " · " + esc(h.name) : ""}">
        <div class="np-dot">${i === hops.length - 1 ? "🎯" : h.hop}</div>
        <b dir="ltr">${h.rtt != null ? h.rtt + " ms" : "* * *"}</b>
        <small dir="ltr">${esc(h.ip || L("no answer", "ما جاوب"))}</small>${h.name ? `<small class="muted">${esc(h.name)}</small>` : ""}
        ${h.added != null && h.added > 0.5 ? `<small class="${h.state === "slow" ? "down" : "muted"}" dir="ltr">+${h.added} ms</small>` : ""}</div>`;
    const html = `<div class="panel-head"><h2>🛣️ ${L("Internet path to Google (hop by hop)", "مسار الإنترنت لـ Google (قفزة بقفزة)")}</h2>
        <span class="small-text">${path.source === "pc" ? `<span class="up">● ${L("measured from the PC", "مقاس من الحاسبة")}</span>` : `<span class="muted">● ${L("simulated", "تجريبي")}</span>`}
          · ${path.updated ? fmtTime(path.updated) : ""}</span></div>
      <p class="muted small-text">${L("Every 10 minutes the PC traces the way its packets travel to Google. Each circle is a router on the way; red = that router adds a lot of delay (the slow point), grey = it does not answer (normal for some routers).",
        "كل 10 دقائق الحاسبة تتبع الطريق اللي تمشي بيه البيانات لـ Google. كل دائرة راوتر بالطريق؛ الأحمر = هذا الراوتر يضيف تأخير كبير (نقطة البطء)، الرمادي = ما يجاوب (طبيعي لبعض الراوترات).")}</p>
      ${slow.length ? `<div class="alert" style="margin:8px 0">🐢 ${L(`Slow point: hop ${slow[0].hop} (${slow[0].name || slow[0].ip}) adds ${slow[0].added} ms`, `نقطة البطء: القفزة ${slow[0].hop} (${slow[0].name || slow[0].ip}) تضيف ${slow[0].added} ms`)}</div>` : ""}
      <div class="np-path" dir="ltr"><div class="np-hop src"><div class="np-dot">🖥️</div><b>${L("This PC", "الحاسبة")}</b></div>
        ${hops.map((h, i) => `<div class="np-link ${h.state}"></div>${node(h, i)}`).join("") || `<span class="muted">${L("Waiting for the first trace…", "بانتظار أول تتبع…")}</span>`}</div>`;
    if (p.dataset.html !== html) { p.innerHTML = html; p.dataset.html = html; }
  }

  // ---------- health score ----------

  let health = null, healthAt = 0;
  async function loadHealth() {
    healthAt = Date.now();
    try { health = await fetch("/api/health").then((r) => r.json()); } catch (e) { return; }
    drawHealth();
  }
  function gauge(score, size) {
    const r = size / 2 - 7, c = 2 * Math.PI * r;
    return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" class="hs-gauge">
      <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="var(--border)" stroke-width="8"/>
      <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${scoreColor(score)}" stroke-width="8" stroke-linecap="round"
        stroke-dasharray="${(c * score / 100).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 ${size / 2} ${size / 2})"/>
      <text x="50%" y="50%" text-anchor="middle" dominant-baseline="central" class="hs-num">${score}</text></svg>`;
  }
  function drawHealth() {
    if (!health || !$("summary")) return;
    let p = $("health-card");
    if (!p) {
      p = document.createElement("div");
      p.className = "panel";
      p.id = "health-card";
      $("summary").after(p);
    }
    const html = `<div class="hs-wrap">${gauge(health.overall, 110)}
        <div class="hs-main"><h2>💚 ${L("Network health", "صحة الشبكة")}: <span class="${scoreCls(health.overall)}">${scoreWord(health.overall)}</span></h2>
          <p class="muted small-text">${L("100 = everything fine. Points are lost for devices down, open problems, power cuts, unknown devices and bad internet.",
            "100 = كلشي تمام. تنقص النقاط على الأجهزة الطافية، المشاكل المفتوحة، انقطاع الكهرباء، الأجهزة الغريبة وسوء الإنترنت.")}</p>
          <div class="hs-sites">${health.sites.map((s) => `<button class="hs-site" data-hs-site="${esc(s.site)}" title="${esc(s.why.map((w) => `−${w[0]}: ${IS_AR ? w[2] : w[1]}`).join("\n") || L("all fine", "كلشي تمام"))}">
            <span class="hs-badge" style="background:${scoreColor(s.score)}">${s.score}</span>${esc(siteName(s.site))}</button>`).join("")}</div></div></div>`;
    if (p.dataset.html !== html) { p.innerHTML = html; p.dataset.html = html; }
  }
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-hs-site]");
    if (b && typeof openSite === "function") openSite(b.dataset.hsSite);
  });

  // ---------- event ticker ----------

  let tickerOff = false;
  try { tickerOff = localStorage.getItem("ticker") === "off"; } catch (e) {}
  let tickAt = 0, tickHtml = "";
  async function loadTicker() {
    tickAt = Date.now();
    let probs = [], evs = [];
    try {
      [probs, evs] = await Promise.all([fetch("/api/problems?status=all&limit=25").then((r) => r.json()),
                                        fetch("/api/events?limit=60").then((r) => r.json()).then((d) => d.items.filter((x) => x.important).slice(0, 8))]);
    } catch (e) { return; }
    const items = probs.filter((p) => !p.parent).map((p) => ({ t: p.r_clock || p.clock, html:
      `<span class="tk-item"><i class="sev-dot sev-${p.severity}"></i>${p.r_clock ? "✅" : "🔴"} <b>${esc(siteName(p.host))}</b> ${esc(window.trText ? trText(p.name) : p.name)} <small>${fmtTime(p.r_clock || p.clock)}</small></span>` }))
      .concat(evs.map((e) => ({ t: e.clock, html: `<span class="tk-item">📜 <b>${esc(e.device)}</b> <code>${esc(e.text)}</code> <small>${fmtTime(e.clock)}</small></span>` })))
      .sort((a, b) => b.t - a.t).slice(0, 20);
    tickHtml = items.map((i) => i.html).join("") || `<span class="tk-item">${L("All quiet ✓", "كلشي هادئ ✓")}</span>`;
    drawTicker();
  }
  function drawTicker() {
    let bar = $("ticker");
    if (tickerOff) { if (bar) bar.remove(); document.body.classList.remove("has-ticker"); return; }
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "ticker";
      bar.innerHTML = `<b class="tk-label">📢 ${L("Live", "مباشر")}</b><div class="tk-viewport"><div class="tk-track" dir="ltr"></div></div>
        <button class="icon-btn tk-close" title="${L("Hide the ticker", "إخفاء الشريط")}">✕</button>`;
      document.body.append(bar);
      document.body.classList.add("has-ticker");
      bar.querySelector(".tk-close").onclick = () => { tickerOff = true; try { localStorage.setItem("ticker", "off"); } catch (e) {} drawTicker(); showTickerToggle(); };
    }
    const track = bar.querySelector(".tk-track");
    const paused = typeof status !== "undefined" && status && status.paused;
    const html = paused ? `<span class="tk-item">⏸ ${L("Live alerts & activity are paused", "التنبيهات والنشاط المباشر متوقفة")}</span>` : tickHtml + tickHtml;   // twice: seamless loop
    if (track.dataset.html !== html) {
      track.dataset.html = html;
      track.innerHTML = html;
      track.style.animationDuration = Math.max(25, track.scrollWidth / 2 / 60) + "s";
    }
  }
  function showTickerToggle() {
    const f = document.querySelector("footer");
    if (!f || $("ticker-on")) return;
    f.insertAdjacentHTML("beforeend", ` · <button class="link-btn" id="ticker-on">📢 ${L("Show live ticker", "إظهار الشريط المباشر")}</button>`);
    $("ticker-on").onclick = () => { tickerOff = false; try { localStorage.setItem("ticker", "on"); } catch (e) {} $("ticker-on").remove(); loadTicker(); };
  }

  // ---------- weather ----------

  let weather = null, weatherAt = 0;
  async function loadWeather() {
    weatherAt = Date.now();
    try { weather = await fetch("/api/weather").then((r) => r.json()); } catch (e) { return; }
    drawWeather();
  }
  const POWER = { national: L("⚡ Main", "⚡ وطنية"), generator: L("⛽ Generator", "⛽ مولدة"), none: L("⛔ No power", "⛔ بدون كهرباء"), "": "-" };
  function weatherHtml(compact) {
    const items = weather.items.filter((x) => x.weather || x.hottest);
    return `<div class="panel-head"><h2>🌤️ ${L("Weather in each province (live)", "الطقس بكل محافظة (مباشر)")}</h2>
        <span class="small-text muted">Open-Meteo · ${weather.updated ? fmtTime(weather.updated) : ""}${weather.error ? ` · <span class="down">${esc(weather.error)}</span>` : ""}</span></div>
      <div class="wx-grid">${items.map((x) => { const w = x.weather || {};
        const hot = x.hottest && w.temp != null ? x.hottest.temp - w.temp : null;
        return `<div class="wx-card"><div class="wx-top"><b>📍 ${esc(siteName(x.site))}</b><span class="wx-ico">${w.icon || ""}</span></div>
          <div class="wx-temp">${w.temp != null ? Math.round(w.temp) + "°" : "-"}<small>${esc(IS_AR ? w.ar || "" : w.en || "")}</small></div>
          <div class="small-text muted">💧 ${w.humidity ?? "-"}% · 💨 ${w.wind ?? "-"} km/h</div>
          ${compact ? "" : `<div class="small-text">${x.hottest ? `🌡️ ${L("hottest device", "أحر جهاز")}: <b class="${x.hottest.temp >= 60 ? "down" : x.hottest.temp >= 50 ? "warn" : ""}">${x.hottest.temp}°</b> <span class="muted">${esc(x.hottest.name)}${hot != null ? ` (${hot >= 0 ? "+" : ""}${Math.round(hot)}° ${L("vs outside", "عن الخارج")})` : ""}</span>` : ""}</div>`}
          <div class="small-text">${POWER[x.power ?? ""] || "-"}${x.on_battery ? " · 🔋" : ""}${w.temp >= 45 && x.power !== "national" ? ` <span class="warn">· ${L("heat + no main power", "حر + ماكو وطنية")}</span>` : ""}</div></div>`; }).join("")}</div>`;
  }
  function drawWeather() {
    if (!weather) return;
    for (const [tab, anchor, id, compact] of [["temperature", "temp-grid", "wx-temp-panel", false], ["power", "power-summary", "wx-power-panel", true]]) {
      if (!tabOpen(tab) || !$(anchor)) continue;
      let p = $(id);
      if (!p) {
        p = document.createElement("div");
        p.className = "panel";
        p.id = id;
        tab === "temperature" ? $(anchor).before(p) : $(anchor).after(p);
      }
      const html = weatherHtml(compact);
      if (p.dataset.html !== html) { p.innerHTML = html; p.dataset.html = html; }
    }
  }

  // ---------- first-login tour ----------

  const STEPS = [
    [null, L("Welcome to Al-Nisour Monitor 👋", "أهلاً بيك بـ Al-Nisour Monitor 👋"), L("A 1-minute tour of the main places. Press Next, or Skip any time.", "جولة دقيقة وحدة على أهم الأماكن. اضغط التالي، أو تخطي بأي وقت.")],
    ['#tabs [data-tab="dashboard"]', L("Dashboard", "لوحة التحكم"), L("Everything at a glance: devices up and down, problems, the health score. ✏️ Customize to arrange it your way.", "كلشي بنظرة وحدة: الأجهزة الشغالة والطافية، المشاكل، ودرجة الصحة. ✏️ تخصيص حتى ترتبها على كيفك.")],
    ['#tabs [data-tab="power"]', L("Power", "الكهرباء"), L("Main power, generator and battery of every site, with the diesel cost.", "الوطنية والمولدة والبطارية لكل موقع، مع كلفة الكاز.")],
    ['#tabs [data-tab="map"]', L("Network map", "خريطة الشبكة"), L("Build the network, see cables and cut / repair them for the demo.", "ابني الشبكة، شوف الكيبلات واقطعها / صلحها للتجربة.")],
    ['#tabs [data-tab="lan"]', L("Connected devices", "الأجهزة المتصلة"), L("Who is on the network, unknown devices, IP addresses and Wi-Fi signal.", "منو على الشبكة، الأجهزة الغريبة، عناوين IP وإشارة الواي فاي.")],
    ['#tabs [data-tab="incidents"]', L("Incidents", "الحوادث"), L("Every outage with its report, MTTA / MTTR and the end-of-shift handover.", "كل انقطاع مع تقريره، MTTA / MTTR وتسليم نهاية الشفت.")],
    ["#bell", L("Notifications", "الإشعارات"), L("New problems arrive here. The siren and the spoken alerts follow the sound buttons.", "المشاكل الجديدة توصل هنا. الصفارة والتنبيه المنطوق يتبعون أزرار الصوت.")],
    ["#search", L("Search", "البحث"), L("Type an IP, a site or a device name to jump straight to it.", "اكتب IP أو موقع أو اسم جهاز حتى توصله مباشرة.")],
    ["#twofa-btn", L("Your account", "حسابك"), L("Turn on 2-step login here. Language and light / dark mode are at the top.", "شغل الدخول بخطوتين من هنا. اللغة والوضع الفاتح / الداكن فوق.")],
  ];
  let tourI = -1;
  function tourKey() { return "tourDone:" + ((typeof me !== "undefined" && me.username) || ""); }
  function startTour() { tourI = 0; showStep(); }
  function endTour() {
    tourI = -1;
    try { localStorage.setItem(tourKey(), "1"); } catch (e) {}
    ["tour-shade", "tour-tip"].forEach((id) => $(id) && $(id).remove());
  }
  function showStep() {
    let shade = $("tour-shade"), tip = $("tour-tip");
    if (!shade) { shade = document.createElement("div"); shade.id = "tour-shade"; document.body.append(shade); }
    if (!tip) { tip = document.createElement("div"); tip.id = "tour-tip"; tip.className = "panel"; document.body.append(tip); }
    let [sel, title, text] = STEPS[tourI];
    let el = sel && document.querySelector(sel);
    if (el && !el.offsetParent) el = null;             // hidden on this screen (e.g. phone): show in the middle
    if (el) {
      el.scrollIntoView({ block: "nearest" });
      const r = el.getBoundingClientRect();
      Object.assign(shade.style, { display: "block", left: r.left - 6 + "px", top: r.top - 6 + "px", width: r.width + 12 + "px", height: r.height + 12 + "px" });
      const below = r.bottom + 190 < innerHeight;
      Object.assign(tip.style, { left: Math.max(10, Math.min(innerWidth - 330, r.left + r.width / 2 - 160)) + "px",
                                 top: (below ? r.bottom + 14 : Math.max(10, r.top - 180)) + "px", transform: "none" });
    } else {
      Object.assign(shade.style, { display: "block", left: "50%", top: "45%", width: "0px", height: "0px" });
      Object.assign(tip.style, { left: "50%", top: "40%", transform: "translate(-50%, -50%)" });
    }
    tip.innerHTML = `<b>${title}</b><p>${text}</p><div class="tour-btns"><span class="muted small-text">${tourI + 1} / ${STEPS.length}</span>
      <button class="link-btn" data-tour="skip">${L("Skip", "تخطي")}</button>
      ${tourI ? `<button class="btn secondary sm" data-tour="back">${L("Back", "رجوع")}</button>` : ""}
      <button class="btn sm" data-tour="next">${tourI === STEPS.length - 1 ? L("Finish ✓", "إنهاء ✓") : L("Next", "التالي")}</button></div>`;
  }
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-tour]");
    if (!b) return;
    e.stopPropagation();
    const a = b.dataset.tour;
    if (a === "skip") return endTour();
    tourI += a === "back" ? -1 : 1;
    if (tourI >= STEPS.length) return endTour();
    showStep();
  }, true);
  document.addEventListener("keydown", (e) => { if (tourI >= 0 && e.key === "Escape") endTour(); });
  window.addEventListener("resize", () => { if (tourI >= 0) showStep(); });
  function tourButton() {
    const f = document.querySelector("footer");
    if (f && !$("tour-again")) {
      f.insertAdjacentHTML("beforeend", ` · <button class="link-btn" id="tour-again">🎓 ${L("Tour", "جولة تعريفية")}</button>`);
      $("tour-again").onclick = startTour;
    }
  }
  const tourWait = setInterval(() => {      // first login of this user in this browser: start once the page is ready
    if (typeof me === "undefined" || !me.username || !status) return;
    clearInterval(tourWait);
    tourButton();
    let done = "1";
    try { done = localStorage.getItem(tourKey()); } catch (e) {}
    if (!done && !document.body.classList.contains("noc")) setTimeout(startTour, 2500);
  }, 500);

  if (tickerOff) setTimeout(showTickerToggle, 1500);
  setInterval(() => {
    if (tabOpen("quality")) { if (Date.now() - pathAt > 60000) loadPath(); else drawPath(); }
    if (tabOpen("dashboard")) { if (Date.now() - healthAt > 10000) loadHealth(); else drawHealth(); }
    if (!tickerOff && Date.now() - tickAt > 15000) loadTicker();
    else if (!tickerOff) drawTicker();
    if (tabOpen("temperature") || tabOpen("power")) { if (Date.now() - weatherAt > 300000) loadWeather(); else drawWeather(); }
  }, 1000);
})();
