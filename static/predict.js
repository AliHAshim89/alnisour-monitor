// Failure prediction card (Dashboard), risk highlights on the network map, and the field technician who walks
// to a cut cable / failed device, repairs it and walks back. Data: /api/risk, status.risks, status.technicians.

const AR_ON = () => typeof LANG !== "undefined" && LANG === "ar";
const L = (en, ar) => (AR_ON() ? ar : en);
const pr = { items: [], updated: null, loaded: 0, open: {}, skew: 0, raf: 0, lastText: 0 };
const LEVEL = { critical: ["Critical", "حرج"], high: ["High", "عالي"], medium: ["Medium", "متوسط"], low: ["Low", "منخفض"] };
const levelText = (l) => L(...LEVEL[l]);
const mmss = (s) => { s = Math.max(0, Math.ceil(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const srvNow = () => Date.now() / 1000 + pr.skew;

// ---------------------------------------------------------------- Dashboard card

async function loadRisk(force) {
  if (!force && Date.now() - pr.loaded < 20000) return;
  pr.loaded = Date.now();
  const r = await fetch("/api/risk").then((r) => r.json()).catch(() => null);
  if (r && r.items) { pr.items = r.items; pr.updated = r.updated; drawRiskCard(); }
}

function ensureCard() {
  let card = $("ai-predict");
  if (!card) {
    card = document.createElement("div");
    card.id = "ai-predict";
    card.className = "panel ai-pred";
    $("summary").after(card);
    card.addEventListener("click", onCardClick);
  }
  return card;
}

function gauge(risk, level, size = 64) {
  const r = size / 2 - 6, c = 2 * Math.PI * r;
  return `<svg class="pr-gauge lv-${level}" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true">
    <circle cx="${size / 2}" cy="${size / 2}" r="${r}" class="pr-g-bg"/>
    <circle cx="${size / 2}" cy="${size / 2}" r="${r}" class="pr-g-fg" stroke-dasharray="${(c * risk / 100).toFixed(1)} ${c.toFixed(1)}"
      transform="rotate(-90 ${size / 2} ${size / 2})"/>
    <text x="50%" y="52%" dominant-baseline="middle" text-anchor="middle" class="pr-g-txt">${risk}%</text></svg>`;
}

function spark(s, level) {
  if (!s || !s.points || s.points.length < 2) return "";
  const W = 260, H = 70, P = 6;
  const pts = s.points.concat(s.projection ? [s.projection[1]] : []);
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]).concat(s.limit != null ? [s.limit] : []);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const X = (x) => P + (x - x0) / (x1 - x0 || 1) * (W - 2 * P), Y = (y) => H - P - (y - y0) / (y1 - y0 || 1) * (H - 2 * P);
  let body;
  if (s.bars) {
    const bw = (W - 2 * P) / s.points.length - 2;
    body = s.points.map((p) => `<rect x="${(X(p[0]) - bw / 2).toFixed(1)}" y="${Y(p[1]).toFixed(1)}" width="${bw.toFixed(1)}"
      height="${(H - P - Y(p[1])).toFixed(1)}" class="pr-bar"/>`).join("");
  } else {
    const line = s.points.map((p, i) => `${i ? "L" : "M"}${X(p[0]).toFixed(1)} ${Y(p[1]).toFixed(1)}`).join(" ");
    body = `<path d="${line}" class="pr-line"/>`;
    if (s.projection) {
      const [a, b] = s.projection;
      body += `<path d="M${X(a[0]).toFixed(1)} ${Y(a[1]).toFixed(1)} L${X(b[0]).toFixed(1)} ${Y(b[1]).toFixed(1)}" class="pr-proj"/>
        <circle cx="${X(b[0]).toFixed(1)}" cy="${Y(b[1]).toFixed(1)}" r="4" class="pr-fail"/>`;
    }
    if (s.limit != null) body = `<line x1="${P}" x2="${W - P}" y1="${Y(s.limit).toFixed(1)}" y2="${Y(s.limit).toFixed(1)}" class="pr-limit"/>` + body;
  }
  const cap = s.bars ? L("drops per 4 h, last 2 days", "الانقطاعات كل 4 ساعات، آخر يومين")
    : L(`last 2 days · dashed = forecast · red line = alarm limit (${s.limit} ${s.unit})`,
        `آخر يومين · المتقطع = التوقع · الخط الأحمر = حد الإنذار (${s.limit} ${s.unit})`);
  return `<div class="pr-spark lv-${level}"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${body}</svg>
    <div class="pr-cap">${esc(cap)}</div></div>`;
}

function drawRiskCard() {
  if (!$("summary")) return;
  const card = ensureCard(), list = pr.items.filter((i) => i.risk >= 25);
  const healthy = pr.items.length - list.length;
  const count = (lv) => list.filter((i) => i.level === lv).length;
  const when = pr.updated ? new Date(pr.updated * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
  const admin = typeof me !== "undefined" && me.role === "admin";
  const busy = new Set(((status && status.technicians) || { jobs: [] }).jobs.filter((j) => j.state !== "done").map((j) => j.device));
  const rows = list.map((i) => {
    const open = pr.open[i.device] ?? i === list[0];
    return `<div class="pr-item lv-${i.level} ${open ? "open" : ""}" data-dev="${esc(i.device)}">
      <div class="pr-row" data-toggle="${esc(i.device)}">
        ${gauge(i.risk, i.level)}
        <div class="pr-main">
          <div class="pr-head">${esc(L(i.headline_en, i.headline_ar))}</div>
          <div class="pr-meta">
            <span class="pr-pill lv-${i.level}">${levelText(i.level)}</span>
            ${i.eta_hours != null ? `<span class="pr-pill eta">⏱ ${esc(L("within " + i.eta_en, "خلال " + i.eta_ar))}</span>` : ""}
            <span class="pr-pill">📍 ${esc(siteName(i.site))}</span>
            <span class="pr-conf">${L("Confidence", "الثقة")} ${i.confidence}%</span>
          </div>
        </div>
        <span class="pr-chev">▾</span>
      </div>
      <div class="pr-body">
        <div class="pr-why">
          <div class="pr-sub">${L("Why the system thinks so", "ليش النظام يتوقع هذا")}</div>
          ${i.reasons.map((r) => `<div class="pr-reason"><span class="pr-w"><i style="width:${Math.min(100, r.weight)}%"></i></span>
            <span>${esc(L(r.en, r.ar))}</span></div>`).join("")}
          <div class="pr-fix">🛠️ ${esc(L(i.fix_en, i.fix_ar))}</div>
          <div class="pr-actions">
            <button class="btn secondary" data-map="${esc(i.site)}">🗺️ ${L("Show on map", "اعرض على الخريطة")}</button>
            ${admin ? `<button class="btn" data-prevent="${esc(i.device)}" ${busy.has(i.device) ? "disabled" : ""}>👷 ${busy.has(i.device)
              ? L("Technician on the way", "الفني بالطريق") : L("Send technician (prevent it)", "أرسل فني (وقاية)")}</button>` : ""}
          </div>
        </div>
        ${spark(i.spark, i.level)}
      </div>
    </div>`;
  }).join("");
  card.innerHTML = `<div class="panel-head pr-top">
      <div><h2>🔮 ${L("AI failure prediction", "التنبؤ الذكي بالأعطال")}</h2>
        <div class="muted pr-note">${L("Learns each device's normal behaviour from its last 2 days and compares it with similar devices",
          "يتعلم السلوك الطبيعي لكل جهاز من آخر يومين ويقارنه بالأجهزة المشابهة")}${when ? " · " + L("updated", "آخر تحديث") + " " + when : ""}</div></div>
      <div class="pr-counts">
        ${count("critical") ? `<span class="pr-pill lv-critical">${count("critical")} ${levelText("critical")}</span>` : ""}
        ${count("high") ? `<span class="pr-pill lv-high">${count("high")} ${levelText("high")}</span>` : ""}
        ${count("medium") ? `<span class="pr-pill lv-medium">${count("medium")} ${levelText("medium")}</span>` : ""}
        <span class="pr-pill ok">✅ ${healthy} ${L("healthy", "سليم")}</span>
      </div></div>
    ${rows || `<div class="pr-empty">✅ ${L("No device shows warning signs. Nothing is expected to fail in the next days.",
      "ما اكو جهاز عليه علامات خطر. ما متوقع أي عطل بالأيام الجاية.")}</div>`}`;
}

async function onCardClick(e) {
  const tog = e.target.closest("[data-toggle]");
  if (tog && !e.target.closest("button")) {
    const id = tog.dataset.toggle, item = tog.closest(".pr-item");
    pr.open[id] = !item.classList.contains("open");
    item.classList.toggle("open", pr.open[id]);
    return;
  }
  const map = e.target.closest("[data-map]");
  if (map) return goMap(map.dataset.map);
  const prev = e.target.closest("[data-prevent]");
  if (prev) {
    prev.disabled = true;
    const r = await sendTech("risk:" + prev.dataset.prevent);
    if (r.ok) goMap(r.job.site);
  }
}

function goMap(site) {
  mapSiteWanted = site;
  if (typeof nb !== "undefined") nb.sig = "";
  document.querySelector('#tabs [data-tab="map"]').click();
}

async function sendTech(target) {
  const r = await fetch("/api/technician", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ target }) }).then((r) => r.json()).catch(() => ({ ok: false }));
  if (!r.ok) alert("⚠️ " + (r.error || L("Could not send the technician", "ما گدرت أرسل الفني")));
  await refresh();
  return r;
}

