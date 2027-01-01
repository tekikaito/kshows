// Run with: node --test web/static/*.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  NamespaceSlots, idleReservations, nodeSpans, overRequest, podValue, totals, useRatio,
} from "./view.js";
import { fmtCPU } from "./format.js";

const pod = (name, req, use, extra = {}) => ({
  uid: name, name, namespace: "default", hasUsage: use != null,
  requests: { cpuMillis: req, memBytes: req }, limits: { cpuMillis: 0, memBytes: 0 },
  usage: { cpuMillis: use ?? 0, memBytes: use ?? 0 }, ...extra,
});
const node = (name, cpu, pods, extra = {}) => ({
  name, ready: true, hasUsage: true, pods,
  allocatable: { cpuMillis: cpu, memBytes: cpu },
  usage: { cpuMillis: pods.reduce((s, p) => s + p.usage.cpuMillis, 0), memBytes: 0 },
  disk: { capacityBytes: 100, usedBytes: 50, availableBytes: 50, live: true }, ...extra,
});

test("a pod is sized by the larger of request and usage", () => {
  assert.equal(podValue(pod("a", 100, 40), "cpu", "actual"), 100);
  assert.equal(podValue(pod("a", 100, 140), "cpu", "actual"), 140);
  assert.equal(podValue(pod("a", 100, null), "cpu", "actual"), 100);
  assert.equal(podValue(pod("a", 100, 140), "cpu", "requests"), 100);
});

test("no ratio without a request or without usage", () => {
  assert.equal(useRatio(pod("a", 0, 40), "cpu"), null);
  assert.equal(useRatio(pod("a", 100, null), "cpu"), null);
  assert.equal(useRatio(pod("a", 100, 25), "cpu"), 0.25);
});

test("worklists are ordered and leave out pods that can't be judged", () => {
  const nodes = [node("n1", 1000, [pod("hot", 100, 150), pod("none", 0, 90), pod("idle", 300, 10)]),
    node("n2", 1000, [pod("hotter", 10, 30), pod("blind", 500, null), pod("exact", 50, 50)])];
  assert.deepEqual(overRequest(nodes, "cpu").map((e) => e.pod.name), ["hotter", "hot"]);
  assert.deepEqual(idleReservations(nodes, "cpu").map((e) => [e.pod.name, e.idle]), [["idle", 290]]);
});

test("totals never report unknown usage as zero", () => {
  const dark = node("n1", 1000, [pod("a", 100, null)], { hasUsage: false, disk: { capacityBytes: 100, usedBytes: 0, live: false } });
  assert.equal(totals([dark], "cpu").used, null);
  assert.equal(totals([dark], "cpu").reserved, 100);
  assert.equal(totals([dark], "disk").used, null);
  // A node that doesn't report must not dilute the share of those that do.
  const t = totals([dark, node("n2", 1000, [pod("b", 100, 500)])], "cpu");
  assert.deepEqual([t.used, t.liveCapacity, t.capacity], [500, 1000, 2000]);
});

test("a namespace keeps its colour when its rank changes", () => {
  const s = new NamespaceSlots();
  const a = pod("a", 200, 1, { namespace: "a" }), b = pod("b", 100, 1, { namespace: "b" });
  s.seed([node("n", 1000, [a, b])]);
  assert.deepEqual([s.colorOf("a"), s.colorOf("b")], [1, 2]);
  s.seed([node("n", 1000, [pod("c", 900, 1, { namespace: "c" }), { ...b, requests: { cpuMillis: 800, memBytes: 0 } }, a])]);
  assert.deepEqual([s.colorOf("a"), s.colorOf("b"), s.colorOf("c")], [1, 2, 3]);
  s.seed([node("n", 1000, Array.from({ length: 9 }, (_, i) => pod(`x${i}`, 1, 1, { namespace: `x${i}` })))]);
  assert.equal(s.colorOf("x8"), 0, "past the last slot, namespaces share the neutral colour");
});

test("node widths follow capacity and always fit the grid", () => {
  const sizes = (...cpu) => cpu.map((c, i) => node(`n${i}`, c, []));
  assert.deepEqual(nodeSpans(sizes(4000), "cpu", 1400), [24]);
  assert.deepEqual(nodeSpans(sizes(8000, 8000, 16000), "cpu", 1400), [6, 6, 12]);
  assert.deepEqual(nodeSpans(sizes(4000, 4000, 4000), "cpu", 1400), [8, 8, 8]);
  assert.deepEqual(nodeSpans(sizes(8000, 16000), "cpu", 360), [24, 24], "phones get one node per row");
  assert.deepEqual(nodeSpans(sizes(8000, 8000, 16000, 16000, 4000, 4000, 4000), "cpu", 1054), [6, 6, 12, 12, 4, 4, 4],
    "small nodes stay small enough to share a row beside the lists");
  for (const s of nodeSpans(sizes(100, 64000), "cpu", 1000)) assert.ok(s >= 5 && s <= 24);
});

test("cores read naturally", () => {
  assert.deepEqual([999, 1000, 1500, 4000, 16000].map(fmtCPU), ["999m", "1 core", "1.5 cores", "4 cores", "16 cores"]);
});

// ---------- palette ----------

const css = readFileSync(new URL("./style.css", import.meta.url), "utf8");
const palette = (re) => Object.fromEntries([...css.match(re)[1].matchAll(/--([\w-]+):\s*(#[0-9a-f]{6}|\d+%)/g)].map((m) => [m[1], m[2]]));
const light = palette(/^:root \{([\s\S]*?)\n\}/m);
const dark = palette(/^:root\[data-theme="dark"\] \{([\s\S]*?)\n\}/m);
const autoDark = palette(/:root:not\(\[data-theme="light"\]\) \{([\s\S]*?)\n\} \}/);

const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const lum = (c) => c.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  .reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test("both dark palettes are the same", () => assert.deepEqual(autoDark, dark));

for (const [name, p] of Object.entries({ light, dark }))
  test(`${name}: labels are readable on empty and filled blocks`, () => {
    const ink = rgb(p.ink), hull = rgb(p.hull), t = parseInt(p.empty, 10) / 100;
    for (let i = 0; i <= 8; i++) {
      const c = rgb(p[`c${i}`]), empty = c.map((v, j) => v * t + hull[j] * (1 - t));
      assert.ok(contrast(ink, c) >= 4.5, `c${i} filled ${contrast(ink, c).toFixed(2)}`);
      assert.ok(contrast(ink, empty) >= 4.5, `c${i} empty ${contrast(ink, empty).toFixed(2)}`);
    }
    for (const bg of ["bg", "raised", "hull"]) {
      assert.ok(contrast(rgb(p["ink-2"]), rgb(p[bg])) >= 4.5, `ink-2 on ${bg}`);
      assert.ok(contrast(rgb(p.alarm), rgb(p[bg])) >= 4.5, `alarm on ${bg}`);
    }
    assert.ok(contrast(rgb(p["alarm-ink"]), rgb(p["alarm-bg"])) >= 4.5);
  });
