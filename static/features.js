// Extra features: login info, sound alerts, power hours, history charts, network map.
// Uses the helpers from app.js ($, esc, status, devices, devName, ...).

const COLORS = ["#6b7ce0", "#59db8f", "#ffa059", "#e97659", "#c38bff", "#4fd1d9", "#ffc859", "#ff7eb6"];
const svgNS = "http://www.w3.org/2000/svg";
let me = { role: "viewer" };

// ---------- install as an app (PC or phone), no extra program needed ----------

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
let installPrompt = null;
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  installPrompt = e;
  $("install-btn").classList.remove("hidden");
});
$("install-btn").addEventListener("click", async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null;
  $("install-btn").classList.add("hidden");
});

// ---------- who is logged in ----------

(async () => {
  const r = await fetch("/api/me");
  if (r.status === 401) return (location.href = "/login.html");
  me = await r.json();
  $("user-name").innerHTML = `<b>${esc(me.username)}</b><small>${t(me.role === "admin" ? "Administrator" : "Viewer")}</small>`;
  $("user-avatar").textContent = (me.username || "?").charAt(0).toUpperCase();
  if (me.role !== "admin") {
    $("settings-tab-btn").classList.add("hidden");
    $("reset-baselines").classList.add("hidden");
  }
})();

$("logout-btn").addEventListener("click", async () => {
  await fetch("/api/logout", { method: "POST" });
  location.href = "/login.html";
});

$("pw-save").addEventListener("click", async () => {
  const res = await fetch("/api/password", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: $("pw-user").value, password: $("pw-new").value }),
  }).then((r) => r.json());
  $("pw-msg").innerHTML = res.ok ? '<span class="up">Password changed ✓</span>' : `<span class="down">${esc(res.error)}</span>`;
  $("pw-new").value = "";
  if (res.ok && $("pw-user").value === me.username) setTimeout(() => (location.href = "/login.html"), 1200);
  if (res.ok) loadNotifications();
});

async function loadLogins() {
  const rows = await fetch("/api/logins").then((r) => (r.ok ? r.json() : []));
  const where = (ip) => ip.startsWith("127.") ? "this PC" : ip.startsWith("100.") ? "Tailscale" : "local network";
  $("logins-body").innerHTML = rows.length ? rows.map((l) => `<tr>
      <td>${fmtTime(l.clock)}</td><td>${esc(l.username)}</td>
      <td>${l.ok ? '<span class="up">Logged in</span>' : '<span class="down">Wrong password</span>'}</td>
      <td>${esc(l.ip)} <span class="muted">(${where(l.ip)})</span></td><td>${esc(l.device)}</td></tr>`).join("")
    : '<tr><td colspan="5" class="empty">No logins yet</td></tr>';
}

// ---------- desktop feel: page title, clock, keyboard shortcuts ----------

const tabButtons = [...document.querySelectorAll("#tabs button")];
tabButtons.forEach((b) => b.addEventListener("click", () => {
  b.scrollIntoView({ block: "nearest" });   // keep the chosen menu item visible when the menu scrolls
  $("page-title").innerHTML = b.querySelector("i").innerHTML.replace(/width="\d+" height="\d+"/, 'width="24" height="24"') + `<span>${esc(b.querySelector("span").textContent)}</span>`;
}));
document.addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.altKey || e.metaKey || /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) return;
  const visible = tabButtons.filter((b) => !b.classList.contains("hidden"));
  if (e.key >= "1" && e.key <= "9" && visible[e.key - 1]) visible[e.key - 1].click();
  if (e.key.toLowerCase() === "r") refresh();
});
setInterval(() => {
  $("clock").textContent = new Date().toLocaleString();
  $("noc-clock").textContent = new Date().toLocaleTimeString();
}, 1000);

// ---------- sound alert on a new problem ----------

let soundOn = true;
try { soundOn = localStorage.getItem("sound") !== "off"; } catch (e) {}
let audio = null;
let seenProblems = null;

let master = null;          // every sound goes through this, so one call can silence all of them at once
let silenced = new Set();   // alarm ids the user already silenced (opening the bell); they ring again only if NEW

function updateSoundBtn() {
  $("sound-btn").innerHTML = ICON(soundOn ? "volume" : "mute", 19) + `<span>${t(soundOn ? "Sound on" : "Sound off")}</span>`;
  $("sound-btn").title = t(soundOn ? "Sound on" : "Sound off");
  $("sound-btn").classList.toggle("off", !soundOn);
}
updateSoundBtn();

// stop every sound that is playing right now (siren, bell strikes, beeps)
function silenceAll() {
  stopSiren();
  if (!audio || !master) return;
  master.disconnect();                       // cuts the strikes that are already scheduled
  master = audio.createGain();
  master.connect(audio.destination);
}

$("sound-btn").addEventListener("click", (e) => {
  e.stopPropagation();
  soundOn = !soundOn;
  try { localStorage.setItem("sound", soundOn ? "on" : "off"); } catch (err) {}
  updateSoundBtn();
  if (soundOn) { ensureAudio(); beep(3); }
  else silenceAll();      // the other tabs hear about it through the "sound" storage event
});

// Several open tabs/windows of the app must not keep ringing: Sound on/off and "silence" are shared between
// all tabs (localStorage events), and only the tab you are looking at plays sounds.
function soundAllowed() {
  return soundOn && document.visibilityState === "visible" && !(status && status.paused)
    && !(status && status.alarm_sound === false);          // alarm sounds turned off in Settings
}
window.addEventListener("storage", (e) => {
  if (e.key === "sound") {
    soundOn = e.newValue !== "off";
    updateSoundBtn();
    if (!soundOn) silenceAll();
  }
  if (e.key === "silence" && e.newValue) {
    try { JSON.parse(e.newValue).ids.forEach((id) => silenced.add(id)); } catch (err) {}
    silenceAll();
  }
});
document.addEventListener("visibilitychange", () => { if (document.visibilityState !== "visible") silenceAll(); });
function shareSilence() {
  try { localStorage.setItem("silence", JSON.stringify({ t: Date.now(), ids: [...silenced] })); } catch (e) {}
}

// browsers only allow sound after the user clicked somewhere on the page
function ensureAudio() {
  if (audio) return;
  audio = new (window.AudioContext || window.webkitAudioContext)();
  master = audio.createGain();
  master.connect(audio.destination);
}
document.addEventListener("click", () => {
  if (!audio) { ensureAudio(); renderAlarms(); }
});

// alarm bell: a ringing bell sound (several fast strikes) for every new fault
function bellRing(strikes) {
  if (!audio || !soundAllowed()) return;
  for (let i = 0; i < strikes; i++) {
    const t = audio.currentTime + i * 0.28;
    [[1180, 0.32], [2360, 0.12], [3540, 0.06], [1772, 0.1]].forEach(([f, vol]) => {   // bell partials
      const o = audio.createOscillator(), g = audio.createGain();
      o.type = "sine";
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol, t + 0.005);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
      o.connect(g).connect(master);
      o.start(t);
      o.stop(t + 0.95);
    });
  }
}

function beep(severity) {
  if (!audio || !soundAllowed()) return;
  const tones = severity >= 4 ? [880, 660, 880, 660] : [740, 990];
  tones.forEach((f, i) => {
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = f;
    o.type = "sine";
    const t = audio.currentTime + i * 0.18;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
    o.connect(g).connect(master);
    o.start(t);
    o.stop(t + 0.17);
  });
}

function checkNewProblems() {
  const ids = new Set(activeProblems.map((p) => p.id));
  if (seenProblems && !(status && status.paused)) {
    const fresh = activeProblems.filter((p) => !seenProblems.has(p.id));
    const worst = fresh.length ? Math.max(...fresh.map((p) => p.severity)) : 0;
    if (worst >= 4) bellRing(worst >= 5 ? 6 : 4);       // a fault (high / disaster): ring the alarm bell
    else if (worst === 3) beep(3);                       // smaller problems: a short beep only
  }
  seenProblems = ids;
}

// ---------- small SVG helpers ----------

function el(tag, attrs, text) {
  const e = document.createElementNS(svgNS, tag);
  for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v);
  if (text != null) e.textContent = text;
  return e;
}

function niceTicks(min, max, count) {
  const step0 = (max - min) / count;
  const mag = Math.pow(10, Math.floor(Math.log10(step0)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0) || step0;
  const ticks = [];
  for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) ticks.push(+v.toFixed(6));
  return ticks;
}