// ---------------------------------------------------------------- map: risk highlights

function mapSvg() {
  return $("map-box") && $("map-box").querySelector("svg.nb-map");
}

function nodeXY(svg, id) {
  const g = svg.querySelector(`.node[data-id="${CSS.escape(id)}"]`);
  const m = g && /translate\(([-\d.]+)[ ,]+([-\d.]+)\)/.exec(g.getAttribute("transform"));
  return m ? [+m[1], +m[2]] : null;
}

function cableXY(svg, id) {
  const p = svg.querySelector(`#cp-${CSS.escape(id)}`);
  const m = p && /M\s*([-\d.]+)[ ,]+([-\d.]+)\s*L\s*([-\d.]+)[ ,]+([-\d.]+)/.exec(p.getAttribute("d"));
  return m ? [[+m[1], +m[2]], [+m[3], +m[4]]] : null;
}

function svgEl(tag, attrs = {}, html) {
  const e = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (html != null) e.innerHTML = html;
  return e;
}

function decorateMap() {
  const svg = mapSvg();
  if (!svg || !status) return;
  const site = typeof nb !== "undefined" ? nb.site : null;
  const sig = JSON.stringify([site, LANG, (status.risks || []).filter((r) => r.site === site)
    .map((r) => [r.device, r.risk, r.level, r.eta_hours != null && Math.round(r.eta_hours)])]);
  if (svg.querySelector(".pr-layer") && svg.dataset.prSig === sig) return ensureTechLayer(svg);
  svg.dataset.prSig = sig;
  svg.querySelectorAll(".pr-mark").forEach((x) => x.remove());
  const layer = svgEl("g", { class: "pr-mark pr-layer" });
  (status.risks || []).filter((r) => r.site === site && r.risk >= 25).forEach((r) => {
    const label = `🔮 ${r.risk}%` + (r.eta_hours != null ? " · " + (AR_ON() ? etaShortAr(r.eta_hours) : etaShort(r.eta_hours)) : "");
    let at = null;
    const cab = r.cable && cableXY(svg, r.cable);
    if (cab) {
      const g = svg.querySelector(`[data-cable="${CSS.escape(r.cable)}"]`);
      if (g) g.classList.add("at-risk", "lv-" + r.level);
      const n = perp(cab);
      at = [(cab[0][0] + cab[1][0]) / 2 - n[0] * 62, (cab[0][1] + cab[1][1]) / 2 - n[1] * 30];
    } else {
      const xy = nodeXY(svg, r.device);
      if (!xy) return;
      const n = svg.querySelector(`.node[data-id="${CSS.escape(r.device)}"]`);
      n.classList.add("at-risk", "lv-" + r.level);
      at = [xy[0], xy[1] - 48];
    }
    const w = label.length * 7 + 18;
    const b = svgEl("g", { class: `pr-badge lv-${r.level}`, transform: `translate(${at[0]},${at[1]})` });
    b.append(svgEl("title", {}, esc(L(r.headline_en, r.headline_ar))));
    b.append(svgEl("rect", { x: -w / 2, y: -12, width: w, height: 24, rx: 12 }));
    b.append(svgEl("text", { y: 5, "text-anchor": "middle" }, esc(label)));
    b.addEventListener("click", () => { document.querySelector('#tabs [data-tab="dashboard"]').click(); });
    layer.append(b);
  });
  svg.append(layer);
  ensureTechLayer(svg);
}

