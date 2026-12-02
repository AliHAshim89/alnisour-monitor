// Network map + builder: every site with its devices, drag devices from the palette, connect them with
// LAN / fiber / power cables, cut a cable with the scissors and replace it. Saved on the server (POST /api/builder).

// generator = an engine (drawn, there is no engine emoji); path: Material Design Icons "engine" (Apache 2.0)
const ENGINE_PATH = "M7,4V6H10V8H7L5,10V13H3V10H1V18H3V15H5V18H8L10,20H18V16H20V19H23V9H20V12H18V8H12V6H15V4H7Z";
const ENGINE = `<svg class="engine-ic" viewBox="0 0 24 24" width="1.1em" height="1.1em" aria-hidden="true"><path d="${ENGINE_PATH}"/></svg>`;
const ICONS = { mikrotik: "🛜", cisco: "🔀", switch: "🔀", power: "⚡", generator: ENGINE, camera: "📷", server: "🖥️",
                tower: "📡", ap: "📶", ups: "🔋", internet: "🌐" };
const PALETTE = [
  ["cisco", "🔀", "Cisco Switch"], ["switch", "🔀", "Switch"], ["mikrotik", "🛜", "MikroTik Router"],
  ["tower", "📡", "Tower"], ["ap", "📶", "Access Point"], ["server", "🖥️", "Server"], ["camera", "📷", "IP Camera"],
  ["power_national", "⚡", "Main Power Sensor"], ["power_generator", ENGINE, "Generator Sensor"], ["ups", "🔋", "UPS"],
];
const TEMPLATES = [
  ["tower_site", "📡", "Tower site", "Tower + switch + router + power sensors, already cabled"],
  ["small_office", "🏢", "Small office", "Router + switch + access point + camera + power"],
  ["power_room", "🔌", "Power room", "Main power + generator + UPS"],
];
const MW = 1000, MH = 600;
const nb = { site: null, mode: "move", kind: "lan", powerView: false, from: null, placing: null,
             newSites: [], sig: "", positions: null, dragging: null };

const isAdmin = () => me.role === "admin";
const iconOf = (d) => d.type === "power" && d.power_source === "generator" ? ICONS.generator : ICONS[d.type] || "🖧";
const allDevs = () => status.devices.filter((d) => d.enabled);
const nbSiteList = () => {
  const s = [...new Set(allDevs().map((d) => d.site))];
  nb.newSites = nb.newSites.filter((n) => !s.includes(n));
  return s.concat(nb.newSites);
};

async function api(body) {
  const r = await fetch("/api/builder", { method: "POST", headers: { "Content-Type": "application/json" },
                                          body: JSON.stringify(body) }).then((r) => r.json()).catch(() => ({ ok: false }));
  if (!r.ok) hint("⚠️ " + t(r.error || "Could not save"), true);
  else {
    config = null;               // the Settings page reads the devices again (never saves an old list over them)
    nb.sig = "";
    await refresh();
  }
  return r;
}

function hint(text, keep) {
  $("map-hint").textContent = text || "";
  clearTimeout(hint.timer);
  hint.busy = !!keep;          // a message that stays a few seconds before the normal help comes back
  if (keep) hint.timer = setTimeout(() => hint(modeHint()), 4000);
}

function modeHint() {
  if (!isAdmin()) return t("Click a device to open it.");
  if (nb.placing) return t("Click on the map where it should go.");
  return t({ move: "Drag a device to move it. Double-click to rename. Drag from the palette to add.",
             connect: nb.from ? "Now click the second device." : "Click the first device (Internet counts too).",
             cut: "✂️ Click a cable to cut it.", repair: "🔧 Click a red (cut) cable to replace it.",
             delete: "Click a device or a cable to remove it." }[nb.mode]);
}

// ---------- state of devices and cables ----------

function speedDropped(d) {
  return activeProblems.some((p) => p.host === d.name && /speed dropped/.test(p.name));
}

function cableState(c, byId) {
  const a = byId[c.a], b = c.b === "internet" ? { reachable: true } : byId[c.b];
  if (c.cut) return "cut";
  if (c.kind === "power") return powerOfSource(c, byId);
  // a power sensor that does not answer means that source is off, not that the cable is broken
  if ([a, byId[c.b]].some((d) => d && d.type === "power" && d.reachable === false)) return "idle";
  if (!a || !b || a.reachable === false || b.reachable === false) return "down";
  if (speedDropped(a) || (byId[c.b] && speedDropped(byId[c.b]))) return "warn";
  return "ok";
}

