// Al-Nisour Monitor web page: asks the server for data every few seconds and draws each tab.

const SEVERITY = { 1: "Information", 2: "Warning", 3: "Average", 4: "High", 5: "Disaster" };
let status = null;
let problems = [];        // what the Problems table shows (depends on the filter)
let activeProblems = [];  // only the problems that are still open
let problemFilter = "all";
let currentTab = "dashboard";
let config = null;

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function fmtTime(t) {
  if (!t) return "";
  const d = new Date(t * 1000);
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString() : d.toLocaleString();
}

function fmtDuration(sec) {
  sec = Math.max(0, Math.floor(sec));
  const d = Math.floor(sec / 86400), h = Math.floor(sec / 3600) % 24,
        m = Math.floor(sec / 60) % 60, s = sec % 60;
  if (d) return `${d}d ${h}h ${m}m`;
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m ${s}s`;
  return `${s}s`;
}

// ---------- tabs ----------

document.querySelectorAll("#tabs button").forEach((b) =>
  b.addEventListener("click", () => {
    currentTab = b.dataset.tab;
    document.querySelectorAll("#tabs button").forEach((x) => x.classList.toggle("active", x === b));
    document.querySelectorAll(".tab").forEach((s) => s.classList.add("hidden"));
    $("tab-" + currentTab).classList.remove("hidden");
    if (currentTab === "settings") loadSettings();
    render();
  }));

document.querySelectorAll("#problem-filter button").forEach((b) =>
  b.addEventListener("click", () => {
    problemFilter = b.dataset.status;
    document.querySelectorAll("#problem-filter button").forEach((x) => x.classList.toggle("active", x === b));
    refresh();
  }));

// ---------- data ----------

async function refresh() {
  try {
    const [s, p, a] = await Promise.all([
      fetch("/api/status").then((r) => {
        if (r.status === 401) location.href = "/login.html";   // session expired
        return r.json();
      }),
      fetch(`/api/problems?status=${problemFilter}&limit=200`).then((r) => r.json()),
      fetch("/api/problems?status=active&limit=1000").then((r) => r.json()),
    ]);
    // the program was updated: reload this tab so it never runs old code (e.g. old alarm sounds)
    if (status && s.ui_version && status.ui_version && s.ui_version !== status.ui_version) newVersion = s.ui_version;
    if (newVersion) reloadWhenIdle();
    status = s;
    problems = p;
    activeProblems = a;
    checkNewProblems();
    $("offline").classList.add("hidden");
    render();
  } catch (e) {
    $("offline").classList.remove("hidden");
  }
}

function render() {
  if (!status) return;
  document.body.classList.toggle("paused", !!status.paused);
  $("paused-badge").classList.toggle("hidden", !status.paused);
  const badge = $("mode-badge");
  badge.textContent = status.demo_mode ? "DEMO MODE" : "LIVE";
  badge.className = "badge " + (status.demo_mode ? "demo" : "real");
  $("last-poll").textContent = status.last_poll ? "Updated " + fmtTime(status.last_poll) : "Waiting for first check...";

  ({ dashboard: renderDashboard, power: renderPower, ports: renderPorts, fiber: renderFiber,
     temperature: renderTemperature, cam: renderCam, history: renderHistory, map: renderMap,
     site: renderSitePage, device: renderDevicePage, speedtest: renderSpeedtest, services: renderServices,
     assistant: renderAssistantOnce, iraq: renderIraq }[currentTab] || (() => {}))();
  applyHighlight();
  addExportButtons();
}

// the search box (top bar) filters every tab to the matching devices / sites
let searchQuery = "";
// a new version of the page: reload only once, and never while the user is typing or has something open
let newVersion = 0;
function reloadWhenIdle() {
  const busy = document.activeElement && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
  const typed = [...document.querySelectorAll("#search, #chat-input")].some((i) => i.value.trim());
  const open = !$("bell-panel").classList.contains("hidden") || document.body.classList.contains("noc");
  let done = "";
  try { done = sessionStorage.getItem("reloadedFor") || ""; } catch (e) {}
  if (busy || typed || open || done === String(newVersion)) return;
  try { sessionStorage.setItem("reloadedFor", String(newVersion)); } catch (e) {}
  location.reload();
}
const matchesSearch = (d) => !searchQuery ||
  [d.name, d.ip, d.site, d.type].some((v) => String(v || "").toLowerCase().includes(searchQuery));
const devices = () => status.devices.filter((d) => d.enabled && matchesSearch(d));
const problemMatches = (p) => !searchQuery || p.host.toLowerCase().includes(searchQuery) ||
  devices().some((d) => d.name === p.host || d.site === p.host);
// device name, with a small "SIM" tag on simulated devices (not needed in full demo mode)
const FAULT_TAG = { fiber_cut: "✂️ FIBER CUT", overheat: "🌡️ OVERHEAT", device_down: "💥 FAILURE" };
const devName = (d) => esc(d.name) +
  (d.simulated && !status.demo_mode && status.show_sim_tag ? ' <span class="sim-tag">SIM</span>' : "") +
  (d.maintenance ? ' <span class="sim-tag" title="Planned maintenance: no alerts">🔧 MAINT</span>' : "") +
  (d.fault ? ` <span class="fault-tag">${FAULT_TAG[d.fault] || d.fault}</span>` : "");
const upText = (d) => d.reachable == null ? '<span class="muted">Unknown</span>'
  : d.reachable ? '<span class="up">Up</span>' : '<span class="down">Down</span>';

// ---------- Dashboard ----------

function renderDashboard() {
  const devs = devices();
  const up = devs.filter((d) => d.reachable).length;
  const active = activeProblems.filter((p) => !p.parent);     // grouped under a root cause: counted once
  const counts = [5, 4, 3, 2].map((s) => [s, active.filter((p) => p.severity === s).length]);
  $("summary").innerHTML =
    `<div class="sum" style="border-top-color:var(--ok)"><div class="n">${up}</div><div class="l">Devices up</div></div>
     <div class="sum" style="border-top-color:var(--down)"><div class="n">${devs.length - up}</div><div class="l">Devices down</div></div>` +
    counts.map(([s, n]) =>
      `<div class="sum" style="border-top-color:var(--sev-${s})"><div class="n">${n}</div><div class="l">${SEVERITY[s]}</div></div>`).join("");

  $("devices-body").innerHTML = devs.map((d) => `<tr data-dev="${esc(d.id)}">
      <td>${devName(d)}</td><td>${esc(d.ip)}</td><td>${esc(d.type)}</td><td>${upText(d)}</td>
      <td>${d.latency != null ? d.latency + " ms" : "-"}</td>
      <td>${slaHtml((slaData.devices[d.id] || {}).d7)}</td><td>${slaHtml((slaData.devices[d.id] || {}).d30)}</td>
      <td class="muted">${d.since ? fmtDuration(Date.now() / 1000 - d.since) : ""}</td></tr>`).join("");

  const now = Date.now() / 1000;
  const shown = problems.filter(problemMatches);
  // smart alerts: the problems caused by one root cause are listed under it (folded until clicked)
  // (the same cause can happen again later: each alert goes under the occurrence that was open when it started)
  const rcaRows = shown.filter((p) => p.key && p.key.startsWith("rca:"));
  const kids = {}, grouped = new Set();
  shown.forEach((p) => {
    if (!p.parent) return;
    const cands = rcaRows.filter((r) => r.key === p.parent);
    if (!cands.length) return;
    const owner = cands.reduce((a, r) => Math.abs(r.clock - p.clock) < Math.abs(a.clock - p.clock) ? r : a);
    (kids[owner.id] = kids[owner.id] || []).push(p);
    grouped.add(p.id);
  });
  const row = (p, child) => `<tr class="${child ? "rca-child" : p.key && p.key.startsWith("rca:") ? "rca-row" : ""}">
      <td>${fmtTime(p.clock)}</td>
      <td class="sev sev-${p.severity}">${SEVERITY[p.severity]}</td>
      <td>${p.r_clock ? fmtTime(p.r_clock) : ""}</td>
      <td class="${p.r_clock ? "st-resolved" : "st-problem"}">${p.r_clock ? "RESOLVED" : "PROBLEM"}</td>
      <td>${child ? "↳ " : ""}${esc(p.host)}</td>
      <td class="problem-cell"><span class="dot sev-${p.severity}"></span>${p.key && p.key.startsWith("rca:") ? "🧭 " : ""}${esc(p.name)}${
        kids[p.id] && !child ? ` <button class="link-btn rca-toggle" data-rca="${p.id}">${openRca.has(String(p.id)) ? "▾" : "▸"} ${kids[p.id].length} related alerts</button>` : ""}</td>
      <td>${fmtDuration((p.r_clock || now) - p.clock)}</td>
      <td>${ackCell(p)}</td></tr>`;
  const top = shown.filter((p) => !grouped.has(p.id));
  $("problems-body").innerHTML = top.length ? top.map((p) => row(p, false) +
      (openRca.has(String(p.id)) ? (kids[p.id] || []).map((k) => row(k, true)).join("") : "")).join("")
    : '<tr><td colspan="8" class="empty">No problems</td></tr>';
}

// open / fold the alerts grouped under a root cause
const openRca = new Set();
document.addEventListener("click", (e) => {
  const b = e.target.closest(".rca-toggle");
  if (!b) return;
  openRca.has(b.dataset.rca) ? openRca.delete(b.dataset.rca) : openRca.add(b.dataset.rca);
  renderDashboard();
});

// ---------- Power ----------

function renderPower() {
  renderSites();      // alerts are in the bell, not as banners
  renderPowerHours();
}

// ---------- Port speed ----------

function renderPorts() {
  const active = activeProblems.filter((p) => p.name.includes("speed dropped"));
  const dropped = new Set(active.map((p) => p.host + "|" + p.name.split(" ")[1]));
  $("ports-body").innerHTML = devices().filter((d) => d.checks.includes("ports")).map((d) => {
    let rows;
    if (!d.reachable) rows = `<tr><td colspan="3" class="empty">Device is down</td></tr>`;
    else if (!d.ports) rows = `<tr><td colspan="3" class="empty">${esc(d.error || "No SNMP data yet")}</td></tr>`;
    else rows = d.ports.map((p) => {
      const drop = dropped.has(d.name + "|" + p.name);
      return `<tr><td>${esc(p.name)}</td>
        <td>${p.up ? '<span class="up">Up</span>' : '<span class="muted">Down</span>'}</td>
        <td class="${drop ? "down" : ""}">${p.up ? p.speed + " Mbps" : "-"}${drop ? " ▼ dropped" : ""}</td></tr>`;
    }).join("");
    return `<div class="panel" data-dev="${esc(d.id)}"><h2>${devName(d)} <span class="muted">${esc(d.ip)}</span></h2>
      <table><thead><tr><th>Port</th><th>Link</th><th>Current speed</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }).join("");
}