// Line chart: series = [{name, points: [[time, value], ...]}]
function lineChart(box, series, opt) {
  box.innerHTML = "";
  const W = Math.max(box.clientWidth, 280), H = opt.height || 320, L = 56, R = 16, T = 14, B = 34;
  const all = series.flatMap((s) => s.points.map((p) => p[1])).concat((opt.thresholds || []).map((t) => t.value));
  if (!series.some((s) => s.points.length)) {
    box.innerHTML = '<div class="empty">No data yet for this period. Data is saved once a minute.</div>';
    return;
  }
  let ymin = opt.min ?? Math.min(...all), ymax = opt.max ?? Math.max(...all);
  if (ymin === ymax) { ymin -= 1; ymax += 1; }
  const pad = (ymax - ymin) * 0.08;
  if (opt.min == null) ymin -= pad;
  if (opt.max == null) ymax += pad;
  const x = (t) => L + (t - opt.from) / (opt.to - opt.from) * (W - L - R);
  const y = (v) => T + (1 - (v - ymin) / (ymax - ymin)) * (H - T - B);
  const svg = el("svg", { width: W, height: H, class: "chart" });

  (opt.ticks || niceTicks(ymin, ymax, 5)).forEach((v) => {
    svg.append(el("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), class: "grid" }));
    svg.append(el("text", { x: L - 8, y: y(v) + 4, "text-anchor": "end", class: "axis" }, opt.fmtY ? opt.fmtY(v) : v));
  });
  const long = opt.to - opt.from > 2 * 86400;
  for (let i = 0; i <= 6; i++) {
    const t = opt.from + (opt.to - opt.from) * i / 6, d = new Date(t * 1000);
    const label = long ? d.toLocaleDateString(undefined, { weekday: "short", day: "numeric" })
                       : d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
    svg.append(el("text", { x: x(t), y: H - 10, "text-anchor": "middle", class: "axis" }, label));
  }
  (opt.thresholds || []).forEach((th) => {
    svg.append(el("line", { x1: L, x2: W - R, y1: y(th.value), y2: y(th.value), stroke: th.color, class: "threshold" }));
    svg.append(el("text", { x: W - R - 4, y: y(th.value) - 5, "text-anchor": "end", fill: th.color, class: "axis" }, th.label));
  });
  series.forEach((s, i) => {
    if (!s.points.length) return;
    const color = s.color || COLORS[i % COLORS.length];
    const d = s.points.map((p, j) => (j ? "L" : "M") + x(p[0]).toFixed(1) + " " + y(p[1]).toFixed(1)).join(" ");
    svg.append(el("path", { d, stroke: color, class: opt.step ? "line step" : "line" }));
  });

  // hover: show the values at the mouse position
  const cursor = el("line", { y1: T, y2: H - B, class: "cursor", visibility: "hidden" });
  svg.append(cursor);
  const tip = document.createElement("div");
  tip.className = "chart-tip hidden";
  svg.addEventListener("mousemove", (e) => {
    const rect = svg.getBoundingClientRect(), mx = e.clientX - rect.left;
    if (mx < L || mx > W - R) return;
    const t = opt.from + (mx - L) / (W - L - R) * (opt.to - opt.from);
    const rows = series.map((s, i) => {
      if (!s.points.length) return "";
      const p = s.points.reduce((a, b) => (Math.abs(b[0] - t) < Math.abs(a[0] - t) ? b : a));
      return `<div><span class="dot" style="background:${s.color || COLORS[i % COLORS.length]}"></span>${esc(s.name)}: <b>${opt.fmtY ? opt.fmtY(p[1]) : p[1]}</b></div>`;
    }).join("");
    tip.innerHTML = `<div class="muted">${new Date(t * 1000).toLocaleString()}</div>${rows}`;
    tip.classList.remove("hidden");
    tip.style.left = Math.min(mx + 14, W - 220) + "px";
    cursor.setAttribute("x1", mx);
    cursor.setAttribute("x2", mx);
    cursor.setAttribute("visibility", "visible");
  });
  svg.addEventListener("mouseleave", () => { tip.classList.add("hidden"); cursor.setAttribute("visibility", "hidden"); });

  box.append(svg, tip);
  if (series.length > 1 || opt.legend) {
    const legend = document.createElement("div");
    legend.className = "legend";
    legend.innerHTML = series.map((s, i) =>
      `<span><span class="dot" style="background:${s.color || COLORS[i % COLORS.length]}"></span>${esc(s.name)}</span>`).join("");
    box.append(legend);
  }
}

// ---------- Power hours (national power vs generator) ----------

// ---------- Battery alarms that must be acknowledged ----------

let sitesData = [];
const needsAck = (p) => p.key.startsWith("power:none") || p.key.startsWith("battery:");

function ackCell(p) {
  if (p.ack_by) return `<span class="up" title="${fmtTime(p.ack_clock)}">✔ ${esc(p.ack_by)}</span>`;
  if (!p.r_clock && needsAck(p)) return `<button class="ack-btn" data-ack="${p.id}">Acknowledge</button>`;
  return "";
}

async function acknowledge(id) {
  silenced.add(id);
  silenceAll();
  shareSilence();
  const res = await fetch("/api/ack", { method: "POST", headers: { "Content-Type": "application/json" },
                                       body: JSON.stringify({ problem_id: id }) }).then((r) => r.json());
  if (!res.ok) alert(res.error);
  refresh();
  loadSites();
  loadNotifications();
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-ack]");
  if (b) { b.disabled = true; acknowledge(Number(b.dataset.ack)); }
});

async function loadSites() {
  try { sitesData = await fetch("/api/sites").then((r) => r.json()); } catch (e) { return; }
  renderAlarms();
  if (currentTab === "power") { renderSites(); applyHighlight(); }
}
setInterval(loadSites, 3000);
loadSites();

function batteryHtml(b, big) {
  if (!b) return "";
  const pct = Math.round(b.percent);
  const color = pct <= 20 ? "var(--down)" : pct <= 50 ? "var(--sev-3)" : "var(--ok)";
  const mode = b.mode === "ups" ? "from UPS" : b.mode === "estimated" ? "estimated" : "simulated";
  return `<div class="battery ${big ? "big" : ""}">
    <div class="battery-body"><div class="battery-fill" style="width:${pct}%;background:${color}"></div><span>${pct}%</span></div>
    <div class="battery-cap"></div>
    ${b.on_battery && b.remaining_minutes != null ? `<b class="${b.remaining_minutes <= 30 ? "down" : "warn"}">⏳ ~${
      b.remaining_minutes >= 60 ? Math.floor(b.remaining_minutes / 60) + "h " : ""}${b.remaining_minutes % 60}m left</b>` : ""}
    <small>${b.on_battery ? "🔋 On battery" : pct < 100 ? "⚡ Charging" : "Battery full"} · ${mode} · full battery lasts ${b.runtime_hours ?? 3} h</small></div>`;
}

// Siren: a loud rising/falling alarm that loops while a site is dark and nobody acknowledged it
let siren = null;
function startSiren() {
  if (siren || !audio || !soundAllowed()) return;
  const o1 = audio.createOscillator(), o2 = audio.createOscillator(), g = audio.createGain();
  o1.type = "sawtooth";
  o2.type = "square";
  const now = audio.currentTime;
  for (let i = 0; i < 2000; i++) {          // ~20 minutes of up-down sweeps, stopped when acknowledged
    const t = now + i * 0.6;
    o1.frequency.setValueAtTime(650, t);
    o1.frequency.linearRampToValueAtTime(1450, t + 0.3);
    o1.frequency.linearRampToValueAtTime(650, t + 0.6);
  }
  o2.frequency.value = 3;                   // a fast wobble on top, like a real siren
  const wobble = audio.createGain();
  wobble.gain.value = 40;
  o2.connect(wobble).connect(o1.frequency);
  g.gain.value = 0.6;
  o1.connect(g).connect(master);
  o1.start();
  o2.start();
  siren = { stop: () => { try { o1.stop(); o2.stop(); } catch (e) {} } };
}
function stopSiren() { if (siren) { siren.stop(); siren = null; } }

function renderAlarms() {
  // a site is dark and nobody acknowledged it: loud siren and a flashing bell until somebody does
  const open = sitesData.flatMap((s) => s.alarms.filter((a) => !a.acknowledged).map((a) => a.problem_id));
  const dark = open.length > 0;
  const loud = open.some((id) => !silenced.has(id));     // silenced ones only ring again if a NEW alarm comes
  $("bell").classList.toggle("alarm", dark && !status.paused);
  if (loud && soundAllowed()) startSiren();
  else stopSiren();
  if (status.paused || status.alarm_sound === false) silenceAll();
}

// ---------- Notification bell ----------

let notif = { unread: 0, items: [], default_password: false };