const etaShort = (h) => (h < 1 ? "<1h" : h < 36 ? Math.round(h) + "h" : Math.round(h / 24) + "d");
const etaShortAr = (h) => (h < 1 ? "<1س" : h < 36 ? Math.round(h) + "س" : Math.round(h / 24) + "ي");

function decorateOverview() {
  if (!status) return;
  document.querySelectorAll(".nb-site-card[data-site]").forEach((c) => {
    if (c.querySelector(".pr-chip")) return;
    const r = (status.risks || []).filter((x) => x.site === c.dataset.site).sort((a, b) => b.risk - a.risk)[0];
    const j = ((status.technicians || {}).jobs || []).find((x) => x.site === c.dataset.site && x.state !== "done");
    const foot = c.querySelector(".nb-site-foot");
    if (r && foot) foot.insertAdjacentHTML("beforeend", `<span class="pr-chip lv-${r.level}" title="${esc(L(r.headline_en, r.headline_ar))}">🔮 ${r.risk}%</span>`);
    if (j && foot) foot.insertAdjacentHTML("beforeend", `<span class="pr-chip tech">👷</span>`);
  });
}

// ---------------------------------------------------------------- the technician

const VAN = `<g class="tc-van-body">
  <g class="tc-ladder"><rect x="-29" y="-20" width="2" height="8" class="tc-rack"/><rect x="-3" y="-20" width="2" height="8" class="tc-rack"/>
    <rect x="-35" y="-23" width="44" height="1.6" class="tc-rail"/><rect x="-35" y="-19.6" width="44" height="1.6" class="tc-rail"/>
    <path d="M-32 -22v3M-27 -22v3M-22 -22v3M-17 -22v3M-12 -22v3M-7 -22v3M-2 -22v3M3 -22v3M8 -22v3" class="tc-rung"/></g>
  <rect x="-24" y="-16" width="9" height="5" rx="1" class="tc-bedbox"/><path d="M-11 -11 l2.5 -6 l2.5 6 z" class="tc-cone"/>
  <path d="M-32 -12 H3 V0 H-32 z" class="tc-van-box"/>
  <path d="M2 0 V-22 h12 l8 9 h6 q2 0 2 2 V0 z" class="tc-van-box"/>
  <path d="M5 -20 h8 l6.5 7 H5 z" class="tc-van-win"/>
  <rect x="-32" y="-8" width="35" height="2.2" class="tc-van-stripe"/><rect x="3" y="-8" width="27" height="2.2" class="tc-van-stripe"/>
  <rect x="-32" y="-2.5" width="62" height="3" class="tc-sill"/>
  <rect x="27.5" y="-11" width="2.5" height="2.5" rx=".6" class="tc-head"/><rect x="-32.5" y="-11" width="2" height="3" class="tc-tail"/>
  <rect x="5" y="-25.5" width="9" height="3.5" rx="1.5" class="tc-beacon"/>
  <circle cx="-18" cy="3" r="5" class="tc-wheel"/><circle cx="20" cy="3" r="5" class="tc-wheel"/>
  <circle cx="-18" cy="3" r="2" class="tc-hub"/><circle cx="20" cy="3" r="2" class="tc-hub"/></g>`;

