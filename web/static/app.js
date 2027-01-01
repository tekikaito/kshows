// kshows UI: state, page chrome and interaction. The numbers come from
// view.js, the packed blocks from pack.js, the layout math from treemap.js.

import { Pack } from "./pack.js";
import {
  NamespaceSlots, NS_SLOTS, allocOf, idleReservations, nodeSpans,
  overRequest, podValue, resourceKey, totals, useRatio,
} from "./view.js";
import { fmtBytes, fmtClock, fmtPct, fmtValue } from "./format.js";

const $ = (id) => document.getElementById(id);
const DIMS = ["cpu", "mem", "disk"];
const METRICS = ["actual", "requests", "limits"];
const THEMES = ["auto", "light", "dark"];
const DIM_NAMES = { cpu: "CPU", mem: "Memory", disk: "Disk" };
const LIST_ROWS = 7;
const TABLE_ROWS = 12;
const STALE_MS = 45000;

// ---------- state ----------
// URL params (shareable links) win over the remembered choice:
// ?dim=cpu|mem|disk &metric=actual|requests|limits &node=<name> &theme=light|dark

const pick = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);

const store = {
  get(key) { try { return localStorage.getItem(`kshows.${key}`); } catch { return null; } },
  set(key, v) { try { localStorage.setItem(`kshows.${key}`, v); } catch { /* private mode */ } },
};

const fromURL = () => new URLSearchParams(location.search);
const initial = fromURL();

const state = {
  snapshot: null,
  lastEventAt: 0,
  dim: pick(initial.get("dim") || store.get("dimension"), DIMS, "cpu"),
  metric: pick(initial.get("metric") || store.get("metric"), METRICS, "actual"),
  theme: pick(initial.get("theme") || store.get("theme"), THEMES, "auto"),
  node: initial.get("node"),
  pod: null,       // uid of the selected pod
  ns: null,        // namespace pinned by click
  nsHover: null,   // namespace under the pointer
  allSpaces: false,
  allPods: false,
};

const slots = new NamespaceSlots();
const pods = new Map();  // uid -> { pod, node }
const cards = new Map(); // node name -> { root, head, viz, pack }
let detailPack = null;

function syncURL(push = false) {
  const q = fromURL();
  q.set("dim", state.dim);
  q.set("metric", state.metric);
  if (state.node) q.set("node", state.node); else q.delete("node");
  const url = `${location.pathname}?${q}`;
  if (push) history.pushState(null, "", url); else history.replaceState(null, "", url);
}

// ---------- rendering helpers ----------

// Cluster-supplied strings reach innerHTML, so they are always escaped, even
// though today's DNS-1123 validation makes them tame.
const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);

// Replaces content only when it changed, and keeps keyboard focus on the
// same control (matched by data-key) across the swap.
const painted = new WeakMap();
function paint(el, html) {
  if (painted.get(el) === html) return;
  const key = el.contains(document.activeElement) ? document.activeElement.dataset.key : null;
  el.innerHTML = html;
  painted.set(el, html);
  if (key) [...el.querySelectorAll("[data-key]")].find((e) => e.dataset.key === key)?.focus();
}

const bar = (used, reserved = 0, tone = "") =>
  `<span class="bar ${tone}"><i class="res" style="width:${share(reserved)}"></i><i class="use" style="width:${share(used)}"></i></span>`;
const share = (f) => `${(Math.min(1, Math.max(0, f || 0)) * 100).toFixed(1)}%`;
const swatch = (ns) => `<i class="sw" data-color="${slots.colorOf(ns)}"></i>`;

const hasDisk = (snap) => snap.capabilities.disk || snap.nodes.some((n) => n.disk.capacityBytes > 0);
const spotlight = () => state.nsHover ?? state.ns;

// ---------- render ----------