async function loadNotifications() {
  try { notif = await fetch("/api/notifications?limit=60").then((r) => r.json()); } catch (e) { return; }
  const n = notif.unread + (notif.default_password ? 1 : 0);
  $("bell-count").textContent = n > 99 ? "99+" : n;
  $("bell-count").classList.toggle("hidden", !n);
  if (!$("bell-panel").classList.contains("hidden")) renderBell();
}
setInterval(loadNotifications, 3000);
loadNotifications();

function renderBell() {
  const sys = notif.default_password && me.role === "admin"
    ? `<div class="bell-item unread" data-goto-settings="1"><span class="bell-sev" style="background:var(--sev-2)"></span>
         <div class="bell-body"><b>Change the default password</b><span>Settings → Users</span></div></div>` : "";
  const audioHint = !audio && notif.unacknowledged
    ? '<div class="bell-hint">🔇 Click anywhere on the page to turn on the alarm siren.</div>' : "";
  $("bell-list").innerHTML = audioHint + sys + (notif.items.map((i) => `
    <div class="bell-item ${i.read ? "" : "unread"}" data-notif="${i.id}">
      <span class="bell-sev sev-${i.severity}"></span>
      <div class="bell-body">
        <b>${esc(i.host)}: ${esc(i.name)}</b>
        <span>${fmtTime(i.clock)} · ${i.r_clock ? '<span class="up">RESOLVED</span>' : '<span class="down">PROBLEM</span>'}
          ${i.ack_by ? ` · ✔ ${esc(i.ack_by)}` : ""}</span>
      </div>
      ${i.needs_ack && !i.ack_by && !i.r_clock ? `<button class="ack-btn" data-ack="${i.id}">Acknowledge</button>` : ""}
    </div>`).join("") || '<div class="empty">No notifications</div>');
}

$("bell").addEventListener("click", (e) => {
  e.stopPropagation();
  // opening the bell silences what is ringing now (it rings again only for a new fault)
  sitesData.forEach((s) => s.alarms.forEach((a) => silenced.add(a.problem_id)));
  silenceAll();
  shareSilence();                 // and in every other open tab
  $("bell-panel").classList.toggle("hidden");
  renderBell();
});
document.addEventListener("click", (e) => {
  if (!e.target.closest("#bell-panel") && !e.target.closest("#bell")) $("bell-panel").classList.add("hidden");
});
$("bell-readall").addEventListener("click", async () => {
  await fetch("/api/notifications/read", { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"all":true}' });
  loadNotifications();
});

// click a notification: mark it read and jump to where the problem is
$("bell-list").addEventListener("click", async (e) => {
  if (e.target.closest("[data-ack]")) return;             // the Acknowledge button has its own handler
  if (e.target.closest("[data-goto-settings]")) { goTo({ tab: "settings" }); return; }
  const el = e.target.closest("[data-notif]");
  if (!el) return;
  const item = notif.items.find((i) => i.id === Number(el.dataset.notif));
  fetch("/api/notifications/read", { method: "POST", headers: { "Content-Type": "application/json" },
                                     body: JSON.stringify({ ids: [item.id] }) }).then(loadNotifications);
  item.read = true;
  goTo(item.target);
});

function goTo(target) {
  $("bell-panel").classList.add("hidden");
  const btn = document.querySelector(`#tabs button[data-tab="${target.tab}"]`);
  if (btn) btn.click();
  highlight = { target, until: Date.now() + 4000 };
  let tries = 0;
  const find = () => {
    const el = highlightedElement();
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      applyHighlight();
    } else if (tries++ < 10) {
      setTimeout(find, 300);       // the tab may still be drawing
    }
  };
  find();
}

// ---------- Site page: everything about one area in one place ----------

let currentSite = "";
let mapSiteWanted = null;     // site to show when the Map tab opens from a site page

function openSite(site) {
  currentSite = site;
  currentTab = "site";
  document.querySelectorAll("#tabs button").forEach((x) => x.classList.remove("active"));
  document.querySelectorAll(".tab").forEach((s) => s.classList.add("hidden"));
  $("tab-site").classList.remove("hidden");
  $("page-title").innerHTML = ICON("iraq", 24) + `<span>${esc(siteName(site))}</span>`;
  window.scrollTo(0, 0);
  render();
}

function renderSitePage() {
  if (!currentSite) return;
  const devs = status.devices.filter((d) => d.enabled && d.site === currentSite);   // ignores the search filter
  const s = siteList(devs)[0];
  if (!s) { $("site-page").innerHTML = '<div class="empty">This site has no devices.</div>'; return; }
  const names = new Set(devs.map((d) => d.name).concat([currentSite]));
  const active = activeProblems.filter((p) => names.has(p.host));
  const recent = problems.filter((p) => names.has(p.host)).slice(0, 15);
  const up = devs.filter((d) => d.reachable).length;
  const SRC = { national: ["⚡ Main", "var(--ok)"], generator: ["🔌 Generator", "var(--sev-3)"],
                none: ["🔋 Battery", "var(--down)"], "": ["—", "var(--border)"] }[s.source];

  const problemRows = (list) => list.length ? list.map((p) => `<tr>
      <td>${fmtTime(p.clock)}</td><td class="sev sev-${p.severity}">${SEVERITY[p.severity]}</td>
      <td class="${p.r_clock ? "st-resolved" : "st-problem"}">${p.r_clock ? "RESOLVED" : "PROBLEM"}</td>
      <td>${esc(p.host)}</td><td class="problem-cell">${esc(p.name)}</td>
      <td>${fmtDuration((p.r_clock || Date.now() / 1000) - p.clock)}</td><td>${ackCell(p)}</td></tr>`).join("")
    : '<tr><td colspan="7" class="empty">None</td></tr>';

  const health = devs.filter((d) => d.temperature != null || (d.fiber && d.fiber.length)).map((d) => {
    const t = status.thresholds;
    const fiber = (d.fiber || []).map((f) => `${esc(f.port)}: <span class="${f.rx <= t.fiber_rx_red_dbm ? "down" : f.rx >= t.fiber_rx_yellow_dbm ? "warn" : "up"}">${f.rx} dBm</span>
      <span class="${f.temp > t.optical_temp_c ? "warn" : "muted"}">${f.temp ?? "-"} °C</span>`).join("<br>");
    return `<tr><td>${esc(d.name)}</td><td class="${d.temperature > t.device_temp_c ? "down" : ""}">${d.temperature != null ? d.temperature + " °C" : "-"}</td><td class="wrap">${fiber || "-"}</td></tr>`;
  }).join("");

  const ports = devs.filter((d) => d.ports && d.ports.length).map((d) => `<div class="panel">
      <h3>${esc(d.name)} · ports</h3>
      <div class="port-chips">${d.ports.map((p) => `<span class="port-chip ${p.up ? "up-chip" : ""}" title="${esc(p.name)}">${esc(p.name.replace(/^(\D)\D*Ethernet/, "$1"))}<b>${p.up ? p.speed + "M" : "down"}</b></span>`).join("")}</div>
    </div>`).join("");

  const cams = devs.filter((d) => d.checks.includes("camera"));

  $("site-page").innerHTML = `
    <div class="summary">
      <div class="sum" style="border-top-color:var(--accent)"><div class="n">${devs.length}</div><div class="l">Devices</div></div>
      <div class="sum" style="border-top-color:var(--ok)"><div class="n">${up}</div><div class="l">Up</div></div>
      <div class="sum" style="border-top-color:var(--down)"><div class="n">${devs.length - up}</div><div class="l">Down</div></div>
      <div class="sum" style="border-top-color:var(--sev-4)"><div class="n">${active.length}</div><div class="l">Active problems</div></div>
      <div class="sum" style="border-top-color:${SRC[1]}"><div class="n" style="font-size:20px">${SRC[0]}</div><div class="l">Power now</div></div>
      <div class="sum" style="border-top-color:var(--ok)"><div class="n">${slaHtml((slaData.sites[currentSite] || {}).d7)}</div><div class="l">Uptime 7 days</div></div>
      <div class="sum" style="border-top-color:var(--ok)"><div class="n">${slaHtml((slaData.sites[currentSite] || {}).d30)}</div><div class="l">Uptime 30 days</div></div>
    </div>
    <div class="site-actions">
      <button class="btn secondary" data-site-map="1">🗺️ Show on map</button>
      <button class="btn secondary" data-site-power="1">⚡ Power hours</button>
      <button class="btn secondary" data-site-history="1">📈 History</button>
    </div>
    ${siteCardHtml(s)}
    <div class="panel" style="margin-top:18px"><h2>Devices</h2>
      <table><thead><tr><th>Name</th><th>IP</th><th>Type</th><th>Status</th><th>Latency</th><th>For</th></tr></thead>
      <tbody>${devs.map((d) => `<tr data-dev="${esc(d.id)}"><td>${devName(d)}</td><td>${esc(d.ip)}</td><td>${esc(d.type)}</td>
        <td>${upText(d)}</td><td>${d.latency != null ? d.latency + " ms" : "-"}</td><td>${counter(d.since)}</td></tr>`).join("")}</tbody></table></div>
    <div class="panel"><h2>Active problems</h2>
      <table class="problems"><thead><tr><th>Time</th><th>Severity</th><th>Status</th><th>Host</th><th>Problem</th><th>Duration</th><th>Ack</th></tr></thead>
      <tbody>${problemRows(active)}</tbody></table></div>
    ${health ? `<div class="panel"><h2>Temperature &amp; fiber</h2><table><thead><tr><th>Device</th><th>Temperature</th><th>Fiber (RX · SFP temp)</th></tr></thead><tbody>${health}</tbody></table></div>` : ""}
    ${ports}
    ${cams.length ? `<div class="panel"><h2>Cameras</h2>${cams.map((c) => `<div>📷 ${esc(c.name)} · ${esc(c.ip)} · ${upText(c)}</div>`).join("")}
      <p><button class="btn secondary" data-site-cam="1">Open live view</button></p></div>` : ""}
    <div class="panel"><h2>Recent events</h2>
      <table class="problems"><thead><tr><th>Time</th><th>Severity</th><th>Status</th><th>Host</th><th>Problem</th><th>Duration</th><th>Ack</th></tr></thead>
      <tbody>${problemRows(recent)}</tbody></table></div>`;
}

