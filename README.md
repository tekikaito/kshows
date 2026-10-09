# kshows

[![CI](https://github.com/tekikaito/kshows/actions/workflows/ci.yml/badge.svg)](https://github.com/tekikaito/kshows/actions/workflows/ci.yml)
[![Go Report Card](https://goreportcard.com/badge/github.com/tekikaito/kshows)](https://goreportcard.com/report/github.com/tekikaito/kshows)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/tekikaito/kshows?include_prereleases&sort=semver)](https://github.com/tekikaito/kshows/releases)

**See your cluster the way the scheduler can't: as physical space.**

kshows draws every Kubernetes node as a rectangle and packs its pods inside,
sized by what they actually consume — not just what they asked for. One
glance tells you which nodes are full, which are idling, where the slack
hides, and which pod is about to blow past its reservation.

![The Usage view: pods packed per node, each block filled to the level it uses, with worklists beside them](docs/view-actual.png)

---

## Why another Kubernetes dashboard?

Every dashboard can chart CPU over time. Almost none can answer the question
an admin actually walks up with: **"how full are my machines, and is any of
that reservation real?"**

The tools that come closest each miss the mark: terminal-only and
AWS-locked, or requests-based only, or archived. Nothing maintained shows
*browser-based, proportional, usage-vs-reservation packing across CPU, RAM
and disk* on any conformant cluster. kshows is that tool.

|  | kshows |
|---|---|
| **Requests *and* actual usage** | Both, in one block — the block is the reservation, the level inside it is reality. The gap above the level is your money. |
| **Disk as a first-class dimension** | Node-level used-vs-free with warning thresholds, straight from the kubelet. Nobody else draws disk spatially. |
| **Cloud-agnostic** | Pure Kubernetes APIs. on-prem, bare-metal, k3s, GKE, EKS, AKS — if it's conformant, it works. |
| **Read-only, forever** | The ClusterRole contains zero write verbs. There is no write code path to audit, because there isn't one. |
| **One small binary** | Go backend + embedded zero-dependency UI. Distroless image, ~64 MiB memory request. |

## The signature view

In the **Usage** view every pod is a container on its node:

- **size of the block** — what the pod *requested* (its reservation)
- **level inside it** — what it's *using right now*
- **marker with a percentage** — pods bursting past their request (your
  OOM-kill and eviction candidates)
- **dashed outline** — pods that requested nothing, sized by their usage
- **hatched region** — genuinely unallocated space on the node

Nodes are drawn in proportion to their capacity. Two lists beside them name
the pods worth a look: those over their request, and the largest reservations
nobody is using. kshows follows your system's light or dark setting.

## More than one honest answer

"How full is this node?" has three legitimate answers, and tools that pick
one silently are lying to you. kshows makes the choice explicit:

| Toggle | Blocks sized by | What it tells you |
|---|---|---|
| **Requests** | scheduler reservations | what the scheduler believes |
| **Limits** | declared ceilings | worst-case commitment (`1.4× overcommitted` when a node is) |
| **Usage** | live usage vs. request | the truth, and the gap |

![The Limits view: overcommit is normal — and visible](docs/view-limits.png)

Disk gets its own dimension — node-level fill with 75% / 90% thresholds:

![The Disk view: used-vs-free per node with warning states](docs/view-disk.png)

Click a node's name to open it: a full-size view plus a table with request,
limit, usage and usage of request per pod. With a single node, kshows opens
there directly.

![One node in the dark theme: every pod, every number](docs/view-drill.png)

## Quickstart

**Helm (in-cluster, recommended):**

```sh
helm install kshows oci://ghcr.io/tekikaito/charts/kshows \
  --namespace kshows --create-namespace

kubectl -n kshows port-forward svc/kshows 8080:80
# open http://localhost:8080
```

See [Installing with Helm](#installing-with-helm) for configuration.

**Plain manifests**, if you'd rather not use Helm:

```sh
kubectl apply -f https://github.com/tekikaito/kshows/releases/latest/download/rbac.yaml
kubectl apply -f https://github.com/tekikaito/kshows/releases/latest/download/deployment.yaml
kubectl -n kshows port-forward svc/kshows 8080:80
```

Read them before applying — you should for anything that gets a ClusterRole.
They create a namespace, a ServiceAccount, a read-only ClusterRole, a
1-replica Deployment, and a ClusterIP Service. Images are published to
`ghcr.io/tekikaito/kshows`.

**Local, against your kubeconfig:**

```sh
go build -o bin/kshows ./cmd/kshows
./bin/kshows            # uses ~/.kube/config — credential source is the only difference
```

Local mode binds `127.0.0.1:8080` — there is no authentication, so it stays
off the network unless you pass `--listen=:8080`.

**No cluster handy?**

```sh
./bin/kshows --mock     # simulated cluster with drifting usage
```

Live updates stream over SSE every 15s; blocks are keyed by pod UID, so
changes animate instead of flickering. Views are shareable URLs:
`/?dim=mem&metric=actual&node=worker-3`, plus `&theme=dark` for a wall monitor.

## Installing with Helm

The chart is an OCI artifact, so there's no `helm repo add` step — the URL is
the repository.

```sh
helm install kshows oci://ghcr.io/tekikaito/charts/kshows \
  --namespace kshows --create-namespace
```

Its install notes report which signals the release actually enabled, so you can
confirm at a glance that a permission you withheld took effect.

### Configuration

| Situation | Flag |
|---|---|
| Kubelets with self-signed serving certificates (kubeadm's default) | `--set collector.kubeletInsecureTLS=true` |
| Pods cannot reach the kubelet port (10250) | `--set rbac.nodesProxy=true` — disk goes through the API server instead, at the cost of a broader grant |
| No live disk at all | `--set rbac.nodeStats=false` — disk shows capacity only |
| No Metrics Server installed | `--set rbac.metrics=false` — requests/limits view only |
| Large cluster | `--set resources.limits.memory=512Mi` — informers cache node and pod objects, so memory scales with pod count |
| You run the Prometheus Operator | `--set serviceMonitor.enabled=true` |
| Bind an existing ServiceAccount | `--set rbac.create=false --set serviceAccount.create=false --set serviceAccount.name=<yours>` |
| Slower polling | `--set collector.pollInterval=30s` |

The optional `rbac.*` flags are the interesting ones: withholding a permission is a
supported configuration, not a broken one. The chart then also tells kshows not
to ask for that signal at all, so your audit log doesn't collect a denied
request every poll, and the UI says the signal is switched off rather than
failing or rendering zeros. With `rbac.create=false` you manage RBAC yourself;
pass `--node-disk=kubelet|proxy|off` and `--metrics-server=false` through
`extraArgs` to match what you grant.

An Ingress is available (`--set ingress.enabled=true`) but **publishes your
whole node and pod inventory** — kshows has no built-in authentication, so put
some in front of it first.

### Upgrade and uninstall

```sh
helm upgrade kshows oci://ghcr.io/tekikaito/charts/kshows -n kshows
helm uninstall kshows -n kshows
```

Helm owns the ClusterRole and its binding, so uninstalling removes them too —
no stray cluster-scoped permissions left behind. A namespace created with
`--create-namespace` is Helm's one exception and stays; delete it separately if
you want it gone.

Full values table: [chart README](charts/kshows/README.md).

## Degrades gracefully, by design

kshows probes what your cluster can provide and never fakes the rest:

| Missing | What you get instead |
|---|---|
| Metrics Server | requests/limits view + a banner; Usage is disabled, never zeroed |
| `nodes/stats` and `nodes/proxy` access | disk shows capacity-only with a note |
| Permission withheld but not switched off | the same view; kshows asks again every 10 minutes, so a later grant is picked up without a restart |
| Cluster-wide read (local mode) | whatever your own RBAC can see |

## What it reads (and all it can do)

| Signal | Source | RBAC |
|---|---|---|
| Node capacity | `Node.status.allocatable` | `nodes: get,list,watch` |
| Pod requests/limits | pod spec (incl. init/sidecar semantics) | `pods: get,list,watch` |
| Live CPU/RAM | Metrics Server (`metrics.k8s.io`) | `nodes,pods: get,list` |
| Node disk | kubelet Summary API, from each kubelet directly | `nodes/stats: get` |
| Node disk (fallback) | the same, through the API server proxy | `nodes/proxy: get` |

**Why two routes for disk.** Through the API server, the whole kubelet path is
authorized as `nodes/proxy`, and that grant also reaches the kubelet's `exec`
and `run` endpoints: effectively root on every node. The kubelet itself
authorizes `/stats/*` as `nodes/stats`, which reads statistics and nothing
else. So kshows asks the kubelet directly, verifying its serving certificate
against the cluster CA, and only falls back to the proxy if you grant it (`rbac.nodesProxy`, off by
default).
`--node-disk` picks the route: `auto` (default: direct, then proxy), `kubelet`,
`proxy`, or `off`. The direct route needs pods to reach the kubelet port
(10250); if a NetworkPolicy restricts kshows' egress, allow it to the node
addresses. Kubelets with self-signed certificates need
`--kubelet-insecure-tls`, the same trade-off metrics-server offers.

Either optional signal can be switched off with `--metrics-server=false` or
`--node-disk=off`; kshows then never sends that request.

Nodes and pods come from shared informer caches — no cluster-wide re-listing
per poll, cheap even on large clusters. Disk fan-out runs on a slower 60s
cadence with bounded concurrency.

## API

The UI is just a client. Build your own on the same endpoints:

- `GET /api/v1/snapshot` — the full model as JSON
- `GET /api/v1/stream` — SSE snapshots every poll interval
- `GET /api/v1/capabilities` — which signals are live, and for one that isn't,
  why (`metricsReason`/`diskReason`: `disabled`, `forbidden`, `absent`,
  `unavailable`)
- `GET /metrics` — Prometheus metrics (see below)
- `GET /healthz` / `GET /readyz`

## Observability

`/metrics` reports **how kshows is doing its job** — not what it found. Pod
security annotations for scraping are already on the Deployment.

| Metric | Why you'd alert on it |
|---|---|
| `kshows_capability{signal}` | 1 when a signal is live, 0 when degraded. Catches a cluster that has silently lost the disk or usage dimension. |
| `kshows_snapshot_timestamp_seconds` | Subtract from `now()` for staleness — the collector stopped producing snapshots. |
| `kshows_poll_duration_seconds` | Polls creeping toward the 15s interval means the cluster has outgrown the poll budget. |
| `kshows_poll_total{result}` | Polls that produced no snapshot at all. |
| `kshows_signal_requests_total{signal,result}` | `absent` is definitive (not installed / forbidden); `error` is transient and subject to hysteresis. |
| `kshows_stream_clients` | Connected SSE clients. A count that never returns to zero means the stream handler is leaking. |

Plus the standard Go runtime and process collectors.

**Cluster capacity is deliberately not exported here.** Per-node and per-pod
series are [kube-state-metrics'](https://github.com/kubernetes/kube-state-metrics)
job; duplicating them would explode label cardinality on large clusters and
copy your workload names into a second system. Every series above is
fixed-cardinality, and no node or pod name appears in any label — there's a
test that enforces it.

## Development

```sh
make build      # binary at bin/kshows
make test       # Go tests + UI layout, figures and contrast tests
make run-mock   # hack on the UI against simulated data
make image      # distroless container image
```

Frontend is plain ES modules (no framework, no build step), embedded into the
binary. `treemap.js` is the layout math, `view.js` what the numbers mean,
`pack.js` draws one node into any element, and `app.js` is the page around it,
so the drawing can be reused or replaced on its own.

## Scope (v1)

Live, point-in-time, read-only. Deliberately **not** included: history and
trends, per-pod disk / PV attribution, cost allocation, rightsizing
recommendations, multi-cluster, write operations (that one's permanent).

## Contributing & security

Contributions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) for the
development loop and the one non-negotiable rule (kshows stays read-only).

For the security posture, what kshows can read, and how to report a
vulnerability privately, see [SECURITY.md](SECURITY.md). One thing worth
repeating here: **kshows has no built-in end-user authentication.** Anyone who
can reach the port sees your whole node and pod inventory, so if you expose it
beyond `port-forward`, put auth in front of it.

## License

[Apache License 2.0](LICENSE) — see [NOTICE](NOTICE).