$("reset-baselines").addEventListener("click", async () => {
  await fetch("/api/reset-baselines", { method: "POST" });
  refresh();
});

// ---------- Fiber ----------

function renderFiber() {
  const t = status.thresholds;
  $("fiber-legend").innerHTML =
    `<span><span class="dot" style="background:var(--ok)"></span>Normal</span>
     <span><span class="dot" style="background:var(--down)"></span>RX ≤ ${t.fiber_rx_red_dbm} dBm (too weak)</span>
     <span><span class="dot" style="background:var(--yellow)"></span>RX ≥ ${t.fiber_rx_yellow_dbm} dBm (too strong)</span>
     <span><span class="dot" style="background:var(--yellow)"></span>Optical temperature &gt; ${t.optical_temp_c} °C</span>`;
  const rows = [];
  devices().filter((d) => d.checks.includes("fiber")).forEach((d) => {
    if (!d.reachable) return rows.push(`<tr data-dev="${esc(d.id)}"><td>${devName(d)}</td><td colspan="4" class="down">Device is down</td></tr>`);
    if (!d.fiber || !d.fiber.length) return rows.push(`<tr data-dev="${esc(d.id)}"><td>${devName(d)}</td><td colspan="4" class="muted">${esc(d.error || "No SFP data")}</td></tr>`);
    d.fiber.forEach((f) => {
      const rxCls = f.rx == null ? "muted" : f.rx <= t.fiber_rx_red_dbm ? "down" : f.rx >= t.fiber_rx_yellow_dbm ? "warn" : "up";
      const tCls = f.temp == null ? "muted" : f.temp > t.optical_temp_c ? "warn" : "up";
      const state = rxCls === "down" ? '<span class="down">Signal too weak</span>'
        : rxCls === "warn" ? '<span class="warn">Signal too strong</span>'
        : tCls === "warn" ? '<span class="warn">Module hot</span>' : '<span class="up">OK</span>';
      rows.push(`<tr data-dev="${esc(d.id)}"><td>${devName(d)}</td><td>${esc(f.port)}</td>
        <td class="${rxCls}">${f.rx != null ? f.rx.toFixed(2) + " dBm" : "-"}</td>
        <td class="${tCls}">${f.temp != null ? f.temp + " °C" : "-"}</td><td>${state}</td></tr>`);
    });
  });
  $("fiber-body").innerHTML = rows.join("") || '<tr><td colspan="5" class="empty">No devices with the "fiber" check.</td></tr>';
}

