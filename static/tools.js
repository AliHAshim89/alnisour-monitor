// Speed Test, Services, Assistant, Iraq map, device discovery, and Ping / Reboot on the device page.
// Uses the helpers from app.js and features.js.

// ---------- Speed Test ----------

const SPEED_KINDS = { general: "🌍 General internet", youtube: "▶️ YouTube", facebook: "📘 Facebook", instagram: "📸 Instagram" };
const SPEED_COLORS = { general: "#6b7ce0", youtube: "#e45959", facebook: "#4f9bd9", instagram: "#c38bff" };
const SPEED_SOURCES = { browser: "🌐 Browser", android: "📱 App", server: "🖥️ Monitor PC" };
let speedData = null, speedFetched = 0;

// The tests run here in the browser, so they measure the Wi-Fi / mobile data of the device you are looking with
// (on the website a test on the server would only measure the data centre). Every address below answers
// browsers from any site (CORS), and they are the real servers of each service.
const YT_IDS = ["aqz-KE-bpKQ", "9bZkp7q19f0", "RgKAFK5djSk", "OPf0YbXqDm0", "kJQP7kiw5Fk", "dQw4w9WgXcQ"];
const SPEED_CDN = {
  general: { ping: "https://speed.cloudflare.com/__down?bytes=0",
             files: ["https://speed.cloudflare.com/__down?bytes=25000000"], up: "https://speed.cloudflare.com/__up",
             seconds: 8, maxMB: 150 },
  youtube: { ping: "https://i.ytimg.com/vi/aqz-KE-bpKQ/default.jpg",
             files: YT_IDS.map((id) => `https://i.ytimg.com/vi/${id}/maxresdefault.jpg`), seconds: 6, maxMB: 60, streams: 8 },
  facebook: { ping: "https://static.xx.fbcdn.net/rsrc.php/v4/yD/r/R0fBIMurK8v.png",
              files: ["https://static.xx.fbcdn.net/rsrc.php/v4/yD/r/R0fBIMurK8v.png"], seconds: 6, maxMB: 60 },
  instagram: { ping: "https://static.cdninstagram.com/rsrc.php/v4/yD/r/R0fBIMurK8v.png",
               files: ["https://static.cdninstagram.com/rsrc.php/v4/yD/r/R0fBIMurK8v.png",
                       "https://static.cdninstagram.com/rsrc.php/v4/ym/r/vO5wV-aroEg.js"], seconds: 6, maxMB: 60 },
};
// a new address each time makes Cloudflare send fresh data; the other services must NOT get one, or their
// nearby servers (CDN) would not have it and fetch it from far away (the browser cache is skipped with no-store)
const bust = (url) => url.includes("cloudflare") ? url + (url.includes("?") ? "&" : "?") + "nm=" + Math.random().toString(36).slice(2) : url;
let speedLive = {}, speedBusy = false, speedNet = null, speedNetAsk = null;

async function speedPing(url) {
  // best of 6 small requests on an open connection (the first one also opens it, so it is not counted).
  // The time the server itself spent (Cloudflare reports it) is taken off, so what is left is the network.
  let best = null;
  performance.clearResourceTimings();      // room for the new timings (the list is full after a download)
  for (let i = 0; i < 6; i++) {
    const u = bust(url), start = performance.now();
    const r = await fetch(u, { method: "HEAD", cache: "no-store" });
    let ms = performance.now() - start;
    const e = performance.getEntriesByName(u).pop();
    if (e && e.responseStart > 0) ms = e.responseStart - e.requestStart;
    const server = [...(r.headers.get("server-timing") || "").matchAll(/cfSpeed\w+;dur=([\d.]+)/g)].reduce((s, m) => s + +m[1], 0);
    if (i > 0) best = Math.min(best ?? Infinity, Math.max(ms - server, 1));
  }
  return Math.round(best * 10) / 10;
}

async function speedDownload(cdn, onRate) {
  // 4 downloads at once (8 for YouTube's small pictures) for a few seconds; counts the bytes as they arrive
  let bytes = 0, first = null, n = 0;
  const end = performance.now() + cdn.seconds * 1000, cap = cdn.maxMB * 1e6;
  const rate = () => first && performance.now() > first ? bytes * 8 / ((performance.now() - first) / 1000) / 1e6 : 0;
  const ctl = new AbortController();
  const worker = async () => {
    while (performance.now() < end && bytes < cap) {
      const r = await fetch(bust(cdn.files[n++ % cdn.files.length]), { cache: "no-store", signal: ctl.signal });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const reader = r.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        first = first || performance.now();
        bytes += value.length;
        onRate(rate());
        if (performance.now() > end || bytes >= cap) { ctl.abort(); break; }
      }
    }
  };
  await Promise.all(Array.from({ length: cdn.streams || 4 }, () => worker().catch((e) => { if (e.name !== "AbortError") throw e; })));
  return Math.round(rate() * 100) / 100;
}