$("site-page") && document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-site-map],[data-site-power],[data-site-history],[data-site-cam]");
  if (!b) return;
  if (b.dataset.siteMap) { mapSiteWanted = currentSite; document.querySelector('#tabs [data-tab="map"]').click(); }
  if (b.dataset.sitePower) { powerFetched = 0; document.querySelector('#tabs [data-tab="power"]').click();
    setTimeout(() => { $("power-site").value = currentSite; renderPowerHours(); $("power-chart").scrollIntoView({ behavior: "smooth" }); }, 300); }
  if (b.dataset.siteHistory) {
    document.querySelector('#tabs [data-tab="history"]').click();
    const first = status.devices.find((d) => d.site === currentSite);
    if (first) setTimeout(() => { $("hist-device").value = first.id; renderHistory(true); }, 300);
  }
  if (b.dataset.siteCam) document.querySelector('#tabs [data-tab="cam"]').click();
});

// ---------- Uptime (SLA) ----------

let slaData = { devices: {}, sites: {} };
async function loadSla() {
  try { slaData = await fetch("/api/sla").then((r) => r.json()); } catch (e) {}
}
setInterval(loadSla, 60000);
loadSla();
function slaHtml(v) {
  if (v == null) return '<span class="muted">-</span>';
  const cls = v >= 99.5 ? "up" : v >= 97 ? "warn" : "down";
  return `<span class="${cls}">${v.toFixed(v >= 99.95 ? 1 : 2)}%</span>`;
}

// ---------- Device page: details and graphs for one device ----------

let currentDevice = "";
let deviceCharts = 0;       // when the charts were last drawn

function openDevice(id) {
  currentDevice = id;
  currentTab = "device";
  deviceCharts = 0;
  document.querySelectorAll("#tabs button").forEach((x) => x.classList.remove("active"));
  document.querySelectorAll(".tab").forEach((s) => s.classList.add("hidden"));
  $("tab-device").classList.remove("hidden");
  const d = status.devices.find((x) => x.id === id);
  $("page-title").innerHTML = ICON("ports", 24) + `<span>${esc(d ? d.name : id)}</span>`;
  window.scrollTo(0, 0);
  render();
}

function renderDevicePage() {
  const d = status.devices.find((x) => x.id === currentDevice);
  if (!d) return;
  const sla = slaData.devices[d.id] || {};
  const t = status.thresholds;
  const devProblems = problems.filter((p) => p.host === d.name).slice(0, 10);
  if (!$("dev-head") || $("device-page").dataset.dev !== d.id) {
    // build the page once per device, then only update the live parts (so the charts are not redrawn every 3 s)
    $("device-page").dataset.dev = d.id;
    const charts = [["latency", "Ping time (ms)", 24], ["up", "Availability (last 7 days)", 168]];
    if (d.checks.includes("temperature")) charts.push(["temp", "Temperature (°C)", 24]);
    if (d.checks.includes("fiber")) charts.push(["rx", "Fiber RX power (dBm)", 24], ["sfp_temp", "SFP temperature (°C)", 24]);
    if (d.checks.includes("ports")) charts.push(["speed", "Port speed (Mbps)", 24]);
    $("device-page").innerHTML = `
      <div class="site-actions">
        <button class="btn secondary" data-back-site="${esc(d.site)}">← ${esc(d.site)}</button>
        ${d.simulated ? '<span class="demo-tag">DEMO DATA · simulated device</span>' : ""}
      </div>
      <div class="summary" id="dev-head"></div>
      <div class="chart-grid">${charts.map(([m, label, h]) => `
        <div class="panel"><h2>${label}</h2><div class="chart-box small" data-chart="${m}" data-hours="${h}"></div></div>`).join("")}
      </div>
      <div class="panel"><h2>Recent problems</h2>
        <table class="problems"><thead><tr><th>Time</th><th>Severity</th><th>Status</th><th>Problem</th><th>Duration</th><th>Ack</th></tr></thead>
        <tbody id="dev-problems"></tbody></table></div>
      ${deviceCommands(d)}
      ${deviceTools(d)}`;
  }
  $("dev-head").innerHTML = `
    <div class="sum" style="border-top-color:${d.reachable ? "var(--ok)" : "var(--down)"}"><div class="n">${d.reachable ? "UP" : d.reachable === false ? "DOWN" : "..."}</div>
      <div class="l">Status · ${counter(d.since)}</div></div>
    <div class="sum" style="border-top-color:var(--accent)"><div class="n" style="font-size:18px">${esc(d.ip)}</div><div class="l">${esc(d.type)} · ${esc(d.site)}</div></div>
    <div class="sum" style="border-top-color:var(--accent)"><div class="n">${d.latency != null ? d.latency + "<small> ms</small>" : "-"}</div><div class="l">Ping now</div></div>
    <div class="sum" style="border-top-color:var(--ok)"><div class="n">${slaHtml(sla.d7)}</div><div class="l">Uptime 7 days</div></div>
    <div class="sum" style="border-top-color:var(--ok)"><div class="n">${slaHtml(sla.d30)}</div><div class="l">Uptime 30 days</div></div>
    ${d.temperature != null ? `<div class="sum" style="border-top-color:${d.temperature > t.device_temp_c ? "var(--down)" : "var(--sev-3)"}"><div class="n">${d.temperature}<small> °C</small></div><div class="l">Temperature</div></div>` : ""}`;
  $("dev-problems").innerHTML = devProblems.length ? devProblems.map((p) => `<tr><td>${fmtTime(p.clock)}</td>
      <td class="sev sev-${p.severity}">${SEVERITY[p.severity]}</td>
      <td class="${p.r_clock ? "st-resolved" : "st-problem"}">${p.r_clock ? "RESOLVED" : "PROBLEM"}</td>
      <td class="problem-cell">${esc(p.name)}</td><td>${fmtDuration((p.r_clock || Date.now() / 1000) - p.clock)}</td><td>${ackCell(p)}</td></tr>`).join("")
    : '<tr><td colspan="6" class="empty">No problems</td></tr>';

  if (Date.now() - deviceCharts > 60000) {        // charts: draw now, then once a minute
    deviceCharts = Date.now();
    document.querySelectorAll("#device-page [data-chart]").forEach(async (box) => {
      const metric = box.dataset.chart, hours = Number(box.dataset.hours), m = METRICS[metric];
      const data = await fetch(`/api/history?device=${encodeURIComponent(d.id)}&metric=${metric}&hours=${hours}&points=200`).then((r) => r.json());
      const to = Date.now() / 1000;
      lineChart(box, Object.entries(data).map(([item, points]) => ({ name: item || m.label, points })),
        { from: to - hours * 3600, to, fmtY: m.fmt, min: m.min, max: m.max, step: m.step, ticks: m.ticks, thresholds: m.th ? m.th() : [], height: 200 });
    });
  }
}

// click a device anywhere (device tables, site tiles) to open its page
document.addEventListener("click", (e) => {
  if (e.target.closest("button, a, input, select, .ack-btn")) return;
  const el = e.target.closest("#devices-body tr[data-dev], .dev-tile[data-dev], #site-page tr[data-dev], #temp-grid .tile[data-dev]");
  if (el) openDevice(el.dataset.dev);
  const back = e.target.closest("[data-back-site]");
  if (back) openSite(back.dataset.backSite);
});