// ---------- Temperature ----------

function renderTemperature() {
  const limit = status.thresholds.device_temp_c;
  $("temp-grid").innerHTML = devices().filter((d) => d.checks.includes("temperature")).map((d) => {
    const t = d.temperature;
    const cls = !d.reachable ? "bad" : t == null ? "unknown" : t > limit ? "bad" : t > limit - 10 ? "warn" : "ok";
    return `<div class="tile ${cls}" data-dev="${esc(d.id)}">
      <div class="name">${devName(d)}</div>
      <div class="big">${!d.reachable ? "DOWN" : t == null ? "--" : t.toFixed(1) + " °C"}</div>
      <div class="info">${esc(d.ip)} · alert above ${limit} °C${d.error ? " · " + esc(d.error) : ""}</div></div>`;
  }).join("") || '<div class="empty">No devices with the "temperature" check.</div>';
}

// ---------- Camera ----------

let camBuilt = "";
function renderCam() {
  const cams = devices().filter((d) => d.checks.includes("camera"));
  const key = JSON.stringify(cams.map((c) => [c.id, c.camera_url, c.simulated, c.name]));
  if (key !== camBuilt) {       // build the video boxes only once, so the stream is not restarted
    camBuilt = key;
    $("cam-body").innerHTML = '<div class="cams">' + cams.map((c) => `<div class="panel" data-dev="${esc(c.id)}">
      <div class="cam-head"><h2>${devName(c)} <span class="muted">${esc(c.ip)}</span></h2><span id="cam-st-${c.id}"></span></div>
      <div class="cam-view" id="cam-view-${c.id}">${
        c.simulated ? `<canvas id="cam-canvas-${c.id}" width="640" height="360"></canvas>`
        : c.camera_url ? `<img id="cam-img-${c.id}" src="${esc(c.camera_url)}" alt="camera">`
        : "No camera URL yet.<br>Open Settings and paste the camera's MJPEG or snapshot address."}</div>
      <div id="cam-alert-${c.id}"></div></div>`).join("") + "</div>";
    cams.forEach((c) => {
      const img = $("cam-img-" + c.id);
      if (img && c.camera_refresh_seconds > 0) {
        setInterval(() => { img.src = c.camera_url + (c.camera_url.includes("?") ? "&" : "?") + "_t=" + Date.now(); },
          c.camera_refresh_seconds * 1000);
      }
    });
  }
  cams.forEach((c) => {
    $("cam-st-" + c.id).innerHTML = upText(c);
    $("cam-alert-" + c.id).innerHTML = c.reachable === false
      ? `<div class="alert" style="margin-top:10px">📷 Camera offline: no ping reply since ${fmtTime(c.since)}</div>` : "";
  });
}