async function speedUpload(url, onRate) {
  const chunk = new Blob([crypto.getRandomValues(new Uint8Array(65536))].concat(Array(15).fill(new Uint8Array(65536))));  // 1 MB
  let bytes = 0;
  const start = performance.now(), end = start + 6000;
  const worker = async () => {
    while (performance.now() < end && bytes < 40e6) {
      await fetch(bust(url), { method: "POST", body: chunk, cache: "no-store" });
      bytes += chunk.size;
      onRate(bytes * 8 / ((performance.now() - start) / 1000) / 1e6);
    }
  };
  await Promise.all([0, 1, 2].map(worker));
  return Math.round(bytes * 8 / ((performance.now() - start) / 1000) / 1e6 * 100) / 100;
}

async function speedNetwork() {
  // which internet company / city this device is on (asked from Cloudflare, ipwho.is if that fails)
  const kind = navigator.connection && navigator.connection.type;
  const how = kind === "wifi" ? "📶 Wi-Fi" : kind === "cellular" ? "📱 Mobile data" : kind === "ethernet" ? "🔌 Cable" : "";
  try {
    const m = await fetch("https://speed.cloudflare.com/meta", { cache: "no-store" }).then((r) => r.json());
    return { isp: m.asOrganization, city: m.city, ip: m.clientIp, how };
  } catch (e) {}
  try {
    const m = await fetch("https://ipwho.is/").then((r) => r.json());
    return { isp: m.connection && (m.connection.isp || m.connection.org), city: m.city, ip: m.ip, how };
  } catch (e) {}
  return { how };
}

async function runSpeedKind(kind) {
  const cdn = SPEED_CDN[kind];
  await speedNetAsk;
  const net = speedNet || {};
  const t = { kind, ok: false, down_mbps: null, up_mbps: null, ping_ms: null, error: null,
              network: [net.isp, net.city].filter(Boolean).join(" · ") };
  const live = speedLive[kind] = { step: "Ping…" };
  const show = () => drawSpeedCards();
  try {
    show();
    t.ping_ms = await speedPing(cdn.ping);
    live.ping = t.ping_ms; live.step = "Download…"; show();
    t.down_mbps = await speedDownload(cdn, (v) => { live.rate = v; show(); });
    live.down = t.down_mbps;
    if (cdn.up) {
      live.step = "Upload…"; live.rate = 0; show();
      t.up_mbps = await speedUpload(cdn.up, (v) => { live.rate = v; show(); });
    }
    t.ok = true;
  } catch (e) {
    t.error = navigator.onLine === false ? "No internet on this device" : `Could not reach ${new URL(cdn.ping).host}`;
  }
  delete speedLive[kind];
  await fetch("/api/speedtest/save", { method: "POST", headers: { "Content-Type": "application/json" },
                                       body: JSON.stringify(t) }).catch(() => {});
}

function drawSpeedNet() {
  const n = speedNet;
  $("speed-net").innerHTML = !n ? '<span class="muted">Finding your network…</span>'
    : `<b>Your network:</b> ${esc(n.how || "")} ${esc(n.isp || "Unknown")}${n.city ? " · " + esc(n.city) : ""}`
      + `${n.ip ? ` <span class="muted">· IP ${esc(n.ip)}</span>` : ""}`;
}