function render() {
  const snap = state.snapshot;
  if (!snap) return;
  const caps = snap.capabilities;

  // Fall back rather than show an empty view the cluster can't fill.
  if (!caps.metrics && state.metric === "actual") state.metric = "requests";
  if (!hasDisk(snap) && state.dim === "disk") state.dim = "cpu";

  const only = snap.nodes.length === 1 ? snap.nodes[0] : null;
  const node = only ?? snap.nodes.find((n) => n.name === state.node) ?? null;
  const disk = state.dim === "disk";

  $("splash").hidden = true;
  $("app").hidden = false;
  renderChrome(snap, only);
  renderGauges(snap);
  $("key").hidden = disk;
  if (!disk) renderSpaces(snap);

  $("nodes").hidden = !!node;
  $("detail").hidden = !node;
  // Lists first: whether they show decides how wide the nodes can be.
  renderLists(node ? [node] : snap.nodes, !!node, disk || !caps.metrics);
  if (node) renderDetail(node, !only); else renderNodes(snap.nodes);
  renderPodBar();
}

function renderChrome(snap, only) {
  const count = snap.nodes.reduce((s, n) => s + n.pods.length, 0);
  const ready = snap.nodes.filter((n) => n.ready).length;
  const all = snap.nodes.length;
  $("cluster").textContent = only
    ? `${only.name}, ${count} pods`
    : `${ready === all ? `${all} nodes ready` : `${ready} of ${all} nodes ready`}, ${count} pods`;

  const caps = snap.capabilities;
  $("metrics").hidden = state.dim === "disk";
  for (const b of $("metrics").children) {
    b.setAttribute("aria-pressed", b.dataset.metric === state.metric);
    const off = b.dataset.metric === "actual" && !caps.metrics;
    b.disabled = off;
    b.title = !off ? "" : caps.metricsReason === "disabled" ? "Live usage is switched off" : "Live usage is not available";
  }
  renderTheme();
  renderBanners(caps);
  renderStatus();
}

function renderTheme() {
  const root = document.documentElement;
  if (state.theme === "auto") delete root.dataset.theme; else root.dataset.theme = state.theme;
  $("theme").textContent = { auto: "Theme: auto", light: "Theme: light", dark: "Theme: dark" }[state.theme];
}

function renderStatus() {
  if (!state.snapshot) return;
  const stale = Date.now() - state.lastEventAt > STALE_MS;
  const text = `${stale ? "Reconnecting, last update" : "Updated"} ${fmtClock(state.snapshot.generatedAt)}`;
  $("status").classList.toggle("stale", stale);
  if ($("status").textContent !== text) $("status").textContent = text;
}

// Keyed by capabilities.*Reason. A signal the operator switched off is a
// choice, not a fault, so it reads as a plain statement rather than a problem.
const METRICS_BANNERS = {
  disabled: "<strong>Live CPU and memory usage is switched off.</strong> Showing requests and limits only.",
  forbidden: "<strong>No permission to read the Metrics Server.</strong> Showing requests and limits only. Grant get and list on metrics.k8s.io to see usage.",
  unavailable: "<strong>The Metrics Server is not responding.</strong> Showing requests and limits until it answers again.",
};
const METRICS_BANNER_DEFAULT = "<strong>No Metrics Server found.</strong> Showing requests and limits only. Install it to see usage.";
const DISK_BANNERS = {
  disabled: "<strong>Live disk usage is switched off.</strong> Disk shows capacity only.",
  forbidden: "<strong>No permission to read disk usage.</strong> Disk shows capacity only. Grant get on nodes/stats to see usage.",
};
const DISK_BANNER_DEFAULT = "<strong>Disk usage could not be read from the kubelet.</strong> Disk shows capacity only.";

function renderBanners(caps) {
  const out = [];
  if (!caps.metrics) out.push(METRICS_BANNERS[caps.metricsReason] ?? METRICS_BANNER_DEFAULT);
  if (!caps.disk) out.push(DISK_BANNERS[caps.diskReason] ?? DISK_BANNER_DEFAULT);
  paint($("banners"), out.map((b) => `<p class="banner">${b}</p>`).join(""));
}