function drawDemoCameras() {
  if (!status || currentTab !== "cam") return;
  devices().filter((d) => d.checks.includes("camera")).forEach((c) => {
    const cv = $("cam-canvas-" + c.id);
    if (!cv) return;
    const g = cv.getContext("2d");
    if (!c.reachable) {
      g.fillStyle = "#000"; g.fillRect(0, 0, 640, 360);
      g.fillStyle = "#e45959"; g.font = "bold 30px Segoe UI"; g.fillText("NO SIGNAL", 240, 190);
      return;
    }
    const grd = g.createLinearGradient(0, 0, 640, 360);
    grd.addColorStop(0, "#23303a"); grd.addColorStop(1, "#151a1f");
    g.fillStyle = grd; g.fillRect(0, 0, 640, 360);
    const x = 320 + Math.sin(Date.now() / 1500) * 220;
    g.fillStyle = "#4f9bd9"; g.beginPath(); g.arc(x, 220, 24, 0, Math.PI * 2); g.fill();
    g.fillStyle = "#59db8f"; g.fillRect(0, 300, 640, 60);
    g.fillStyle = "#fff"; g.font = "16px Consolas, monospace";
    g.fillText("DEMO CAMERA  " + new Date().toLocaleString(), 14, 26);
    g.fillStyle = "#e45959"; g.beginPath(); g.arc(620, 20, 7, 0, Math.PI * 2); g.fill();
  });
}