function drawSpeedCards() {
  const L = (speedData && speedData.latest) || {};
  $("speed-running").innerHTML = speedBusy ? '<span class="warn">⏳ Testing this device\'s internet… keep this page open</span>' : "";
  $("speed-cards").innerHTML = Object.entries(SPEED_KINDS).map(([k, label]) => {
    const t = L[k], live = speedLive[k];
    const val = (v, unit) => v == null ? "-" : `${v}<small> ${unit}</small>`;
    const body = live ? `
        <div class="speed-big">${live.rate != null ? val(live.rate.toFixed(1), "Mbps") : "…"}</div><div class="warn">${live.step}</div>
        <div class="speed-row">${live.ping != null ? `<span>Ping <b>${val(live.ping, "ms")}</b></span>` : ""}${
          live.down != null ? `<span>Download <b>${val(live.down, "Mbps")}</b></span>` : ""}</div>`
      : t ? (t.ok ? `
        <div class="speed-big">${val(t.down_mbps, "Mbps")}</div><div class="muted">Download</div>
        <div class="speed-row"><span>Ping <b>${val(t.ping_ms, "ms")}</b></span>${t.up_mbps != null ? `<span>Upload <b>${val(t.up_mbps, "Mbps")}</b></span>` : ""}</div>`
        : `<div class="down" style="margin:10px 0">Failed: ${esc(t.error)}</div>`)
        + `<div class="muted small-text">${fmtTime(t.clock)}${t.network ? " · " + esc(t.network) : ""}</div>` : '<div class="empty">Not tested yet</div>';
    return `<div class="speed-card ${t && !t.ok && !live ? "bad" : ""}" style="border-top-color:${SPEED_COLORS[k]}">
      <div class="speed-head"><b>${label}</b><button class="btn secondary small" data-speed-run="${k}" ${speedBusy ? "disabled" : ""}>Run now</button></div>
      ${body}
    </div>`;
  }).join("");
  $("speed-run-all").disabled = speedBusy;
}

async function renderSpeedtest(force) {
  if (!speedNetAsk) { drawSpeedNet(); speedNetAsk = speedNetwork().then((n) => { speedNet = n; drawSpeedNet(); }); }
  if (!force && speedData && Date.now() - speedFetched < 10000 && $("speed-cards").innerHTML) return;
  speedFetched = Date.now();
  speedData = await fetch("/api/speedtest?limit=300").then((r) => r.json());
  drawSpeedCards();
  const hist = (speedData.history || []).slice().reverse();
  const to = Date.now() / 1000, from = Math.min(to - 6 * 3600, ...hist.map((t) => t.clock));
  lineChart($("speed-chart"), Object.keys(SPEED_KINDS).map((k) => ({
    name: SPEED_KINDS[k], color: SPEED_COLORS[k],
    points: hist.filter((t) => t.kind === k && t.ok && t.down_mbps != null).map((t) => [t.clock, t.down_mbps]) })),
    { from, to, fmtY: (v) => v + " Mbps", min: 0, legend: true, height: 260 });
  $("speed-body").innerHTML = (speedData.history || []).slice(0, 40).map((t) => `<tr><td>${fmtTime(t.clock)}</td>
    <td>${SPEED_KINDS[t.kind] || esc(t.kind)}</td><td>${t.down_mbps ?? "-"}</td><td>${t.up_mbps ?? "-"}</td><td>${t.ping_ms ?? "-"}</td>
    <td class="wrap">${SPEED_SOURCES[t.source || "server"] || ""} ${esc(t.network || "")}</td>
    <td>${t.ok ? '<span class="up">OK</span>' : `<span class="down">${esc(t.error)}</span>`}</td></tr>`).join("")
    || '<tr><td colspan="7" class="empty">No tests yet</td></tr>';
}
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-speed-run]");
  if (!b) return;
  if (speedBusy) return;
  speedBusy = true;
  try {
    for (const k of b.dataset.speedRun === "all" ? Object.keys(SPEED_KINDS) : [b.dataset.speedRun]) {
      await runSpeedKind(k);
      await renderSpeedtest(true);
    }
  } finally {
    speedBusy = false;
    speedLive = {};
    await renderSpeedtest(true);
  }
});

// ---------- Websites & services ----------

async function renderServices() {
  const list = await fetch("/api/services").then((r) => r.json());
  $("services-body").innerHTML = list.map((s) => `<tr data-service="${esc(s.id)}">
    <td><b>${esc(s.name)}</b></td><td class="wrap"><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.url)}</a></td>
    <td>${s.up == null ? '<span class="muted">Checking…</span>' : s.up ? '<span class="up">UP</span>' : '<span class="down">DOWN</span>'}</td>
    <td>${s.latency_ms != null ? s.latency_ms + " ms" : "-"}</td><td>${counter(s.since)}</td>
    <td class="wrap muted">${esc(s.error || "")}</td>
    <td>${me.role === "admin" ? `<button class="icon-btn" data-svc-del="${esc(s.id)}" title="Remove">✕</button>` : ""}</td></tr>`).join("")
    || '<tr><td colspan="7" class="empty">No services</td></tr>';
  $("svc-add-row").classList.toggle("hidden", me.role !== "admin");
}
async function servicesCall(body) {
  const res = await fetch("/api/services", { method: "POST", headers: { "Content-Type": "application/json" },
                                             body: JSON.stringify(body) }).then((r) => r.json());
  $("svc-msg").innerHTML = res.ok ? '<span class="up">Saved ✓ (checked within a minute)</span>' : `<span class="down">${esc(res.error)}</span>`;
  renderServices();
}
$("svc-add").addEventListener("click", () => servicesCall({ action: "add", name: $("svc-name").value, url: $("svc-url").value }));
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-svc-del]");
  if (b && confirm("Remove this service?")) servicesCall({ action: "remove", id: b.dataset.svcDel });
});

