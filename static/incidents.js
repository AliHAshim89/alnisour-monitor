// Incidents tab: every outage gets a page (timeline, related alerts), the technician writes the cause, the fix,
// the prevention and notes = the post-incident report (print / PDF / Word). Also the SSL & domain expiry panel
// on the Services tab (incidents.py, sslcheck.py).
(function () {
  const IS_AR = window.LANG === "ar";
  const L = (en, ar) => (IS_AR ? ar : en);
  const post = (url, body) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
                                           body: JSON.stringify(body || {}) }).then((r) => r.json());
  const tabOpen = (n) => typeof currentTab !== "undefined" && currentTab === n;
  const isAdmin = () => typeof me !== "undefined" && me.role === "admin";
  const SEVN = { 3: L("Average", "متوسط"), 4: L("High", "عالي"), 5: L("Disaster", "كارثي") };
  const STATE = { open: L("Open", "مفتوحة"), investigating: L("Investigating", "قيد التحقيق"), resolved: L("Resolved · report missing", "انحلت · بدون تقرير"),
                  closed: L("Closed · report written", "مغلقة · التقرير مكتوب") };
  const STATE_CLS = { open: "down", investigating: "warn", resolved: "warn", closed: "up" };
  const FIELDS = [["cause", L("What caused it?", "شنو سبب العطل؟")], ["impact", L("What was affected?", "شنو تأثر؟")],
                  ["fix", L("How was it fixed?", "شلون انحل؟")], ["prevention", L("How do we stop it happening again?", "شلون نمنع يتكرر؟")]];
  const trName = (s) => (window.trText ? trText(s) : s);

  let list = null, listAt = 0, filter = "all", openId = null, detail = null;
  try { filter = sessionStorage.getItem("incFilter") || "all"; } catch (e) {}

  async function loadList() {
    listAt = Date.now();
    try { list = await fetch("/api/incidents").then((r) => r.json()); } catch (e) { return; }
    if (!openId) drawList();
  }

  function drawList() {
    const box = $("incidents-page");
    if (!box || !list) return;
    const counts = { all: list.length, open: list.filter((i) => i.state === "open" || i.state === "investigating").length,
                     resolved: list.filter((i) => i.state === "resolved").length, closed: list.filter((i) => i.state === "closed").length };
    const shown = list.filter((i) => filter === "all" || i.state === filter || (filter === "open" && i.state === "investigating"));
    const now = Date.now() / 1000;
    box.innerHTML = `<div class="panel">
      <div class="panel-head"><h2>🗂️ ${L("Incidents & post-incident reports", "الحوادث وتقارير ما بعد الحادثة")}</h2>
        <div class="filter">${[["all", L("All", "الكل")], ["open", L("Open", "مفتوحة")], ["resolved", L("Need a report", "تحتاج تقرير")], ["closed", L("Closed", "مغلقة")]]
          .map(([k, n]) => `<button data-inc-filter="${k}" class="${k === filter ? "active" : ""}">${n} (${counts[k]})</button>`).join("")}</div></div>
      <p class="muted small-text">${L("Every outage (Average or worse) gets its own page. Open it, write what caused it and how it was fixed: that is the report.",
        "كل انقطاع (متوسط أو أسوأ) إله صفحة خاصة. افتحها واكتب السبب وشلون انحل: هذا هو التقرير.")}</p>
      <table><thead><tr><th>#</th><th>${L("Started", "بدأت")}</th><th>${L("Severity", "الخطورة")}</th><th>${L("Where", "وين")}</th><th>${L("What", "شنو")}</th>
        <th>${L("Duration", "المدة")}</th><th>${L("State", "الحالة")}</th><th></th></tr></thead><tbody>${
        shown.slice(0, 200).map((i) => `<tr class="inc-row" data-inc="${i.id}"><td class="muted">${i.id}</td><td>${fmtTime(i.clock)}</td>
          <td class="sev sev-${i.severity}">${SEVN[i.severity] || i.severity}</td><td>${esc(siteName(i.host))}</td><td>${esc(trName(i.name))}</td>
          <td>${fmtDuration((i.r_clock || now) - i.clock)}</td><td class="${STATE_CLS[i.state]}">${STATE[i.state] || i.state}${i.notes ? ` · 💬${i.notes}` : ""}</td>
          <td><button class="btn secondary sm" data-inc="${i.id}">${L("Open", "فتح")} ›</button></td></tr>`).join("")
        || `<tr><td colspan="8" class="empty">${L("No incidents", "ماكو حوادث")}</td></tr>`}</tbody></table></div>`;
    if (window.drawMttrStrip) drawMttrStrip();        // MTTA / MTTR + handover button (panel.js)
  }

  async function openIncident(id) {
    openId = id;
    detail = await fetch("/api/incident?id=" + id).then((r) => r.json());
    drawDetail();
    window.scrollTo(0, 0);
  }

  function drawDetail() {
    const box = $("incidents-page");
    if (!box || !detail || !detail.problem) return;
    const p = detail.problem, r = detail.report || {}, now = Date.now() / 1000;
    const state = r.state || (p.r_clock ? (FIELDS.some(([k]) => r[k]) ? "closed" : "resolved") : "open");
    const tl = [[p.clock, "🔴", L("Problem started", "بدأت المشكلة")], p.ack_clock && [p.ack_clock, "✋", L(`Acknowledged by ${p.ack_by}`, `استلمها ${p.ack_by}`)],
                ...(r.notes || []).map((n) => [n.at, "💬", `${esc(n.by)}: ${esc(n.text)}`]),
                p.r_clock && [p.r_clock, "🟢", L("Back to normal", "رجعت طبيعية")]].filter(Boolean).sort((a, b) => a[0] - b[0]);
    box.innerHTML = `<div class="site-actions"><button class="btn secondary" data-inc-back>← ${L("All incidents", "كل الحوادث")}</button>
        <button class="btn secondary" data-inc-print>🖨️ ${L("Print / PDF", "طباعة / PDF")}</button>
        <button class="btn secondary" data-inc-word>⬇ Word</button></div>
      <div class="summary">
        <div class="sum" style="border-top-color:var(--sev-${p.severity})"><div class="n" style="font-size:18px">${SEVN[p.severity] || p.severity}</div><div class="l">#${p.id} · ${esc(siteName(p.host))}</div></div>
        <div class="sum" style="border-top-color:var(--accent)"><div class="n" style="font-size:18px">${fmtDuration((p.r_clock || now) - p.clock)}</div><div class="l">${L("Duration", "المدة")}${p.r_clock ? "" : " · " + L("still open", "لسه مفتوحة")}</div></div>
        <div class="sum" style="border-top-color:var(--${STATE_CLS[state] === "up" ? "ok" : STATE_CLS[state] === "down" ? "down" : "sev-3"})"><div class="n" style="font-size:16px">${STATE[state]}</div><div class="l">${L("State", "الحالة")}</div></div>
      </div>
      <div class="panel"><h2>${esc(trName(p.name))}</h2>
        <div class="inc-tl">${tl.map(([t, ico, txt]) => `<div><span>${ico}</span><b>${fmtTime(t)}</b><span>${txt}</span></div>`).join("")}</div>
        ${detail.children.length ? `<h3 style="margin-top:12px">${L("Alerts caused by it", "التنبيهات اللي سببها")} (${detail.children.length})</h3>
          <ul class="inc-list">${detail.children.map((c) => `<li>${esc(siteName(c.host))} · ${esc(trName(c.name))}</li>`).join("")}</ul>` : ""}
        ${detail.nearby.length ? `<details><summary class="muted">${L("Other problems at the same time", "مشاكل ثانية بنفس الوقت")} (${detail.nearby.length})</summary>
          <ul class="inc-list">${detail.nearby.map((c) => `<li>${fmtTime(c.clock)} · ${esc(siteName(c.host))} · ${esc(trName(c.name))}</li>`).join("")}</ul></details>` : ""}
      </div>
      <div class="panel"><h2>📝 ${L("Post-incident report", "تقرير ما بعد الحادثة")}</h2>
        <div class="inc-form">${FIELDS.map(([k, label]) => `<label>${label}<textarea id="inc-${k}" rows="3" dir="auto">${esc(r[k] || "")}</textarea></label>`).join("")}</div>
        <div class="add-row" style="margin-top:8px"><label>${L("State", "الحالة")} <select id="inc-state">${Object.entries(STATE)
          .map(([k, n]) => `<option value="${k}" ${k === state ? "selected" : ""}>${n}</option>`).join("")}</select></label>
          <button class="btn" data-inc-save>${L("Save report", "حفظ التقرير")}</button> <span id="inc-msg"></span></div>
        ${r.updated ? `<p class="muted small-text">${L("Last edit", "آخر تعديل")}: ${esc(r.updated_by)} · ${fmtTime(r.updated)}</p>` : ""}
      </div>
      <div class="panel"><h2>💬 ${L("Notes", "الملاحظات")}</h2>
        ${(r.notes || []).map((n) => `<div class="inc-note"><b>${esc(n.by)}</b> <span class="muted small-text">${fmtTime(n.at)}</span><div dir="auto">${esc(n.text).replace(/\n/g, "<br>")}</div></div>`).join("")
          || `<p class="muted">${L("No notes yet", "ماكو ملاحظات بعد")}</p>`}
        <div class="add-row"><input type="text" id="inc-note" dir="auto" placeholder="${L("Write a note, e.g. replaced the SFP on Gi0/1", "اكتب ملاحظة، مثلاً بدلنا الـ SFP على Gi0/1")}">
          <button class="btn secondary" data-inc-note>+ ${L("Add note", "إضافة ملاحظة")}</button></div>
      </div>
      ${typeof cloudRole !== "undefined" ? "" : ""}`;
  }

  function reportHtml() {
    const p = detail.problem, r = detail.report || {};
    const row = (k, v) => `<tr><th style="text-align:start;padding:6px;border:1px solid #ccc;background:#f3f4f8;width:28%">${k}</th><td style="padding:6px;border:1px solid #ccc">${v}</td></tr>`;
    return `<html dir="${IS_AR ? "rtl" : "ltr"}"><head><meta charset="utf-8"><title>Incident #${p.id}</title></head>
      <body style="font-family:Segoe UI,Arial,sans-serif;max-width:800px;margin:20px auto;color:#111">
      <h1 style="font-size:20px">Al-Nisour Monitor · ${L("Post-incident report", "تقرير ما بعد الحادثة")} #${p.id}</h1>
      <table style="border-collapse:collapse;width:100%">
      ${row(L("Problem", "المشكلة"), esc(trName(p.name)))}${row(L("Where", "وين"), esc(siteName(p.host)))}
      ${row(L("Severity", "الخطورة"), SEVN[p.severity] || p.severity)}${row(L("Started", "بدأت"), new Date(p.clock * 1000).toLocaleString())}
      ${row(L("Resolved", "انحلت"), p.r_clock ? new Date(p.r_clock * 1000).toLocaleString() : "-")}
      ${row(L("Duration", "المدة"), fmtDuration((p.r_clock || Date.now() / 1000) - p.clock))}
      ${p.ack_by ? row(L("Acknowledged by", "استلمها"), esc(p.ack_by)) : ""}
      ${FIELDS.map(([k, label]) => row(label, esc(r[k] || "").replace(/\n/g, "<br>") || "-")).join("")}
      ${detail.children.length ? row(L("Alerts caused by it", "التنبيهات اللي سببها"), detail.children.map((c) => esc(c.host + " · " + trName(c.name))).join("<br>")) : ""}
      ${(r.notes || []).length ? row(L("Notes", "الملاحظات"), r.notes.map((n) => `<b>${esc(n.by)}</b> (${new Date(n.at * 1000).toLocaleString()}): ${esc(n.text)}`).join("<br>")) : ""}
      </table><p style="color:#666;font-size:12px">${L("Written by", "كتبه")} ${esc(r.updated_by || me.username)} · ${new Date().toLocaleString()}</p></body></html>`;
  }

  async function save(extra) {
    const body = { id: openId, state: $("inc-state").value, ...extra };
    FIELDS.forEach(([k]) => (body[k] = $("inc-" + k).value));
    const r = await post("/api/incident", body);
    if (!r.ok) { $("inc-msg").innerHTML = `<span class="down">${esc(r.error)}</span>`; return; }
    detail.report = r.report;
    drawDetail();
    $("inc-msg").innerHTML = `<span class="up">${L("Saved ✓", "انحفظ ✓")}</span>`;
    loadList();
  }

  document.addEventListener("click", (e) => {
    const f = e.target.closest("[data-inc-filter]"), o = e.target.closest("[data-inc]");
    if (f) { filter = f.dataset.incFilter; try { sessionStorage.setItem("incFilter", filter); } catch (err) {} drawList(); return; }
    if (o && $("incidents-page").contains(o)) { openIncident(Number(o.dataset.inc)); return; }
    if (e.target.closest("[data-inc-back]")) { openId = null; detail = null; drawList(); loadList(); }
    if (e.target.closest("[data-inc-save]")) save({});
    if (e.target.closest("[data-inc-note]")) { const n = $("inc-note").value.trim(); if (n) save({ note: n }); }
    if (e.target.closest("[data-inc-print]")) {
      const w = window.open("", "_blank");
      w.document.write(reportHtml());
      w.document.close();
      setTimeout(() => w.print(), 300);
    }
    if (e.target.closest("[data-inc-word]")) {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob(["﻿" + reportHtml()], { type: "application/msword" }));
      a.download = `incident-${detail.problem.id}.doc`;
      a.click();
    }
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.id === "inc-note") document.querySelector("[data-inc-note]").click(); });

  // a problem row on the Dashboard can open its incident page (double-click)
  document.addEventListener("dblclick", (e) => {
    const row = e.target.closest("#problems-body tr");
    if (!row || !list) return;
    const time = row.cells[0] && row.cells[0].textContent, host = row.cells[4] && row.cells[4].textContent.replace(/^↳ /, "");
    const hit = list.find((i) => fmtTime(i.clock) === time && (i.host === host || siteName(i.host) === host));
    if (hit) { document.querySelector('#tabs [data-tab="incidents"]').click(); openIncident(hit.id); }
  });

  // ---------- SSL & domain expiry (Services tab) ----------

  let ssl = null, sslAt = 0;
  async function loadSsl() {
    sslAt = Date.now();
    try { ssl = await fetch("/api/ssl").then((r) => r.json()); } catch (e) { return; }
    drawSsl();
  }
  const daysCell = (d, err) => d == null ? `<span class="muted">${esc(err || "-")}</span>`
    : `<b class="${d <= 7 ? "down" : d <= ssl.warn_days ? "warn" : "up"}">${d < 0 ? L(`expired ${-d} d ago`, `انتهت قبل ${-d} يوم`) : L(`${d} days`, `${d} يوم`)}</b>`;
  function drawSsl() {
    if (!tabOpen("services") || !ssl) return;
    let p = $("ssl-panel");
    if (!p) {
      p = document.createElement("div");
      p.className = "panel";
      p.id = "ssl-panel";
      $("tab-services").append(p);
    }
    if (p.contains(document.activeElement) && document.activeElement.tagName === "INPUT") return;
    p.innerHTML = `<div class="panel-head"><h2>🔒 ${L("SSL certificates & domain names", "شهادات SSL وأسماء النطاقات")}</h2>
        ${isAdmin() ? `<button class="btn secondary sm" data-ssl-check>↻ ${L("Check now", "افحص هسه")}</button>` : ""}</div>
      <p class="muted small-text">${L(`Checked every 6 hours. An alert comes ${ssl.warn_days} days before a certificate or a domain runs out (urgent at 7 days).`,
        `ينفحص كل 6 ساعات. يجي تنبيه قبل ${ssl.warn_days} يوم من انتهاء الشهادة أو النطاق (عاجل قبل 7 أيام).`)}</p>
      <table><thead><tr><th>${L("Website", "الموقع")}</th><th>${L("Certificate ends in", "الشهادة تنتهي بعد")}</th><th>${L("Issued by", "صادرة من")}</th>
        <th>${L("Domain", "النطاق")}</th><th>${L("Domain ends in", "النطاق ينتهي بعد")}</th><th>${L("Checked", "انفحص")}</th><th></th></tr></thead><tbody>${
        ssl.items.map((s) => `<tr><td dir="ltr" style="text-align:start"><b>${esc(s.host)}</b></td>
          <td>${s.cert_expires ? daysCell(s.cert_days) + `<br><small class="muted">${new Date(s.cert_expires * 1000).toLocaleDateString()}</small>` : `<span class="down">${esc(s.error || L("not checked yet", "ما انفحص بعد"))}</span>`}</td>
          <td>${esc(s.issuer || "")}</td><td dir="ltr" style="text-align:start">${esc(s.domain || "")}</td>
          <td>${s.domain_expires ? daysCell(s.domain_days) + `<br><small class="muted">${new Date(s.domain_expires * 1000).toLocaleDateString()}</small>` : `<span class="muted small-text">${esc(s.domain_error ? L("registry does not publish it", "السجل ما ينشره") : "-")}</span>`}</td>
          <td class="muted">${s.checked ? fmtTime(s.checked) : ""}</td>
          <td>${isAdmin() ? `<button class="icon-btn" data-ssl-del="${esc(s.host)}" title="${L("Remove", "حذف")}">✕</button>` : ""}</td></tr>`).join("")}</tbody></table>
      ${isAdmin() ? `<div class="add-row" style="margin-top:10px"><input type="text" id="ssl-host" placeholder="example.com" dir="ltr">
        <button class="btn secondary" data-ssl-add>+ ${L("Watch", "مراقبة")}</button> <span id="ssl-msg"></span></div>` : ""}`;
  }
  document.addEventListener("click", async (e) => {
    if (e.target.closest("[data-ssl-add]")) {
      const r = await post("/api/ssl", { action: "add", host: $("ssl-host").value });
      $("ssl-msg").innerHTML = r.ok ? `<span class="up">${L("Added, checking…", "انضاف، دا ينفحص…")}</span>` : `<span class="down">${esc(t(r.error))}</span>`;
      if (r.ok) { $("ssl-host").value = ""; setTimeout(loadSsl, 4000); }
    }
    const del = e.target.closest("[data-ssl-del]");
    if (del && confirm(L(`Stop watching ${del.dataset.sslDel}?`, `توقف مراقبة ${del.dataset.sslDel}؟`))) {
      await post("/api/ssl", { action: "remove", host: del.dataset.sslDel });
      loadSsl();
    }
    if (e.target.closest("[data-ssl-check]")) { await post("/api/ssl/check"); setTimeout(loadSsl, 6000); }
  });

  setInterval(() => {
    if (tabOpen("incidents") && !openId && Date.now() - listAt > 10000) loadList();
    if (!list && Date.now() - listAt > 30000) loadList();          // for the double-click on the Dashboard
    if (tabOpen("services") && (Date.now() - sslAt > 60000 || !$("ssl-panel"))) {
      if (Date.now() - sslAt > 3000) loadSsl(); else drawSsl();
    }
  }, 1000);
})();