// power: "mains", "gen", "battery" or "off"
function sourceKind(d) {
  if (d.type === "ups") return d.reachable ? "battery" : "off";
  if (d.type !== "power") return null;
  if (!d.reachable) return "off";
  return d.power_source === "generator" ? "gen" : "mains";
}

function powerOfSource(c, byId) {
  const src = [byId[c.a], byId[c.b]].find((d) => d && sourceKind(d));
  return src ? "p-" + sourceKind(src) : "p-off";
}

function powerOf(d, devs, cables, byId) {
  const own = sourceKind(d);
  if (own) return own;
  const fed = cables.filter((c) => c.kind === "power" && !c.cut && (c.a === d.id || c.b === d.id))
    .map((c) => byId[c.a === d.id ? c.b : c.a]).filter((o) => o && sourceKind(o));
  const pick = (list) => ["mains", "gen", "battery"].find((k) => list.includes(k)) || "off";
  if (fed.length) return pick(fed.map(sourceKind));
  if (cables.some((c) => c.kind === "power" && (c.a === d.id || c.b === d.id))) return "off";   // all its power cables cut
  const site = devs.filter((o) => o.type === "power").map(sourceKind);
  return site.length ? pick(site.concat(["battery"])) : "unknown";
}

// traffic on a cable (0..1): fiber carries more, a device with many busy ports more again
function traffic(c, byId) {
  const a = byId[c.a] || {}, b = byId[c.b] || {};
  const ports = [a, b].reduce((n, d) => n + (d.ports || []).filter((p) => p.up).reduce((s, p) => s + p.speed, 0), 0);
  const seed = [...c.id].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 997, 7) / 997;
  return Math.min(1, (c.kind === "fiber" ? 0.45 : 0.2) + Math.min(0.4, ports / 8000) + seed * 0.25);
}

// ---------- layout ----------

function autoLayout(devs, cables) {
  // tree layout: Internet on top, then every device under the one it is connected to
  const ids = new Set(devs.map((d) => d.id)), parent = {};
  devs.forEach((d) => (parent[d.id] = ids.has(d.uplink) ? d.uplink : "internet"));
  const children = {};
  devs.forEach((d) => (children[parent[d.id]] = children[parent[d.id]] || []).push(d.id));
  const pos = { internet: [MW / 2, 60] }, levels = [];
  (function walk(id, depth) {
    (levels[depth] = levels[depth] || []).push(id);
    (children[id] || []).forEach((c) => walk(c, depth + 1));
  })("internet", 0);
  levels.forEach((row, depth) => row.forEach((id, i) => {
    pos[id] = [MW * (i + 1) / (row.length + 1), 60 + depth * Math.min(150, (MH - 130) / Math.max(1, levels.length - 1))];
  }));
  return pos;
}

// ---------- drawing ----------