// ---------- NOC mode: full screen, cycles through all sites ----------

let noc = null;
function startNoc() {
  const sites = [...new Set(status.devices.filter((d) => d.enabled).map((d) => d.site))];
  noc = { sites, i: -1, left: 0, timer: null, seconds: 12 };
  document.body.classList.add("noc");
  document.documentElement.requestFullscreen?.().catch(() => {});
  $("search").value = "";
  searchQuery = "";
  nocNext();
  noc.timer = setInterval(() => {
    noc.left--;
    $("noc-bar-next").textContent = `next in ${noc.left}s`;
    if (noc.left <= 0) nocNext();
  }, 1000);
}
function nocNext() {
  noc.i = (noc.i + 1) % (noc.sites.length + 1);
  noc.left = noc.seconds;
  if (noc.i === 0) {                                   // overview of all sites first
    document.querySelector('#tabs [data-tab="power"]').click();
    $("noc-bar-title").textContent = "All sites";
  } else {
    openSite(noc.sites[noc.i - 1]);
    $("noc-bar-title").textContent = "📍 " + noc.sites[noc.i - 1];
  }
}
function stopNoc() {
  if (!noc) return;
  clearInterval(noc.timer);
  noc = null;
  document.body.classList.remove("noc");
  if (document.fullscreenElement) document.exitFullscreen?.();
}
$("noc-btn").addEventListener("click", () => (noc ? stopNoc() : startNoc()));
$("noc-exit").addEventListener("click", stopNoc);
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && noc) stopNoc(); });
document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement && noc) stopNoc(); });

// ---------- Live alerts & activity switch (pause everything while presenting) ----------

$("set-live").addEventListener("change", async () => {
  const paused = !$("set-live").checked;
  await fetch("/api/pause", { method: "POST", headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({ paused }) });
  if (paused) silenceAll();
  refresh();
});

// ---------- Planned maintenance ----------

async function loadMaintenance() {
  const cfg = config || await fetch("/api/config").then((r) => r.json());
  const sites = [...new Set(status.devices.map((d) => d.site))];
  $("mt-target").innerHTML = '<option value="all">Everything</option>' +
    sites.map((s) => `<option value="site:${esc(s)}">📍 ${esc(s)} (whole site)</option>`).join("") +
    status.devices.map((d) => `<option value="device:${esc(d.id)}">${esc(d.name)}</option>`).join("");
  if (!$("mt-start").value) {
    const d = new Date(Date.now() + 5 * 60000);
    d.setSeconds(0, 0);
    $("mt-start").value = new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  }
  const label = (t) => t === "all" ? "Everything" : t.startsWith("site:") ? "📍 " + t.slice(5)
    : (status.devices.find((d) => "device:" + d.id === t) || { name: t }).name;
  const now = Date.now() / 1000;
  $("mt-body").innerHTML = (cfg.maintenance || []).slice().sort((a, b) => b.start - a.start).map((m) => `<tr>
      <td>${esc(label(m.target))}</td><td>${fmtTime(m.start)}</td><td>${fmtTime(m.end)}</td><td>${esc(m.note)}</td><td>${esc(m.by || "")}</td>
      <td>${now < m.start ? '<span class="muted">Planned</span>' : now <= m.end ? '<span class="warn">🔧 Active</span>' : '<span class="muted">Done</span>'}</td>
      <td><button class="icon-btn" data-mt-del="${esc(m.id)}" title="Remove">✕</button></td></tr>`).join("")
    || '<tr><td colspan="7" class="empty">No maintenance planned</td></tr>';
}

async function maintenanceCall(body) {
  const res = await fetch("/api/maintenance", { method: "POST", headers: { "Content-Type": "application/json" },
                                                body: JSON.stringify(body) }).then((r) => r.json());
  $("mt-msg").innerHTML = res.ok ? '<span class="up">Saved ✓</span>' : `<span class="down">${esc(res.error)}</span>`;
  config = await fetch("/api/config").then((r) => r.json());
  loadMaintenance();
  loadAudit();
}
$("mt-add").addEventListener("click", () => {
  const start = new Date($("mt-start").value).getTime() / 1000;
  maintenanceCall({ action: "add", target: $("mt-target").value, start, end: start + Number($("mt-hours").value) * 3600,
                    note: $("mt-note").value });
});
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-mt-del]");
  if (b) maintenanceCall({ action: "remove", id: b.dataset.mtDel });
});

// ---------- Audit log ----------

async function loadAudit() {
  const rows = await fetch("/api/audit").then((r) => (r.ok ? r.json() : []));
  $("audit-body").innerHTML = rows.map((a) => `<tr><td>${fmtTime(a.clock)}</td><td>${esc(a.username)}</td>
    <td>${esc(a.action)}</td><td class="wrap">${esc(a.detail)}</td></tr>`).join("")
    || '<tr><td colspan="4" class="empty">Nothing yet</td></tr>';
}

// ---------- Light / dark mode ----------

function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem("theme", t); } catch (e) {}
}
try { applyTheme(localStorage.getItem("theme") || "dark"); } catch (e) { applyTheme("dark"); }
$("theme-btn").addEventListener("click", () =>
  applyTheme(document.documentElement.dataset.theme === "light" ? "dark" : "light"));

// ---------- Excel export: a button on every table ----------

function exportTable(table, name) {
  const rows = [...table.querySelectorAll("tr")].map((tr) => [...tr.children].map((c) => {
    const input = c.querySelector("input, select");
    const text = (input ? (input.type === "checkbox" ? (input.checked ? "yes" : "no") : input.value) : c.innerText)
      .replace(/\s+/g, " ").trim();
    return '"' + text.replace(/"/g, '""') + '"';
  }).join(","));
  const blob = new Blob(["﻿" + rows.join("\r\n")], { type: "text/csv;charset=utf-8" });   // opens in Excel
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${name.replace(/[^\w-]+/g, "_")}_${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
function addExportButtons() {
  document.querySelectorAll("main .panel").forEach((panel) => {
    const table = panel.querySelector("table");
    if (!table || panel.querySelector(":scope > .export-btn")) return;
    const b = document.createElement("button");
    b.className = "export-btn";
    b.title = "Export this table to Excel";
    b.textContent = "⬇ Excel";
    b.addEventListener("click", () => {
      const title = (panel.querySelector("h2, h3") || {}).innerText || "table";
      exportTable(panel.querySelector("table"), "Al-Nisour " + ($("page-title").textContent.replace(/^\W+/, "") + " " + title));
    });
    panel.prepend(b);
  });
}

// ---------- Device page extras: simulate a fault, alert thresholds ----------

function deviceTools(d) {
  if (me.role !== "admin") return "";
  const t = d.thresholds || {}, g = status.thresholds;
  const sim = d.simulated ? `
    <div class="panel"><h2>Simulate a fault (demo)</h2>
      <p class="muted">Makes this simulated device fail for a few minutes, with the bell, alarm and phone notification.</p>
      <div class="add-row">
        ${d.checks.includes("fiber") ? '<button class="btn secondary" data-sim="fiber_cut">✂️ Fiber cut</button>' : ""}
        ${d.checks.includes("temperature") ? '<button class="btn secondary" data-sim="overheat">🌡️ Overheat</button>' : ""}
        <button class="btn secondary" data-sim="device_down">💥 Device failure</button>
        <button class="btn secondary" data-sim="clear">✅ Clear</button>
        <span id="sim-msg">${d.fault ? `<span class="down">Active fault: ${esc(d.fault)}</span>` : ""}</span>
      </div></div>` : "";
  const field = (k, label, show) => show ? `<label>${label}<input type="number" step="0.5" data-th="${k}" value="${t[k] ?? ""}" placeholder="general: ${g[k]}"></label>` : "";
  return sim + `
    <div class="panel"><h2>Alert thresholds for this device</h2>
      <p class="muted">Leave empty to use the general values from Settings.</p>
      <div class="grid-form">
        ${field("device_temp_c", "Temperature alert above (°C)", d.checks.includes("temperature"))}
        ${field("fiber_rx_red_dbm", "Fiber RX red at or below (dBm)", d.checks.includes("fiber"))}
        ${field("fiber_rx_yellow_dbm", "Fiber RX yellow at or above (dBm)", d.checks.includes("fiber"))}
        ${field("optical_temp_c", "SFP temperature alert above (°C)", d.checks.includes("fiber"))}
      </div>
      ${d.checks.some((c) => c === "temperature" || c === "fiber") ? '<p><button class="btn secondary" id="th-save">Save thresholds</button> <span id="th-msg"></span></p>'
        : '<p class="muted">This device has no temperature or fiber checks.</p>'}
    </div>`;
}
document.addEventListener("click", async (e) => {
  const sim = e.target.closest("[data-sim]");
  if (sim) {
    const res = await fetch("/api/simulate", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ device: currentDevice, kind: sim.dataset.sim, minutes: 5 }) }).then((r) => r.json());
    $("sim-msg").innerHTML = res.ok ? (sim.dataset.sim === "clear" ? '<span class="up">Cleared ✓</span>'
      : '<span class="warn">Fault started for 5 minutes — watch the bell</span>') : `<span class="down">${esc(res.error)}</span>`;
    setTimeout(refresh, 1500);
  }
  if (e.target.id === "th-save") {
    const th = {};
    document.querySelectorAll("#device-page [data-th]").forEach((i) => { if (i.value !== "") th[i.dataset.th] = Number(i.value); });
    const res = await fetch("/api/device-thresholds", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: currentDevice, thresholds: th }) }).then((r) => r.json());
    $("th-msg").innerHTML = res.ok ? '<span class="up">Saved ✓</span>' : `<span class="down">${esc(res.error)}</span>`;
  }
});

