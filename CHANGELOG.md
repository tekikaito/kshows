# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.5.1] - 2027-01-01

### Changed

- **Local mode listens on loopback by default.** Without `--listen`, kshows
  binds `127.0.0.1:8080` when it runs on a kubeconfig or with `--mock`, and
  `:8080` only on in-cluster credentials. Before, `./bin/kshows` on a laptop
  served the cluster's node and pod inventory, unauthenticated, to the whole
  network. Pass `--listen=:8080` to get the old behaviour. The chart and the
  `deploy/` manifests already set `--listen=:8080`, so in-cluster installs are
  unaffected.
- **Node disk is refreshed in the background.** The kubelet fan-out used to
  run inside the poll, so on a cluster whose kubelet port is unreachable from
  pods each refresh stalled snapshot publishing for N/8 × 10s (permanently
  from about 48 nodes up). Polls now keep publishing from the cached disk
  figures and the refresh wakes the loop when it lands.
- The informer caches drop `managedFields` and annotations from pods and
  nodes, which lowers memory on kubectl-managed clusters.

### Security

- Every response carries a `Content-Security-Policy` (same-origin script
  only, no inline, no eval), `X-Content-Type-Options: nosniff`,
  `X-Frame-Options: DENY` and `Referrer-Policy: no-referrer`. `/api/*` is
  `Cache-Control: no-store`, and `/api/v1/snapshot` says
  `Vary: Accept-Encoding`.
- Built with Go 1.27.5 and golang.org/x/net v0.65.0. The 0.5.0 image used Go
  1.26.5 and its download binaries Go 1.26.0, both with known vulnerabilities
  in the standard library that kshows' code reaches. Binaries and image now use
  the same Go version, and CI checks for known vulnerabilities every week.

## [0.5.0] - 2027-01-01

### Changed

- **Redesigned web UI.** A pod's block is still sized by its request, but usage
  is now a level that fills the block from the bottom, so pods can be compared
  at a glance. Pods over their request carry a marker with the percentage, and
  pods without a request get a dashed outline instead of looking full. Nodes
  are drawn in proportion to their capacity, and a cluster with one node uses
  the full width with its pod table right below.
- The cluster totals for CPU, memory and disk now also switch the resource.
- Opening a node is a page of its own: the browser's back button works, and the
  address always matches what is on screen. Existing links keep working.

### Added

- **Two worklists beside the nodes:** pods over their request, and the largest
  idle reservations.
- **Light and dark theme.** kshows follows the system setting; the button in the
  header or `?theme=light|dark` overrides it.
- Selecting a pod shows its numbers, and selecting a namespace keeps it
  highlighted.

## [0.4.0] - 2026-10-04

### Added

- **Live node disk without `nodes/proxy`.** kshows now reads the kubelet
  Summary API from each kubelet directly, where it is authorized as
  `nodes/stats`: statistics only. Through the API server the same request
  needs `nodes/proxy`, which also reaches the kubelet's exec and run endpoints.
  The kubelet's serving certificate is verified against the cluster CA;
  `--kubelet-insecure-tls` (chart: `collector.kubeletInsecureTLS`) covers
  self-signed kubelets. The chart grants the new `rbac.nodeStats` by default.

### Changed

- **The chart no longer grants `nodes/proxy` by default** (`rbac.nodesProxy`
  is now `false`), and neither do the manifests in `deploy/`. Live disk comes
  from the direct route above. **Upgrading:** if live disk disappears after
  the upgrade, the log says why. For self-signed kubelet certificates, set
  `collector.kubeletInsecureTLS=true`; if pods cannot reach the kubelet port,
  allow egress to the nodes on 10250 or set `rbac.nodesProxy=true`.

- **A withheld permission is no longer asked for.** New flags
  `--metrics-server` (default `true`) and `--node-disk`
  (`auto|kubelet|proxy|off`, default `auto`) switch the optional signals off
  or pin the disk route, and the Helm chart sets them from the `rbac.*` grants. Before, kshows kept
  requesting the signal anyway: a cluster without `nodes/proxy` got one denied
  request per node every 60 seconds, which clutters API server audit logs and
  looks like probing.
- **A 403 is retried every 10 minutes instead of every cycle.** This applies
  when a permission is missing but the signal is still switched on. A grant is
  still picked up without a restart. A Metrics Server 403 used to count as a
  transient error and was retried every poll; it is now treated like a
  `nodes/proxy` 403.