function renderGauges(snap) {
  paint($("gauges"), DIMS.map((dim) => {
    const t = totals(snap.nodes, dim);
    const unit = dim === "cpu" ? "cpu" : "mem";
    const live = t.used != null;
    const res = t.reserved == null ? null : t.reserved / t.capacity;
    const dead = dim === "disk" && !hasDisk(snap);
    const head = live ? fmtPct(t.used / t.liveCapacity) : res != null ? fmtPct(res) : "–";
    const note = live
      ? `${fmtValue(unit, t.used)} used of ${fmtValue(unit, t.liveCapacity)}`
      : res != null ? `${fmtValue(unit, t.reserved)} reserved of ${fmtValue(unit, t.capacity)}`
        : dead ? "No disk data from this cluster" : `${fmtBytes(t.capacity)} in total, usage unknown`;
    const side = res == null ? "" : live ? `${fmtPct(res)} reserved` : "reserved";
    return `<button class="gauge" data-key="dim-${dim}" data-dim="${dim}" aria-pressed="${state.dim === dim}"${dead ? " disabled" : ""}>
      <span class="gauge-top"><span class="gauge-name">${DIM_NAMES[dim]}</span><strong>${head}</strong><span class="gauge-side">${side}</span></span>
      ${bar(live ? t.used / t.liveCapacity : 0, res ?? 0)}
      <span class="gauge-note">${note}</span>
    </button>`;
  }).join(""));
}

const HOW = {
  actual: 'Size is the request, the level is what is used. <strong class="alarm">Marked</strong> pods use more than they requested, dashed ones requested nothing.',
  requests: "Size is what each pod requested.",
  limits: "Size is each pod's limit. Pods without a limit are not drawn.",
};

function renderSpaces(snap) {
  const present = new Set();
  for (const n of snap.nodes) for (const p of n.pods) present.add(p.namespace);
  if (state.ns && !present.has(state.ns)) state.ns = null;
  const names = slots.ordered(present);
  const extra = names.length - NS_SLOTS;
  const shown = state.allSpaces || extra <= 1 ? names
    : names.filter((ns, i) => i < NS_SLOTS || ns === state.ns);
  let html = shown.map((ns) =>
    `<button class="space" data-key="ns-${esc(ns)}" data-ns="${esc(ns)}" aria-pressed="${state.ns === ns}">${swatch(ns)}${esc(ns)}</button>`).join("");
  if (extra > 1)
    html += `<button class="space more" data-key="ns-more" data-act="spaces">${state.allSpaces ? "Show fewer" : `${extra} more`}</button>`;
  paint($("spaces"), html);
  paint($("how"), HOW[state.metric]);
}

const packOptions = (maxTiles) => ({
  dim: state.dim, metric: state.metric, maxTiles,
  colorOf: (ns) => slots.colorOf(ns),
  spotlight: spotlight(), selected: state.pod,
});

/** Share figures for a node's header in the current view. */
function nodeFigures(node) {
  const k = resourceKey(state.dim), alloc = allocOf(node, state.dim);
  const packed = node.pods.reduce((s, p) => s + podValue(p, state.dim, state.metric), 0);
  const reserved = node.pods.reduce((s, p) => s + p.requests[k], 0) / alloc;
  const usage = state.metric === "actual" && node.hasUsage;
  return {
    alloc: fmtValue(state.dim, alloc),
    main: usage ? [fmtPct(node.usage[k] / alloc), "used"]
      : state.metric === "limits" ? [fmtPct(packed / alloc), "in limits"]
        : [fmtPct(reserved), "reserved"],
    side: usage || state.metric === "limits" ? `${fmtPct(reserved)} reserved` : "",
    over: packed / alloc > 1.001 ? `${(packed / alloc).toFixed(1)}× overcommitted` : "",
  };
}

const nodeFlags = (node) => [
  node.ready ? "" : '<span class="alarm">Not ready</span>',
  ...(node.roles || []).map((r) => `<span>${esc(r)}</span>`),
].filter(Boolean).join(", ");