// ---------- Assistant (chat) ----------

const chat = [];
function renderAssistant() {
  $("chat-log").innerHTML = chat.map((m) => `<div class="msg ${m.role}" dir="auto">${esc(m.text).replace(/\n/g, "<br>")}
    ${m.mode ? `<small class="muted">${t(m.mode === "ai" ? "AI mode" : "from live data")}</small>` : ""}</div>`).join("")
    || `<div class="empty">Ask anything about the network — in English or Arabic.<br>The answers come from the live data.</div>`;
  $("chat-log").scrollTop = $("chat-log").scrollHeight;
}
const renderAssistantOnce = () => {
  if (!$("chat-log").innerHTML) renderAssistant();
  // the site list for the "Status of a site" drop-down (all sites)
  const sites = [...new Set(status.devices.filter((d) => d.enabled).map((d) => d.site))];
  const opts = `<option value="">${t("📍 Status of a site…")}</option>` + sites.map((s) => `<option value="${esc(s)}">${esc(siteName(s))}</option>`).join("");
  if ($("chat-site").dataset.html !== opts) { $("chat-site").innerHTML = opts; $("chat-site").dataset.html = opts; }
};
$("chat-site").addEventListener("change", () => {
  const site = $("chat-site").value;
  $("chat-site").value = "";
  if (site) sendChat(LANG === "ar" ? `شنو وضع ${siteName(site)}؟` : `What is the status of ${site}?`);
});

async function sendChat(text) {
  text = text.trim();
  if (!text) return;
  chat.push({ role: "user", text });
  $("chat-input").value = "";
  renderAssistant();
  $("chat-send").disabled = true;
  try {
    const r = await fetch("/api/assistant", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: text, history: chat.slice(-9, -1) }) }).then((x) => x.json());
    chat.push({ role: "assistant", text: r.reply || r.error, mode: r.mode });
  } catch (e) {
    chat.push({ role: "assistant", text: t("Cannot reach the server.") });
  }
  $("chat-send").disabled = false;
  renderAssistant();
}
$("chat-send").addEventListener("click", () => sendChat($("chat-input").value));
$("chat-input").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendChat($("chat-input").value); } });
document.addEventListener("click", (e) => {
  const s = e.target.closest("[data-ask]");
  if (s) sendChat((LANG === "ar" && s.dataset.askAr) || s.dataset.ask);
});

// ---------- Iraq map: every site as a city, colored by its status ----------

// Al-Nisour is in Baghdad: it is drawn just beside it
const CITY_POS = { "Al-Nisour": [43.55, 33.05], Baghdad: [44.60, 33.31], Basra: [47.78, 30.51], Mosul: [43.13, 36.34],
                   Erbil: [44.01, 36.19], Najaf: [44.33, 32.03], Karbala: [44.02, 32.62], Samarra: [43.87, 34.20],
                   Kirkuk: [44.39, 35.47], Diyala: [44.97, 33.75], Anbar: [43.30, 33.42], Kut: [45.82, 32.51],
                   Nasiriyah: [46.26, 31.04], Amarah: [47.15, 31.84], Diwaniyah: [44.92, 31.99], Hillah: [44.42, 32.48],
                   Sulaymaniyah: [45.43, 35.56], Duhok: [43.00, 36.87], Ramadi: [43.30, 33.42], Tikrit: [43.68, 34.60] };
const IRAQ = [[42.36, 37.11], [44.79, 37.15], [45.42, 35.98], [46.08, 35.68], [45.65, 34.75], [45.42, 33.97], [46.11, 33.02],
              [47.33, 32.47], [47.85, 31.71], [47.69, 30.98], [48.0, 30.45], [48.57, 29.93], [47.97, 29.98], [47.3, 30.06],
              [46.57, 29.1], [44.7, 29.18], [42.08, 31.11], [40.4, 31.95], [39.2, 32.16], [38.79, 33.38], [41.0, 34.42],
              [41.38, 35.62], [41.29, 36.36], [42.36, 37.11]];
const geo = ([lon, lat]) => [(lon - 38.4) * 80, (37.6 - lat) * 95];