- **The UI says why a signal is missing.** `/api/v1/capabilities` and the
  snapshot carry `metricsReason`/`diskReason` (`disabled`, `forbidden`,
  `absent`, `unavailable`), and the banners distinguish a signal you switched
  off from a missing permission or a Metrics Server that is down.

## [0.3.0] - 2026-07-26

### Added

- **Helm chart**, published to `oci://ghcr.io/tekikaito/charts/kshows`. The two
  optional permissions are values: `rbac.metrics` and `rbac.nodesProxy` can be
  withheld on clusters that restrict them, and kshows narrows the UI instead of
  failing. Also covers Ingress, a Prometheus Operator `ServiceMonitor`,
  scheduling controls, and an existing-ServiceAccount mode. The plain manifests
  in `deploy/` remain supported.

### Fixed

- The node-level disk note clipped mid-word when live usage was unavailable.
  The banner already carries the full explanation, so the per-card note is now
  terse enough to fit.

## [0.2.0] - 2026-07-26

### Added

- **`/metrics` endpoint** exposing kshows' own operational metrics in
  Prometheus format: poll duration and outcomes, optional-signal fetch results
  split by definitive-absence vs. transient failure, live capability gauges,
  connected SSE clients, snapshot age, and the standard Go runtime collectors.
  The Deployment carries `prometheus.io/scrape` annotations. Cluster capacity
  is deliberately *not* exported — that is kube-state-metrics' job, and
  per-node series would explode cardinality and copy workload names into a
  second system.

### Changed

- Dependencies: Kubernetes libraries to 0.36.3, Go toolchain to 1.26.

## [0.1.1] - 2026-07-26

### Fixed

- The published Deployment manifest referenced `ghcr.io/tekikaito/kshows:v0.1.0`,
  but container tags carry no `v` prefix (that convention belongs to git tags),
  so the image did not exist and `kubectl apply` from the v0.1.0 release failed
  to pull. The manifest now pins the correct tag.

## [0.1.0] - 2026-07-26

First release. Live, read-only, point-in-time capacity visualization.

### Added

- **Spatial node map.** Every node renders as a rectangle with its pods packed
  inside as a squarified treemap, proportional to allocatable capacity, with
  the unallocated remainder drawn as an explicit hatched region.
- **Requests-vs-actual dual encoding.** In the ACTUAL view each pod block
  draws its request as a dashed reservation outline and live usage as the
  solid fill, so the slack between them is visible per pod. Pods bursting past
  their request are flagged.
- **Three dimensions.** CPU and RAM as per-pod treemaps; disk as a node-level
  used-vs-free fill with warning (75%) and critical (90%) thresholds.
- **Explicit metric semantics.** REQUESTS / LIMITS / ACTUAL toggle, with
  overcommit badges when committed totals exceed allocatable.
- **Live updates over SSE**, with blocks keyed by pod UID so changes animate
  rather than flicker.
- **Drill-in node view** with a full pod table (request, limit, actual,
  percentage of request).
- **Graceful degradation.** Capability probing detects a missing Metrics
  Server or restricted `nodes/proxy` and grays out what it cannot populate,
  with an explanatory banner, instead of rendering zeros as if they were data.
  Transient API failures are distinguished from definitive absence and only
  drop a capability after repeated failures, so the UI does not flap.
- **Two credential sources, one binary.** In-cluster ServiceAccount
  (primary) or kubeconfig (local evaluation), plus a `--mock` mode that serves
  a simulated cluster for demos and UI development.
- **JSON API**: `/api/v1/snapshot` (gzip-capable), `/api/v1/stream` (SSE),
  `/api/v1/capabilities`, and health probes.
- **Deployment manifests** with a strictly read-only ClusterRole, a hardened
  non-root pod spec, and a distroless multi-arch container image.

[Unreleased]: https://github.com/tekikaito/kshows/compare/v0.5.1...HEAD
[0.5.1]: https://github.com/tekikaito/kshows/releases/tag/v0.5.1
[0.5.0]: https://github.com/tekikaito/kshows/releases/tag/v0.5.0
[0.4.0]: https://github.com/tekikaito/kshows/releases/tag/v0.4.0
[0.3.0]: https://github.com/tekikaito/kshows/releases/tag/v0.3.0
[0.2.0]: https://github.com/tekikaito/kshows/releases/tag/v0.2.0
[0.1.1]: https://github.com/tekikaito/kshows/releases/tag/v0.1.1
[0.1.0]: https://github.com/tekikaito/kshows/releases/tag/v0.1.0