// a technician in orange coveralls with reflective stripes, yellow hard hat and a tool box
const WORKER = `<ellipse cx="0" cy="1" rx="11" ry="3" class="tc-shadow"/>
  <g class="tc-fig">
    <g class="tc-leg tc-leg-b"><rect x="-4.5" y="-17" width="5" height="17" rx="2" class="tc-suit-d"/><rect x="-5.5" y="-2" width="7" height="3" rx="1.5" class="tc-boot"/></g>
    <g class="tc-leg tc-leg-f"><rect x="-0.5" y="-17" width="5" height="17" rx="2" class="tc-suit"/><rect x="-1" y="-2" width="7" height="3" rx="1.5" class="tc-boot"/></g>
    <g class="tc-arm tc-arm-b"><rect x="-2.5" y="-31" width="4.5" height="14" rx="2" class="tc-suit-d"/></g>
    <rect x="-7" y="-33" width="14" height="18" rx="4" class="tc-suit"/>
    <rect x="-7" y="-23" width="14" height="2" class="tc-reflect"/><rect x="-7" y="-19" width="14" height="2" class="tc-reflect"/>
    <rect x="1" y="-31" width="4" height="4" rx="1" class="tc-pocket"/>
    <circle cx="0" cy="-38" r="5.5" class="tc-skin"/>
    <path d="M-6.5 -39 a6.5 6.5 0 0 1 13 0 z" class="tc-hat"/><rect x="-8" y="-40" width="16" height="2.2" rx="1" class="tc-hat"/>
    <g class="tc-arm tc-arm-f"><rect x="-2" y="-31" width="4.5" height="14" rx="2" class="tc-suit"/>
      <g class="tc-box"><rect x="-4" y="-18" width="11" height="7" rx="1.5" class="tc-toolbox"/><path d="M-1 -18 v-2 h5 v2" class="tc-handle"/></g>
      <g class="tc-wrench"><path d="M0 -17 l9 -9" class="tc-wrench-bar"/><circle cx="10" cy="-27" r="3" class="tc-wrench-head"/></g>
    </g>
  </g>`;