// ---------- Settings ----------

async function loadSettings() {
  config = await fetch("/api/config").then((r) => r.json());
  const t = config.thresholds || {};
  $("set-demo").checked = !!config.demo_mode;
  $("set-live").checked = !config.paused;
  $("set-random-faults").checked = config.random_demo_faults !== false;
  $("set-alarm-sound").checked = config.alarm_sound !== false;
  const wr = config.weekly_report || {};
  $("set-weekly").checked = wr.enabled !== false;
  $("set-weekly-day").value = wr.weekday ?? 6;
  $("set-weekly-hour").value = wr.hour ?? 8;
  $("set-ai-key").value = (config.assistant || {}).api_key || "";
  $("set-ai-model").value = (config.assistant || {}).model || "";
  loadMaintenance();
  loadAudit();
  loadDiscovery();
  loadTunnel();
  const fa = config.face_alert || {};
  $("set-face-on").checked = !!fa.enabled;
  $("set-face-source").value = fa.source || "webcam";
  $("set-face-rtsp").value = fa.rtsp_url || "";
  $("set-face-cooldown").value = fa.cooldown_seconds || 60;
  loadKnownFaces();
  $("set-interval").value = config.poll_interval_seconds;
  $("set-rx-red").value = t.fiber_rx_red_dbm;
  $("set-rx-yellow").value = t.fiber_rx_yellow_dbm;
  $("set-opt-temp").value = t.optical_temp_c;
  $("set-dev-temp").value = t.device_temp_c;
  const al = config.alerts || {}, wa = al.whatsapp || {}, tg = al.telegram || {}, nt = al.ntfy || {};
  $("set-alert-demo").checked = !!al.send_in_demo_mode;
  $("set-notify-logins").checked = al.notify_logins !== false;
  $("set-site-alerts").checked = al.simulated_site_alerts !== false;
  $("set-esc-min").value = al.escalate_minutes ?? 5;
  $("set-esc-topic").value = al.escalation_topic || "";
  const catDefaults = { device: true, power: true, fiber_high: true, fiber_low: true, ports: false, temperature: false };
  document.querySelectorAll("#alert-categories input").forEach((c) =>
    (c.checked = (al.categories || {})[c.dataset.cat] ?? catDefaults[c.dataset.cat]));
  loadLogins();
  $("set-nt-enabled").checked = !!nt.enabled;
  // a long random name, so nobody else can guess the topic and read the alerts
  $("set-nt-topic").value = nt.topic || "netmonitor-" + Math.random().toString(36).slice(2, 10);
  $("set-tg-enabled").checked = !!tg.enabled;
  $("set-tg-token").value = tg.bot_token || "";
  $("set-tg-chat").value = tg.chat_id || "";
  $("set-wa-enabled").checked = !!wa.enabled;
  $("set-wa-phone").value = wa.phone || "";
  $("set-wa-key").value = wa.apikey || "";
  $("set-sim-tag").checked = config.show_sim_tag !== false;
  renderDeviceRows();
}

