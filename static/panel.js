// Device front panel (Cisco 2960 / 2950, MikroTik RB951) with a live LED per port, the flapping demo,
// MTTA / MTTR on the Incidents tab and the end-of-shift handover (ops.py).
(function () {
  const IS_AR = window.LANG === "ar";
  const L = (en, ar) => (IS_AR ? ar : en);
  const post = (url, body) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
                                           body: JSON.stringify(body || {}) }).then((r) => r.json());
  const tabOpen = (n) => typeof currentTab !== "undefined" && currentTab === n;
  const isAdmin = () => typeof me !== "undefined" && me.role === "admin";
  const dur = (s) => (s == null ? "-" : fmtDuration(s));

  // ---------- front panel ----------

  const disc = {};          // device id -> discovered ports (for the ports the monitor does not check)
  let flaps = [], flapAt = 0;

  function model(d) {
    const n = (d.name || "").toLowerCase();
    if (d.type === "mikrotik") return { kind: "mikrotik", title: "MikroTik RouterBOARD 951", ports: [1, 2, 3, 4, 5].map((i) => `ether${i}`) };
    if (["cisco", "switch"].includes(d.type)) {
      const fa = Array.from({ length: 24 }, (_, i) => `FastEthernet0/${i + 1}`);
      return n.includes("2950") ? { kind: "cisco", title: "Cisco Catalyst 2950 Series", ports: fa, gig: [] }
        : { kind: "cisco", title: "Cisco Catalyst 2960 Series", ports: fa, gig: ["GigabitEthernet0/1", "GigabitEthernet0/2"] };
    }
    return null;
  }
  const short = (p) => p.replace("FastEthernet", "Fa").replace("GigabitEthernet", "Gi");
  const same = (a, b) => short(a).toLowerCase() === short(b).toLowerCase();

  function portState(d, name) {
    if (!d.reachable) return ["off", L("device down", "الجهاز طافي")];
    const p = (d.ports || []).find((x) => same(x.name, name));
    const flap = flaps.find((f) => f.device === d.id && f.port && same(f.port, name));
    if (flap) return ["flap", L(`flapping: ${flap.changes} changes in 10 min`, `متذبذب: ${flap.changes} تغييرات بـ 10 دقائق`)];
    const dropped = typeof activeProblems !== "undefined" && activeProblems.some((x) => x.host === d.name && x.name.includes(name + " "));
    if (p) {
      if (!p.up) return ["off", L("not connected", "غير مربوط")];
      return dropped ? ["warn", `${p.speed} Mbps · ${L("speed dropped", "نزلت السرعة")}`] : ["on", `${p.speed} Mbps`];
    }
    const q = (disc[d.id] || []).find((x) => same(x.name, name));
    if (q && q.up) return ["dim", L("connected (not monitored)", "مربوط (غير مراقَب)")];
    return ["off", L("not connected", "غير مربوط")];
  }

  function portHtml(d, name, sfp) {
    const [st, info] = portState(d, name);
    const delay = (name.length * 0.37 + Number((name.match(/\d+$/) || [0])[0]) * 0.23) % 1.3;
    return `<div class="fp-port ${sfp ? "sfp" : ""}" data-traffic="${esc(d.id)}" title="${esc(name)} · ${esc(info)}">
      <i class="fp-led ${st}" style="animation-delay:-${delay.toFixed(2)}s"></i><span class="fp-jack"></span><small>${esc(short(name).replace(/^(Fa|Gi)0\//, "").replace("ether", ""))}</small></div>`;
  }

  function drawPanel() {
    if (!tabOpen("device")) return;
    const page = $("device-page"), id = page && page.dataset.dev;
    const d = id && status && status.devices.find((x) => x.id === id);
    const m = d && model(d);
    if (!m || !$("dev-head")) return;
    if (!disc[id]) {
      disc[id] = [];
      fetch("/api/discovery?device=" + encodeURIComponent(id)).then((r) => r.json()).then((x) => { disc[id] = x.ports || []; }).catch(() => {});
    }
    let p = $("fp-panel");
    if (!p || p.dataset.dev !== id) {
      if (p) p.remove();
      p = document.createElement("div");
      p.className = "panel";
      p.id = "fp-panel";
      p.dataset.dev = id;
      $("dev-head").after(p);
    }
    const sys = !d.reachable ? "warn" : "on";
    let body;
    if (m.kind === "cisco") {
      const top = m.ports.filter((_, i) => i % 2 === 0), bottom = m.ports.filter((_, i) => i % 2 === 1);
      const groups = (row) => [0, 6, 12, 18].map((s) => `<div class="fp-group">${row.slice(s / 2, s / 2 + 3).map((n) => portHtml(d, n)).join("")}</div>`).join("");
      body = `<div class="fp-chassis cisco">
        <div class="fp-left"><b>${esc(m.title)}</b><div class="fp-sys"><span><i class="fp-led ${sys} steady"></i>SYST</span><span><i class="fp-led off steady"></i>RPS</span>
          <span><i class="fp-led on steady"></i>STAT</span></div><div class="fp-console" title="Console">⎍ CON</div></div>
        <div class="fp-rows"><div class="fp-row">${groups(top)}</div><div class="fp-row">${groups(bottom)}</div></div>
        ${m.gig.length ? `<div class="fp-uplinks">${m.gig.map((n) => portHtml(d, n)).join("")}<div class="fp-sfps">${m.gig.map((n) => portHtml(d, n, true)).join("")}</div></div>` : ""}
      </div>`;
    } else {
      body = `<div class="fp-chassis mikrotik"><div class="fp-left"><b>MikroTik</b><small>RB951Ui-2HnD</small>
          <div class="fp-sys"><span><i class="fp-led ${sys} steady"></i>PWR</span><span><i class="fp-led ${d.reachable ? "on" : "off"}"></i>WLAN</span></div></div>
        <div class="fp-row single">${m.ports.map((n) => portHtml(d, n)).join("")}</div><div class="fp-usb" title="USB">USB</div></div>`;
    }
    const legend = `<div class="legend" style="margin:10px 0 0"><span><i class="fp-led on"></i>${L("connected · blinking = traffic", "مربوط · الوميض = ترافك")}</span>
      <span><i class="fp-led warn steady"></i>${L("speed dropped", "نزلت السرعة")}</span><span><i class="fp-led flap"></i>${L("flapping", "متذبذب")}</span>
      <span><i class="fp-led dim steady"></i>${L("connected, not monitored", "مربوط، غير مراقَب")}</span><span><i class="fp-led off steady"></i>${L("empty", "فارغ")}</span></div>`;
    const demo = isAdmin() && d.simulated ? `<button class="btn secondary sm" data-flap-demo="${esc(d.id)}" data-port="${m.kind === "cisco" ? "FastEthernet0/7" : "ether3"}">🧪 ${L("Demo: flapping port", "تجربة: منفذ متذبذب")}</button>` : "";
    const html = `<div class="panel-head"><h2>🔲 ${L("Front panel (live)", "الواجهة الأمامية (مباشر)")}</h2><span class="small-text muted">${L("Click a port for its live traffic", "اضغط على منفذ حتى تشوف ترافكه اللحظي")} ${demo}</span></div>
      <div class="fp-wrap" dir="ltr">${body}</div>${legend}`;
    if (p.dataset.html !== html) { p.innerHTML = html; p.dataset.html = html; }
  }

  async function loadFlaps() {
    flapAt = Date.now();
    try { flaps = (await fetch("/api/flapping").then((r) => r.json())).items || []; } catch (e) {}
  }

  // ---------- MTTA / MTTR + handover (Incidents tab) ----------

  let mt = null, mtAt = 0;
  async function loadMttr() {
    mtAt = Date.now();
    try { mt = await fetch("/api/mttr?days=30").then((r) => r.json()); } catch (e) { return; }
    drawMttr();
  }
  function drawMttr() {
    const page = $("incidents-page");
    if (!page || !mt || page.querySelector("[data-inc-back]")) { const s = $("mttr-strip"); if (s && page && page.querySelector("[data-inc-back]")) s.remove(); return; }
    let s = $("mttr-strip");
    if (!s) {
      s = document.createElement("div");
      s.id = "mttr-strip";
      page.prepend(s);
    }
    const a = mt.all;
    const html = `<div class="site-actions"><button class="btn" data-handover>🔁 ${L("End-of-shift handover", "تسليم نهاية الشفت")}</button></div>
      <div class="summary">
        <div class="sum" style="border-top-color:var(--accent)"><div class="n" style="font-size:20px">${dur(a.mtta)}</div><div class="l">MTTA · ${L("time until someone acknowledges", "الوقت لحد ما أحد يستلم")}</div></div>
        <div class="sum" style="border-top-color:var(--ok)"><div class="n" style="font-size:20px">${dur(a.mttr)}</div><div class="l">MTTR · ${L("time until it is fixed", "الوقت لحد ما ينحل")}</div></div>
        <div class="sum" style="border-top-color:var(--sev-5)"><div class="n" style="font-size:20px">${dur(mt.severity[5].mttr)}</div><div class="l">MTTR · ${L("disasters", "الكوارث")}</div></div>
        <div class="sum" style="border-top-color:var(--sev-4)"><div class="n" style="font-size:20px">${dur(mt.severity[4].mttr)}</div><div class="l">MTTR · ${L("high", "العالية")}</div></div>
        <div class="sum" style="border-top-color:var(--border)"><div class="n" style="font-size:20px">${a.count}</div><div class="l">${L("problems in 30 days", "مشكلة بـ 30 يوم")} · ${a.acked} ${L("acknowledged", "مستلمة")}</div></div>
      </div>`;
    if (s.dataset.html !== html) { s.innerHTML = html; s.dataset.html = html; }
  }

  window.drawMttrStrip = drawMttr;     // incidents.js redraws its list: put the strip back at once

  function hModal(html) {
    let m = $("ho-modal");
    if (!m) {
      m = document.createElement("div");
      m.id = "ho-modal";
      m.className = "addon-modal";
      m.addEventListener("click", (e) => { if (e.target === m || e.target.closest("[data-close]")) m.remove(); });
      document.body.append(m);
    }
    m.innerHTML = `<div class="panel addon-box wide"><button class="icon-btn addon-x" data-close>✕</button>${html}</div>`;
  }
  let hoHours = 8, ho = null;
  async function openHandover() {
    ho = await fetch("/api/handover?hours=" + hoHours).then((r) => r.json());
    const li = (ps) => ps.length ? `<ul class="inc-list">${ps.slice(0, 15).map((p) => `<li><span class="sev-dot sev-${p.severity}"></span>${esc(siteName(p.host))} · ${esc(window.trText ? trText(p.name) : p.name)}
      <span class="muted">${fmtTime(p.clock)}${p.ack_by ? " · ✋ " + esc(p.ack_by) : ""}</span></li>`).join("")}${ps.length > 15 ? `<li class="muted">+${ps.length - 15}</li>` : ""}</ul>` : `<p class="muted">${L("None", "ماكو")}</p>`;
    hModal(`<h2>🔁 ${L("End-of-shift handover", "تسليم نهاية الشفت")}</h2>
      <div class="add-row"><label>${L("Shift length", "طول الشفت")} <select id="ho-hours">${[4, 6, 8, 12, 24].map((h) => `<option value="${h}" ${h === hoHours ? "selected" : ""}>${h} ${L("hours", "ساعات")}</option>`).join("")}</select></label>
        <span class="muted small-text">${new Date(ho.from * 1000).toLocaleString()} → ${new Date(ho.to * 1000).toLocaleTimeString()}</span></div>
      <div class="summary" style="margin:10px 0">
        <div class="sum" style="border-top-color:var(--down)"><div class="n">${ho.opened.length}</div><div class="l">${L("new problems", "مشاكل جديدة")}</div></div>
        <div class="sum" style="border-top-color:var(--ok)"><div class="n">${ho.resolved.length}</div><div class="l">${L("fixed", "انحلت")}</div></div>
        <div class="sum" style="border-top-color:var(--sev-3)"><div class="n">${ho.still_open.length}</div><div class="l">${L("still open", "لسه مفتوحة")}</div></div>
        <div class="sum" style="border-top-color:var(--sev-4)"><div class="n">${ho.down.length}</div><div class="l">${L("devices down now", "أجهزة طافية هسه")}</div></div></div>
      <h3>⚠️ ${L("Still open — the next shift takes these", "لسه مفتوحة — الشفت الجاي يستلمها")}</h3>${li(ho.still_open)}
      ${ho.need_report.length ? `<h3>📝 ${L("Fixed but no report written yet", "انحلت بس ما انكتب تقريرها")}</h3>${li(ho.need_report)}` : ""}
      ${ho.down.length ? `<h3>🔴 ${L("Devices down now", "أجهزة طافية هسه")}</h3><p>${ho.down.map((d) => esc(d.name)).join(" · ")}</p>` : ""}
      ${ho.unknown ? `<p class="down">👾 ${L(`${ho.unknown} unknown device(s) on the network`, `${ho.unknown} جهاز غريب على الشبكة`)}</p>` : ""}
      ${ho.maintenance.length ? `<h3>🔧 ${L("Planned maintenance (next 24 h)", "صيانة مجدولة (الـ 24 ساعة الجاية)")}</h3><ul class="inc-list">${ho.maintenance.map((m) => `<li>${esc(m.target)} · ${new Date(m.start * 1000).toLocaleString()} · ${esc(m.note || "")}</li>`).join("")}</ul>` : ""}
      ${ho.notes.length ? `<h3>💬 ${L("Notes written this shift", "ملاحظات انكتبت بهذا الشفت")}</h3><ul class="inc-list">${ho.notes.map((n) => `<li><b>${esc(n.by)}</b> (#${esc(n.id)}): ${esc(n.text)}</li>`).join("")}</ul>` : ""}
      <h3>${L("Handover note for the next shift", "ملاحظة التسليم للشفت الجاي")}</h3>
      <textarea id="ho-note" rows="3" dir="auto" class="ho-note" placeholder="${L("e.g. Erbil fiber is waiting for the technician, call him at 10", "مثلاً فايبر أربيل ينتظر الفني، اتصل بيه الساعة 10")}"></textarea>
      <p><button class="btn" data-ho-save="0">💾 ${L("Save", "حفظ")}</button> <button class="btn secondary" data-ho-save="1">📲 ${L("Save & send to phone", "حفظ وإرسال للموبايل")}</button>
        <button class="btn secondary" data-ho-print>🖨️ ${L("Print", "طباعة")}</button> <span id="ho-msg"></span></p>
      ${ho.last.length ? `<details><summary class="muted">${L("Earlier handovers", "التسليمات السابقة")}</summary><ul class="inc-list">${ho.last.map((h) => `<li><b>${esc(h.by)}</b> · ${fmtTime(h.at)} · ${h.still_open} ${L("open", "مفتوحة")}${h.note ? ": " + esc(h.note) : ""}</li>`).join("")}</ul></details>` : ""}`);
  }

  document.addEventListener("click", async (e) => {
    const fd = e.target.closest("[data-flap-demo]");
    if (fd) {
      e.stopPropagation();
      const r = await post("/api/flap/demo", { device: fd.dataset.flapDemo, port: fd.dataset.port });
      if (!r.ok) alert(t(r.error || "error"));
      loadFlaps();
      if (typeof refresh === "function") setTimeout(refresh, 1500);
    }
    if (e.target.closest("[data-handover]")) openHandover();
    const hs = e.target.closest("[data-ho-save]");
    if (hs) {
      const r = await post("/api/handover", { hours: hoHours, note: $("ho-note").value, send: hs.dataset.hoSave === "1" });
      $("ho-msg").innerHTML = r.ok ? `<span class="up">${L("Saved ✓", "انحفظ ✓")}${r.sent ? " · " + L("sent", "انرسل") : r.sent === false ? " · " + L("phone sending failed", "فشل الإرسال للموبايل") : ""}</span>` : `<span class="down">${esc(r.error)}</span>`;
    }
    if (e.target.closest("[data-ho-print]")) {
      const box = document.querySelector("#ho-modal .addon-box").cloneNode(true);
      box.querySelectorAll("button, select, details").forEach((x) => x.remove());
      const note = $("ho-note").value;
      box.querySelector("textarea").outerHTML = `<p>${esc(note) || "-"}</p>`;
      const w = window.open("", "_blank");
      w.document.write(`<html dir="${IS_AR ? "rtl" : "ltr"}"><head><meta charset="utf-8"><title>Shift handover</title></head><body style="font-family:Segoe UI,Arial;max-width:800px;margin:20px auto">
        <h1 style="font-size:18px">Al-Nisour Monitor · ${esc(me.username)} · ${new Date().toLocaleString()}</h1>${box.innerHTML}</body></html>`);
      w.document.close();
      setTimeout(() => w.print(), 300);
    }
  }, true);
  document.addEventListener("change", (e) => { if (e.target.id === "ho-hours") { hoHours = Number(e.target.value); openHandover(); } });

  setInterval(() => {
    if (tabOpen("device") && Date.now() - flapAt > 5000) loadFlaps();
    drawPanel();
    if (tabOpen("incidents")) { if (Date.now() - mtAt > 60000) loadMttr(); else drawMttr(); }
  }, 1000);
})();
