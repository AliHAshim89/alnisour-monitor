// Customizable Dashboard: drag the cards into any order, make them half or full width, hide them, add extra
// cards (fuel cost, internet quality, connected devices, device events, SSL expiry, incidents). Saved per user
// on the server (/api/dashboard), "Reset" goes back to the normal layout.
(function () {
  const IS_AR = window.LANG === "ar";
  const L = (en, ar) => (IS_AR ? ar : en);
  const post = (url, body) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
                                           body: JSON.stringify(body || {}) }).then((r) => r.json());
  const tab = $("tab-dashboard");
  if (!tab) return;

  const BUILT_IN = { summary: L("Summary tiles", "مربعات الملخص"), predict: L("Failure prediction", "توقع الأعطال"),
                     devices: L("Devices", "الأجهزة"), problems: L("Problems", "المشاكل"),
                     "id:health-card": L("Network health score", "درجة صحة الشبكة") };
  const WIDGETS = {
    fuel: { name: L("⛽ Fuel cost this month", "⛽ كلفة الكاز هذا الشهر"), url: "/api/fuel", draw: (d) => `
      <div class="dw-big">${Math.round(d.total.fuel_cost).toLocaleString("en-US")} <small>${L("IQD", "د.ع")}</small></div>
      <div class="muted small-text">${Math.round(d.total.liters).toLocaleString("en-US")} ${L("L diesel", "لتر كاز")} · ${d.total.generator_hours} ${L("generator hours", "ساعة مولدة")}
        · ${L("expected", "المتوقع")} ${Math.round(d.total.fuel_cost_projected).toLocaleString("en-US")}</div>` },
    inet: { name: L("〰️ Internet quality now", "〰️ جودة الإنترنت هسه"), url: "/api/inet?hours=1", draw: (d) => `<div class="dw-row">${d.targets.map((t) => {
      const m = d.latest[t.id] || {};
      return `<div><b class="${(m.loss || 0) >= 5 ? "down" : (m.loss || 0) > 0 ? "warn" : "up"}">${m.avg ?? "-"} ms</b><small class="muted">${esc(t.name)} · ${m.loss ?? "-"}%</small></div>`; }).join("")}</div>` },
    lan: { name: L("📶 Connected devices", "📶 الأجهزة المتصلة"), url: "/api/lan", draw: (d) => `<div class="dw-row">${d.sites.map((s) => {
      const on = s.clients.filter((c) => c.online), u = on.filter((c) => c.status === "unknown").length;
      return `<div><b>${on.length}</b>${u ? ` <b class="down">⚠${u}</b>` : ""}<small class="muted">${esc(siteName(s.site))}</small></div>`; }).join("")}</div>` },
    events: { name: L("📜 Latest important device events", "📜 آخر أحداث الأجهزة المهمة"), url: "/api/events?limit=200", draw: (d) => {
      const imp = d.items.filter((e) => e.important).slice(0, 6);
      return imp.length ? `<ul class="dw-list">${imp.map((e) => `<li><span class="muted">${fmtTime(e.clock)}</span> <b>${esc(e.device)}</b> <code>${esc(e.text)}</code></li>`).join("")}</ul>`
        : `<div class="muted">${L("Nothing important", "ماكو شي مهم")}</div>`; } },
    ssl: { name: L("🔒 Next certificate / domain to expire", "🔒 أقرب شهادة / نطاق ينتهي"), url: "/api/ssl", draw: (d) => {
      const rows = d.items.flatMap((s) => [[s.cert_days, s.host, "SSL"], [s.domain_days, s.domain, L("domain", "نطاق")]]).filter((x) => x[0] != null)
        .sort((a, b) => a[0] - b[0]).slice(0, 4);
      return `<ul class="dw-list">${rows.map(([days, h, k]) => `<li><b class="${days <= 7 ? "down" : days <= 30 ? "warn" : "up"}">${days} ${L("days", "يوم")}</b> · ${esc(h)} <span class="muted">(${k})</span></li>`).join("")}</ul>`; } },
    mttr: { name: L("⏱️ MTTA / MTTR (30 days)", "⏱️ MTTA / MTTR (30 يوم)"), url: "/api/mttr?days=30", draw: (d) => `<div class="dw-row">
      <div><b>${d.all.mtta != null ? fmtDuration(d.all.mtta) : "-"}</b><small class="muted">MTTA · ${L("to acknowledge", "للاستلام")}</small></div>
      <div><b>${d.all.mttr != null ? fmtDuration(d.all.mttr) : "-"}</b><small class="muted">MTTR · ${L("to repair", "للإصلاح")}</small></div>
      <div><b>${d.all.count}</b><small class="muted">${L("problems", "مشكلة")}</small></div></div>` },
    incidents: { name: L("🗂️ Incidents", "🗂️ الحوادث"), url: "/api/incidents", draw: (d) => `<div class="dw-row">
      <div><b class="down">${d.filter((i) => i.state === "open" || i.state === "investigating").length}</b><small class="muted">${L("open", "مفتوحة")}</small></div>
      <div><b class="warn">${d.filter((i) => i.state === "resolved").length}</b><small class="muted">${L("need a report", "تحتاج تقرير")}</small></div>
      <div><b class="up">${d.filter((i) => i.state === "closed").length}</b><small class="muted">${L("closed", "مغلقة")}</small></div></div>` },
  };
  let layout = { order: [], hidden: [], half: [], widgets: [] }, editing = false, loaded = false;
  const widgetAt = {};

  function keyOf(el) {
    if (el.dataset.dash) return el.dataset.dash;
    const k = el.id === "summary" ? "summary" : el.id === "ai-predict" ? "predict" : el.querySelector("#devices-body") ? "devices"
      : el.querySelector("#problems-body") ? "problems" : el.id ? "id:" + el.id : null;
    if (k) el.dataset.dash = k;
    return k;
  }
  const cards = () => [...tab.children].filter((el) => el.id !== "dash-bar" && keyOf(el));
  const label = (k) => BUILT_IN[k] || (WIDGETS[k.slice(2)] || {}).name || k.replace(/^id:/, "");

  function ensureWidgets() {
    layout.widgets.forEach((w) => {
      if (!WIDGETS[w] || tab.querySelector(`[data-dash="w:${w}"]`)) return;
      const p = document.createElement("div");
      p.className = "panel dash-widget";
      p.dataset.dash = "w:" + w;
      p.innerHTML = `<h2>${WIDGETS[w].name}</h2><div class="dw-body muted">…</div>`;
      tab.append(p);
      widgetAt[w] = 0;
    });
    tab.querySelectorAll(".dash-widget").forEach((p) => { if (!layout.widgets.includes(p.dataset.dash.slice(2))) p.remove(); });
  }

  async function refreshWidget(w) {
    widgetAt[w] = Date.now();
    const p = tab.querySelector(`[data-dash="w:${w}"] .dw-body`);
    try {
      const d = await fetch(WIDGETS[w].url).then((r) => r.json());
      if (p) { p.classList.remove("muted"); p.innerHTML = WIDGETS[w].draw(d); }
    } catch (e) {}
  }

  function apply() {
    tab.classList.add("dash-flex");
    tab.classList.toggle("dash-edit", editing);
    ensureWidgets();
    const all = cards(), keys = all.map(keyOf);
    const order = layout.order.filter((k) => keys.includes(k)).concat(keys.filter((k) => !layout.order.includes(k)));
    all.forEach((el) => {
      const k = keyOf(el);
      el.style.order = String(order.indexOf(k) + 1);
      el.classList.toggle("dash-half", layout.half.includes(k));
      el.classList.toggle("dash-hidden", layout.hidden.includes(k));
      el.draggable = editing;
      let tools = el.querySelector(":scope > .dash-tools");
      if (editing && !tools) {
        el.insertAdjacentHTML("afterbegin", `<div class="dash-tools"><span class="dash-grip" title="${L("Drag to move", "اسحب للتحريك")}">⠿ ${esc(label(k))}</span>
          <button class="icon-btn" data-dash-half title="${L("Half / full width", "نص / عرض كامل")}">⬌</button>
          <button class="icon-btn" data-dash-hide title="${L("Hide / show", "إخفاء / إظهار")}">👁</button>
          ${k.startsWith("w:") ? `<button class="icon-btn" data-dash-del title="${L("Remove card", "حذف البطاقة")}">✕</button>` : ""}</div>`);
      } else if (!editing && tools) tools.remove();
    });
    drawBar();
  }

  function drawBar() {
    let bar = $("dash-bar");
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "dash-bar";
      tab.prepend(bar);
    }
    bar.style.order = "0";
    const missing = Object.keys(WIDGETS).filter((w) => !layout.widgets.includes(w));
    const html = editing
      ? `<b>✏️ ${L("Drag the cards, ⬌ half width, 👁 hide", "اسحب البطاقات، ⬌ نص عرض، 👁 إخفاء")}</b>
        ${missing.length ? `<select id="dash-add"><option value="">+ ${L("Add a card…", "إضافة بطاقة…")}</option>${missing.map((w) => `<option value="${w}">${WIDGETS[w].name}</option>`).join("")}</select>` : ""}
        <button class="btn secondary sm" data-dash-reset>↺ ${L("Reset to default", "إرجاع الافتراضي")}</button>
        <button class="btn sm" data-dash-done>✓ ${L("Done", "تم")}</button>`
      : `<button class="btn secondary sm" data-dash-edit>✏️ ${L("Customize dashboard", "تخصيص لوحة التحكم")}</button>`;
    if (bar.dataset.html !== html) { bar.innerHTML = html; bar.dataset.html = html; }
  }

  const save = () => post("/api/dashboard", { layout });
  const toggle = (list, k) => (list.includes(k) ? list.splice(list.indexOf(k), 1) : list.push(k));

  tab.addEventListener("click", async (e) => {
    const card = e.target.closest("[data-dash]");
    const k = card && card.dataset.dash;
    if (e.target.closest("[data-dash-edit]")) { editing = true; apply(); }
    if (e.target.closest("[data-dash-done]")) { editing = false; apply(); save(); }
    if (e.target.closest("[data-dash-reset]")) {
      if (!confirm(L("Go back to the normal dashboard?", "ترجع للوحة التحكم الطبيعية؟"))) return;
      layout = { order: [], hidden: [], half: [], widgets: [] };
      await post("/api/dashboard", { reset: true });
      apply();
    }
    if (!k) return;
    if (e.target.closest("[data-dash-half]")) { toggle(layout.half, k); apply(); }
    if (e.target.closest("[data-dash-hide]")) { toggle(layout.hidden, k); apply(); }
    if (e.target.closest("[data-dash-del]")) { layout.widgets = layout.widgets.filter((w) => "w:" + w !== k); apply(); }
  }, true);
  tab.addEventListener("change", (e) => {
    if (e.target.id === "dash-add" && e.target.value) { layout.widgets.push(e.target.value); apply(); refreshWidget(e.target.value); }
  });

  // drag and drop (edit mode)
  let dragKey = null;
  tab.addEventListener("dragstart", (e) => {
    const c = e.target.closest && e.target.closest("[data-dash]");
    if (!editing || !c) return;
    dragKey = c.dataset.dash;
    c.classList.add("dash-dragging");
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", dragKey);
  });
  tab.addEventListener("dragover", (e) => { if (editing && dragKey) e.preventDefault(); });
  tab.addEventListener("drop", (e) => {
    const c = e.target.closest("[data-dash]");
    if (!editing || !dragKey || !c || c.dataset.dash === dragKey) return;
    e.preventDefault();
    const keys = cards().sort((a, b) => a.style.order - b.style.order).map((el) => el.dataset.dash);
    keys.splice(keys.indexOf(dragKey), 1);
    const r = c.getBoundingClientRect(), after = e.clientY > r.top + r.height / 2;
    keys.splice(keys.indexOf(c.dataset.dash) + (after ? 1 : 0), 0, dragKey);
    layout.order = keys;
    apply();
  });
  tab.addEventListener("dragend", () => { dragKey = null; tab.querySelectorAll(".dash-dragging").forEach((x) => x.classList.remove("dash-dragging")); });

  fetch("/api/dashboard").then((r) => r.json()).then((d) => {
    if (d && Array.isArray(d.order)) layout = { order: d.order, hidden: d.hidden || [], half: d.half || [], widgets: d.widgets || [] };
    loaded = true;
    apply();
  }).catch(() => { loaded = true; apply(); });

  setInterval(() => {
    if (!loaded) return;
    apply();          // cards added later by other parts (e.g. failure prediction) get their place too
    if (typeof currentTab !== "undefined" && currentTab === "dashboard")
      layout.widgets.forEach((w) => { if (WIDGETS[w] && Date.now() - (widgetAt[w] || 0) > 30000) refreshWidget(w); });
  }, 1500);
})();