function renderIraq() {
  const sites = siteList(status.devices.filter((d) => d.enabled));
  const info = Object.fromEntries(sitesData.map((s) => [s.site, s]));
  const shape = IRAQ.map((p) => geo(p).map((v) => v.toFixed(1)).join(",")).join(" ");
  let unknown = 0;
  const dots = sites.map((s) => {
    const pos = CITY_POS[s.site] || [40.2 + (unknown++) * 0.9, 30.0];          // cities without a position: bottom-left
    const [x, y] = geo(pos);
    const netDown = s.devs.filter((d) => !d.power_source && d.reachable === false).length;
    const state = s.source === "none" || netDown === s.devs.filter((d) => !d.power_source).length && netDown ? "dark"
      : netDown ? "warn" : s.source === "generator" ? "gen" : "ok";
    const label = { dark: "DOWN / battery", warn: `${netDown} device(s) down`, gen: "On generator", ok: "All OK" }[state];
    const bat = info[s.site]?.battery;
    // heat: average device temperature of the site, as a colored glow (blue = cool ... red = hot)
    const temps = s.devs.map((d) => d.temperature).filter((t) => t != null);
    const temp = temps.length ? temps.reduce((a, b) => a + b, 0) / temps.length : null;
    const hue = temp == null ? null : Math.max(0, Math.min(220, 220 - (temp - 25) * 8.8));
    const heat = temp == null ? "" : `<circle r="44" class="city-heat" fill="hsl(${hue.toFixed(0)},85%,55%)"></circle>`;
    return `<g class="city city-${state}" data-city="${esc(s.site)}" transform="translate(${x.toFixed(1)},${y.toFixed(1)})">
      ${heat}<circle class="city-pulse" r="22"></circle><circle r="11"></circle>
      ${temp != null ? `<text x="16" y="5" class="city-temp">${temp.toFixed(0)}°C</text>` : ""}
      <text y="-18" text-anchor="middle" class="city-name">${esc(s.site)}</text>
      <text y="30" text-anchor="middle" class="city-sub">${label}${bat && s.source === "none" ? ` · 🔋${Math.round(bat.percent)}%` : ""}</text>
      <title>${esc(s.site)}: ${label}</title></g>`;
  }).join("");
  $("iraq-map").innerHTML = `<svg viewBox="0 0 830 790" class="iraq">
      <polygon points="${shape}" class="iraq-land"></polygon>${dots}</svg>`;
  $("iraq-legend").innerHTML = `<span><span class="dot" style="background:var(--ok)"></span>All OK (main power)</span>
    <span><span class="dot" style="background:var(--sev-3)"></span>On generator</span>
    <span><span class="dot" style="background:var(--yellow)"></span>Some devices down</span>
    <span><span class="dot" style="background:var(--down)"></span>Site down / on battery</span>
    <span>Glow = temperature: <span style="color:hsl(210,85%,60%)">● cool</span> <span style="color:hsl(120,85%,45%)">● mild</span> <span style="color:hsl(0,85%,55%)">● hot</span></span>
    <span class="muted">Click a city to open it.</span>`;
}
document.addEventListener("click", (e) => {
  const c = e.target.closest("[data-city]");
  if (c) openSite(c.dataset.city);
});

// ---------- Access from anywhere (Settings) ----------

async function loadTunnel() {
  const t = await fetch("/api/public-url").then((r) => r.json()).catch(() => null);
  if (!t) return;
  $("tunnel-status").innerHTML = !t.installed
    ? 'Not set up yet: put <b>cloudflared.exe</b> in <code>D:\\claude\\netmonitor\\data</code> and it starts by itself.'
    : t.url ? `<span class="up">● Online.</span> Open from any phone or PC, on any network:<br>
        <a href="${esc(t.url)}" target="_blank"><b>${esc(t.url)}</b></a>
        <button class="btn secondary small" id="tunnel-copy">Copy</button><br>
        <span class="small-text">The address changes only when the PC restarts. Bookmark this fixed page — its newest line is always the current address:
        <a href="${esc(t.bookmark || "")}" target="_blank">${esc(t.bookmark || "")}</a></span>`
    : `<span class="warn">Starting… ${esc(t.error || "")}</span>`;
  const copy = $("tunnel-copy");
  if (copy) copy.onclick = () => { navigator.clipboard?.writeText(t.url); copy.textContent = "Copied ✓"; };
}

// ---------- Device discovery (Settings) ----------