// ---------- Search box ----------

// Understands questions like «شنو وضع الملصور»: drops words such as شنو / وضع, matches Arabic site names, tolerates typos
const SEARCH_FILLER = new Set(["شنو", "شلون", "وضع", "حالة", "حاله", "منطقة", "منطقه", "موقع", "جهاز", "اكو", "عن", "في", "بي", "شكو",
  "what", "is", "the", "status", "of", "site", "show", "how", "whats", "what's"]);
const arNorm = (s) => s.replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").replace(/[؟?!،,]/g, "");
function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
let searchRaw = "", searchGuess = "";
function understandSearch(raw) {
  const words = arNorm(raw.toLowerCase()).split(/\s+/).filter((w) => w && !SEARCH_FILLER.has(w));
  const q = words.join(" ");
  searchGuess = "";
  if (!q) return "";
  const sites = [...new Set((status ? status.devices : []).map((d) => d.site))];
  if (sites.some((s) => s.toLowerCase().includes(q)) || !/[؀-ۿ]/.test(q)) return q;
  // Arabic: compare with each site's Arabic name, with and without "ال"
  let best = null;
  for (const s of sites) {
    const ar = arNorm((window.SITE_AR || {})[s] || s), bare = ar.replace(/^ال/, "");
    for (const w of [q, q.replace(/^ال/, ""), ...words, ...words.map((x) => x.replace(/^ال/, ""))]) {
      if (ar.includes(w) || bare === w) return s.toLowerCase();
      const r = Math.min(editDistance(w, ar), editDistance(w, bare)) / Math.max(w.length, bare.length);
      if (!best || r < best.r) best = { r, s };
    }
  }
  if (best && best.r <= 0.5) { searchGuess = best.s; return best.s.toLowerCase(); }
  return q;
}

function onSearch() {
  searchRaw = $("search").value.trim();
  searchQuery = understandSearch(searchRaw);
  render();                                   // filters the current tab (devices(), sites, problems)
  if (currentTab === "power") renderSites();
  renderSearchResults();
}

function renderSearchResults() {
  const box = $("search-results");
  if (!searchQuery || !status) { box.classList.add("hidden"); return; }
  const devs = devices();
  const sites = [...new Set(devs.map((d) => d.site))].filter((s) => s.toLowerCase().includes(searchQuery));
  const rows = (searchGuess ? [`<div class="search-hint">${t("Did you mean")} <b>${esc(siteName(searchGuess))}</b>${LANG === "ar" ? "؟" : "?"}</div>`] : [])
    .concat(sites.map((s) => `<div class="search-item" data-go-site="${esc(s)}">${ICON("iraq", 16)} <b>${esc(siteName(s))}</b>
      <span>${devs.filter((d) => d.site === s).length} ${t("devices")}</span></div>`))
    .concat(devs.slice(0, 12).map((d) => `<div class="search-item" data-go-dev="${esc(d.id)}">
      <span class="dot" style="background:${d.reachable ? "var(--ok)" : d.reachable === false ? "var(--down)" : "var(--muted)"}"></span>
      <b>${esc(d.name)}</b><span>${esc(d.ip)} · ${esc(siteName(d.site))}</span></div>`));
  if (!rows.length) rows.push(`<div class="empty">${t("Nothing found")}</div>`);
  // a question (several words) can also go to the assistant
  if (/\s/.test(searchRaw) || /[؟?]/.test(searchRaw))
    rows.push(`<div class="search-item ask" data-ask-assistant="${esc(searchRaw)}">${ICON("assistant", 16)} <b>${t("Ask the assistant")}</b><span>${esc(searchRaw)}</span></div>`);
  box.innerHTML = rows.join("");
  box.classList.remove("hidden");
}

// the browser must not fill the saved login name ("admin") into the search box: it stays read-only until clicked,
// and anything that appears in it without the user typing is removed
let searchTyped = false;
$("search").addEventListener("pointerdown", () => $("search").removeAttribute("readonly"));
$("search").addEventListener("focus", () => $("search").removeAttribute("readonly"));
// real typing (also phone keyboards and paste) has an inputType; the browser's autofill does not
$("search").addEventListener("input", (e) => { if (e.inputType) searchTyped = true; else if (!searchTyped) { $("search").value = ""; } });
setInterval(() => {
  if (!searchTyped && $("search").value) { $("search").value = ""; onSearch(); }
}, 1000);
$("search").addEventListener("input", onSearch);
$("search").addEventListener("focus", renderSearchResults);
$("search").addEventListener("keydown", (e) => {
  if (e.key === "Escape") { $("search").value = ""; onSearch(); $("search").blur(); }
  if (e.key === "Enter") $("search-results").querySelector(".search-item")?.click();
});
$("search-results").addEventListener("click", (e) => {
  const item = e.target.closest(".search-item");
  if (!item) return;
  $("search-results").classList.add("hidden");
  if (item.dataset.askAssistant) {    // open the assistant with the question
    $("search").value = "";
    searchQuery = "";
    document.querySelector('[data-tab="assistant"]').click();
    sendChat(item.dataset.askAssistant);
  } else if (item.dataset.goSite) {          // an area: open its page with everything about it
    $("search").value = "";
    searchQuery = "";
    openSite(item.dataset.goSite);
  } else {
    $("search").value = "";
    searchQuery = "";
    openDevice(item.dataset.goDev);
  }
});
document.addEventListener("click", (e) => {
  if (!e.target.closest(".search")) $("search-results").classList.add("hidden");
});
// "/" jumps to the search box
document.addEventListener("keydown", (e) => {
  if (e.key === "/" && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) { e.preventDefault(); $("search").removeAttribute("readonly"); $("search").focus(); }
});

// the page redraws every few seconds, so the highlight is put back after each redraw
let highlight = null;
function highlightedElement() {
  const t = highlight && highlight.target;
  if (!t) return null;
  return t.site ? document.querySelector(`[data-site="${CSS.escape(t.site)}"]`)
    : t.device ? document.querySelector(`#tab-${t.tab} [data-dev="${CSS.escape(t.device)}"]`) : null;
}
function applyHighlight() {
  if (!highlight || Date.now() > highlight.until) return;
  const el = highlightedElement();
  if (el && !el.classList.contains("flash-target")) el.classList.add("flash-target");
}

// ---------- Sites: power source per city, live counters ----------


function fmtClock(sec) {
  sec = Math.max(0, Math.floor(sec));
  const d = Math.floor(sec / 86400), p = (n) => String(n).padStart(2, "0");
  const hms = `${p(Math.floor(sec / 3600) % 24)}:${p(Math.floor(sec / 60) % 60)}:${p(sec % 60)}`;
  return d ? `${d}d ${hms}` : hms;
}

// every second: update all live counters on the page
setInterval(() => {
  if (status && status.paused) return;          // paused: counters stand still
  const now = Date.now() / 1000;
  document.querySelectorAll("[data-since]").forEach((e) => (e.textContent = fmtClock(now - Number(e.dataset.since))));
}, 1000);
const nowRef = () => (status && status.paused && status.paused_at) ? status.paused_at : Date.now() / 1000;
const counter = (since) => since ? `<span class="counter" data-since="${since}">${fmtClock(Math.max(0, nowRef() - since))}</span>` : "";

function siteList(list) {
  const groups = new Map();
  (list || devices()).forEach((d) => {
    if (!groups.has(d.site)) groups.set(d.site, []);
    groups.get(d.site).push(d);
  });
  return [...groups.entries()].map(([site, devs]) => {
    const nat = devs.filter((d) => d.power_source === "national"), gen = devs.filter((d) => d.power_source === "generator");
    const natUp = nat.find((d) => d.reachable), genUp = gen.find((d) => d.reachable);
    const source = natUp ? "national" : genUp ? "generator" : nat.length || gen.length ? "none" : "";
    const since = natUp ? natUp.since : genUp ? genUp.since : Math.max(0, ...nat.concat(gen).map((d) => d.since || 0)) || null;
    return { site, devs, source, since };
  });
}