async function renderMap() {
  if (nb.dragging) return;
  if (!nb.positions) nb.positions = (await fetch("/api/map").then((r) => r.json())).positions || {};
  const sites = nbSiteList();
  if (mapSiteWanted) { nb.site = mapSiteWanted; mapSiteWanted = null; }
  // opened from a root-cause notification: show the site where it happened
  if (typeof highlight !== "undefined" && highlight && highlight.target && highlight.target.rca && !highlight.rcaShown) {
    highlight.rcaShown = true;
    const rc = (status.root_causes || []).find((r) => r.key === highlight.target.rca);
    const d = rc && allDevs().find((x) => rc.devices.includes(x.id));
    if (d) nb.site = d.site;
  }
  if (nb.site == null) nb.site = status.default_site;
  if (nb.site !== "*" && !sites.includes(nb.site)) nb.site = status.default_site;
  drawSiteChips(sites);
  $("nb-toolbar").classList.toggle("hidden", !isAdmin() || nb.site === "*");
  $("nb-palette").classList.toggle("hidden", !isAdmin() || nb.site === "*");
  if (isAdmin() && !$("nb-palette").childElementCount) drawPalette();
  if (nb.site === "*") return drawOverview(sites);

  const devs = allDevs().filter((d) => d.site === nb.site);
  const byId = Object.fromEntries(devs.map((d) => [d.id, d]));
  const cables = (status.cables || []).filter((c) => byId[c.a] && (byId[c.b] || c.b === "internet"));
  const rcas = siteRootCauses(devs, byId);
  const rcaCable = new Set(rcas.map((r) => r.cable).filter(Boolean));
  const rcaRoot = new Set(rcas.filter((r) => r.kind === "device").map((r) => r.ref));
  rcas.filter((r) => r.kind === "power").forEach(() => devs.filter((d) => d.type === "power" || d.type === "ups").forEach((d) => rcaRoot.add(d.id)));
  const rcaHit = new Set(rcas.flatMap((r) => r.devices).filter((id) => !rcaRoot.has(id)));
  // redraw only when something changed, so the moving dots keep flowing smoothly
  const sig = JSON.stringify([nb.site, nb.mode, nb.from, nb.powerView, LANG, devs.map((d) => [d.id, d.name, d.reachable, d.fault,
    speedDropped(d)]), cables.map((c) => [c.id, c.kind, c.cut]), nb.positions, rcas.map((r) => [r.key, r.devices])]);
  if (sig === nb.sig && $("map-box").firstChild) return;
  nb.sig = sig;

  const auto = autoLayout(devs, cables);
  const pos = (id) => nb.positions[id] || auto[id] || [MW / 2, MH / 2];
  const svg = el("svg", { viewBox: `0 0 ${MW} ${MH}`, class: "map nb-map mode-" + nb.mode + (nb.powerView ? " power-view" : "") });
  const defs = el("defs");
  defs.innerHTML = `<pattern id="nb-grid" width="40" height="40" patternUnits="userSpaceOnUse">
    <circle cx="1" cy="1" r="1" class="nb-dot"/></pattern>`;
  svg.append(defs, el("rect", { width: MW, height: MH, fill: "url(#nb-grid)", class: "nb-bg" }));

  // cables
  const layer = el("g", { class: "nb-cables" });
  cables.forEach((c) => {
    const [x1, y1] = pos(c.a), [x2, y2] = pos(c.b), st = cableState(c, byId);
    const d = `M${x1} ${y1} L${x2} ${y2}`;
    const g = el("g", { class: `cable k-${c.kind} ${st.startsWith("p-") ? st : "s-" + st}` + (rcaCable.has(c.id) ? " rca-root" : ""), "data-cable": c.id });
    const label = { lan: "LAN cable", fiber: "Fiber cable", power: "Power cable" }[c.kind];
    g.append(el("title", {}, `${t(label)}: ${(byId[c.a] || {}).name} ↔ ${c.b === "internet" ? "Internet" : byId[c.b].name}` +
      (c.cut ? " · " + t("CUT") : "")));
    if (c.kind === "fiber") g.append(el("path", { d, class: "cable-glow" }));
    g.append(el("path", { d, class: "cable-line", id: "cp-" + c.id }));
    if (st === "ok" || st === "warn" || (c.kind === "power" && st !== "p-off" && !c.cut)) {
      const tr = traffic(c, byId), dur = (c.kind === "power" ? 3 : 3.6 - 2.8 * tr).toFixed(2) + "s";
      const n = c.kind === "power" ? 2 : 1 + Math.round(tr * 3);
      for (let i = 0; i < n; i++) {
        const dot = el("circle", { r: c.kind === "fiber" ? 3.5 : 3, class: "cable-dot" });
        const anim = el("animateMotion", { dur, repeatCount: "indefinite", path: d, begin: `-${(i / n * parseFloat(dur)).toFixed(2)}s` });
        dot.append(anim);
        g.append(dot);
      }
    }
    if (c.cut) {
      const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
      const m = el("g", { class: "cut-mark", transform: `translate(${mx},${my})` });
      m.append(el("circle", { r: 13 }), el("text", { y: 5, "text-anchor": "middle" }, "✂"));
      g.append(m);
    }
    g.append(el("path", { d, class: "cable-hit" }));
    layer.append(g);
  });
  svg.append(layer);

  // devices
  const node = (id, name, sub, state, icon, power, title) => {
    const [x, y] = pos(id);
    const g = el("g", { class: `node node-${state} pw-${power}` + (nb.from === id ? " picked" : "") +
                        (rcaRoot.has(id) ? " rca-root" : rcaHit.has(id) ? " rca-hit" : ""),
                        transform: `translate(${x},${y})`, "data-id": id });
    g.append(el("title", {}, title || name));
    g.append(el("circle", { r: 34, class: "node-halo" }), el("circle", { r: 28, class: "node-body" }));
    if (icon === ENGINE) {          // the generator: an engine drawing instead of an emoji
      const ic = el("svg", { x: -15, y: -15, width: 30, height: 30, viewBox: "0 0 24 24", class: "engine-ic" });
      ic.append(el("path", { d: ENGINE_PATH }));
      g.append(ic);
    } else g.append(el("text", { y: 9, "text-anchor": "middle", class: "node-icon" }, icon));
    g.append(el("text", { y: 50, "text-anchor": "middle", class: "node-name" }, name));
    if (sub) g.append(el("text", { y: 66, "text-anchor": "middle", class: "node-sub" }, sub));
    svg.append(g);
  };
  node("internet", "Internet", "", "up", ICONS.internet, "none");
  const counts = { mains: 0, gen: 0, battery: 0, off: 0 };
  devs.forEach((d) => {
    const pw = powerOf(d, devs, cables, byId);
    if (counts[pw] != null && d.type !== "power") counts[pw]++;
    const standby = d.reachable === false && d.power_source === "generator" && devs.some((o) => o.power_source === "national" && o.reachable);
    const state = d.reachable == null || standby ? "unknown" : d.reachable ? "up" : "down";
    const sub = nb.powerView ? t({ mains: "⚡ Main power", gen: "Generator", battery: "🔋 Battery", off: "⛔ No power",
                                     unknown: "" }[pw])
      : d.ip + (standby ? " · " + t("standby") : "") + (d.fault ? " · ⚠" : "");
    node(d.id, d.name, sub, state, iconOf(d), pw,
         `${d.name} · ${d.ip}\n${t(state === "up" ? "Up" : state === "down" ? "Down" : "Unknown")}${d.error ? "\n" + d.error : ""}`);
  });
  if (!devs.length) {
    svg.append(el("text", { x: MW / 2, y: MH / 2, "text-anchor": "middle", class: "nb-empty" },
      t(isAdmin() ? "Empty site: drag devices from the palette or drop a ready template." : "No devices on this site yet.")));
  }

  drawLegend(cables, counts, rcas);
  wireMap(svg, pos, byId);
  $("map-box").replaceChildren(svg);
  if (!hint.busy) hint(modeHint());
}

