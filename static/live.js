// Device events (Syslog / SNMP traps), internet quality (SmokePing-style charts), live port traffic every second,
// and the ports & sensors discovered on each device (events.py, inetq.py, traffic.py).
(function () {
  const IS_AR = window.LANG === "ar";
  const L = (en, ar) => (IS_AR ? ar : en);
  const post = (url, body) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
                                           body: JSON.stringify(body || {}) }).then((r) => r.json());
  const isAdmin = () => typeof me !== "undefined" && me.role === "admin";
  const tabOpen = (n) => typeof currentTab !== "undefined" && currentTab === n;
  const SVGNS = "http://www.w3.org/2000/svg";
  const fmtClock = (t) => new Date(t * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

  // ---------- device events ----------

  let evData = null, evAt = 0, evSite = "", evOnlyImportant = false;
  const SEV = ["emergency", "alert", "critical", "error", "warning", "notice", "info", "debug"];
  const SEV_AR = ["طارئ", "إنذار", "حرج", "خطأ", "تحذير", "ملاحظة", "معلومة", "تصحيح"];

  async function loadEvents() {
    evAt = Date.now();
    try { evData = await fetch("/api/events?limit=400").then((r) => r.json()); } catch (e) { return; }
    drawEvents();
  }
  function drawEvents() {
    const box = $("events-page");
    if (!box || !evData) return;
    if (box.contains(document.activeElement) && document.activeElement.tagName === "SELECT") return;   // not while choosing
    const sites = [...new Set(evData.items.map((e) => e.site))].sort();
    const list = evData.items.filter((e) => (!evSite || e.site === evSite) && (!evOnlyImportant || e.important));
    const lis = evData.listening || {};
    const st = (k, port) => lis[k] === "ok" ? `<span class="up">● ${L(`listening on UDP ${port}`, `يستمع على UDP ${port}`)}</span>`
      : lis[k] ? `<span class="warn" title="${esc(lis[k])}">● ${L(`UDP ${port} not available`, `UDP ${port} غير متاح`)}</span>`
      : `<span class="muted">● ${L("website: the PC (agent.bat) receives them and sends them here", "الموقع: الحاسبة (agent.bat) تستلمها وترسلها هنا")}</span>`;
    const simDevs = (status ? status.devices : []).filter((d) => d.simulated && ["mikrotik", "cisco", "switch", "router"].includes(d.type));
    const keepSel = $("ev-dev") ? $("ev-dev").value : "";
    box.innerHTML = `<div class="panel">
      <div class="panel-head"><h2>📜 ${L("Events sent by the devices (Syslog & SNMP traps)", "الأحداث اللي ترسلها الأجهزة (Syslog و SNMP traps)")}</h2>
        <span class="small-text">Syslog: ${st("syslog", 514)} · Traps: ${st("trap", 162)}</span></div>
      <p class="muted small-text">${L("The devices tell us the moment something happens (a port goes down, someone logs in, a DHCP address is given), instead of waiting for the next check. Red rows also raise an alert for 10 minutes.",
        "الأجهزة تخبرنا بلحظة ما يصير شي (منفذ يطفى، أحد يدخل، عنوان DHCP ينطي) بدل ما ننتظر الفحص الجاي. السطور الحمرة تطلع تنبيه لمدة 10 دقائق.")}</p>
      <div class="add-row">
        <select id="ev-site"><option value="">${L("All sites", "كل المواقع")}</option>${sites.map((s) => `<option value="${esc(s)}" ${s === evSite ? "selected" : ""}>${esc(siteName(s))}</option>`).join("")}</select>
        <label><input type="checkbox" id="ev-imp" ${evOnlyImportant ? "checked" : ""}> ${L("Only important", "المهمة فقط")}</label>
        ${isAdmin() && simDevs.length ? `<span class="muted">|</span><select id="ev-dev">${simDevs.map((d) => `<option value="${esc(d.id)}" ${d.id === keepSel ? "selected" : ""}>${esc(d.name)}</option>`).join("")}</select>
          <button class="btn secondary sm" data-ev-sim="trap">🧪 ${L("Demo: port-down trap", "تجربة: trap منفذ طافي")}</button>
          <button class="btn secondary sm" data-ev-sim="syslog">🧪 ${L("Demo: port-down syslog", "تجربة: syslog منفذ طافي")}</button>` : ""}
      </div>
      <table style="margin-top:10px"><thead><tr><th>${L("Time", "الوقت")}</th><th>${L("Device", "الجهاز")}</th><th>${L("Type", "النوع")}</th><th>${L("Level", "المستوى")}</th><th>${L("Message", "الرسالة")}</th></tr></thead><tbody>${
        list.slice(0, 300).map((e) => `<tr class="${e.important ? "lan-unknown" : ""}"><td>${fmtTime(e.clock)}</td>
          <td>${esc(e.device)}<br><small class="muted">${esc(siteName(e.site))}</small></td>
          <td>${e.kind === "trap" ? "🪤 SNMP trap" : "📝 Syslog"}</td>
          <td class="${e.severity <= 3 ? "down" : e.severity === 4 ? "warn" : "muted"}">${IS_AR ? SEV_AR[e.severity] : SEV[e.severity]}</td>
          <td class="wrap" dir="ltr" style="text-align:start"><code>${esc(e.text)}</code>${e.simulated ? ' <span class="sim-tag">SIM</span>' : ""}</td></tr>`).join("")
        || `<tr><td colspan="5" class="empty">${L("No events yet", "ماكو أحداث بعد")}</td></tr>`}</tbody></table>
      <details class="creds" style="margin-top:12px"><summary>${L("How to make the real devices send them", "شلون تخلي الأجهزة الحقيقية ترسلها")}</summary>
        <pre dir="ltr" style="text-align:left">MikroTik:
/system logging action add name=monitor target=remote remote=192.168.88.10 remote-port=514
/system logging add topics=info,warning,error,critical action=monitor
/snmp set trap-target=192.168.88.10 trap-community=alnisour trap-version=2 trap-generators=interfaces

Cisco:
logging host 192.168.88.10
logging trap informational
snmp-server host 192.168.88.10 version 2c alnisour
snmp-server enable traps snmp linkdown linkup coldstart</pre>
        <span class="muted small-text">${L("192.168.88.10 = the PC. Windows Firewall must allow Python on UDP 514 and 162.", "192.168.88.10 = الحاسبة. جدار حماية ويندوز لازم يسمح لـ Python على UDP 514 و 162.")}</span></details>
    </div>`;
  }
  document.addEventListener("change", (e) => {
    if (e.target.id === "ev-site") { evSite = e.target.value; drawEvents(); }
    if (e.target.id === "ev-imp") { evOnlyImportant = e.target.checked; drawEvents(); }
  });

  // ---------- internet quality ----------

  let qData = null, qAt = 0, qHours = 6;
  async function loadQuality() {
    qAt = Date.now();
    try { qData = await fetch("/api/inet?hours=" + qHours).then((r) => r.json()); } catch (e) { return; }
    drawQuality();
  }
  const lossColor = (l) => l == null ? "var(--muted)" : l >= 5 ? "var(--down)" : l > 0 ? "var(--sev-3)" : "var(--ok)";

  function smoke(box, pts, hours) {
    box.innerHTML = "";
    const good = pts.filter((p) => p.avg != null);
    if (!good.length) { box.innerHTML = `<div class="empty">${L("No data yet — measured once a minute", "ماكو بيانات بعد — تنقاس كل دقيقة")}</div>`; return; }
    const W = Math.max(box.clientWidth, 300), H = 200, Lp = 44, R = 10, T = 10, B = 24;
    const to = Date.now() / 1000, from = to - hours * 3600;
    const ymax = Math.max(20, ...good.map((p) => p.max ?? p.avg)) * 1.1;
    const x = (t) => Lp + (t - from) / (to - from) * (W - Lp - R), y = (v) => T + (1 - v / ymax) * (H - T - B);
    const svg = document.createElementNS(SVGNS, "svg");
    svg.setAttribute("width", W); svg.setAttribute("height", H); svg.classList.add("chart");
    svg.style.direction = "ltr";
    let html = "";
    const step = ymax > 200 ? 100 : ymax > 100 ? 50 : ymax > 40 ? 20 : 10;
    for (let v = 0; v <= ymax; v += step) html += `<line x1="${Lp}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="grid"/><text x="${Lp - 6}" y="${y(v) + 4}" text-anchor="end" class="axis">${v}</text>`;
    for (let i = 0; i <= 5; i++) { const t = from + (to - from) * i / 5; html += `<text x="${x(t)}" y="${H - 6}" text-anchor="middle" class="axis">${fmtClock(t)}</text>`; }
    // the smoke: lowest..highest ping of each minute
    const band = good.map((p) => `${x(p.t).toFixed(1)},${y(p.max ?? p.avg).toFixed(1)}`).join(" ") + " " +
      good.slice().reverse().map((p) => `${x(p.t).toFixed(1)},${y(p.min ?? p.avg).toFixed(1)}`).join(" ");
    html += `<polygon points="${band}" fill="var(--accent)" opacity=".22"/>`;
    html += `<path d="${good.map((p, i) => (i ? "L" : "M") + x(p.t).toFixed(1) + " " + y(p.avg).toFixed(1)).join(" ")}" fill="none" stroke="var(--text)" stroke-width="1" opacity=".5"/>`;
    // the median dots, coloured by packet loss (green none, amber some, red ≥ 5 %)
    html += good.map((p) => `<circle cx="${x(p.t).toFixed(1)}" cy="${y(p.avg).toFixed(1)}" r="2.2" fill="${lossColor(p.loss)}"><title>${new Date(p.t * 1000).toLocaleString()}\n${p.avg} ms · jitter ${p.jitter} ms · loss ${p.loss}%</title></circle>`).join("");
    pts.filter((p) => p.avg == null).forEach((p) => { html += `<rect x="${x(p.t) - 1.5}" y="${T}" width="3" height="${H - T - B}" fill="var(--down)" opacity=".5"><title>100% loss</title></rect>`; });
    svg.innerHTML = html;
    box.append(svg);
  }

  function drawQuality() {
    const box = $("quality-page");
    if (!box || !qData) return;
    const src = qData.source === "pc" ? `<span class="up">● ${L("Measured from the PC next to the devices", "مقاس من الحاسبة اللي جنب الأجهزة")}</span>`
      : qData.source === "simulated" ? `<span class="muted">● ${L("Simulated (run agent.bat on the PC for real values)", "تجريبي (شغل agent.bat على الحاسبة حتى تطلع القيم الحقيقية)")}</span>` : "";
    box.innerHTML = `<div class="site-actions"><div class="filter" id="q-range">${[[1, L("1 hour", "ساعة")], [6, L("6 hours", "6 ساعات")], [24, L("24 hours", "24 ساعة")], [168, L("7 days", "7 أيام")]]
        .map(([h, n]) => `<button data-q-hours="${h}" class="${h === qHours ? "active" : ""}">${n}</button>`).join("")}</div>
        <span class="small-text">${src} · ${L("updated", "آخر تحديث")} ${fmtTime(qData.updated)}</span></div>
      <div class="summary">${qData.targets.map((t) => { const m = qData.latest[t.id] || {};
        return `<div class="sum" style="border-top-color:${lossColor(m.loss)}"><div class="n">${m.avg ?? "-"}<small> ms</small></div>
          <div class="l">${esc(t.name)} · ${L("jitter", "تذبذب")} ${m.jitter ?? "-"} ms · ${L("loss", "فقدان")} ${m.loss ?? "-"}%</div></div>`; }).join("")}</div>
      ${qData.targets.map((t) => `<div class="panel"><div class="panel-head"><h2>${esc(t.name)} <span class="muted" dir="ltr">${esc(t.ip)}</span></h2>
          <span class="legend" style="margin:0"><span><span class="dot" style="background:var(--ok)"></span>${L("no loss", "بدون فقدان")}</span>
          <span><span class="dot" style="background:var(--sev-3)"></span>${L("some loss", "فقدان قليل")}</span><span><span class="dot" style="background:var(--down)"></span>≥ 5%</span>
          <span><span class="dot" style="background:var(--accent);opacity:.4"></span>${L("lowest–highest ping", "أقل–أعلى بنگ")}</span></span></div>
        <div class="chart-box small" id="q-${t.id}"></div></div>`).join("")}
      <p class="muted small-text">${L("Every minute 10 pings go to each address. The shaded band is the spread of the 10 answers (wide = unstable), the dot is the average, its colour the packet loss. Jitter = how much the time jumps between pings (important for calls and video).",
        "كل دقيقة تنرسل 10 بنگات لكل عنوان. الشريط المظلل هو مدى الـ 10 أجوبة (عريض = غير مستقر)، والنقطة هي المعدل ولونها الفقدان. التذبذب = قد ما يتغير الوقت بين بنگ وبنگ (مهم للمكالمات والفيديو).")}</p>`;
    qData.targets.forEach((t) => smoke($("q-" + t.id), qData.history[t.id].points, qHours));
  }

  // ---------- live traffic (every second) ----------

  let trDev = null, trTimer = null, trPort = "";
  function trModal(html) {
    let m = $("tr-modal");
    if (!m) {
      m = document.createElement("div");
      m.id = "tr-modal";
      m.className = "addon-modal";
      m.addEventListener("click", (e) => { if (e.target === m || e.target.closest("[data-close]")) closeTraffic(); });
      document.body.append(m);
    }
    m.innerHTML = `<div class="panel addon-box wide"><button class="icon-btn addon-x" data-close>✕</button>${html}</div>`;
  }
  function closeTraffic() { clearInterval(trTimer); trTimer = null; trDev = null; const m = $("tr-modal"); if (m) m.remove(); }
  function openTraffic(id) {
    const d = status.devices.find((x) => x.id === id);
    trDev = id; trPort = "";
    trModal(`<h2>📈 ${L("Live traffic", "الترافك اللحظي")} · ${esc(d ? d.name : id)}</h2><div id="tr-body" class="muted">…</div>`);
    tickTraffic();
    trTimer = setInterval(tickTraffic, 1000);
  }
  const mbps = (v) => v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2);
  async function tickTraffic() {
    if (!trDev || !$("tr-body")) return closeTraffic();
    let r;
    try { r = await fetch("/api/traffic?device=" + encodeURIComponent(trDev)).then((x) => x.json()); } catch (e) { return; }
    if (!$("tr-body")) return;
    const s = r.samples;
    if (!s.length) { $("tr-body").textContent = L("Waiting for the first readings…", "بانتظار أول قراءة…"); return; }
    const last = s[s.length - 1].ports, names = Object.keys(last);
    if (!trPort || !names.includes(trPort)) trPort = names.slice().sort((a, b) => (last[b][0] + last[b][1]) - (last[a][0] + last[a][1]))[0];
    const max = Math.max(1, ...names.map((n) => last[n][0] + last[n][1]));
    const W = Math.min(640, window.innerWidth - 80), H = 170, to = s[s.length - 1].t, from = to - 120;
    const pts = s.filter((x) => x.ports[trPort]);
    const ymax = Math.max(0.5, ...pts.map((x) => Math.max(...x.ports[trPort]))) * 1.15;
    const X = (t) => 36 + (t - from) / 120 * (W - 44), Y = (v) => 8 + (1 - v / ymax) * (H - 28);
    const line = (k) => pts.map((x, i) => (i ? "L" : "M") + X(x.t).toFixed(1) + " " + Y(x.ports[trPort][k]).toFixed(1)).join(" ");
    const area = (k) => line(k) + ` L${X(pts[pts.length - 1].t).toFixed(1)} ${Y(0)} L${X(pts[0].t).toFixed(1)} ${Y(0)} Z`;
    const cur = last[trPort];
    $("tr-body").innerHTML = `<div class="small-text">${r.simulated ? `<span class="muted">● ${L("Simulated traffic", "ترافك تجريبي")}</span>` : `<span class="up">● ${L("Live from the device (SNMP, every second)", "مباشر من الجهاز (SNMP، كل ثانية)")}</span>`}</div>
      <div class="summary" style="margin:10px 0"><div class="sum" style="border-top-color:var(--ok)"><div class="n">${mbps(cur[0])}<small> Mbps</small></div><div class="l">⬇ ${L("In", "داخل")} · ${esc(trPort)}</div></div>
        <div class="sum" style="border-top-color:var(--accent)"><div class="n">${mbps(cur[1])}<small> Mbps</small></div><div class="l">⬆ ${L("Out", "طالع")} · ${esc(trPort)}</div></div></div>
      <svg width="${W}" height="${H}" class="chart" style="direction:ltr">
        ${[0, 0.5, 1].map((f) => `<line x1="36" x2="${W - 8}" y1="${Y(ymax * f / 1.15)}" y2="${Y(ymax * f / 1.15)}" class="grid"/><text x="32" y="${Y(ymax * f / 1.15) + 4}" text-anchor="end" class="axis">${mbps(ymax * f / 1.15)}</text>`).join("")}
        <path d="${area(0)}" fill="var(--ok)" opacity=".18"/><path d="${line(0)}" fill="none" stroke="var(--ok)" stroke-width="2"/>
        <path d="${line(1)}" fill="none" stroke="var(--accent)" stroke-width="2"/>
        <text x="36" y="${H - 4}" class="axis">−2 min</text><text x="${W - 8}" y="${H - 4}" text-anchor="end" class="axis">${L("now", "هسه")}</text></svg>
      <table class="tr-table"><thead><tr><th>${L("Port", "المنفذ")}</th><th>⬇ ${L("In", "داخل")}</th><th>⬆ ${L("Out", "طالع")}</th><th></th></tr></thead><tbody>${
        names.map((n) => `<tr data-tr-port="${esc(n)}" class="${n === trPort ? "active" : ""}"><td><b>${esc(n)}</b></td><td>${mbps(last[n][0])}</td><td>${mbps(last[n][1])}</td>
          <td style="width:40%"><div class="tr-bar"><i style="width:${(last[n][0] / max * 100).toFixed(1)}%;background:var(--ok)"></i><i style="width:${(last[n][1] / max * 100).toFixed(1)}%;background:var(--accent)"></i></div></td></tr>`).join("")}</tbody></table>
      <p class="muted small-text">${L("Click a port to see its chart. Mbps = megabits per second.", "اضغط على منفذ حتى تشوف رسمته. Mbps = ميگابت بالثانية.")}</p>`;
  }

  // ---------- ports & sensors (discovery) on the device page ----------

  let discDev = "", discBusy = false;
  async function deviceExtras() {
    if (!tabOpen("device")) return;
    const page = $("device-page"), id = page && page.dataset.dev;
    if (!id) return;
    const bar = page.querySelector(".site-actions");
    if (bar && !bar.querySelector(".tr-btn")) bar.insertAdjacentHTML("beforeend", `<button class="btn secondary tr-btn" data-traffic="${esc(id)}">📈 ${L("Live traffic", "الترافك اللحظي")}</button>`);
    if (discDev === id && $("disc-panel") || discBusy) return;
    discBusy = true;
    discDev = id;
    try {
      const r = await fetch("/api/discovery?device=" + encodeURIComponent(id)).then((x) => x.json());
      if (page.dataset.dev === id) drawDiscovery(page, id, r);
    } finally { discBusy = false; }
  }
  function drawDiscovery(page, id, r) {
    let p = $("disc-panel");
    if (!p) {
      p = document.createElement("div");
      p.className = "panel";
      p.id = "disc-panel";
      const charts = page.querySelector(".chart-grid");
      (charts || page.lastElementChild).after(p);
    }
    const ports = r.ports || [], sensors = r.sensors || [];
    p.innerHTML = `<div class="panel-head"><h2>🔍 ${L("Ports & sensors (found automatically)", "المنافذ والحساسات (انكشفت تلقائياً)")}</h2>
        <span class="small-text muted">${r.clock ? fmtTime(r.clock) : ""}${r.simulated ? " · " + L("simulated", "تجريبي") : " · SNMP walk"}
        ${isAdmin() ? ` <button class="btn secondary sm" data-disc="${esc(id)}">🔍 ${L("Discover again", "اكتشاف من جديد")}</button>` : ""}</span></div>
      ${r.error ? `<p class="down">${esc(r.error)}</p>` : ""}${r.note ? `<p class="muted">${esc(r.note)}</p>` : ""}
      ${ports.length ? `<div class="disc-ports">${ports.map((x) => `<span class="disc-port ${x.up ? "up" : ""}" title="${esc(x.type)}${x.speed ? " · " + x.speed + " Mbps" : ""}${x.alias ? " · " + esc(x.alias) : ""}">
          ${x.type === "Wi-Fi" ? "📶" : x.type === "Ethernet" ? "🔌" : "◻"} ${esc(x.name)}${x.speed ? `<small>${x.speed >= 1000 ? x.speed / 1000 + "G" : x.speed + "M"}</small>` : ""}</span>`).join("")}</div>
        <p class="small-text muted">${L(`${ports.length} ports · ${ports.filter((x) => x.up).length} connected (green)`, `${ports.length} منفذ · ${ports.filter((x) => x.up).length} مربوط (أخضر)`)}</p>` : ""}
      ${sensors.length ? `<table><thead><tr><th>${L("Sensor", "الحساس")}</th><th>${L("Value", "القيمة")}</th></tr></thead><tbody>${
        sensors.map((x) => `<tr><td>${esc(x.name)}</td><td dir="ltr" style="text-align:start">${x.value} ${esc(x.unit)}</td></tr>`).join("")}</tbody></table>` : ""}`;
  }

  // Port Speed tab: a live-traffic button on every device panel
  function portButtons() {
    if (!tabOpen("ports")) return;
    document.querySelectorAll("#ports-body .panel[data-dev] h2").forEach((h) => {
      if (!h.querySelector(".tr-btn")) h.insertAdjacentHTML("beforeend", ` <button class="btn secondary sm tr-btn" data-traffic="${esc(h.closest(".panel").dataset.dev)}">📈 ${L("Live traffic", "الترافك اللحظي")}</button>`);
    });
  }

  document.addEventListener("click", async (e) => {
    const tb = e.target.closest("[data-traffic]"), tp = e.target.closest("[data-tr-port]");
    const qh = e.target.closest("[data-q-hours]"), ds = e.target.closest("[data-disc]"), es = e.target.closest("[data-ev-sim]");
    if (tb) { e.stopPropagation(); openTraffic(tb.dataset.traffic); }
    if (tp) { trPort = tp.dataset.trPort; tickTraffic(); }
    if (qh) { qHours = Number(qh.dataset.qHours); loadQuality(); }
    if (ds) {
      ds.disabled = true;
      ds.textContent = "…";
      const r = await post("/api/discovery", { device: ds.dataset.disc });
      if (r.ok) drawDiscovery($("device-page"), ds.dataset.disc, r);
    }
    if (es) {
      const r = await post("/api/events/simulate", { device: $("ev-dev").value, kind: es.dataset.evSim });
      if (!r.ok) alert(t(r.error || "error"));
      loadEvents();
      if (typeof refresh === "function") setTimeout(refresh, 1500);
    }
  }, true);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && trDev) closeTraffic(); });

  setInterval(() => {
    if (tabOpen("events") && Date.now() - evAt > 4000) loadEvents();
    if (tabOpen("quality") && Date.now() - qAt > 30000) loadQuality();
    deviceExtras();
    portButtons();
  }, 1000);
})();