async function loadDiscovery() {
  const st = await fetch("/api/discover").then((r) => (r.ok ? r.json() : null));
  if (!st) return;
  if (!$("disc-subnet").value) $("disc-subnet").value = st.subnet || st.default_subnet;
  $("disc-msg").innerHTML = st.running ? `<span class="warn">Scanning ${esc(st.subnet)} … ${st.done}/${st.total}</span>`
    : st.subnet ? `<span class="muted">Last scan: ${esc(st.subnet)}, ${st.found.length} device(s) answered</span>` : "";
  const known = new Set(status.devices.map((d) => d.ip));
  $("disc-body").innerHTML = st.found.map((f) => `<tr><td>${esc(f.ip)}</td><td>${esc(f.name || "")}</td>
    <td class="wrap muted">${esc(f.descr || "no SNMP answer")}</td><td>${esc(f.type)}</td><td>${f.latency ?? "-"} ms</td>
    <td>${known.has(f.ip) ? '<span class="up">Already added</span>'
      : `<button class="btn secondary small" data-disc-add="${esc(f.ip)}">+ Add</button>`}</td></tr>`).join("")
    || `<tr><td colspan="6" class="empty">${st.running ? "Scanning…" : "No scan yet"}</td></tr>`;
  if (st.running) setTimeout(loadDiscovery, 2000);
  window.discFound = st.found;
}
$("disc-scan").addEventListener("click", async () => {
  const res = await fetch("/api/discover", { method: "POST", headers: { "Content-Type": "application/json" },
                                             body: JSON.stringify({ subnet: $("disc-subnet").value }) }).then((r) => r.json());
  if (!res.ok) $("disc-msg").innerHTML = `<span class="down">${esc(res.error)}</span>`;
  setTimeout(loadDiscovery, 800);
});
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-disc-add]");
  if (!b) return;
  const f = (window.discFound || []).find((x) => x.ip === b.dataset.discAdd);
  const t = TYPES[f.type] || TYPES.server;
  readDeviceInputs();
  let id = (f.name || "dev_" + f.ip).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  while (config.devices.some((d) => d.id === id)) id += "_2";
  const dev = { id, name: f.name || f.ip, type: t.devType || f.type, ip: f.ip, simulated: false, checks: t.checks };
  if (f.snmp_community) dev.snmp_community = f.snmp_community;
  config.devices.push(dev);
  await saveSettings();
  b.outerHTML = '<span class="up">Added ✓</span>';
  loadSettings();
});

// ---------- Unknown-person alert (cam tab + Settings) ----------

let faceEventsShown = "", enrollAutoOpened = false;
async function renderFace() {
  const st = await fetch("/api/faces").then((r) => r.json()).catch(() => null);
  if (!st) return;
  faceState = st;
  $("face-toggle").textContent = st.enabled ? "⏹ Turn off" : `▶ Turn on (${st.source_setting === "rtsp" ? "IP camera" : "this PC's webcam"})`;
  $("face-toggle").classList.toggle("secondary", !!st.enabled);
  if (!st.known.length && !enrollAutoOpened && !st.enabled && !st.cloud) {      // nobody saved yet: show the 3 steps
    enrollAutoOpened = true;
    $("enroll-box").classList.remove("hidden");
    loadKnownFaces();
  }
  const cloudOnly = st.cloud;
  ["face-toggle", "face-setup"].forEach((id) => $(id).classList.toggle("hidden", cloudOnly));
  if (cloudOnly) $("enroll-box").classList.add("hidden");
  $("face-status").innerHTML = cloudOnly
    ? `<div class="face-note">${ICON("cam", 20)}<div><b>${t("Face recognition works on the PC next to the camera")}</b><br>${t("Open the program on that PC to add the team faces and turn the alert on. Unknown-person alerts still reach your phone and this page.")}</div></div>`
    : st.missing.length
    ? `<span class="warn">${t("Face recognition is not set up on this computer yet.")}</span>`
    : !st.running ? `<span class="muted">${st.error ? "⚠️ " + esc(st.error) : "Off — add the team faces first, then press Turn on"}</span>`
    : `<span class="up">● Watching ${esc(st.source)}</span> · ${st.faces_now} face(s) now · ${st.known.length} team member(s) saved`
      + (st.alert_active ? ' · <span class="down">🚨 Unknown person seen in the last 2 minutes</span>' : "");
  if (st.running) {
    $("face-frame").src = "/api/faces/frame?t=" + Date.now();
    $("face-frame").classList.remove("hidden");
    $("face-noframe").classList.add("hidden");
  }
  const ev = await fetch("/api/faces/events?limit=12").then((r) => r.json());
  const html = ev.map((e) => `<a class="face-ev" href="/api/faces/image/${encodeURIComponent(e.image)}" target="_blank">
      <img src="/api/faces/image/${encodeURIComponent(e.image)}" alt="" loading="lazy">
      <span>${fmtTime(e.clock)} · ${e.unknown} unknown</span></a>`).join("") || '<div class="empty">No unknown person seen yet</div>';
  if (html !== faceEventsShown) { $("face-events").innerHTML = html; faceEventsShown = html; }
}
setInterval(() => { if (currentTab === "cam" && !(status && status.paused)) renderFace(); }, 1000);