function drawSiteChips(sites) {
  const chip = (v, label, extra = "") => `<button class="chip nb-chip ${nb.site === v ? "active" : ""} ${extra}" data-site="${esc(v)}">${label}</button>`;
  const devs = allDevs();
  const html = chip("*", "🗺️ " + t("All sites")) + sites.map((s) => {
    const list = devs.filter((d) => d.site === s), down = list.filter((d) => d.reachable === false && d.power_source !== "generator").length;
    const cut = (status.cables || []).some((c) => c.cut && list.some((d) => d.id === c.a));
    return chip(s, `<span class="nb-led ${cut || down ? "bad" : "good"}"></span>📍 ${esc(siteName(s))} <small>${list.length}</small>`);
  }).join("") + (isAdmin() ? `<button class="chip nb-chip nb-add-site" data-new-site="1">＋ ${t("New site")}</button>` : "");
  if ($("nb-sites").dataset.html !== html) { $("nb-sites").innerHTML = html; $("nb-sites").dataset.html = html; }
}

function drawPalette() {
  $("nb-palette").innerHTML = `<div class="nb-pal-title">${t("Devices")}</div>` +
    PALETTE.map(([k, ic, name]) => `<div class="nb-item" draggable="true" data-kind="${k}" title="${esc(t(name))}">
      <span class="nb-ic">${ic}</span><span>${esc(t(name))}</span></div>`).join("") +
    `<div class="nb-pal-title">${t("Ready templates")}</div>` +
    TEMPLATES.map(([k, ic, name, desc]) => `<div class="nb-item nb-tpl" draggable="true" data-template="${k}" title="${esc(t(desc))}">
      <span class="nb-ic">${ic}</span><span>${esc(t(name))}<small>${esc(t(desc))}</small></span></div>`).join("");
}

