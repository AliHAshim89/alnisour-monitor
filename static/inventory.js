// Device inventory (device page + Settings table), LLDP / CDP neighbours under the map (add the missing cables
// with one click), and the shaded "normal" band on the history charts (inventory.py).
(function () {
  const IS_AR = window.LANG === "ar";
  const L = (en, ar) => (IS_AR ? ar : en);
  const post = (url, body) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
                                           body: JSON.stringify(body || {}) }).then((r) => r.json());
  const tabOpen = (n) => typeof currentTab !== "undefined" && currentTab === n;
  const isAdmin = () => typeof me !== "undefined" && me.role === "admin";
  const FIELDS = [["model", L("Model", "الموديل")], ["serial", L("Serial number", "الرقم التسلسلي")], ["firmware", L("Firmware / system", "النظام / الإصدار")],
                  ["location", L("Location", "المكان")], ["purchase", L("Bought on", "تاريخ الشراء")], ["warranty_end", L("Warranty ends", "نهاية الضمان")],
                  ["eol", L("End of life (no more updates)", "نهاية العمر (ماكو تحديثات)")], ["notes", L("Notes", "ملاحظات")]];
  const DATES = new Set(["purchase", "warranty_end", "eol"]);
  const daysTxt = (d) => d == null ? "" : d < 0 ? L(`${-d} days ago`, `قبل ${-d} يوم`) : L(`in ${d} days`, `بعد ${d} يوم`);
  const daysCls = (d, warn) => d == null ? "muted" : d < 0 ? "down" : d <= warn ? "warn" : "up";

  // ---------- inventory ----------

  let inv = null, invAt = 0;
  async function loadInv() {
    invAt = Date.now();
    try { inv = await fetch("/api/inventory").then((r) => r.json()); } catch (e) {}
  }

  function devicePanel() {
    if (!tabOpen("device") || !inv) return;
    const page = $("device-page"), id = page && page.dataset.dev;
    const r = id && inv.find((x) => x.id === id);
    if (!r || !$("dev-head")) return;
    let p = $("inv-panel");
    if (p && p.dataset.dev === id) return;           // built once per device (so typing is not lost)
    if (p) p.remove();
    p = document.createElement("div");
    p.className = "panel";
    p.id = "inv-panel";
    p.dataset.dev = id;
    page.append(p);
    const admin = isAdmin();
    p.innerHTML = `<div class="panel-head"><h2>🏷️ ${L("Inventory", "الجرد")}</h2>
        ${r.auto && Object.keys(r.auto).length ? `<span class="muted small-text">${L("demo values for a simulated device", "قيم تجريبية لجهاز وهمي")}</span>` : ""}</div>
      <div class="grid-form inv-form">${FIELDS.map(([k, n]) => `<label>${n}${admin
        ? `<input type="${DATES.has(k) ? "date" : "text"}" data-inv="${k}" value="${esc(r[k] || "")}" dir="auto">`
        : `<div class="inv-val">${esc(r[k] || "-")}</div>`}
        ${k === "warranty_end" && r.warranty_days != null ? `<small class="${daysCls(r.warranty_days, 60)}">${daysTxt(r.warranty_days)}</small>` : ""}
        ${k === "eol" && r.eol_days != null ? `<small class="${daysCls(r.eol_days, 90)}">${r.eol_days < 0 ? L("past end of life", "انتهى عمره") : daysTxt(r.eol_days)}</small>` : ""}</label>`).join("")}</div>
      ${admin ? `<p><button class="btn secondary" data-inv-save="${esc(id)}">💾 ${L("Save", "حفظ")}</button>
        <button class="btn secondary" data-inv-read="${esc(id)}">📡 ${L("Read from the device (SNMP)", "اقرا من الجهاز (SNMP)")}</button> <span id="inv-msg"></span></p>` : ""}`;
  }

  function settingsTable() {
    if (!tabOpen("settings") || !inv || !isAdmin()) return;
    let p = $("inv-settings");
    if (!p) {
      p = document.createElement("div");
      p.className = "panel";
      p.id = "inv-settings";
      $("save-settings").before(p);
    }
    const html = `<h2>🏷️ ${L("Device inventory", "جرد الأجهزة")}</h2>
      <p class="muted">${L("Open a device to change its details. Alerts come 60 days before a warranty ends and 90 days before end of life.",
        "افتح الجهاز حتى تغير بياناته. يجي تنبيه قبل 60 يوم من نهاية الضمان وقبل 90 يوم من نهاية العمر.")}</p>
      <table><thead><tr><th>${L("Device", "الجهاز")}</th><th>${L("Model", "الموديل")}</th><th>${L("Serial number", "الرقم التسلسلي")}</th>
        <th>${L("Firmware", "النظام")}</th><th>${L("Location", "المكان")}</th><th>${L("Warranty", "الضمان")}</th><th>${L("End of life", "نهاية العمر")}</th></tr></thead><tbody>${
        inv.map((r) => `<tr data-dev="${esc(r.id)}" class="inv-row"><td><b>${esc(r.name)}</b><br><small class="muted">${esc(siteName(r.site))} · ${esc(r.ip)}</small></td>
          <td>${esc(r.model)}</td><td dir="ltr"><code>${esc(r.serial)}</code></td><td>${esc(r.firmware)}</td><td>${esc(r.location)}</td>
          <td>${r.warranty_end ? `${esc(r.warranty_end)}<br><small class="${daysCls(r.warranty_days, 60)}">${daysTxt(r.warranty_days)}</small>` : "-"}</td>
          <td>${r.eol ? `${esc(r.eol)}<br><small class="${daysCls(r.eol_days, 90)}">${r.eol_days < 0 ? L("past end of life", "انتهى عمره") : daysTxt(r.eol_days)}</small>` : "-"}</td></tr>`).join("")}</tbody></table>`;
    if (p.dataset.html !== html) { p.innerHTML = html; p.dataset.html = html; }
  }

  // ---------- neighbours (Map tab) ----------

  let topo = null, topoAt = 0;
  async function loadTopo() {
    topoAt = Date.now();
    try { topo = await fetch("/api/topology").then((r) => r.json()); } catch (e) { return; }
    drawTopo();
  }
  function drawTopo() {
    if (!tabOpen("map") || !topo) return;
    let p = $("topo-panel");
    if (!p) {
      p = document.createElement("div");
      p.className = "panel";
      p.id = "topo-panel";
      $("tab-map").append(p);
    }
    const nb = topo.neighbors, missing = nb.filter((n) => n.match && !n.on_map), unknown = nb.filter((n) => !n.match);
    const html = `<div class="panel-head"><h2>🔗 ${L("Neighbours found by the switches (LLDP / CDP)", "الجيران اللي لگتهم السويچات (LLDP / CDP)")}</h2>
        <span>${isAdmin() ? `${missing.length ? `<button class="btn sm" data-topo-addall>➕ ${L(`Add all ${missing.length} missing cables`, `إضافة كل الكيبلات الناقصة (${missing.length})`)}</button>` : ""}
          <button class="btn secondary sm" data-topo-scan>↻ ${L("Scan again", "افحص من جديد")}</button>` : ""}</span></div>
      <p class="muted small-text">${L("Each switch tells who is cabled to which of its ports. A cable that is not on the map yet can be added with one click.",
        "كل سويچ يخبرنا منو مربوط بأي منفذ عنده. الكيبل اللي مو موجود بالخريطة تكدر تضيفه بضغطة.")}</p>
      <table><thead><tr><th>${L("Device", "الجهاز")}</th><th>${L("Its port", "منفذه")}</th><th>${L("Neighbour", "الجار")}</th><th>${L("Neighbour's port", "منفذ الجار")}</th>
        <th>${L("Found by", "انكشف بـ")}</th><th>${L("On the map", "بالخريطة")}</th></tr></thead><tbody>${
        nb.map((n) => `<tr><td>${esc(n.device_name)}</td><td dir="ltr"><code>${esc(n.local_port)}</code></td>
          <td><b>${esc(n.match_name || n.remote_name)}</b>${n.remote_ip ? ` <small class="muted" dir="ltr">${esc(n.remote_ip)}</small>` : ""}</td>
          <td dir="ltr"><code>${esc(n.remote_port)}</code></td><td>${esc(n.proto)}${n.simulated ? ' <span class="sim-tag">SIM</span>' : ""}</td>
          <td>${n.on_map ? `<span class="up">✓ ${L("cable on the map", "الكيبل بالخريطة")}</span>`
            : n.match ? (isAdmin() ? `<button class="btn secondary sm" data-topo-add="${esc(n.device)}|${esc(n.match)}">➕ ${L("Add this cable", "إضافة هذا الكيبل")}</button>` : `<span class="warn">${L("missing on the map", "ناقص بالخريطة")}</span>`)
            : `<span class="muted">❔ ${L("not a monitored device", "مو جهاز مراقَب")}</span>`}</td></tr>`).join("")
        || `<tr><td colspan="6" class="empty">${L("No neighbours yet", "ماكو جيران بعد")}</td></tr>`}</tbody></table>
      ${unknown.length ? `<p class="muted small-text">${L(`${unknown.length} neighbour(s) are not in the program yet: add them on the map (palette) or in Settings.`, `${unknown.length} جار مو موجود بالبرنامج بعد: ضيفه بالخريطة أو بالإعدادات.`)}</p>` : ""}`;
    if (p.dataset.html !== html) { p.innerHTML = html; p.dataset.html = html; }
  }
  async function addCable(a, b) {
    const r = await post("/api/builder", { action: "add_link", a, b, kind: "lan" });
    if (!r.ok && !/already connected/i.test(r.error || "")) alert(t(r.error || "error"));
  }

  document.addEventListener("click", async (e) => {
    const s = e.target.closest("[data-inv-save]"), rd = e.target.closest("[data-inv-read]");
    if (s || rd) {
      const id = (s || rd).dataset.invSave || (s || rd).dataset.invRead;
      let r;
      if (s) {
        const body = { id };
        document.querySelectorAll("#inv-panel [data-inv]").forEach((i) => (body[i.dataset.inv] = i.value));
        r = await post("/api/inventory", body);
      } else r = await post("/api/inventory/read", { id });
      $("inv-msg").innerHTML = r.ok ? `<span class="up">${L("Saved ✓", "انحفظ ✓")}</span>` : `<span class="down">${esc(t(r.error))}</span>`;
      if (r.ok) { await loadInv(); const p = $("inv-panel"); if (p) p.remove(); devicePanel(); }
    }
    const row = e.target.closest("#inv-settings .inv-row");
    if (row && typeof openDevice === "function") openDevice(row.dataset.dev);
    const add = e.target.closest("[data-topo-add]");
    if (add) { const [a, b] = add.dataset.topoAdd.split("|"); add.disabled = true; await addCable(a, b); loadTopo(); if (typeof refresh === "function") refresh(); }
    if (e.target.closest("[data-topo-addall]")) {
      for (const n of topo.neighbors.filter((x) => x.match && !x.on_map)) await addCable(n.device, n.match);
      loadTopo();
      if (typeof refresh === "function") refresh();
    }
    if (e.target.closest("[data-topo-scan]")) { await post("/api/topology/scan"); loadTopo(); }
  });

  // ---------- normal band on the charts ----------

  const BAND_METRICS = new Set(["latency", "temp", "rx", "sfp_temp", "speed"]);
  function chartContext(box) {
    if (box.id === "hist-chart" && $("hist-device") && $("hist-metric")) {
      const h = document.querySelector("#hist-range button.active");
      return { device: $("hist-device").value, metric: $("hist-metric").value, hours: h ? Number(h.dataset.hours) : 24 };
    }
    if (box.dataset && box.dataset.chart && box.closest("#device-page")) {
      return { device: $("device-page").dataset.dev, metric: box.dataset.chart, hours: Number(box.dataset.hours) || 24 };
    }
    return null;
  }
  function drawBand(box, series, opt, band) {
    const svg = box.querySelector("svg.chart");
    if (!svg || !band.length) return;
    // the same scale lineChart (features.js) uses
    const W = Math.max(box.clientWidth, 280), H = opt.height || 320, Lp = 56, R = 16, T = 14, B = 34;
    const all = series.flatMap((s) => s.points.map((p) => p[1])).concat((opt.thresholds || []).map((x) => x.value));
    let ymin = opt.min ?? Math.min(...all), ymax = opt.max ?? Math.max(...all);
    if (ymin === ymax) { ymin -= 1; ymax += 1; }
    const pad = (ymax - ymin) * 0.08;
    if (opt.min == null) ymin -= pad;
    if (opt.max == null) ymax += pad;
    const x = (tt) => Lp + (tt - opt.from) / (opt.to - opt.from) * (W - Lp - R);
    const y = (v) => Math.min(H - B, Math.max(T, T + (1 - (v - ymin) / (ymax - ymin)) * (H - T - B)));
    const pts = band.filter((b) => b[0] >= opt.from && b[0] <= opt.to);
    if (pts.length < 2) return;
    const poly = document.createElementNS("http://www.w3.org/2000/svg", "polygon");
    poly.setAttribute("points", pts.map((b) => `${x(b[0]).toFixed(1)},${y(b[2]).toFixed(1)}`).join(" ") + " " +
      pts.slice().reverse().map((b) => `${x(b[0]).toFixed(1)},${y(b[1]).toFixed(1)}`).join(" "));
    poly.setAttribute("class", "normal-band");
    const title = document.createElementNS("http://www.w3.org/2000/svg", "title");
    title.textContent = L("Normal range at this time of day (last 7 days)", "المدى الطبيعي بهذا الوقت من اليوم (آخر 7 أيام)");
    poly.append(title);
    const first = svg.querySelector("path.line");
    svg.insertBefore(poly, first || null);
    if (!box.querySelector(".band-legend")) box.insertAdjacentHTML("beforeend",
      `<div class="legend band-legend"><span><span class="dot normal-band-dot"></span>${L("normal range (same time of day, last 7 days)", "المدى الطبيعي (نفس الوقت من اليوم، آخر 7 أيام)")}</span></div>`);
  }
  if (typeof window.lineChart === "function") {
    const original = window.lineChart;
    window.lineChart = function (box, series, opt) {
      original(box, series, opt);
      const c = chartContext(box);
      if (!c || !BAND_METRICS.has(c.metric) || !series.some((s) => s.points.length)) return;
      const svg = box.querySelector("svg.chart");
      fetch(`/api/baseline?device=${encodeURIComponent(c.device)}&metric=${c.metric}&hours=${c.hours}`).then((r) => r.json())
        .then((band) => { if (box.querySelector("svg.chart") === svg && Array.isArray(band)) drawBand(box, series, opt, band); }).catch(() => {});
    };
  }

  setInterval(() => {
    if ((tabOpen("device") || tabOpen("settings")) && Date.now() - invAt > 60000) loadInv().then(() => { devicePanel(); settingsTable(); });
    devicePanel();
    settingsTable();
    if (tabOpen("map")) { if (Date.now() - topoAt > 30000) loadTopo(); else drawTopo(); }
  }, 1000);
})();