function ensureTechLayer(svg) {
  let layer = svg.querySelector(".tc-layer");
  if (!layer) { layer = svgEl("g", { class: "tc-layer" }); svg.append(layer); }
  else svg.append(layer);             // keep it on top
  return layer;
}

function depot() { return [70, 560]; }

function along(pts, f) {
  const segs = [];
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    segs.push(d);
    total += d;
  }
  let need = Math.max(0, Math.min(1, f)) * total;
  for (let i = 0; i < segs.length; i++) {
    if (need <= segs[i] || i === segs.length - 1) {
      const k = segs[i] ? Math.min(1, need / segs[i]) : 1;
      const a = pts[i], b = pts[i + 1];
      return { x: a[0] + (b[0] - a[0]) * k, y: a[1] + (b[1] - a[1]) * k, dir: b[0] >= a[0] ? 1 : -1 };
    }
    need -= segs[i];
  }
  const z = pts[pts.length - 1];
  return { x: z[0], y: z[1], dir: 1 };
}

function jobRoute(svg, j) {
  const cab = j.cable && cableXY(svg, j.cable);
  const start = depot();
  if (cab) {
    const a = cab[0], b = cab[1];
    const near = Math.hypot(a[0] - start[0], a[1] - start[1]) <= Math.hypot(b[0] - start[0], b[1] - start[1]) ? a : b;
    const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], n = perp(cab);
    const stand = [mid[0] + n[0] * 26, mid[1] + n[1] * 26 - 4];      // beside the cable, not on it
    return { pts: [start, [near[0], near[1] + 34], near, stand], spot: mid, stand };
  }
  const xy = nodeXY(svg, j.device);
  if (!xy) return null;
  const spot = [xy[0] - 40, xy[1] + 18];
  return { pts: [start, [spot[0], start[1] - 10], spot], spot, stand: [spot[0] - 14, spot[1] + 22] };
}