function renderNodes(nodes) {
  const grid = $("nodes");
  const disk = state.dim === "disk";
  const live = new Set(nodes.map((n) => n.name));
  for (const [name, c] of cards) if (!live.has(name)) { c.root.remove(); cards.delete(name); }

  const spans = disk ? null : nodeSpans(nodes, state.dim, grid.clientWidth);
  grid.classList.toggle("disks", disk);
  for (const [i, node] of nodes.entries()) {
    let c = cards.get(node.name);
    if (!c) {
      const root = document.createElement("article");
      root.className = "node";
      const head = root.appendChild(document.createElement("div"));
      const viz = root.appendChild(document.createElement("div"));
      c = { root, head, viz, pack: null };
      cards.set(node.name, c);
    }
    if (grid.children[i] !== c.root) grid.insertBefore(c.root, grid.children[i] ?? null);
    c.root.style.gridColumn = disk ? "" : `span ${spans[i]}`;
  }
  // Second pass, so every card is measured after all spans are set.
  for (const node of nodes) {
    const c = cards.get(node.name);
    const link = `<button class="node-name" data-key="node-${esc(node.name)}" data-node-open="${esc(node.name)}" title="${esc(node.name)}">${esc(node.name)}</button>`;
    const flags = nodeFlags(node);
    c.head.className = "node-head";
    if (disk) {
      paint(c.head, `<div>${link}<small>${flags || "&nbsp;"}</small></div>`);
      if (c.pack) { c.viz.remove(); c.viz = c.root.appendChild(document.createElement("div")); c.pack = null; }
      c.viz.className = "";
      paint(c.viz, diskHTML(node));
      continue;
    }
    const f = nodeFigures(node);
    paint(c.head,
      `<div>${link}<small>${[f.alloc, flags].filter(Boolean).join(", ")}</small></div>` +
      `<div class="node-figs"><span><strong>${f.main[0]}</strong> ${f.main[1]}</span><small>${f.over ? `<b class="alarm">${f.over}</b>` : f.side}</small></div>`);
    if (!c.pack) { c.viz.replaceChildren(); painted.delete(c.viz); c.pack = new Pack(c.viz); }
    c.pack.update(node, packOptions(40));
  }
}

function diskHTML(node) {
  const { capacityBytes: cap, usedBytes: used, live } = node.disk;
  if (!(cap > 0)) return `<p class="disk-note">No disk data for this node</p>`;
  if (!live) return `<div class="disk">${bar(0)}<p class="disk-note"><span>${fmtBytes(cap)} in total, usage unknown</span></p></div>`;
  const f = used / cap;
  const tone = f >= 0.9 ? "crit" : f >= 0.75 ? "warn" : "";
  const note = f >= 0.9 ? "Critically low space" : f >= 0.75 ? "Filling up" : "";
  return `<div class="disk">${bar(f, 0, tone)}<p class="disk-note"><span><strong>${fmtPct(f)}</strong> ${fmtBytes(used)} of ${fmtBytes(cap)} used</span><b>${note}</b></p></div>`;
}

function renderDetail(node, canGoBack) {
  const disk = state.dim === "disk";
  const back = canGoBack ? `<button class="plain" data-key="back" data-act="back">All nodes</button>` : "";
  let facts = [];
  if (!disk) {
    const f = nodeFigures(node);
    facts = [`<strong>${f.main[0]}</strong> of ${f.alloc} ${f.main[1]}`, f.side];
    if (f.over) facts.push(`<b class="alarm">${f.over}</b>`);
  }
  facts.push(`${node.pods.length} pods`, nodeFlags(node));
  paint($("detail-head"), `${back}<h2>${esc(node.name)}</h2><p>${facts.filter(Boolean).join(", ")}</p>`);

  const viz = $("detail-viz");
  if (disk) {
    detailPack = null;
    viz.className = "";
    paint(viz, diskHTML(node));
    paint($("detail-table"), "");
    return;
  }
  if (!detailPack || viz.dataset.node !== node.name) {
    viz.replaceChildren();
    painted.delete(viz);
    viz.dataset.node = node.name;
    viz.className = "tall";
    detailPack = new Pack(viz);
  }
  detailPack.update(node, packOptions(120));
  paint($("detail-table"), tableHTML(node));
}