async function loadKnownFaces() {
  const st = await fetch("/api/faces").then((r) => r.json()).catch(() => ({ known: [] }));
  $("face-known").innerHTML = st.known.map((k) => `<span class="chip">👤 ${esc(k.name)} · ${k.photos} photo(s)
    <button class="icon-btn" data-face-forget="${esc(k.name)}" title="Remove">✕</button></span>`).join("")
    || '<span class="muted">No faces saved yet</span>';
}
// dataUrl = a picture from the browser (preview camera or uploaded photo); empty = the PC's webcam takes it
async function enrollImage(dataUrl) {
  const msg = $("enroll-msg");
  if (!$("enroll-name").value.trim()) { msg.innerHTML = '<span class="down">⬆ Write the person\'s name first (step 1)</span>'; $("enroll-name").focus(); return; }
  if (!$("enroll-consent").checked) { msg.innerHTML = '<span class="down">⬆ Tick “This person agrees…” first (step 1)</span>'; return; }
  msg.innerHTML = '<span class="warn">📸 Taking the photo… look at the camera</span>';
  $("enroll-snap").disabled = true;
  try {
    const res = await fetch("/api/faces/enroll", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: $("enroll-name").value, consent: $("enroll-consent").checked, image: dataUrl || "" }) })
      .then((r) => r.status === 403 ? { ok: false, error: "Only the admin can add faces" } : r.json());
    msg.innerHTML = res.ok ? `<span class="up">✓ ${esc(res.message)}. Take another one (3–5 in total).</span>`
                           : `<span class="down">✗ ${esc(/not installed/i.test(res.error || "") ? t("Face recognition is not set up on this computer yet.") : res.error)}</span>`;
    const shot = res.preview || dataUrl;
    if (shot && !enrollStream) { $("enroll-preview").src = shot; $("enroll-preview").classList.remove("hidden"); $("enroll-empty").classList.add("hidden"); }
  } catch (e) {
    msg.innerHTML = '<span class="down">✗ Cannot reach the program. Is it still running?</span>';
  }
  $("enroll-snap").disabled = false;
  loadKnownFaces();
}
let enrollStream = null;
$("enroll-cam").addEventListener("click", async () => {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    $("enroll-msg").innerHTML = '<span class="warn">The camera preview only works on this PC at http://127.0.0.1:8080. You can still press “Take photo”: the PC takes it.</span>';
    return;
  }
  try {
    if (faceState.running && faceState.source === "PC webcam") {      // the alert uses the webcam: pause it
      await faceSettings({ enabled: false });
      await new Promise((r) => setTimeout(r, 2500));
    }
    enrollStream = await navigator.mediaDevices.getUserMedia({ video: true });
    $("enroll-video").srcObject = enrollStream;
    $("enroll-video").classList.remove("hidden");
    $("enroll-preview").classList.add("hidden");
    $("enroll-empty").classList.add("hidden");
  } catch (e) {
    $("enroll-msg").innerHTML = `<span class="down">Cannot open the camera (${esc(e.message)}). If the alert is using the webcam, turn it off first.</span>`;
  }
});
$("enroll-snap").addEventListener("click", () => {
  const v = $("enroll-video");
  if (enrollStream && v.videoWidth) {          // the browser preview is open: use its picture
    const c = document.createElement("canvas");
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    c.getContext("2d").drawImage(v, 0, 0);
    enrollImage(c.toDataURL("image/jpeg", 0.92));
  } else {
    enrollImage("");                           // otherwise the PC's webcam takes the picture
  }
});
$("enroll-file").addEventListener("change", () => {
  const f = $("enroll-file").files[0];
  if (!f) return;
  const r = new FileReader();
  r.onload = () => enrollImage(r.result);
  r.readAsDataURL(f);
  $("enroll-file").value = "";
});
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-face-forget]");
  if (b && confirm(`Remove the saved face of ${b.dataset.faceForget}?`)) {
    await fetch("/api/faces/forget", { method: "POST", headers: { "Content-Type": "application/json" },
                                       body: JSON.stringify({ name: b.dataset.faceForget }) });
    loadKnownFaces();
  }
});
function closeEnrollCamera() {
  if (!enrollStream) return;
  enrollStream.getTracks().forEach((t) => t.stop());
  enrollStream = null;
  $("enroll-video").classList.add("hidden");
}
// stop the webcam preview when leaving the cam tab
document.querySelectorAll("#tabs button").forEach((b) => b.addEventListener("click", () => {
  if (b.dataset.tab !== "cam") closeEnrollCamera();
}));