// unit vector across the cable, pointing right (the technician stands there, the risk badge on the other side)
function perp([[x1, y1], [x2, y2]]) {
  let nx = -(y2 - y1), ny = x2 - x1;
  const len = Math.hypot(nx, ny) || 1;
  if (nx < 0 || (nx === 0 && ny < 0)) { nx = -nx; ny = -ny; }
  return [nx / len, ny / len];
}

function techFrame() {
  pr.raf = 0;
  const T = status && status.technicians;
  const svg = currentTab === "map" ? mapSvg() : null;
  const now = srvNow();
  if (svg && T) {
    const layer = ensureTechLayer(svg), site = nb.site;
    const live = new Set();
    for (const j of T.jobs.filter((j) => j.site === site)) {
      const route = jobRoute(svg, j);
      if (!route) continue;
      live.add(j.id);
      let g = layer.querySelector(`[data-job="${j.id}"]`);
      if (!g) {
        g = svgEl("g", { class: "tc-job", "data-job": j.id });
        g.innerHTML = `<g class="tc-van" transform="translate(-100,0)">${VAN}</g>
          <g class="tc-work"><circle r="17" class="tc-ring-bg"/><circle r="17" class="tc-ring" transform="rotate(-90)"/>
            <g class="tc-sparks"><circle r="1.6" cx="-6" cy="-8"/><circle r="1.3" cx="7" cy="-11"/><circle r="1.8" cx="3" cy="-4"/><circle r="1.2" cx="-9" cy="-2"/></g></g>
          <g class="tc-man"><g class="tc-flip">${WORKER}</g></g>
          <g class="tc-bubble"><rect rx="9" height="20" y="-66"/><text y="-52" text-anchor="middle"></text></g>
          <g class="tc-done"><circle r="22"/><text y="7" text-anchor="middle">✓</text></g>`;
        layer.append(g);
      }
      drawJob(g, j, route, now);
    }
    layer.querySelectorAll(".tc-job").forEach((g) => { if (!live.has(g.dataset.job)) g.remove(); });
  }
  if (Date.now() - pr.lastText > 900) { pr.lastText = Date.now(); drawTechPanel(); }
  const active = T && (T.jobs.length || T.waiting.length);
  if (active && (currentTab === "map" || currentTab === "dashboard")) pr.raf = requestAnimationFrame(techFrame);
}

