// Draws one node as packed pod blocks. Framework-free and page-agnostic: give
// it a host element, a node and options, and it fills the host's box. Colours
// come from CSS variables (style.css), so a different host can restyle it.
// Blocks are keyed by pod UID, so updates move them instead of repainting.

import { squarify, splitFree } from "./treemap.js";
import { podValue, useRatio, allocOf, resourceKey } from "./view.js";
import { fmtValue, fmtPct } from "./format.js";

const MORE = "__more";

const el = (cls, parent) => {
  const e = document.createElement("div");
  e.className = cls;
  parent?.append(e);
  return e;
};

const setText = (node, text) => {
  if (node.textContent !== text) node.textContent = text;
};

export class Pack {
  #host;
  #tiles = new Map();
  #free;

  constructor(host) {
    this.#host = host;
    host.classList.add("pack");
    this.#free = el("pack-free", host);
    el("pack-free-label", this.#free);
  }

  /**
   * @param node  a node from the snapshot
   * @param opts  { dim, metric, colorOf(ns), spotlight, selected, maxTiles }
   */
  update(node, { dim, metric, colorOf, spotlight = null, selected = null, maxTiles = 40 }) {
    const W = this.#host.clientWidth, H = this.#host.clientHeight;
    if (!W || !H) return;

    let items = node.pods
      .map((pod) => ({ pod, value: podValue(pod, dim, metric) }))
      .filter((it) => it.value > 0)
      .sort((a, b) => b.value - a.value);
    if (items.length > maxTiles) {
      // Fold the long tail so the blocks that are drawn stay legible.
      const rest = items.slice(maxTiles - 1);
      items = items.slice(0, maxTiles - 1);
      items.push({
        pod: { uid: MORE, name: `${rest.length} more pods`, namespace: null },
        value: rest.reduce((s, it) => s + it.value, 0),
      });
    }

    const used = items.reduce((s, it) => s + it.value, 0);
    const total = Math.max(allocOf(node, dim), used);
    const freeFrac = total > 0 ? (total - used) / total : 1;
    const { packed, free } = splitFree(0, 0, W, H, freeFrac);

    const seen = new Set();
    if (packed && used > 0) {
      for (const r of squarify(items, packed.x, packed.y, packed.w, packed.h)) {
        const { pod, value } = r.item;
        seen.add(pod.uid);
        let tile = this.#tiles.get(pod.uid);
        if (!tile) this.#tiles.set(pod.uid, (tile = this.#build(pod, node.name)));
        this.#place(tile, r, pod, value, { dim, metric, colorOf, spotlight, selected });
      }
    }
    for (const [uid, tile] of this.#tiles)
      if (!seen.has(uid)) { tile.root.remove(); this.#tiles.delete(uid); }

    this.#free.hidden = !free;
    if (free) {
      this.#box(this.#free, free);
      setText(this.#free.firstChild, free.w > 74 && free.h > 26 ? `${fmtPct(freeFrac)} free` : "");
    }
  }

  #box(e, { x, y, w, h }) {
    e.style.transform = `translate(${x}px, ${y}px)`;
    e.style.width = `${w}px`;
    e.style.height = `${h}px`;
  }

  #build(pod, nodeName) {
    const root = el("tile", this.#host);
    root.dataset.uid = pod.uid;
    root.dataset.node = nodeName;
    const body = el("tile-body", root);
    return {
      root,
      body,
      fill: el("tile-fill", body),
      name: el("tile-name", body),
      value: el("tile-value", body),
      badge: el("tile-badge", body),
    };
  }

  #place(t, r, pod, value, { dim, metric, colorOf, spotlight, selected }) {
    this.#box(t.root, r);
    const isMore = pod.uid === MORE;
    const k = resourceKey(dim);
    const live = metric === "actual" && !isMore;
    const ratio = live ? useRatio(pod, dim) : null;
    const noRequest = live && !(pod.requests[k] > 0);
    const over = ratio > 1;

    t.root.dataset.color = isMore ? 0 : colorOf(pod.namespace);
    t.root.classList.toggle("over", over);
    t.root.classList.toggle("norequest", noRequest);
    t.root.classList.toggle("faded", spotlight != null && spotlight !== pod.namespace);
    t.root.classList.toggle("selected", selected === pod.uid);

    // Usage view: the block is the request, the level is what is used. In the
    // other views the whole block is the chosen number. A pod without a
    // request has nothing to be full of, so it gets an outline and no level.
    const level = !live ? 1 : noRequest ? 0 : Math.min(1, ratio ?? 0);
    t.fill.style.height = `${level * 100}%`;

    const wide = r.w > 64 && r.h > 26;
    setText(t.name, wide ? pod.name : "");
    setText(t.value, wide && r.h > 46 ? fmtValue(dim, live && pod.hasUsage ? pod.usage[k] : value) : "");
    setText(t.badge, over && r.w > 46 && r.h > (wide ? 66 : 24) ? fmtPct(ratio) : "");
  }
}