// on/off from the cam tab (admin)
let faceState = {};
async function faceSettings(body) {
  const r = await fetch("/api/faces/settings", { method: "POST", headers: { "Content-Type": "application/json" },
                                                 body: JSON.stringify(body) }).then((x) => x.json());
  if (!r.ok) alert(r.error || "Only the admin can change this");
  renderFace();
}
$("face-toggle").addEventListener("click", () => {
  if (!faceState.enabled) closeEnrollCamera();
  faceSettings({ enabled: !faceState.enabled });
});
$("face-setup").addEventListener("click", () => {
  $("enroll-box").classList.toggle("hidden");
  loadKnownFaces();
  if (!$("enroll-box").classList.contains("hidden")) {
    $("enroll-name").focus();
    if (!faceState.running && window.isSecureContext) $("enroll-cam").click();    // show the live picture right away
  }
});

// ---------- Device page: Ping / Reboot (admin) ----------

function deviceCommands(d) {
  if (me.role !== "admin") return "";
  const creds = !d.simulated && (d.type === "mikrotik" || d.type === "cisco") ? `
    <details class="creds"><summary>Login details for Reboot (${d.type === "mikrotik" ? "MikroTik API, port 8728" : "Cisco telnet"})</summary>
      <div class="grid-form">
        ${d.type === "mikrotik" ? `<label>API user<input type="text" data-cred="api_user"></label>
          <label>API password<input type="password" data-cred="api_password"></label>`
        : `<label>Telnet password<input type="password" data-cred="telnet_password"></label>
          <label>Enable password<input type="password" data-cred="enable_password"></label>`}
      </div>
      <p><button class="btn secondary small" id="cred-save">Save login details</button> <span id="cred-msg"></span></p>
    </details>` : "";
  return `<div class="panel"><h2>Commands</h2>
    <div class="add-row">
      <button class="btn secondary" data-cmd="ping">📡 Ping</button>
      <button class="btn secondary danger" data-cmd="reboot">🔄 Reboot</button>
      <span class="muted">${d.simulated ? "Simulated device: the reboot is simulated (down ~1 minute)." : "Reboot works on MikroTik (API) and Cisco (telnet) with login details."}</span>
    </div>
    <pre id="cmd-out" class="cmd-out hidden"></pre>${creds}</div>`;
}
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-cmd]");
  if (b) {
    const d = status.devices.find((x) => x.id === currentDevice);
    if (b.dataset.cmd === "reboot" && !confirm(`Reboot ${d.name} (${d.ip})?\nThe device will be offline for a few minutes.`)) return;
    $("cmd-out").classList.remove("hidden");
    $("cmd-out").textContent = b.dataset.cmd === "ping" ? `Pinging ${d.ip} …` : `Sending reboot to ${d.name} …`;
    const r = await fetch(`/api/devices/${encodeURIComponent(currentDevice)}/${b.dataset.cmd}`, { method: "POST",
      headers: { "Content-Type": "application/json" }, body: "{}" }).then((x) => x.json());
    $("cmd-out").textContent = b.dataset.cmd === "ping"
      ? `${r.output}\n\n${r.ok ? "✅" : "❌"} Loss ${r.loss_pct}%${r.rtt_ms.length ? " · avg " + (r.rtt_ms.reduce((a, c) => a + c, 0) / r.rtt_ms.length).toFixed(1) + " ms" : ""}`
      : `${r.ok ? "✅" : "❌"} ${r.message}`;
  }
  if (e.target.id === "cred-save") {
    const body = { id: currentDevice };
    document.querySelectorAll("[data-cred]").forEach((i) => (body[i.dataset.cred] = i.value));
    const r = await fetch("/api/device-credentials", { method: "POST", headers: { "Content-Type": "application/json" },
                                                       body: JSON.stringify(body) }).then((x) => x.json());
    $("cred-msg").innerHTML = r.ok ? '<span class="up">Saved ✓</span>' : `<span class="down">${esc(r.error)}</span>`;
  }
});