function drawJob(g, j, route, now) {
  const [dx, dy] = depot(), man = g.querySelector(".tc-man"), van = g.querySelector(".tc-van");
  const travel = j.arrive - j.created, driveIn = Math.min(4, travel * 0.2);
  let phase, p = { x: dx + 26, y: dy, dir: 1 }, vanX = dx, showMan = true, text = "", prog = 0;
  if (j.state !== "done" && now < j.created + driveIn) {             // van drives in
    phase = "drive";
    vanX = -60 + (dx + 60) * ((now - j.created) / driveIn);
    showMan = false;
    text = L("👷 Technician on the way", "👷 الفني بالطريق");
  } else if (j.state !== "done" && now < j.arrive) {                  // walks along the cable
    phase = "walk";
    p = along([[dx + 26, dy]].concat(route.pts.slice(1)), (now - j.created - driveIn) / (travel - driveIn));
    text = L(`👷 Arriving in ${mmss(j.arrive - now)}`, `👷 يوصل خلال ${mmss(j.arrive - now)}`);
  } else if (j.state !== "done") {                                     // repairs
    phase = now < j.done_at ? "work" : "test";
    p = { x: route.stand[0], y: route.stand[1], dir: -1 };
    prog = Math.min(1, (now - j.arrive) / (j.done_at - j.arrive));
    text = phase === "work" ? L(`🔧 Repairing ${Math.round(prog * 100)}%`, `🔧 يصلّح ${Math.round(prog * 100)}%`)
      : L("📶 Testing the link…", "📶 يفحص الخط…");
  } else {                                                             // fixed: walks back and drives away
    const t = now - (j.finished || now);
    const back = [route.stand].concat(route.pts.slice(1, -1).reverse(), [[dx + 26, dy]]);
    if (t < 2.5) { phase = "done"; p = { x: route.stand[0], y: route.stand[1], dir: -1 }; text = L("✅ Fixed!", "✅ تصلّح!"); }
    else if (t < 12) { phase = "walk"; p = along(back, (t - 2.5) / 9.5); text = L("✅ Job done", "✅ خلص الشغل"); }
    else { phase = "leave"; showMan = false; vanX = dx - (t - 12) * 45; text = ""; }
  }
  g.dataset.phase = phase;
  van.setAttribute("transform", `translate(${vanX},${dy})`);
  van.classList.toggle("moving", phase === "drive" || phase === "leave");
  man.style.display = showMan ? "" : "none";
  man.setAttribute("transform", `translate(${p.x.toFixed(1)},${p.y.toFixed(1)})`);
  man.querySelector(".tc-flip").setAttribute("transform", `scale(${p.dir < 0 ? -1 : 1},1)`);
  man.classList.toggle("walking", phase === "walk");
  man.classList.toggle("working", phase === "work" || phase === "test");
  const w = g.querySelector(".tc-work");
  w.setAttribute("transform", `translate(${route.spot[0]},${route.spot[1]})`);
  w.style.display = phase === "work" || phase === "test" ? "" : "none";
  const ring = w.querySelector(".tc-ring"), c = 2 * Math.PI * 17;
  ring.setAttribute("stroke-dasharray", `${(c * prog).toFixed(1)} ${c.toFixed(1)}`);
  const done = g.querySelector(".tc-done");
  done.setAttribute("transform", `translate(${route.spot[0]},${route.spot[1]})`);
  done.style.display = phase === "done" ? "" : "none";
  const bub = g.querySelector(".tc-bubble"), tx = bub.querySelector("text");
  bub.style.display = text && showMan ? "" : "none";
  bub.setAttribute("transform", `translate(${p.x.toFixed(1)},${p.y.toFixed(1)})`);
  if (tx.textContent !== text) {                 // change text at most when it really changes (once a second)
    tx.textContent = text;
    const r = bub.querySelector("rect"), wdt = Math.max(60, text.length * 6.6 + 16);
    r.setAttribute("width", wdt);
    r.setAttribute("x", -wdt / 2);
  }
}