function drawLegend(cables, counts, rcas) {
  const cut = cables.filter((c) => c.cut).length;
  $("nb-legend").innerHTML = rcaBanner(rcas || []) + (nb.powerView
    ? `<span><i class="lg p-mains"></i>${t("Main power")} · ${counts.mains}</span><span><i class="lg p-gen"></i>${t("Generator")} · ${counts.gen}</span>
       <span><i class="lg p-battery"></i>${t("Battery / UPS")} · ${counts.battery}</span><span><i class="lg p-off"></i>${t("No power")} · ${counts.off}</span>`
    : `<span><i class="lg s-ok"></i>${t("Working")}</span><span><i class="lg s-warn"></i>${t("Speed dropped")}</span>
       <span><i class="lg s-down"></i>${t("Down / cut")}</span><span><i class="lg k-fiber"></i>${t("Fiber")}</span>
       <span><i class="lg k-lan"></i>LAN</span><span><i class="lg k-power"></i>${t("Power cable")}</span>` +
      (cut ? `<span class="down">✂️ ${cut} ${t("cut cable(s)")}</span>` : ""));
}

// ---------- smart root-cause alerts ----------

// root causes that touch this site (one of its devices or cables)
function siteRootCauses(devs, byId) {
  return (status.root_causes || []).filter((r) => r.devices.some((id) => byId[id]) || byId[r.ref]);
}

function rcaBanner(rcas) {
  return rcas.map((r) => `<div class="rca-banner"><b>🧭 ${esc(t("Likely cause:"))} ${esc(r.cause)}</b>
    <span>${r.devices.length} ${esc(t(r.devices.length === 1 ? "device affected" : "devices affected"))}` +
    (r.names.length ? `: ${esc(r.names.slice(0, 8).join("، "))}${r.names.length > 8 ? " …" : ""}` : "") + "</span></div>").join("");
}

function drawOverview(sites) {
  const devs = allDevs();
  $("nb-legend").innerHTML = "";
  hint(t("Click a site to open it."));
  nb.sig = "";
  $("map-box").innerHTML = `<div class="nb-overview">${sites.map((s) => {
    const list = devs.filter((d) => d.site === s);
    const down = list.filter((d) => d.reachable === false && !(d.power_source === "generator" &&
      list.some((o) => o.power_source === "national" && o.reachable)));
    const cut = (status.cables || []).filter((c) => c.cut && list.some((d) => d.id === c.a)).length;
    const nat = list.some((d) => d.power_source === "national" && d.reachable), gen = list.some((d) => d.power_source === "generator" && d.reachable);
    const power = nat ? "⚡ " + t("Main power") : gen ? ENGINE + " " + t("Generator") : list.some((d) => d.type === "power") ? "🔋 " + t("Battery") : "";
    const rc = (status.root_causes || []).find((r) => r.devices.some((id) => list.some((d) => d.id === id)));
    return `<div class="nb-site-card ${down.length || cut ? "bad" : "good"}" data-site="${esc(s)}">
      <div class="nb-site-head"><b>📍 ${esc(siteName(s))}</b><span>${power}</span></div>` +
      (rc ? `<div class="rca-mini">🧭 ${esc(rc.cause)}</div>` : "") + `
      <div class="nb-site-devs">${list.map((d) => `<span class="nb-mini ${down.includes(d) ? "down" : d.reachable ? "up" : "unk"}"
        title="${esc(d.name)}">${iconOf(d)}</span>`).join("") || `<span class="muted">${t("No devices yet")}</span>`}</div>
      <div class="nb-site-foot"><span>${list.length} ${t("devices")}</span>
        ${down.length ? `<span class="down">${down.length} ${t("down")}</span>` : `<span class="up">${t("All OK")}</span>`}
        ${cut ? `<span class="down">✂️ ${cut}</span>` : ""}</div></div>`;
  }).join("")}</div>`;
}

// ---------- interaction ----------

function svgPoint(svg, e) {
  const r = svg.getBoundingClientRect();
  return [Math.round((e.clientX - r.left) / r.width * MW), Math.round((e.clientY - r.top) / r.height * MH)];
}