function tableHTML(node) {
  const { dim, metric } = state, k = resourceKey(dim);
  const sorted = [...node.pods].sort((a, b) =>
    podValue(b, dim, metric) - podValue(a, dim, metric) || a.name.localeCompare(b.name));
  const rows = state.allPods ? sorted : sorted.slice(0, TABLE_ROWS);
  const body = rows.map((p) => {
    const r = useRatio(p, dim);
    const level = r != null ? `<span class="level">${bar(r, 0, r > 1 ? "crit" : "")}<span>${fmtPct(r)}</span></span>`
      : `<span class="quiet">${p.requests[k] > 0 ? "Usage unknown" : "No request"}</span>`;
    return `<tr class="${state.pod === p.uid ? "on" : ""}">
      <td><button data-key="pod-${esc(p.uid)}" data-pod="${esc(p.uid)}">${esc(p.name)}</button></td>
      <td>${swatch(p.namespace)}${esc(p.namespace)}</td>
      <td class="n">${amount(p.requests[k], dim)}</td>
      <td class="n">${amount(p.limits[k], dim)}</td>
      <td class="n">${p.hasUsage ? fmtValue(dim, p.usage[k]) : "–"}</td>
      <td>${level}</td></tr>`;
  }).join("");
  const more = sorted.length > TABLE_ROWS
    ? `<button class="plain" data-key="allpods" data-act="pods">${state.allPods ? "Show fewer pods" : `Show all ${sorted.length} pods`}</button>` : "";
  return `<table><thead><tr><th>Pod</th><th>Namespace</th><th class="n">Request</th><th class="n">Limit</th><th class="n">Usage</th><th>Usage of request</th></tr></thead><tbody>${body}</tbody></table>${more}`;
}

const amount = (v, dim) => (v > 0 ? fmtValue(dim, v) : "none");

function renderLists(nodes, single, hide) {
  $("lists").hidden = hide;
  if (hide) return;
  const { dim } = state;
  const over = overRequest(nodes, dim), idle = idleReservations(nodes, dim);
  const item = (kind) => (e) =>
    `<li><button data-key="${kind}-${esc(e.pod.uid)}" data-pod="${esc(e.pod.uid)}" aria-pressed="${state.pod === e.pod.uid}">
      <span class="li-name">${esc(e.pod.name)}</span><span class="li-where">${esc(single ? e.pod.namespace : e.node.name)}</span>
      <strong class="${kind === "over" ? "alarm" : ""}">${kind === "over" ? fmtPct(e.ratio) : fmtValue(dim, e.idle)}</strong></button></li>`;
  const list = (title, sub, entries, kind) =>
    `<section><h2>${title}</h2><p>${sub}</p><ul>${entries.slice(0, LIST_ROWS).map(item(kind)).join("")}</ul></section>`;
  paint($("lists"),
    list("Over their request", over.length
      ? `Using more than they asked for${over.length > LIST_ROWS ? `, top ${LIST_ROWS} of ${over.length}` : ""}.`
      : "No pod uses more than it asked for.", over, "over") +
    list("Largest idle reservations", idle.length ? "Requested but not used right now." : "Nothing is reserved without being used.", idle, "idle"));
}

function renderPodBar() {
  const hit = state.pod && pods.get(state.pod);
  if (!hit) state.pod = null;
  const show = !!hit && state.dim !== "disk";
  $("podbar").hidden = !show;
  document.body.classList.toggle("has-podbar", show);
  if (!show) return;
  const { pod, node } = hit, k = resourceKey(state.dim), r = useRatio(pod, state.dim);
  const facts = [
    `Request ${amount(pod.requests[k], state.dim)}`,
    `Limit ${amount(pod.limits[k], state.dim)}`,
    pod.hasUsage ? `Usage ${fmtValue(state.dim, pod.usage[k])}` : "Usage unknown",
  ];
  paint($("podbar"), `<strong>${esc(pod.name)}</strong><span>${esc(pod.namespace)} on ${esc(node.name)}</span>` +
    facts.map((f) => `<span>${f}</span>`).join("") + (r != null ? `<b>${fmtPct(r)} of its request</b>` : "") +
    `<button data-key="close" data-act="close">Close</button>`);
}

// ---------- interaction ----------

function choose(key, stored, value) {
  state[key] = value;
  store.set(stored, value);
  syncURL();
  render();
}

function openNode(name) {
  state.node = name;
  state.allPods = false;
  syncURL(true);
  render();
  scrollTo(0, 0);
  document.querySelector('[data-key="back"]')?.focus();
}

function closeNode() {
  const name = state.node;
  state.node = null;
  syncURL(true);
  render();
  cards.get(name)?.head.querySelector("button")?.focus();
}

const ACTIONS = {
  back: closeNode,
  close() { state.pod = null; render(); },
  pods() { state.allPods = !state.allPods; render(); },
  spaces() { state.allSpaces = !state.allSpaces; render(); },
};