// one site card: power source, battery and a tile per device with live counters
function siteCardHtml(s) {
    const SRC = { national: "⚡ Main", generator: "🔌 Generator", none: "🔋 Running on battery" };
    const info = Object.fromEntries(sitesData.map((x) => [x.site, x]));
    const natOn = s.source === "national";
    const tiles = s.devs.map((d) => {
      const standby = d.reachable === false && d.power_source === "generator" && natOn;
      const state = d.reachable == null ? "unknown" : d.reachable ? "ok" : standby ? "standby" : "bad";
      const word = { unknown: "...", ok: "UP", standby: "STANDBY", bad: "DOWN" }[state];
      const role = d.power_source === "national" ? "⚡ Main" : d.power_source === "generator" ? "🔌 Generator" : esc(d.ip);
      const label = state === "bad" ? "⏱ Down for" : state === "standby" ? "⏱ Off for" : "Up for";
      return `<div class="dev-tile ${state}" data-dev="${esc(d.id)}">
        <div class="dev-name">${devName(d)}</div>
        <div class="dev-role">${role}</div>
        <div class="dev-state">${word}</div>
        <div class="dev-time"><span>${label}</span> ${counter(d.since)}</div></div>`;
    }).join("");
    return `<div class="site site-${s.source || "plain"}" data-site="${esc(s.site)}">
      <div class="site-head">
        <div class="site-name">📍 ${esc(s.site)}</div>
        ${s.source ? `<div class="site-src"><b>${SRC[s.source]}</b>${counter(s.source === "none" && info[s.site]?.battery?.on_battery_since || s.since)}</div>` : ""}
      </div>
      ${info[s.site]?.battery && (s.source === "none" || info[s.site].battery.percent < 99.5) ? batteryHtml(info[s.site].battery, s.source === "none") : ""}
      <div class="site-devs">${tiles}</div></div>`;
}

function renderSites() {
  const sites = siteList();
  const count = (s) => sites.filter((x) => x.source === s).length;
  $("power-summary").innerHTML =
    `<div class="sum" style="border-top-color:var(--accent)"><div class="n">${sites.length}</div><div class="l">Sites</div></div>
     <div class="sum" style="border-top-color:var(--ok)"><div class="n">${count("national")}</div><div class="l">⚡ On main power</div></div>
     <div class="sum" style="border-top-color:var(--sev-3)"><div class="n">${count("generator")}</div><div class="l">🔌 On generator</div></div>
     <div class="sum" style="border-top-color:var(--down)"><div class="n">${count("none")}</div><div class="l">⛔ No power</div></div>`;
  $("sites-grid").innerHTML = sites.map(siteCardHtml).join("");

  const sel = $("power-site"), cur = sel.value;
  const opts = sites.filter((s) => s.source).map((s) => `<option value="${esc(s.site)}">${esc(s.site)}</option>`).join("");
  if (sel.dataset.html !== opts) {
    sel.innerHTML = opts;
    sel.dataset.html = opts;
    sel.value = cur || status.default_site;
  }
}

let powerData = null, powerFetched = 0, powerSite = "";
$("power-site").addEventListener("change", () => { powerFetched = 0; renderPowerHours(); });

async function renderPowerHours() {
  const site = $("power-site").value || status.default_site;
  const devs = devices().filter((d) => d.checks.includes("power") && d.site === site);
  const nat = devs.find((d) => d.power_source === "national"), gen = devs.find((d) => d.power_source === "generator");

  if (Date.now() - powerFetched > 60000 || !powerData || site !== powerSite) {
    powerFetched = Date.now();
    powerSite = site;
    powerData = await fetch("/api/power?days=7&site=" + encodeURIComponent(site)).then((r) => r.json());
  }
  if (!powerData.length) return;
  const days = powerData[0].days.map((d) => d.date);
  const colorOf = (p, i) => p.source === "national" ? "var(--accent)" : p.source === "generator" ? "var(--sev-3)" : COLORS[(i + 2) % COLORS.length];
  const label = (p) => p.source === "national" ? "Main" : p.source === "generator" ? "Generator" : p.name;

  // grouped bar chart
  const box = $("power-chart");
  box.innerHTML = "";
  const W = Math.max(box.clientWidth, 320), H = 260, L = 40, B = 30, T = 10;
  const svg = el("svg", { width: W, height: H, class: "chart" });
  const y = (h) => T + (1 - h / 24) * (H - T - B);
  [0, 6, 12, 18, 24].forEach((h) => {
    svg.append(el("line", { x1: L, x2: W, y1: y(h), y2: y(h), class: "grid" }));
    svg.append(el("text", { x: L - 8, y: y(h) + 4, "text-anchor": "end", class: "axis" }, h + "h"));
  });
  const group = (W - L) / days.length, bw = Math.min(28, (group - 16) / powerData.length);
  days.forEach((day, di) => {
    powerData.forEach((p, pi) => {
      const h = p.days[di].hours;
      const bx = L + di * group + (group - bw * powerData.length) / 2 + pi * bw;
      const r = el("rect", { x: bx, y: y(h), width: bw - 3, height: y(0) - y(h), rx: 3, fill: colorOf(p, pi) });
      r.append(el("title", {}, `${label(p)} · ${day}: ${h.toFixed(1)} hours`));
      svg.append(r);
    });
    const d = new Date(day + "T12:00:00");
    svg.append(el("text", { x: L + di * group + group / 2, y: H - 10, "text-anchor": "middle", class: "axis" },
      d.toLocaleDateString(undefined, { weekday: "short", day: "numeric" })));
  });
  box.append(svg);
  const legend = document.createElement("div");
  legend.className = "legend";
  legend.innerHTML = powerData.map((p, i) => `<span><span class="dot" style="background:${colorOf(p, i)}"></span>${esc(label(p))} (${esc(p.name)})</span>`).join("")
    + (nat && gen ? '<span><span class="dot" style="background:var(--down)"></span>No power = 24h − both</span>' : "");
  box.append(legend);

  // table
  $("power-table-head").innerHTML = `<tr><th>Date</th>${powerData.map((p) => `<th>${esc(label(p))}</th>`).join("")}${nat && gen ? "<th>No power</th>" : ""}</tr>`;
  const today = days[days.length - 1];
  const hoursSoFar = (new Date() - new Date(today + "T00:00:00")) / 3600000;
  $("power-table").innerHTML = days.slice().reverse().map((day) => {
    const di = days.indexOf(day);
    const cells = powerData.map((p) => p.days[di].hours);
    const total = day === today ? hoursSoFar : 24;
    const none = Math.max(0, total - cells.reduce((a, b) => a + b, 0));
    return `<tr><td>${day}${day === today ? ' <span class="muted">(today)</span>' : ""}</td>${cells.map((h) => `<td>${h.toFixed(1)} h</td>`).join("")}${nat && gen ? `<td class="${none > 0.05 ? "down" : ""}">${none.toFixed(1)} h</td>` : ""}</tr>`;
  }).join("");
}

// ---------- History charts ----------

const METRICS = {
  up: { label: "Availability (up / down)", fmt: (v) => (v >= 0.5 ? "Up" : "Down"), min: 0, max: 1, step: true, ticks: [0, 1] },
  latency: { label: "Ping time (ms)", fmt: (v) => v + " ms" },
  temp: { label: "Device temperature (°C)", fmt: (v) => v + " °C", th: () => [{ value: status.thresholds.device_temp_c, color: "#e45959", label: "alert" }] },
  rx: { label: "Fiber RX power (dBm)", fmt: (v) => v + " dBm",
        th: () => [{ value: status.thresholds.fiber_rx_red_dbm, color: "#e45959", label: "too weak" },
                   { value: status.thresholds.fiber_rx_yellow_dbm, color: "#ffc859", label: "too strong" }] },
  sfp_temp: { label: "Fiber module temperature (°C)", fmt: (v) => v + " °C", th: () => [{ value: status.thresholds.optical_temp_c, color: "#ffc859", label: "alert" }] },
  speed: { label: "Port speed (Mbps)", fmt: (v) => v + " Mbps", step: true },
};
let histHours = 24, histKey = "", histFetched = 0;

function metricsFor(d) {
  const m = ["up", "latency"];
  if (d.checks.includes("temperature")) m.push("temp");
  if (d.checks.includes("fiber")) m.push("rx", "sfp_temp");
  if (d.checks.includes("ports")) m.push("speed");
  return m;
}