function wireMap(svg, pos, byId) {
  let start = null, moved = false;
  svg.addEventListener("pointerdown", (e) => {
    const g = e.target.closest(".node");
    if (!g || !isAdmin() || nb.mode !== "move") return;
    nb.dragging = g;
    start = [e.clientX, e.clientY];
    moved = false;
    svg.setPointerCapture(e.pointerId);
  });
  svg.addEventListener("pointermove", (e) => {
    if (!nb.dragging) return;
    if (!moved && Math.hypot(e.clientX - start[0], e.clientY - start[1]) < 5) return;
    moved = true;
    const [x, y] = svgPoint(svg, e), id = nb.dragging.dataset.id;
    nb.positions[id] = [Math.max(40, Math.min(MW - 40, x)), Math.max(40, Math.min(MH - 70, y))];
    nb.dragging.setAttribute("transform", `translate(${nb.positions[id][0]},${nb.positions[id][1]})`);
    // move the cables with the device
    svg.querySelectorAll(".cable").forEach((g) => {
      const c = status.cables.find((k) => k.id === g.dataset.cable);
      if (!c || (c.a !== id && c.b !== id)) return;
      const [x1, y1] = pos(c.a), [x2, y2] = pos(c.b);
      g.querySelectorAll("path").forEach((p) => p.setAttribute("d", `M${x1} ${y1} L${x2} ${y2}`));
      g.querySelectorAll(".cable-dot, .cut-mark").forEach((x) => x.remove());
    });
  });
  svg.addEventListener("pointerup", async (e) => {
    if (!nb.dragging) return;
    const id = nb.dragging.dataset.id;
    nb.dragging = null;
    if (!moved) return openNode(id);
    const all = {};
    svg.querySelectorAll(".node").forEach((g) => (all[g.dataset.id] = pos(g.dataset.id)));
    Object.assign(nb.positions, all);
    nb.sig = "";
    await fetch("/api/map", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ positions: all }) });
    renderMap();
  });

  svg.addEventListener("click", async (e) => {
    if (!isAdmin()) {
      const g = e.target.closest(".node");
      if (g) openNode(g.dataset.id);
      return;
    }
    if (nb.placing) return placeAt(svgPoint(svg, e));
    const g = e.target.closest(".node"), cab = e.target.closest(".cable");
    if (nb.mode === "connect" && g) {
      if (!nb.from) { nb.from = g.dataset.id; nb.sig = ""; renderMap(); return hint(modeHint()); }
      if (nb.from === g.dataset.id) { nb.from = null; nb.sig = ""; return renderMap(); }
      let [a, b] = [nb.from, g.dataset.id];
      if (a === "internet") [a, b] = [b, a];
      nb.from = null;
      return api({ action: "add_link", a, b, kind: nb.kind }).then((r) => r.ok && hint("✅ " + t("Connected"), true));
    }
    if (nb.mode === "connect" && cab) return api({ action: "set_link_kind", id: cab.dataset.cable, kind: nb.kind });
    if (nb.mode === "cut" && cab) {
      const c = status.cables.find((k) => k.id === cab.dataset.cable);
      if (c && c.cut) return hint(t("Already cut. Use 🔧 Replace cable to fix it."), true);
      return api({ action: "cut_link", id: cab.dataset.cable }).then((r) => r.ok && hint("✂️ " + t("Cable cut: watch the alarm and the devices behind it."), true));
    }
    if (nb.mode === "repair" && cab) {
      const c = status.cables.find((k) => k.id === cab.dataset.cable);
      if (c && !c.cut) return hint(t("This cable is working."), true);
      return api({ action: "repair_link", id: cab.dataset.cable }).then((r) => r.ok && hint("🔧 " + t("New cable in place: the link comes back up."), true));
    }
    if (nb.mode === "delete" && cab) {
      if (confirm(t("Remove this cable?"))) api({ action: "delete_link", id: cab.dataset.cable });
      return;
    }
    if (nb.mode === "delete" && g && g.dataset.id !== "internet") {
      const d = byId[g.dataset.id];
      if (confirm(`${t("Remove device")} "${d.name}"?`)) api({ action: "delete_device", id: d.id });
    }
  });

  svg.addEventListener("dblclick", (e) => {
    const g = e.target.closest(".node");
    if (!g || !isAdmin() || g.dataset.id === "internet") return;
    const d = byId[g.dataset.id];
    const name = prompt(t("Device name"), d.name);
    if (name && name.trim() && name.trim() !== d.name) api({ action: "update_device", id: d.id, name: name.trim() });
  });

  // drop from the palette
  svg.addEventListener("dragover", (e) => e.preventDefault());
  svg.addEventListener("drop", (e) => {
    e.preventDefault();
    const data = e.dataTransfer.getData("text/plain");
    if (data) { nb.placing = JSON.parse(data); placeAt(svgPoint(svg, e)); }
  });
}