document.addEventListener("click", (e) => {
  const tile = e.target.closest(".tile");
  if (tile) {
    if (pods.has(tile.dataset.uid)) { state.pod = state.pod === tile.dataset.uid ? null : tile.dataset.uid; render(); }
    else openNode(tile.dataset.node); // the folded tail: show the full list
    return;
  }
  const b = e.target.closest("button");
  if (!b) return;
  const d = b.dataset;
  if (d.dim) choose("dim", "dimension", d.dim);
  else if (d.metric) choose("metric", "metric", d.metric);
  else if (b.id === "theme") choose("theme", "theme", THEMES[(THEMES.indexOf(state.theme) + 1) % THEMES.length]);
  else if (d.ns) { state.ns = state.ns === d.ns ? null : d.ns; state.nsHover = null; render(); }
  else if (d.nodeOpen) openNode(d.nodeOpen);
  else if (d.pod) { state.pod = state.pod === d.pod ? null : d.pod; render(); }
  else if (d.act) ACTIONS[d.act]();
});

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (state.pod) ACTIONS.close();
  else if (state.node && state.snapshot?.nodes.length > 1) closeNode();
});

addEventListener("popstate", () => {
  const q = fromURL();
  state.node = q.get("node");
  state.dim = pick(q.get("dim"), DIMS, state.dim);
  state.metric = pick(q.get("metric"), METRICS, state.metric);
  render();
});

// Pointing at a namespace previews the highlight that clicking pins.
$("spaces").addEventListener("pointerover", (e) => {
  const ns = e.pointerType === "mouse" ? e.target.closest("[data-ns]")?.dataset.ns ?? null : null;
  if (ns !== state.nsHover) { state.nsHover = ns; render(); }
});
$("spaces").addEventListener("pointerleave", () => {
  if (state.nsHover) { state.nsHover = null; render(); }
});

document.addEventListener("pointermove", (e) => {
  const tip = $("tip");
  const tile = e.pointerType === "mouse" ? e.target.closest?.(".tile") : null;
  if (!tile) { tip.hidden = true; return; }
  const hit = pods.get(tile.dataset.uid);
  paint(tip, hit ? tipHTML(hit.pod) : "<strong>Smaller pods</strong><p>Open the node to see all of them.</p>");
  tip.hidden = false;
  const r = tip.getBoundingClientRect(), pad = 14;
  const x = e.clientX + pad + r.width > innerWidth - 8 ? e.clientX - r.width - pad : e.clientX + pad;
  const y = e.clientY + pad + r.height > innerHeight - 8 ? e.clientY - r.height - pad : e.clientY + pad;
  tip.style.transform = `translate(${Math.max(8, x)}px, ${Math.max(8, y)}px)`;
});

function tipHTML(pod) {
  const { dim } = state, k = resourceKey(dim), r = useRatio(pod, dim);
  const rows = [["Request", amount(pod.requests[k], dim)], ["Limit", amount(pod.limits[k], dim)]];
  if (pod.hasUsage) rows.push(["Usage", fmtValue(dim, pod.usage[k])]);
  if (r != null) rows.push(["Of request", fmtPct(r)]);
  return `<strong>${esc(pod.name)}</strong><p>${swatch(pod.namespace)}${esc(pod.namespace)}</p>` +
    `<dl>${rows.map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join("")}</dl>`;
}

// Blocks are laid out in pixels, so a width change needs a new layout.
let width = 0;
new ResizeObserver(([entry]) => {
  const w = Math.round(entry.contentRect.width);
  if (w === width) return;
  width = w;
  requestAnimationFrame(render);
}).observe($("main"));

// ---------- data ----------

function apply(snapshot) {
  state.snapshot = snapshot;
  state.lastEventAt = Date.now();
  slots.seed(snapshot.nodes);
  pods.clear();
  for (const node of snapshot.nodes) for (const pod of node.pods) pods.set(pod.uid, { pod, node });
  render();
}

async function poll() {
  try {
    const res = await fetch("/api/v1/snapshot");
    if (res.ok) apply(await res.json());
  } catch { /* the stream or the next poll will retry */ }
}

renderTheme();
poll();
const stream = new EventSource("/api/v1/stream");
stream.addEventListener("snapshot", (e) => apply(JSON.parse(e.data)));
stream.onerror = renderStatus;
setInterval(() => {
  renderStatus();
  if (Date.now() - state.lastEventAt > STALE_MS) poll();
}, 10000);