function renderDeviceRows() {
  $("settings-devices").innerHTML = config.devices.map((d, i) => `<tr>
    <td><input type="checkbox" data-i="${i}" data-f="enabled" ${d.enabled !== false ? "checked" : ""}></td>
    <td><input type="checkbox" data-i="${i}" data-f="simulated" ${d.simulated ? "checked" : ""}></td>
    <td><input type="text" data-i="${i}" data-f="name" value="${esc(d.name)}"></td>
    <td class="muted">${esc(TYPES[d.type] ? TYPES[d.type].label : d.type)}</td>
    <td><input type="text" data-i="${i}" data-f="ip" value="${esc(d.ip)}"></td>
    <td>${d.checks.some((c) => ["ports", "fiber", "temperature"].includes(c))
      ? `<input type="text" data-i="${i}" data-f="snmp_community" value="${esc(d.snmp_community)}">` : '<span class="muted">not needed</span>'}</td>
    <td><select data-i="${i}" data-f="uplink">${[["", "— none —"], ["internet", "Internet"]]
        .concat(config.devices.filter((o) => o.id !== d.id).map((o) => [o.id, o.name]))
        .map(([v, n]) => `<option value="${esc(v)}" ${(d.uplink || "") === v ? "selected" : ""}>${esc(n)}</option>`).join("")}</select></td>
    <td>${d.checks.includes("camera")
      ? `<input type="text" data-i="${i}" data-f="camera_url" placeholder="Camera URL: http://ip/video.mjpg" value="${esc(d.camera_url)}">`
      : d.checks.includes("power")
      ? `<select data-i="${i}" data-f="power_source">${[["", "Power source: other"], ["national", "Main"], ["generator", "Generator"]]
          .map(([v, n]) => `<option value="${v}" ${(d.power_source || "") === v ? "selected" : ""}>${n}</option>`).join("")}</select>`
      : ""}</td>
    <td><button class="icon-btn" data-del="${i}" title="Delete device">✕</button></td></tr>`).join("");
  document.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", () => {
    readDeviceInputs();
    const d = config.devices[b.dataset.del];
    if (!confirm(`Delete "${d.name}"? (Click Save after to keep the change)`)) return;
    config.devices.splice(Number(b.dataset.del), 1);
    renderDeviceRows();
  }));
}

// Device kinds that can be added from the Settings page, with what each one checks
const TYPES = {
  mikrotik: { label: "MikroTik router", checks: ["ping", "ports", "temperature"], snmp: true },
  cisco: { label: "Cisco switch (with fiber)", checks: ["ping", "ports", "fiber", "temperature"], snmp: true },
  switch: { label: "Switch (ports only)", checks: ["ping", "ports"], snmp: true, devType: "cisco" },
  power: { label: "Power sensor (Main / Generator)", checks: ["ping", "power"] },
  camera: { label: "IP camera", checks: ["ping", "camera"] },
  server: { label: "Server / PC (ping)", checks: ["ping"] },
};
$("new-type").innerHTML = Object.entries(TYPES).map(([k, t]) => `<option value="${k}">${t.label}</option>`).join("");

$("add-device").addEventListener("click", () => {
  readDeviceInputs();
  const kind = $("new-type").value, t = TYPES[kind];
  const name = $("new-name").value.trim() || t.label;
  let id = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "device";
  while (config.devices.some((d) => d.id === id)) id += "_2";
  const dev = { id, name, type: t.devType || kind, ip: $("new-ip").value.trim() || "10.0.0." + (config.devices.length + 10),
                simulated: $("new-sim").checked, checks: t.checks };
  if (t.snmp) dev.snmp_community = "public";
  if (kind === "camera") Object.assign(dev, { camera_url: "", camera_refresh_seconds: 0 });
  config.devices.push(dev);
  $("new-name").value = $("new-ip").value = "";
  renderDeviceRows();
  $("save-msg").textContent = "Device added. Click Save to keep it.";
});

function readDeviceInputs() {
  document.querySelectorAll("#settings-devices input, #settings-devices select").forEach((inp) => {
    const d = config.devices[inp.dataset.i];
    d[inp.dataset.f] = inp.type === "checkbox" ? inp.checked : inp.value.trim();
  });
}

$("save-settings").addEventListener("click", () => saveSettings());