function openNode(id) {
  if (id !== "internet") openDevice(id);
}

async function placeAt([x, y]) {
  const p = nb.placing;
  nb.placing = null;
  document.querySelectorAll(".nb-item.active").forEach((i) => i.classList.remove("active"));
  x = Math.max(60, Math.min(MW - 60, x));
  y = Math.max(60, Math.min(MH - 80, y));
  if (p.kind) {
    const label = (PALETTE.find((i) => i[0] === p.kind) || [])[2] || "";
    const r = await api({ action: "add_device", kind: p.kind, site: nb.site, x, y, name: `${siteName(nb.site)} ${t(label)}` });
    if (r.ok) { nb.positions[r.device.id] = [x, y]; hint("✅ " + t("Added") + ": " + r.device.name, true); }
    return;
  }
  const r = await fetch("/api/builder", { method: "POST", headers: { "Content-Type": "application/json" },
                                          body: JSON.stringify({ action: "add_template", template: p.template, site: nb.site }) })
    .then((r) => r.json());
  if (!r.ok) return hint("⚠️ " + t(r.error || "Could not save"), true);
  // lay the group out around the drop point: two rows
  const all = {}, n = r.devices.length, top = Math.ceil(n / 2);
  r.devices.forEach((d, i) => {
    const row = i < top ? 0 : 1, col = row ? i - top : i, cols = row ? n - top : top;
    all[d.id] = [Math.max(70, Math.min(MW - 70, x + (col - (cols - 1) / 2) * 200)), Math.max(50, Math.min(MH - 80, y + row * 170))];
  });
  Object.assign(nb.positions, all);
  await fetch("/api/map", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ positions: all }) });
  config = null;
  nb.sig = "";
  await refresh();
  hint("✅ " + t("Template added"), true);
}

document.addEventListener("click", (e) => {
  const chip = e.target.closest("#nb-sites [data-site], .nb-site-card[data-site]");
  if (chip) { nb.site = chip.dataset.site; nb.from = null; nb.sig = ""; return renderMap(); }
  if (e.target.closest("[data-new-site]")) {
    const name = (prompt(t("New site name (e.g. Kirkuk)")) || "").trim().slice(0, 40);
    if (!name) return;
    if (!nbSiteList().includes(name)) nb.newSites.push(name);
    nb.site = name;
    nb.sig = "";
    return renderMap();
  }
  const mode = e.target.closest("#nb-modes [data-mode]");
  if (mode) {
    nb.mode = mode.dataset.mode;
    nb.from = null;
    document.querySelectorAll("#nb-modes button").forEach((b) => b.classList.toggle("active", b === mode));
    $("nb-kinds").classList.toggle("dim", nb.mode !== "connect");
    nb.sig = "";
    renderMap();
    return hint(modeHint());
  }
  const kind = e.target.closest("#nb-kinds [data-kind]");
  if (kind) {
    nb.kind = kind.dataset.kind;
    document.querySelectorAll("#nb-kinds button").forEach((b) => b.classList.toggle("active", b === kind));
    if (nb.mode !== "connect") document.querySelector('#nb-modes [data-mode="connect"]').click();
    return;
  }
  const item = e.target.closest(".nb-item");
  if (item) {         // click a palette item, then click on the map (works on phones too)
    const on = !item.classList.contains("active");
    document.querySelectorAll(".nb-item.active").forEach((i) => i.classList.remove("active"));
    item.classList.toggle("active", on);
    nb.placing = on ? (item.dataset.kind ? { kind: item.dataset.kind } : { template: item.dataset.template }) : null;
    hint(modeHint());
  }
});

document.addEventListener("dragstart", (e) => {
  const item = e.target.closest && e.target.closest(".nb-item");
  if (!item) return;
  e.dataTransfer.setData("text/plain", JSON.stringify(item.dataset.kind ? { kind: item.dataset.kind } : { template: item.dataset.template }));
  e.dataTransfer.effectAllowed = "copy";
});

$("nb-powerview").addEventListener("change", (e) => { nb.powerView = e.target.checked; nb.sig = ""; renderMap(); });
$("nb-kinds").classList.add("dim");
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && currentTab === "map" && (nb.from || nb.placing)) {
    nb.from = nb.placing = null;
    document.querySelectorAll(".nb-item.active").forEach((i) => i.classList.remove("active"));
    nb.sig = "";
    renderMap();
  }
});
