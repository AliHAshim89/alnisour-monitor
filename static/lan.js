// "Connected devices" tab: who is connected to each router, unknown devices (approve / ignore),
// the IP address table of each network and the Wi-Fi signal of every wireless client (netclients.py).
(function () {
  const IS_AR = window.LANG === "ar";
  const L = (en, ar) => (IS_AR ? ar : en);
  const post = (url, body) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
                                           body: JSON.stringify(body || {}) }).then((r) => r.json());
  let data = null, site = "", view = "clients", loadedAt = 0;
  try { site = sessionStorage.getItem("lanSite") || ""; view = sessionStorage.getItem("lanView") || "clients"; } catch (e) {}

  const ago = (t) => (t ? fmtDuration(Date.now() / 1000 - t) : "");
  const quality = (s) => s == null ? ["", "muted"] : s >= -55 ? [L("Excellent", "ممتازة"), "up"] : s >= -65 ? [L("Good", "جيدة"), "up"]
    : s >= -75 ? [L("Fair", "مقبولة"), "warn"] : [L("Weak", "ضعيفة"), "down"];
  function bars(s) {
    if (s == null) return '<span class="muted">-</span>';
    const n = s >= -55 ? 4 : s >= -65 ? 3 : s >= -75 ? 2 : 1, [, cls] = quality(s);
    return `<span class="sig ${cls}" title="${s} dBm">${[1, 2, 3, 4].map((i) => `<i class="${i <= n ? "on" : ""}" style="height:${i * 4 + 2}px"></i>`).join("")}</span> <span class="${cls}" dir="ltr">${s} dBm</span>`;
  }
  const KIND_ICON = { laptop: "💻", phone: "📱", pc: "🖥️", printer: "🖨️", camera: "📷", ap: "📡", tablet: "📱", tv: "📺", unknown: "❔" };
  const statusTag = (c) => c.status === "unknown" ? `<span class="lan-tag bad">⚠️ ${L("Unknown", "غريب")}</span>`
    : c.status === "ignored" ? `<span class="lan-tag">🔇 ${L("Ignored", "متجاهل")}</span>` : `<span class="lan-tag good">✓ ${L("Known", "معروف")}</span>`;
  const isAdmin = () => typeof me !== "undefined" && me.role === "admin";

  function actions(c) {
    if (!isAdmin()) return "";
    const b = [];
    if (c.status !== "approved") b.push(`<button class="btn secondary sm" data-lan="approved" data-mac="${c.mac}" data-name="${esc(c.hostname)}">✓ ${L("Approve", "قبول")}</button>`);
    if (c.status === "unknown") b.push(`<button class="btn secondary sm" data-lan="ignored" data-mac="${c.mac}">🔇 ${L("Ignore", "تجاهل")}</button>`);
    if (c.status !== "unknown") b.push(`<button class="icon-btn" data-lan="forget" data-mac="${c.mac}" title="${L("Forget (treat as unknown again)", "نسيان (يرجع غريب)")}">↺</button>`);
    return b.join(" ");
  }

  async function load() {
    loadedAt = Date.now();
    try { data = await fetch("/api/lan").then((r) => r.json()); } catch (e) { return; }
    draw();
  }

  function draw() {
    const box = $("lan-page");
    if (!box || !data || !data.sites) return;
    if (!data.sites.length) { box.innerHTML = `<div class="panel empty">${L("No router yet", "ماكو راوتر بعد")}</div>`; return; }
    if (!data.sites.some((s) => s.site === site)) site = data.sites[0].site;
    const s = data.sites.find((x) => x.site === site);
    const on = s.clients.filter((c) => c.online), wifi = on.filter((c) => c.wifi);
    const unknown = on.filter((c) => c.status === "unknown"), weak = on.filter((c) => c.weak);
    const net = s.subnet.replace(/\.0\/24$/, "");
    const used = new Map();
    s.monitored.forEach((d) => used.set(d.ip, { kind: "dev", name: d.name }));
    s.clients.forEach((c) => { if (c.ip && !used.has(c.ip)) used.set(c.ip, { kind: c.online ? (c.status === "unknown" ? "bad" : "on") : "off", name: c.label || c.hostname || c.mac, c }); });
    const usedCount = [...used.keys()].filter((ip) => ip.startsWith(net + ".")).length;

    const chips = data.sites.map((x) => {
      const u = x.clients.filter((c) => c.online && c.status === "unknown").length;
      return `<button class="chip ${x.site === site ? "active" : ""}" data-lan-site="${esc(x.site)}">📍 ${esc(siteName(x.site))}
        <small>${x.clients.filter((c) => c.online).length}</small>${u ? ` <b class="down">⚠${u}</b>` : ""}</button>`;
    }).join("");
    const views = [["clients", L("Connected devices", "الأجهزة المتصلة")], ["unknown", L(`Unknown devices (${unknown.length})`, `الأجهزة الغريبة (${unknown.length})`)],
                   ["ipam", L("IP addresses", "عناوين IP")], ["wifi", L("Wi-Fi signal", "إشارة الواي فاي")]];
    const sourceNote = s.error ? `<span class="down">${esc(s.error)}</span>`
      : s.source === "real" ? `<span class="up">● ${L("Live from the router", "مباشر من الراوتر")}</span>`
      : `<span class="muted">● ${L("Simulated data", "بيانات تجريبية")}</span>`;

    let body = "";
    if (view === "clients" || view === "unknown") {
      const list = view === "unknown" ? s.clients.filter((c) => c.status === "unknown") : s.clients;
      body = `<table><thead><tr><th></th><th>${L("Name", "الاسم")}</th><th>IP</th><th>MAC · ${L("maker", "الشركة")}</th>
        <th>${L("Connection", "الاتصال")}</th><th>${L("Signal", "الإشارة")}</th><th>${L("Connected for", "متصل منذ")}</th><th></th></tr></thead><tbody>${
        list.map((c) => `<tr class="${c.online ? "" : "lan-off"} ${c.status === "unknown" && c.online ? "lan-unknown" : ""}">
          <td>${statusTag(c)}</td>
          <td>${KIND_ICON[c.kind] || (c.wifi ? "📱" : "🖥️")} <b>${esc(c.label || c.hostname || L("(no name)", "(بدون اسم)"))}</b>${c.label && c.hostname && c.label !== c.hostname ? `<br><small class="muted">${esc(c.hostname)}</small>` : ""}</td>
          <td dir="ltr">${esc(c.ip)}</td><td dir="ltr"><code>${esc(c.mac)}</code><br><small class="muted">${esc(c.vendor || "")}</small></td>
          <td>${c.wifi ? "📶 Wi-Fi" : "🔌 " + L("Cable", "كيبل")} <small class="muted">${esc(c.iface || "")}</small></td>
          <td>${c.wifi && c.online ? bars(c.signal) : '<span class="muted">-</span>'}</td>
          <td>${c.online ? ago(c.since) : `<span class="muted">${L("offline · seen", "مطفي · آخر ظهور")} ${ago(c.last_seen)}</span>`}</td>
          <td class="lan-act">${actions(c)}</td></tr>`).join("") ||
          `<tr><td colspan="8" class="empty">${view === "unknown" ? L("No unknown devices 👍", "ماكو أجهزة غريبة 👍") : L("Nothing connected", "ماكو شي متصل")}</td></tr>`}</tbody></table>
        <p class="muted small-text">${L("A device that was never seen before raises “Unknown device on the network”. Approve it (with a name) or ignore it.",
          "أي جهاز ما انشاف قبل يطلع تنبيه «جهاز غير معروف على الشبكة». اقبله (وسمّيه) أو تجاهله.")}</p>`;
    } else if (view === "ipam") {
      const cells = [];
      for (let i = 1; i <= 254; i++) {
        const ip = `${net}.${i}`, u = used.get(ip);
        const cls = u ? u.kind : "free";
        cells.push(`<div class="ip-cell ${cls}" title="${ip}${u ? " · " + esc(u.name) : " · " + L("free", "فارغ")}">${i}</div>`);
      }
      const rows = [...used.entries()].filter(([ip]) => ip.startsWith(net + "."))
        .sort((a, b) => Number(a[0].split(".")[3]) - Number(b[0].split(".")[3]));
      body = `<div class="legend"><span><span class="dot ip-dev"></span>${L("Monitored device", "جهاز مراقَب")}</span>
          <span><span class="dot ip-on"></span>${L("In use now", "مستخدم هسه")}</span><span><span class="dot ip-off"></span>${L("Used today (offline)", "استُخدم اليوم (مطفي)")}</span>
          <span><span class="dot ip-bad"></span>${L("Unknown device", "جهاز غريب")}</span><span><span class="dot ip-free"></span>${L("Free", "فارغ")}</span></div>
        <div class="ip-grid" dir="ltr">${cells.join("")}</div>
        <table style="margin-top:14px"><thead><tr><th>IP</th><th>${L("Used by", "يستخدمه")}</th><th>MAC</th><th>${L("State", "الحالة")}</th></tr></thead><tbody>${
          rows.map(([ip, u]) => `<tr><td dir="ltr">${ip}</td><td>${esc(u.name)}</td><td dir="ltr"><code>${u.c ? esc(u.c.mac) : ""}</code></td>
            <td>${u.kind === "dev" ? L("Monitored device", "جهاز مراقَب") : u.c ? (u.c.online ? statusTag(u.c) : `<span class="muted">${L("offline", "مطفي")}</span>`) : ""}</td></tr>`).join("")}</tbody></table>`;
    } else {
      const list = wifi.slice().sort((a, b) => (a.signal ?? -99) - (b.signal ?? -99));
      body = `<table><thead><tr><th>${L("Name", "الاسم")}</th><th>IP</th><th>${L("Signal", "الإشارة")}</th><th>${L("Quality", "الجودة")}</th><th>${L("Speed", "السرعة")}</th><th>${L("Connected for", "متصل منذ")}</th></tr></thead><tbody>${
        list.map((c) => { const [q, cls] = quality(c.signal);
          return `<tr class="${c.weak ? "lan-unknown" : ""}"><td>${KIND_ICON[c.kind] || "📱"} ${esc(c.label || c.hostname || c.mac)}</td><td dir="ltr">${esc(c.ip)}</td>
          <td>${bars(c.signal)}</td><td class="${cls}">${q}</td><td>${c.tx_mbps ? c.tx_mbps + " Mbps" : "-"}</td><td>${ago(c.since)}</td></tr>`; }).join("")
        || `<tr><td colspan="6" class="empty">${L("No Wi-Fi clients", "ماكو أجهزة على الواي فاي")}</td></tr>`}</tbody></table>
        <p class="muted small-text">${L(`Alert when a client is weaker than ${data.weak_dbm} dBm. Closer to 0 is stronger: −50 excellent, −70 fair, −80 weak.`,
          `تنبيه إذا إشارة جهاز أضعف من ${data.weak_dbm} dBm. كل ما تقرب للصفر أقوى: −50 ممتازة، −70 مقبولة، −80 ضعيفة.`)}</p>`;
    }

    const demo = isAdmin() && s.source === "simulated" ? `<div class="add-row" style="margin-top:6px">
        <button class="btn secondary sm" data-lan-sim="stranger">👾 ${L("Demo: a stranger joins the Wi-Fi", "تجربة: جهاز غريب يدخل الواي فاي")}</button>
        <button class="btn secondary sm" data-lan-sim="weak">📶 ${L("Demo: weak signal", "تجربة: إشارة ضعيفة")}</button></div>` : "";

    box.innerHTML = `<div class="chat-suggest lan-sites">${chips}</div>
      <div class="summary">
        <div class="sum" style="border-top-color:var(--ok)"><div class="n">${on.length}</div><div class="l">${L("Connected now", "متصل هسه")}</div></div>
        <div class="sum" style="border-top-color:var(--accent)"><div class="n">${wifi.length}</div><div class="l">${L("On Wi-Fi", "على الواي فاي")}</div></div>
        <div class="sum" style="border-top-color:${unknown.length ? "var(--down)" : "var(--ok)"}"><div class="n">${unknown.length}</div><div class="l">${L("Unknown devices", "أجهزة غريبة")}</div></div>
        <div class="sum" style="border-top-color:${weak.length ? "var(--sev-3)" : "var(--ok)"}"><div class="n">${weak.length}</div><div class="l">${L("Weak signal", "إشارة ضعيفة")}</div></div>
        <div class="sum" style="border-top-color:var(--accent)"><div class="n">${usedCount}<small>/254</small></div><div class="l">${L(`IPs used · ${254 - usedCount} free`, `عناوين مستخدمة · ${254 - usedCount} فارغ`)}</div></div>
      </div>
      <div class="panel">
        <div class="panel-head"><h2>${esc(siteName(s.site))} · ${esc(s.router)} <span class="muted" dir="ltr">${esc(s.subnet)}</span></h2>
          <span class="small-text">${sourceNote} · ${L("updated", "آخر تحديث")} ${fmtTime(s.updated)}</span></div>
        <div class="filter" id="lan-views">${views.map(([k, n]) => `<button data-lan-view="${k}" class="${k === view ? "active" : ""}">${n}</button>`).join("")}</div>
        ${demo}
        <div style="margin-top:12px">${body}</div>
      </div>`;
  }

  document.addEventListener("click", async (e) => {
    const chip = e.target.closest("[data-lan-site]"), v = e.target.closest("[data-lan-view]");
    const act = e.target.closest("[data-lan]"), sim = e.target.closest("[data-lan-sim]");
    if (chip) { site = chip.dataset.lanSite; try { sessionStorage.setItem("lanSite", site); } catch (err) {} draw(); }
    if (v) { view = v.dataset.lanView; try { sessionStorage.setItem("lanView", view); } catch (err) {} draw(); }
    if (act) {
      let name = "";
      if (act.dataset.lan === "approved") {
        name = prompt(L("Name for this device (e.g. Ali's phone):", "اسم لهذا الجهاز (مثلاً موبايل علي):"), act.dataset.name || "");
        if (name === null) return;
      }
      const r = await post("/api/lan/decide", { mac: act.dataset.mac, action: act.dataset.lan, name });
      if (!r.ok) alert(t(r.error || "error"));
      load();
    }
    if (sim) {
      sim.disabled = true;
      const r = await post("/api/lan/simulate", { site, kind: sim.dataset.lanSim });
      if (!r.ok) alert(t(r.error || "Nothing to change"));
      if (sim.dataset.lanSim === "stranger") view = "unknown";
      load();
      if (typeof refresh === "function") setTimeout(refresh, 1500);
    }
  });

  setInterval(() => {
    if (typeof currentTab !== "undefined" && currentTab === "lan" && Date.now() - loadedAt > 5000) load();
  }, 1000);
})();