// small panel above the map: who is on the way where, and the "Send technician" buttons
function drawTechPanel() {
  const T = status && status.technicians, tab = $("tab-map");
  if (!T || !tab) return;
  let box = $("tech-panel");
  if (!box) {
    box = document.createElement("div");
    box.id = "tech-panel";
    box.className = "tech-panel";
    const wrap = tab.querySelector(".nb-wrap");
    if (!wrap) return;
    wrap.before(box);
    box.addEventListener("click", onPanelClick);
  }
  const admin = typeof me !== "undefined" && me.role === "admin", now = srvNow();
  const what = (x) => ({ fiber: L("fiber cut", "قطع فايبر"), lan: L("LAN cable cut", "قطع كيبل LAN"), power: L("power cable cut", "قطع كيبل كهرباء"),
    fiber_cut: L("fiber cut", "قطع فايبر"), device_down: L("device failure", "عطل جهاز"), overheat: L("overheating", "ارتفاع حرارة"),
    worn_out: L("worn-out link failed", "الخط المتهالك تعطل"), preventive: L("preventive maintenance", "صيانة وقائية") }[x.kind] || x.kind);
  const rows = T.jobs.map((j) => {
    const st = j.state === "done" ? L("✅ fixed", "✅ تصلّح")
      : now < j.arrive ? L(`🚐 arriving in ${mmss(j.arrive - now)}`, `🚐 يوصل خلال ${mmss(j.arrive - now)}`)
      : now < j.done_at ? L(`🔧 repairing ${Math.round((now - j.arrive) / (j.done_at - j.arrive) * 100)}%`, `🔧 يصلّح ${Math.round((now - j.arrive) / (j.done_at - j.arrive) * 100)}%`)
      : L("📶 testing…", "📶 يفحص…");
    return `<button class="tp-row ${j.state}" data-site="${esc(j.site)}"><span class="tp-ic">👷</span>
      <b>${esc(siteName(j.site))}</b><span class="muted">${esc(what(j))} · ${esc(ar_names(j.label))}</span><span class="tp-st">${st}</span></button>`;
  }).concat(T.waiting.map((w) => `<div class="tp-row wait"><span class="tp-ic">⚠️</span><b>${esc(siteName(w.site))}</b>
      <span class="muted">${esc(what(w))} · ${esc(ar_names(w.label))}</span>
      <span class="tp-st">${w.auto_at ? L(`auto in ${mmss(w.auto_at - now)}`, `تلقائي خلال ${mmss(w.auto_at - now)}`) : ""}</span>
      ${admin ? `<button class="btn tp-send" data-send="${esc(w.target)}">👷 ${L("Send technician", "أرسل فني")}</button>` : ""}</div>`));
  const html = (rows.length ? rows.join("") : `<span class="muted">${L("No field work right now.", "ما اكو شغل ميداني هسه.")}</span>`) +
    (admin ? `<label class="nb-switch tp-auto"><input type="checkbox" data-auto ${T.auto ? "checked" : ""}> ${L("Send a technician automatically", "إرسال فني تلقائياً")}</label>` : "");
  box.classList.toggle("idle", !rows.length);
  if (box.dataset.html !== html) { box.innerHTML = html; box.dataset.html = html; }
}

const ar_names = (s) => (AR_ON() ? String(s || "").replace(/[A-Z][a-z-]+/g, (w) => siteName(w)) : s);

async function onPanelClick(e) {
  const send = e.target.closest("[data-send]");
  if (send) { send.disabled = true; return sendTech(send.dataset.send); }
  const auto = e.target.closest("[data-auto]");
  if (auto) {
    await fetch("/api/technician", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ auto: auto.checked }) });
    return refresh();
  }
  const row = e.target.closest(".tp-row[data-site]");
  if (row && typeof nb !== "undefined") { nb.site = row.dataset.site; nb.sig = ""; renderMap(); }
}

function kick() {
  if (status && status.technicians) pr.skew = status.technicians.now - Date.now() / 1000;
  if (!pr.raf) pr.raf = requestAnimationFrame(techFrame);
}

// ---------------------------------------------------------------- hook into the page's drawing

{
  const origDash = renderDashboard;
  renderDashboard = function () {
    origDash.apply(this, arguments);
    ensureCard();
    if (!pr.items.length && !pr.loaded) drawRiskCard();
    loadRisk();
    kick();
  };
  const origMap = renderMap;
  renderMap = async function () {
    await origMap.apply(this, arguments);
    if (typeof nb !== "undefined" && nb.site === "*") decorateOverview(); else decorateMap();
    drawTechPanel();
    kick();
  };
}
