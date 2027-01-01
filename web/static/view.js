// What the numbers mean, with no DOM: totals, sizing, colour slots and the
// two worklists. Everything here is a pure function of a snapshot, so it is
// covered by view.test.mjs and reusable outside this page.

export const NS_SLOTS = 8; // distinct namespace colours; the rest share one grey

export const resourceKey = (dim) => (dim === "cpu" ? "cpuMillis" : "memBytes");

export const allocOf = (node, dim) => node.allocatable[resourceKey(dim)];

/** The value a pod's block is sized by. */
export function podValue(pod, dim, metric) {
  const k = resourceKey(dim);
  if (metric === "requests") return pod.requests[k];
  if (metric === "limits") return pod.limits[k];
  return Math.max(pod.requests[k], pod.hasUsage ? pod.usage[k] : 0);
}

/** usage / request, or null when either side is unknown. */
export function useRatio(pod, dim) {
  const k = resourceKey(dim);
  return pod.hasUsage && pod.requests[k] > 0 ? pod.usage[k] / pod.requests[k] : null;
}

const sum = (list, fn) => list.reduce((s, x) => s + fn(x), 0);

/** Totals for one resource over any set of nodes. `used` is null if unknown. */
export function totals(nodes, dim) {
  if (dim === "disk") {
    const live = nodes.filter((n) => n.disk.live);
    return {
      capacity: sum(nodes, (n) => n.disk.capacityBytes),
      // Share is taken over nodes that report, so a silent node can't dilute it.
      liveCapacity: sum(live, (n) => n.disk.capacityBytes),
      used: live.length ? sum(live, (n) => n.disk.usedBytes) : null,
      reserved: null,
    };
  }
  const k = resourceKey(dim);
  const live = nodes.filter((n) => n.hasUsage);
  return {
    capacity: sum(nodes, (n) => n.allocatable[k]),
    liveCapacity: sum(live, (n) => n.allocatable[k]),
    used: live.length ? sum(live, (n) => n.usage[k]) : null,
    reserved: sum(nodes, (n) => sum(n.pods, (p) => p.requests[k])),
  };
}

const withNode = (nodes) => nodes.flatMap((node) => node.pods.map((pod) => ({ pod, node })));

/** Pods using more than they requested, worst ratio first. */
export function overRequest(nodes, dim) {
  return withNode(nodes)
    .map((e) => ({ ...e, ratio: useRatio(e.pod, dim) }))
    .filter((e) => e.ratio > 1)
    .sort((a, b) => b.ratio - a.ratio);
}

/** Pods whose request is furthest above their usage, largest gap first. */
export function idleReservations(nodes, dim) {
  const k = resourceKey(dim);
  return withNode(nodes)
    .filter((e) => e.pod.hasUsage)
    .map((e) => ({ ...e, idle: e.pod.requests[k] - e.pod.usage[k] }))
    .filter((e) => e.idle > 0)
    .sort((a, b) => b.idle - a.idle);
}

/**
 * Hands out colour slots in first-seen order and never takes one back: a
 * colour follows its namespace, not its current rank.
 */
export class NamespaceSlots {
  #slots = new Map();

  /** Seeds unseen namespaces, largest CPU request first. */
  seed(nodes) {
    const cpu = new Map();
    for (const { pod } of withNode(nodes))
      cpu.set(pod.namespace, (cpu.get(pod.namespace) || 0) + pod.requests.cpuMillis);
    for (const [ns] of [...cpu].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])))
      if (!this.#slots.has(ns)) this.#slots.set(ns, this.#slots.size);
  }

  /** 1..NS_SLOTS, or 0 for the shared "other" colour. */
  colorOf(ns) {
    const slot = this.#slots.get(ns);
    return slot < NS_SLOTS ? slot + 1 : 0;
  }

  /** Those of `present` that are known, in slot order. */
  ordered(present) {
    return [...this.#slots.keys()].filter((ns) => present.has(ns));
  }
}

/**
 * Column spans on a 24-column grid, proportional to capacity so a node twice
 * the size is drawn twice as wide. Small nodes are widened to stay readable.
 */
export function nodeSpans(nodes, dim, width, minWidth = 170) {
  const COLS = 24;
  const caps = nodes.map((n) => allocOf(n, dim));
  const max = Math.max(...caps, 1);
  const equal = caps.every((c) => c > max * 0.9);
  const n = nodes.length;
  let widest = 12;
  if (n === 1) widest = 24;
  else if (equal && n > 2) widest = n % 4 === 0 || n > 6 ? 6 : 8;
  else if (n > 12) widest = 8;
  // On a phone, side by side would leave neither node readable.
  const floor = width < 3 * minWidth ? COLS : Math.ceil(minWidth / (width / COLS));
  return caps.map((c) => {
    const span = Math.min(COLS, Math.max(floor, Math.round((widest * c) / max)));
    return span > 12 ? COLS : span; // a lone wide card would strand its row
  });
}