async function saveSettings() {
  config.demo_mode = $("set-demo").checked;
  config.random_demo_faults = $("set-random-faults").checked;
  config.alarm_sound = $("set-alarm-sound").checked;
  config.face_alert = { enabled: $("set-face-on").checked, source: $("set-face-source").value,
                        rtsp_url: $("set-face-rtsp").value.trim(),
                        cooldown_seconds: Math.max(10, Number($("set-face-cooldown").value) || 60),
                        interval_seconds: (config.face_alert || {}).interval_seconds || 1 };
  config.assistant = { api_key: $("set-ai-key").value.trim(), model: $("set-ai-model").value.trim() || "claude-sonnet-5-5" };
  config.weekly_report = { enabled: $("set-weekly").checked, weekday: Number($("set-weekly-day").value),
                           hour: Math.min(23, Math.max(0, Number($("set-weekly-hour").value) || 8)) };
  delete config.paused;          // the Live switch saves itself (POST /api/pause)
  delete config.maintenance;     // maintenance has its own buttons
  config.poll_interval_seconds = Math.max(5, Number($("set-interval").value) || 30);
  config.thresholds = {
    fiber_rx_red_dbm: Number($("set-rx-red").value),
    fiber_rx_yellow_dbm: Number($("set-rx-yellow").value),
    optical_temp_c: Number($("set-opt-temp").value),
    device_temp_c: Number($("set-dev-temp").value),
  };
  config.alerts = {
    send_in_demo_mode: $("set-alert-demo").checked,
    notify_logins: $("set-notify-logins").checked,
    simulated_site_alerts: $("set-site-alerts").checked,
    ack_reminder_minutes: (config.alerts || {}).ack_reminder_minutes ?? 5,
    escalate_minutes: Math.max(1, Number($("set-esc-min").value) || 5),
    escalation_topic: $("set-esc-topic").value.trim(),
    categories: Object.fromEntries([...document.querySelectorAll("#alert-categories input")].map((c) => [c.dataset.cat, c.checked])),
    ntfy: { enabled: $("set-nt-enabled").checked, topic: $("set-nt-topic").value.trim() },
    telegram: { enabled: $("set-tg-enabled").checked, bot_token: $("set-tg-token").value.trim(),
                chat_id: $("set-tg-chat").value.trim() },
    whatsapp: { enabled: $("set-wa-enabled").checked, phone: $("set-wa-phone").value.trim(),
                apikey: $("set-wa-key").value.trim() },
  };
  config.show_sim_tag = $("set-sim-tag").checked;
  readDeviceInputs();
  const r = await saveConfig();
  $("save-msg").textContent = r.ok ? "Saved ✓" : "Save failed";
  setTimeout(() => ($("save-msg").textContent = ""), 3000);
  setTimeout(refresh, 800);
}

const saveConfig = () => fetch("/api/config", { method: "POST", headers: { "Content-Type": "application/json" },
                                                body: JSON.stringify(config) });

$("test-nt").addEventListener("click", async () => {
  $("set-nt-enabled").checked = true;
  await saveSettings();
  $("test-nt-msg").textContent = "Sending...";
  const res = await fetch("/api/test-ntfy", { method: "POST" }).then((r) => r.json());
  $("test-nt-msg").innerHTML = res.ok ? '<span class="up">Sent ✓ check your phone</span>'
    : '<span class="down">Failed:</span> ' + esc(res.reply);
});

$("find-tg").addEventListener("click", async () => {
  const msg = $("test-tg-msg");
  msg.textContent = "Looking...";
  const res = await fetch("/api/telegram-chats", { method: "POST", headers: { "Content-Type": "application/json" },
                                                   body: JSON.stringify({ bot_token: $("set-tg-token").value }) })
    .then((r) => r.json());
  if (!res.ok) return (msg.innerHTML = '<span class="down">Failed:</span> ' + esc(res.reply));
  if (!res.chats.length) return (msg.innerHTML =
    '<span class="warn">No chat found. Open your bot in Telegram, press Start (or send "hi"), then try again.</span>');
  const c = res.chats[res.chats.length - 1];
  $("set-tg-chat").value = c.id;
  $("set-tg-enabled").checked = true;
  await saveSettings();
  msg.innerHTML = `<span class="up">Found: ${esc(c.name)} ✓ saved. Now press "Send test message".</span>`;
});

$("test-tg").addEventListener("click", async () => {
  await saveSettings();
  $("test-tg-msg").textContent = "Sending...";
  const res = await fetch("/api/test-telegram", { method: "POST" }).then((r) => r.json());
  $("test-tg-msg").innerHTML = res.ok ? '<span class="up">Sent ✓ check Telegram</span>'
    : '<span class="down">Failed:</span> ' + esc(res.reply);
});

$("test-wa").addEventListener("click", async () => {
  await saveSettings();                   // save the phone and key first
  $("test-wa-msg").textContent = "Sending...";
  const res = await fetch("/api/test-whatsapp", { method: "POST" }).then((r) => r.json());
  $("test-wa-msg").innerHTML = res.ok ? '<span class="up">Sent ✓ check your WhatsApp</span>'
    : '<span class="down">Failed:</span> ' + esc(res.reply);
});

refresh();
setInterval(refresh, 3000);
setInterval(drawDemoCameras, 200);
