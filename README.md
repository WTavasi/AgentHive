# AgentHive

**A small town of agents whose memories live on servers picked by a consistent
hash ring. Crash a server and see who forgets.**

**[Open the live town](https://agenthive-static.vercel.app/)**

![Crashing the server hive-1: its agents turn grey, the ring around the town changes, and lines show each lost agent being restored on another server](docs/crash.gif)

Each person in the town is an agent, and its memories sit in the RAM of exactly
one server. The colored ring around the island decides which. In the recording,
`hive-1` crashes. Its agents turn grey, the other servers take over its parts of
the ring, and its agents come back from their last snapshots, missing a few seconds.

**Contents:** [Try it](#try-it-in-a-minute) ·
[What it shows](#what-it-shows) ·
[Architecture](#architecture) ·
[Run it](#run-it) ·
[How it works](#how-it-works) ·
[The hash ring](#the-engine-the-consistent-hashing-load-balancer) ·
[API](#api) ·
[Configuration](#configuration) ·
[Tests](#tests)

## Try it in a minute

Open the [live site](https://agenthive-static.vercel.app/) and crash something. The whole town runs in your
browser. To run the same page from a copy of the code, you only need Python:

```bash
git clone https://github.com/WTavasi/AgentHive.git
cd AgentHive
python3 -m http.server 8000 -d agenthive/static
```

Then open http://localhost:8000. To run it on real processes, containers or
Kubernetes pods, see [Run it](#run-it).

## What it shows

Many systems keep state on the server that handles it: a chat's cache on a GPU, a
game room, a rate-limit counter. Each request has to reach the server holding its
state, and servers keep joining, leaving and crashing. So **which server should
hold what, and what has to move when the servers change?**

The simple answer is `hash(id) % number_of_servers`. It works until that number
changes, and then most IDs point somewhere new. On a consistent hash ring, a
server joining or leaving only affects its own stretches of the ring, roughly
1 in N of the agents. In one measured run, when one of 3 pods crashed:

| Placement | Agents that had to move |
|---|---|
| Consistent hash ring | **31%** |
| `hash(id) % N` | **73%** |

The page shows this comparison for your own town after every change.

![An open agent, Ada: her memories and a reply on the left, and on the map a line from her to her point on the ring and clockwise to the server holding her](docs/agent.png)

Things to try:

- **Click an agent** to read its memories, talk to it, and trace the line from it to
  its point on the ring, then clockwise to the server that holds it.
- **Add a server.** About 1/N of the agents are handed over to it live.
- **Drain a server.** It hands its agents over before it leaves, and nobody forgets anything.
- **Crash a server.** Its agents are restored from snapshots, and they notice: "The
  last 7 ticks of my life are a blur." When it returns under the same name, it gets
  the same places on the ring and the same agents go home to it.
- **Autoscale** (Kubernetes only). Send a crowd of visitors, and pods are added while
  traffic keeps flowing.

Agents talk using templates by default. They can use [a real model](#give-the-agents-a-real-brain) instead.

The same pattern in other systems:

| System | Stable key | State held on the node |
|---|---|---|
| LLM serving (vLLM, SGLang, llm-d routers) | conversation / prompt prefix | KV cache on the GPU |
| Multiplayer games, Discord, Figma | room / document ID | live room and connections |
| CDNs and caches (memcached, Varnish) | URL | cached bytes |
| API gateways | API key | rate-limit counters |
| Dynamo, Cassandra, Riak | partition key | the data itself |
| **AgentHive** | **agent ID** | **the agent's memories, mood, friendships** |

## Architecture

```mermaid
flowchart TB
    browser["Browser: town, controls, visitors"]
    k8s["Process manager, Docker or Kubernetes API"]
    subgraph router["Router"]
        ring["Hash ring"]
        rec["Reconciler"]
    end
    subgraph pods["Hive pods, agents held in RAM"]
        h0["hive-0"]
        h1["hive-1"]
        h2["hive-2"]
    end
    redis[("Redis: snapshots, owners, events")]
    browser <-->|"WebSocket and REST"| router
    k8s <-->|"list, add, remove pods"| router
    router -->|"requests go to the agent's owner"| pods
    pods -->|"messages to other agents"| router
    pods <--> redis
    router <--> redis
```

| Part | What it does | Built with |
|---|---|---|
| **Hash ring** | Maps every agent ID to a pod | [`lb/hash_ring.py`](lb/hash_ring.py), from the load balancer this project grew out of |
| **Router** | Routes requests and messages, watches pods, moves agents when the ring changes, serves the page | FastAPI, httpx, WebSockets |
| **Hive pods** | Run their agents every tick, snapshot them, hand them over on request | FastAPI, uvicorn |
| **Redis** | Snapshots, ownership records, the event feed | Redis |
| **Platform** | Runs pods as local processes, Docker containers or Kubernetes pods | Docker Compose, kind, StatefulSet, HPA, PodDisruptionBudget, RBAC |
| **Metrics** | Agents per pod, moves, memories lost, routing latency | Prometheus |
| **Page** | The town, ring and controls, with no build step | HTML, CSS, Canvas, JavaScript modules |

## Run it

| | Servers are | You need |
|---|---|---|
| [In the browser](#try-it-in-a-minute) | simulated in the tab | Just the [live site](https://agenthive-static.vercel.app/) |
| [Local processes](#local-processes) | processes on your machine | Python 3.11+, Redis |
| [Docker Compose](#docker-compose) | containers | Docker |
| [Kubernetes](#kubernetes-with-kind) | pods in a StatefulSet | Docker, [kind](https://kind.sigs.k8s.io/), kubectl |

Run these from the repository root. The last three serve the page at http://localhost:8080.

### Local processes

Start Redis on `localhost:6379` first (`brew install redis && redis-server`, or
`make -C agenthive redis` to run it in Docker). Then:

```bash
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt
python -m agenthive.router          # starts 3 hive pods as child processes
```

In a second terminal, with the same environment active, send some visitors:

```bash
python -m agenthive.visitors --router http://localhost:8080 --rps 30
```

### Docker Compose

```bash
docker compose -f agenthive/docker-compose.yml up --build
```

The router starts each hive pod as its own container through the Docker socket,
so Add, Drain and Crash create, stop and kill real containers.

### Kubernetes with kind

```bash
cd agenthive
make kind-up            # 3-node cluster, Redis, hive StatefulSet, router
make metrics-server     # once, for the autoscaler
make autoscale          # 3 to 8 hive pods, based on CPU
make visitors           # a crowd of visitors in the cluster; watch pods get added
make chaos              # optional: delete a random hive pod every 20 s
make kind-down          # delete the cluster when you're done
```

### Host the browser version

A static host can't run long-lived pods, so there the page simulates the cluster
([`sim.js`](agenthive/static/assets/sim.js)) with a JavaScript port of the ring. Served
by the router, the same page connects to the real pods.

To host your own on Vercel, import the repository at [vercel.com/new](https://vercel.com/new),
set **Root Directory** to `agenthive/static` and **Application Preset** to **Other**. Leave
the rest alone. Without the root directory, Vercel tries to deploy the Python apps instead.
Security headers are set in [`vercel.json`](agenthive/static/vercel.json).

### Give the agents a real brain

By default agents talk with templates (free and instant). To use a model:

```bash
BRAIN=claude ANTHROPIC_API_KEY=... python -m agenthive.router      # local
make -C agenthive claude                                            # kind (uses $ANTHROPIC_API_KEY)
```

The Claude brain uses `claude-opus-5-5` at low effort (set `CLAUDE_MODEL` to change it)
with server-side refusal fallback enabled. There is also `BRAIN=ollama` for a local
model (`agenthive/k8s/addons/ollama.yaml`). Only a share of agent small talk goes to
the model (`LLM_SHARE`, default 15%), plus every visitor chat, with at most
`LLM_CONCURRENCY` calls in flight per pod. Anything slow or failing falls back to
the templates.

## How it works

**The ring.** `agenthive/ring.py` wraps the load balancer's `ConsistentHashRing`
in SHA-256 mode with 4,096 slots and 48 virtual nodes per pod, and keys it by
agent ID. Pod names come from the StatefulSet (`hive-0`, `hive-1`, …), so a
recreated pod lands on exactly the same slots.

**Reconciling, not migrating.** After any membership change (and every 10 s as
a self-check) the router asks each live pod which agents it holds and compares
that with what the ring says (`agenthive/reconcile.py`). Each misplaced agent
gets the gentlest fix available:

1. **live hand-off** from the pod holding it (`/internal/export` → `/internal/import`);
2. **live hand-off from a pod that just left** but is still answering (a draining pod);
3. **restore from snapshot** when nobody has it (the pod crashed). Memories
   since the last snapshot are lost and counted.

Because the reconciler is idempotent, router restarts, crashed migrations and
duplicate copies all fix themselves on the next pass.

**Fencing.** Before giving an agent to a new pod, the router writes its owner
to Redis (`hive:owner:<id>`). Every tick, each pod checks the owners of its
agents and drops any it no longer owns. A pod that was cut off from the router
stops running agents that have since moved elsewhere.

**Graceful shutdown in Kubernetes.** On scale-down the hive pod's `preStop`
hook calls `/internal/drain?wait=15`. The pod fails its readiness probe, saves
every agent, and waits while the router (which drops terminating pods from the
ring as soon as `deletionTimestamp` is set) pulls its agents off live. Only
then does Kubernetes send SIGTERM. Even a bare SIGTERM still flushes
snapshots, so only a hard kill loses memories.

```mermaid
sequenceDiagram
    participant R as Router
    participant A as hive-1 (crashes)
    participant B as hive-2 (next on the ring)
    participant S as Redis
    A->>S: snapshot each agent every 10 ticks
    Note over A: killed with no warning
    R->>A: ready?
    A--xR: no answer
    Note over R: take hive-1 off the ring
    R->>S: new owner of its agents
    R->>B: restore these agents
    B->>S: read their last snapshots
    Note over B: agents wake up missing a few ticks
    Note over A,B: hive-1 returns under the same name and its agents are handed back live
```

**Requests during a move.** While a rebalance is running, routed requests wait,
and they retry if an agent is caught between pods. In a local stress test
(40 chats/s, one pod crashed, one added) no request failed. p95 latency rose to
about 0.5 s for the few seconds it took the crashed pod to leave the ring.

## The engine: the consistent hashing load balancer

AgentHive grew out of a consistent hashing load balancer, which lives in `lb/`
and still runs on its own. It is a Python/Flask balancer that spreads HTTP
requests over server replicas running as Docker containers, with a REST API to
add and remove replicas, a heartbeat monitor that replaces failed ones, and its
own dashboard.

How the ring works:

- The ring has a fixed number of **slots** (512 in the balancer, 4,096 in AgentHive).
- Each server is placed on the ring several times as **virtual nodes**, so
  its share is spread around the ring instead of sitting in one block.
- A key is hashed to a slot, and the owner is the first server found moving
  **clockwise** from that slot.
- Adding or removing a server only changes ownership of the arcs next to its
  virtual nodes. Every other key keeps its server.

The balancer hashes a random request ID, so it does not matter which replica
answers. AgentHive hashes a stable agent ID to a pod that holds real state,
which is where consistent hashing earns its keep.

The balancer's full guide covers running it with or without Docker, its
dashboard and API, failure recovery, and a load analysis comparing hash
functions: **[docs/load-balancer.md](docs/load-balancer.md)**.

## Project layout

```
agenthive/           AgentHive
  ring.py            the hash ring, keyed by agent ID (wraps lb/hash_ring.py)
  router.py          routing, reconciler, dashboard API and WebSocket
  hive.py            a hive pod: runs its agents, snapshots them to Redis
  reconcile.py       decides hand-off, restore or drop for each agent
  membership.py      pods as local processes, Docker containers or Kubernetes pods
  agent.py, town.py  the agents and the town they live in
  brains.py          how agents talk: templates, Claude or Ollama
  visitors.py        load generator
  static/            the website and dashboard, plus its Vercel settings
  k8s/               manifests for kind (StatefulSet, router, Redis, HPA, add-ons)
  tests/             cluster, unit and browser-version tests
  Dockerfile, docker-compose.yml, Makefile, kind-config.yaml
lb/                  the consistent hashing load balancer (the engine)
  hash_ring.py       the consistent hash ring
  app.py             load balancer API + heartbeat monitor
  backends.py        start/stop replicas (Docker or local processes)
  dashboard.py       JSON endpoints for its dashboard
server/              the replica web server used by the load balancer
analysis/            hash function load experiments and charts
tests/               load balancer tests
docs/                screenshots and the load balancer guide
```

## API

| Method | Path | What it does |
|---|---|---|
| GET | `/` | dashboard |
| WS | `/ws` | dashboard feed: positions every 0.5 s, ring, events |
| GET | `/api/state` | pods, ring arcs, last rebalance, counters |
| POST | `/api/pods` | add a pod |
| DELETE | `/api/pods/{name}` | drain and remove a pod (on Kubernetes: scale down by one) |
| POST | `/api/pods/{name}/crash` | kill a pod with no warning |
| GET | `/api/agents` | every agent with its ring slot |
| POST | `/api/agents` | spawn agents `{"count": 10}` |
| GET | `/api/agents/{id}` | an agent's full state, from the pod that owns it |
| POST | `/api/agents/{id}/chat` | talk to an agent `{"visitor": "Sam", "text": "hi"}` |
| GET | `/metrics` | Prometheus: agents per pod, moves, ticks lost, route latency |

Hive pods expose `/healthz`, `/readyz`, `/internal/{agents,import,export,restore,drop,drain}`
and `/agents/{id}`, `/agents/{id}/message`, `/agents/{id}/chat`.

## Configuration

| Variable | Default | Used by |
|---|---|---|
| `MEMBERSHIP` | `local` | router: `local`, `docker` or `k8s` |
| `REDIS_URL` | `redis://localhost:6379/0` | both |
| `PORT` | `8080` router, `8000` hive | both |
| `INITIAL_PODS` | `3` | router (local and docker) |
| `SEED_AGENTS` | `48` | router: agents created on first start |
| `TICK_SECONDS` | `1.0` | hive |
| `SNAPSHOT_EVERY` | `10` | hive: ticks between snapshots (lower = less lost in a crash) |
| `THINK_MS` | `15` | hive: CPU spent per visitor chat, so the autoscaler has something to react to |
| `BRAIN` | `rules` | hive: `rules`, `claude`, `ollama` |
| `LLM_SHARE` | `0.15` | hive: share of agent small talk sent to the model |
| `LLM_CONCURRENCY` | `4` | hive: model calls in flight per pod |
| `CLAUDE_MODEL` | `claude-opus-5-5` | hive, with `BRAIN=claude` |
| `OLLAMA_URL`, `OLLAMA_MODEL` | `http://ollama:11434`, `llama3.2:1b` | hive, with `BRAIN=ollama` |

## Tests

```bash
python -m pytest
```

All 56 tests run in a few seconds without Docker or Redis: 21 for AgentHive and 35
for the load balancer.

- **Cluster tests** run a router and several hive pods in one process. They check
  that agents land where the ring says, that adding or draining a pod loses nothing,
  that crashed agents come back from snapshots, and that pods drop agents they no
  longer own.
- **Browser tests** check that the JavaScript ring and town match the Python ones, and
  that the simulated cluster settles after crashes, drains and additions. They need
  Node and are skipped without it.

The Docker Compose and Kubernetes setups are not covered by the automated tests.

## Ideas for next steps

- **A highly available router.** Run several routers with leader election (a
  Kubernetes `Lease`) for the reconciler. Every router can still route, since
  the ring is a pure function of the pod list.
- **Bounded loads.** Consistent hashing with bounded loads (as used by Vimeo
  and HAProxy) to cap the busiest pod when one agent gets very popular.
- **Grafana.** Plot `agenthive_agents_per_pod` and `agenthive_ticks_lost_total`
  next to the autoscaler's replica count.
- **Prefix-cache routing.** Route LLM calls by agent ID to model servers so each
  agent's persona prompt stays warm in one KV cache. This is the same idea,
  applied to GPU memory.