function fillHistorySelects() {
  const dev = $("hist-device"), cur = dev.value;
  const list = devices();
  const html = list.map((d) => `<option value="${esc(d.id)}">${esc(d.name)}</option>`).join("");
  if (dev.dataset.html !== html) { dev.innerHTML = html; dev.dataset.html = html; if (cur) dev.value = cur; }
  const d = list.find((x) => x.id === dev.value) || list[0];
  if (!d) return;
  const met = $("hist-metric"), mcur = met.value;
  const mhtml = metricsFor(d).map((m) => `<option value="${m}">${METRICS[m].label}</option>`).join("");
  if (met.dataset.html !== mhtml) {
    met.innerHTML = mhtml;
    met.dataset.html = mhtml;
    met.value = metricsFor(d).includes(mcur) ? mcur : d.checks.includes("temperature") ? "temp" : d.checks.includes("fiber") ? "rx" : "latency";
  }
}

async function renderHistory(force) {
  fillHistorySelects();
  const device = $("hist-device").value, metric = $("hist-metric").value;
  if (!device || !metric) return;
  const key = [device, metric, histHours].join("|");
  if (!force && key === histKey && Date.now() - histFetched < 30000) return;
  histKey = key;
  histFetched = Date.now();
  const data = await fetch(`/api/history?device=${encodeURIComponent(device)}&metric=${metric}&hours=${histHours}`).then((r) => r.json());
  const m = METRICS[metric];
  const to = Date.now() / 1000;
  lineChart($("hist-chart"), Object.entries(data).map(([item, points]) => ({ name: item || METRICS[metric].label, points })),
    { from: to - histHours * 3600, to, fmtY: m.fmt, min: m.min, max: m.max, step: m.step, ticks: m.ticks, thresholds: m.th ? m.th() : [] });
}

$("hist-device").addEventListener("change", () => renderHistory(true));
$("hist-metric").addEventListener("change", () => renderHistory(true));
document.querySelectorAll("#hist-range button").forEach((b) => b.addEventListener("click", () => {
  histHours = Number(b.dataset.hours);
  document.querySelectorAll("#hist-range button").forEach((x) => x.classList.toggle("active", x === b));
  renderHistory(true);
}));
window.addEventListener("resize", () => { if (currentTab === "history") renderHistory(true); });

// ---------- Network map ----------

const ICONS = { mikrotik: "🛜", cisco: "🔀", switch: "🔀", power: "⚡", camera: "📷", server: "🖥️", internet: "🌐" };
let mapPositions = null, dragging = null;
const MW = 1000, MH = 560;

function autoLayout(devs) {
  // tree layout: Internet on top, then every device under the one it is connected to
  const children = {};
  devs.forEach((d) => {
    const up = devs.some((o) => o.id === d.uplink) ? d.uplink : "internet";
    (children[up] = children[up] || []).push(d.id);
  });
  const pos = { internet: [MW / 2, 50] }, levels = [];
  (function walk(id, depth) {
    (levels[depth] = levels[depth] || []).push(id);
    (children[id] || []).forEach((c) => walk(c, depth + 1));
  })("internet", 0);
  levels.forEach((ids, depth) => ids.forEach((id, i) => {
    pos[id] = [MW * (i + 1) / (ids.length + 1), 50 + depth * Math.min(140, (MH - 100) / Math.max(1, levels.length - 1))];
  }));
  return pos;
}

async function renderMap() {
  if (dragging) return;
  if (!mapPositions) mapPositions = (await fetch("/api/map").then((r) => r.json())).positions;
  // one site at a time, so the map stays readable
  const sel = $("map-site"), sites = [...new Set(devices().map((d) => d.site))];
  const opts = sites.map((s) => `<option value="${esc(s)}">📍 ${esc(s)}</option>`).join("");
  if (sel.dataset.html !== opts) { const cur = sel.value; sel.innerHTML = opts; sel.dataset.html = opts; sel.value = cur || status.default_site; }
  if (mapSiteWanted) { sel.value = mapSiteWanted; mapSiteWanted = null; }
  const devs = devices().filter((d) => d.site === (sel.value || status.default_site));
  const auto = autoLayout(devs);
  const pos = (id) => mapPositions[id] || auto[id];
  $("map-hint").textContent = me.role === "admin" ? "Drag a device to move it. Set connections in Settings → Connected to." : "";

  const svg = el("svg", { viewBox: `0 0 ${MW} ${MH}`, class: "map" });
  const byId = Object.fromEntries(devs.map((d) => [d.id, d]));
  devs.forEach((d) => {
    if (!d.uplink) return;
    const other = d.uplink === "internet" ? { reachable: true } : byId[d.uplink];
    if (!other) return;
    const standby = d.power_source === "generator" && devs.some((o) => o.power_source === "national" && o.reachable);
    const bad = (d.reachable === false && !standby) || other.reachable === false;
    const [x1, y1] = pos(d.id), [x2, y2] = pos(d.uplink);
    svg.append(el("line", { x1, y1, x2, y2, class: "link " + (bad ? "link-down" : "link-up") }));
  });
  const node = (id, name, sub, state, icon) => {
    const [x, y] = pos(id);
    const g = el("g", { class: "node node-" + state, transform: `translate(${x},${y})`, "data-id": id });
    g.append(el("circle", { r: 30 }));
    g.append(el("text", { y: 9, "text-anchor": "middle", class: "node-icon" }, icon));
    g.append(el("text", { y: 50, "text-anchor": "middle", class: "node-name" }, name));
    if (sub) g.append(el("text", { y: 66, "text-anchor": "middle", class: "node-sub" }, sub));
    svg.append(g);
    return g;
  };
  node("internet", "Internet", "", "up", ICONS.internet);
  const nationalOn = devs.some((d) => d.power_source === "national" && d.reachable);
  devs.forEach((d) => {
    const standby = d.reachable === false && d.power_source === "generator" && nationalOn;
    node(d.id, d.name, d.ip + (standby ? " · standby" : "") + (d.simulated && !status.demo_mode && status.show_sim_tag ? " · SIM" : ""),
      d.reachable == null || standby ? "unknown" : d.reachable ? "up" : "down", ICONS[d.type] || "🖧");
  });

  if (me.role === "admin") enableDrag(svg, pos);
  else svg.querySelectorAll(".node").forEach((g) => g.addEventListener("click", () => {
    if (g.dataset.id !== "internet") openDevice(g.dataset.id);
  }));
  $("map-box").replaceChildren(svg);
}

$("map-site").addEventListener("change", () => renderMap());

function enableDrag(svg, pos) {
  const point = (e) => {
    const r = svg.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width * MW, (e.clientY - r.top) / r.height * MH];
  };
  let start = null, moved = false;
  svg.querySelectorAll(".node").forEach((g) => g.addEventListener("pointerdown", (e) => {
    dragging = g;
    start = [e.clientX, e.clientY];
    moved = false;
    g.setPointerCapture(e.pointerId);
  }));
  svg.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    if (!moved && Math.hypot(e.clientX - start[0], e.clientY - start[1]) < 5) return;
    moved = true;
    const [x, y] = point(e);
    const id = dragging.dataset.id;
    mapPositions[id] = [Math.max(40, Math.min(MW - 40, x)), Math.max(40, Math.min(MH - 70, y))];
    dragging.setAttribute("transform", `translate(${mapPositions[id][0]},${mapPositions[id][1]})`);
    svg.querySelectorAll(".link").forEach((l) => l.remove());   // links are redrawn on drop
  });
  svg.addEventListener("pointerup", async () => {
    if (!dragging) return;
    const id = dragging.dataset.id;
    dragging = null;
    if (!moved) {                                   // a click, not a drag: open the device page
      if (id !== "internet") openDevice(id);
      return;
    }
    // save every node's position, so the layout stays exactly as arranged
    const all = {};
    svg.querySelectorAll(".node").forEach((g) => (all[g.dataset.id] = pos(g.dataset.id)));
    Object.assign(mapPositions, all);
    await fetch("/api/map", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ positions: all }) });
    renderMap();
  });
}

// the sun / moon button next to the bell
$("theme-toggle").addEventListener("click", () => $("theme-btn").click());

// stay on the same page after a reload (the page used to jump back to the dashboard)
tabButtons.forEach((b) => b.addEventListener("click", () => { try { sessionStorage.setItem("tab", b.dataset.tab); } catch (e) {} }));
(() => {
  let saved = "";
  try { saved = sessionStorage.getItem("tab") || ""; } catch (e) {}
  const b = saved && saved !== "dashboard" && tabButtons.find((x) => x.dataset.tab === saved);
  if (!b) return;
  const wait = setInterval(() => { if (status) { clearInterval(wait); b.click(); } }, 200);
})();