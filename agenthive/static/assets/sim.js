// The whole cluster in one browser tab: pods, snapshots, hand-offs, crashes and the agents.
//
// The hosted site has no servers behind it, so it runs this. It sends the same messages and
// answers the same calls as agenthive/router.py, which means the page above it cannot tell the
// difference. Behaviour is ported from agent.py, brains.py, hive.py and reconcile.py.

import { AgentRing, moduloOwner } from "./ring.js";

export const TOWN = {
  width: 56,
  height: 56,
  places: [
    { id: "library", name: "Library", x: 22, y: 6, w: 12, h: 9, restores: { curiosity: 7 }, blurb: "quiet, mostly" },
    { id: "lab", name: "Lab", x: 37, y: 15, w: 12, h: 9, restores: { curiosity: 5, energy: -1 }, blurb: "where the GPUs hum" },
    { id: "park", name: "Park", x: 37, y: 32, w: 12, h: 10, restores: { energy: 5, social: 2 }, blurb: "naps under the oak" },
    { id: "homes", name: "Old Town", x: 21, y: 41, w: 14, h: 9, restores: { energy: 8 }, blurb: "everyone sleeps here" },
    { id: "market", name: "Market", x: 7, y: 32, w: 12, h: 9, restores: { hunger: 8 }, blurb: "fresh dumplings" },
    { id: "cafe", name: "Byte Café", x: 7, y: 15, w: 12, h: 9, restores: { social: 6, hunger: 4 }, blurb: "oat lattes and gossip" },
    { id: "plaza", name: "Plaza", x: 21, y: 23, w: 14, h: 11, restores: { social: 7 }, blurb: "the middle of everything" },
  ],
};
const PLACE = Object.fromEntries(TOWN.places.map((p) => [p.id, p]));
const NEEDS = ["energy", "hunger", "social", "curiosity"];
const FIRST = ("Ada Bo Cleo Dev Esme Finn Gus Hana Iris Jun Kai Lena Milo Nia Omar Pia Quinn Rae Sol Tess Uma Vik Wren Xia " +
  "Yuki Zed Ari Bea Cas Dara Eli Faye Gio Hugo Ines Jade").split(" ");
const ROLES = [
  ["retired astronaut", "🚀", ["Mars soil", "zero-g cooking", "old mission logs"]],
  ["indie game dev", "🎮", ["roguelikes", "pixel art", "shader bugs"]],
  ["sourdough evangelist", "🍞", ["starter cultures", "hydration ratios", "crumb shots"]],
  ["amateur astronomer", "🔭", ["Saturn's rings", "light pollution", "comet season"]],
  ["jazz drummer", "🥁", ["odd time signatures", "brushes vs sticks", "late-night sets"]],
  ["ML researcher", "🧠", ["KV caches", "tiny models", "eval leaks"]],
  ["urban beekeeper", "🐝", ["queen bees", "rooftop hives", "honey prices"]],
  ["chess hustler", "♟️", ["the Sicilian", "blitz clocks", "park tables"]],
  ["street muralist", "🎨", ["spray caps", "color theory", "the plaza wall"]],
  ["marathon runner", "🏃", ["split times", "carb loading", "blisters"]],
  ["SRE on call", "📟", ["pager fatigue", "flaky alerts", "postmortems"]],
  ["mushroom forager", "🍄", ["chanterelles", "spore prints", "rainy mornings"]],
  ["cat cafe owner", "🐈", ["cat naps", "latte art", "adoption days"]],
  ["vinyl collector", "💿", ["first pressings", "needle wear", "B-sides"]],
  ["robotics student", "🤖", ["servo jitter", "line followers", "soldering burns"]],
  ["poet", "🪶", ["haiku", "rain sounds", "unfinished drafts"]],
];
const TRAITS = ["curious", "chatty", "grumpy", "dreamy", "upbeat", "shy", "sarcastic", "earnest"];

const MAX_AGENTS = 120;
const MAX_PODS = 8;
const SNAPSHOT_EVERY = 10;
const TICK_MS = 1000;
const START_MS = 900; // a new pod takes this long to become ready
const NOTICE_MS = 2000; // a crash takes this long to be noticed
const RESTART_MS = 9000; // then the pod comes back under the same name

export function seededRandom(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const placeAt = (x, y) => TOWN.places.find((p) => x >= p.x && x < p.x + p.w && y >= p.y && y < p.y + p.h) || null;
const clamp = (v) => Math.max(0, Math.min(100, v));
const ordinal = (name) => Number(name.split("-")[1]);

function mood(a) {
  const values = Object.values(a.needs);
  const avg = values.reduce((s, v) => s + v, 0) / values.length;
  if (avg > 75) return "thriving";
  if (avg > 55) return "content";
  if (avg > 35) return "meh";
  return Math.min(...values) < 10 ? "frazzled" : "grumpy";
}
const withArticle = (words) => `${/^([aeiou]|ML |SRE )/i.test(words) ? "an" : "a"} ${words}`;
const persona = (a) => `${withArticle(`${a.trait} ${a.role}`)} who can't stop talking about ${a.interests.join(", ")}`;

export class BrowserTown {
  constructor({ agents = 48, pods = 3, random = Math.random } = {}) {
    this.random = random;
    this.ring = new AgentRing();
    this.pods = new Map(); // name -> { status, agents: Map(id -> agent) }
    this.snapshots = new Map(); // what Redis would hold
    this.positions = new Map(); // id -> last published { x, y, pod, mood, talking, tick }
    this.roster = {};
    this.counts = { messages: 0, cross_pod: 0, visitor_chats: 0, handoffs: 0, restores: 0, lost_ticks: 0, rebalances: 0 };
    this.lastRebalance = null;
    this.events = [];
    this.listener = () => {};
    this.clock = 0;
    this.nextTick = TICK_MS;
    this.jobs = [];
    this.paused = false;

    for (let i = 0; i < pods; i++) {
      this.pods.set(`hive-${i}`, { status: "running", agents: new Map() });
      this.ring.add(`hive-${i}`);
    }
    this.#spawn(agents);
    for (let i = 0; i < 24; i++) this.#tick(); // so everyone has a little history when you arrive
    this.events = this.events.filter((e) => e.kind === "chat").slice(-12);
  }

  // ---------- the interface the page uses ----------

  connect(listener) {
    this.listener = listener;
    listener({ type: "hello", ...this.#state(), ring: this.ring.view(), roster: this.roster, events: this.events });
    listener(this.#frame());
    let last = performance.now();
    setInterval(() => {
      const now = performance.now();
      const passed = Math.min(now - last, 2000); // a tab left in the background does not fast-forward
      last = now;
      if (!this.paused) this.advance(passed);
    }, 100);
  }

  setPaused(paused) { this.paused = paused; }

  async api(method, path, body = {}) {
    const [, , kind, id, action] = path.split("/");
    if (kind === "pods" && method === "POST" && !id) return this.addPod();
    if (kind === "pods" && method === "DELETE") return this.drainPod(id);
    if (kind === "pods" && action === "crash") return this.crashPod(id);
    if (kind === "agents" && method === "POST" && !id) return this.#moveIn(body.count ?? 10);
    if (kind === "agents" && action === "chat") return this.visit(id, body.visitor, body.text);
    if (kind === "agents" && id) return this.inspect(id);
    throw new Error(`Unknown request: ${method} ${path}`);
  }

  /** Move simulated time forward. Everything timed (ticks, crashes, restarts) runs from here. */
  advance(ms) {
    const end = this.clock + ms;
    for (;;) {
      this.jobs.sort((a, b) => a.at - b.at);
      const job = this.jobs[0];
      const next = Math.min(job ? job.at : Infinity, this.nextTick);
      if (next > end) break;
      this.clock = next;
      if (job && job.at === next) {
        this.jobs.shift();
        job.run();
      } else {
        this.nextTick += TICK_MS;
        this.#tick();
        this.#publishState();
      }
    }
    this.clock = end;
  }

  addPod() {
    let n = 0;
    while (this.pods.has(`hive-${n}`)) n++;
    if (this.pods.size >= MAX_PODS) throw new Error(`This town tops out at ${MAX_PODS} servers. Drain one first.`);
    const name = `hive-${n}`;
    this.pods.set(name, { status: "starting", agents: new Map() });
    this.#emit("pod", `${name} is starting up`, { pod: name });
    this.#publishState();
    this.#later(START_MS, () => this.#join(name));
    return { pod: name };
  }

  drainPod(name) {
    const pod = this.#runningPod(name);
    if (this.#running().length < 2) throw new Error(`${name} is the only server running. Add another before you drain it.`);
    pod.status = "draining";
    this.#emit("pod", `${name} is draining: its agents will be handed over live`, { pod: name });
    this.#publishState();
    this.#later(700, () => {
      this.#rebalance([], [name]);
      this.pods.delete(name);
      this.#publishState();
    });
    return { pod: name };
  }

  crashPod(name) {
    const pod = this.#runningPod(name);
    pod.status = "crashed";
    pod.agents.clear(); // memory is gone; only the snapshots survive
    this.#emit("crash", `${name} crashed. Its agents will come back from their last snapshot`, { pod: name });
    this.#publishState();
    this.#later(NOTICE_MS, () => {
      this.#rebalance([], [name]);
      this.#publishState();
    });
    this.#later(RESTART_MS, () => {
      pod.status = "starting";
      this.#publishState();
      this.#later(START_MS, () => this.#join(name));
    });
    return { pod: name };
  }

  inspect(id) {
    const [pod, a] = this.#find(id);
    return { pod, mood: mood(a), persona: persona(a), slot: this.roster[id].slot, agent: structuredClone(a) };
  }

  visit(id, visitor = "a visitor", text = "hi") {
    const [pod, a] = this.#find(id);
    const reply = this.#visitorReply(a, visitor);
    this.#remember(a, "visitor", `A visitor, ${visitor}, said "${text}". I told them: "${reply}"`);
    this.counts.visitor_chats++;
    this.#emit("visitor", `${visitor} → ${a.name}: "${text}" — "${reply}"`,
      { agent: id, pod, from_name: visitor, to_name: a.name, said: text, reply });
    return { reply, pod, brain: "rules" };
  }

  // ---------- servers joining and leaving ----------

  #later(ms, run) { this.jobs.push({ at: this.clock + ms, run }); }
  #running() { return [...this.pods].filter(([, p]) => p.status === "running"); }

  #runningPod(name) {
    const pod = this.pods.get(name);
    if (!pod || pod.status !== "running") throw new Error(`${name} is not running right now.`);
    return pod;
  }

  #join(name) {
    this.pods.get(name).status = "running";
    this.#rebalance([name], []);
    this.#publishState();
  }

  /** Change the ring, then put every agent where the ring says it belongs. */
  #rebalance(added, removed) {
    const ids = Object.keys(this.roster);
    const before = this.ring.nodes;
    const ownerBefore = before.length ? new Map(ids.map((i) => [i, this.ring.ownerOfSlot(this.roster[i].slot)])) : new Map();
    removed.forEach((n) => this.ring.remove(n));
    added.forEach((n) => this.ring.add(n));
    const after = this.ring.nodes;
    this.counts.rebalances++;
    this.listener({ type: "ring", ...this.ring.view() });
    if (!after.length) {
      this.#emit("pod", "No servers left. Everyone waits in the snapshots until one comes back");
      return;
    }

    const holder = new Map();
    for (const [name, pod] of this.pods) for (const id of pod.agents.keys()) holder.set(id, name);
    const stats = { handoffs: 0, restores: 0, lost_ticks: 0, amnesia: 0 };
    const forgetful = [];
    let moved = 0;
    for (const id of ids) {
      const want = this.ring.ownerOfSlot(this.roster[id].slot);
      if (ownerBefore.has(id) && ownerBefore.get(id) !== want) moved++;
      const have = holder.get(id);
      if (have === want) continue;
      let a;
      if (have) {
        a = this.pods.get(have).agents.get(id);
        this.pods.get(have).agents.delete(id);
        this.#arrive(a, want, "handoff");
        this.#remember(a, "moved", `My memories were handed from ${have} to ${want} without missing a beat.`);
        stats.handoffs++;
      } else {
        a = structuredClone(this.snapshots.get(id));
        const lost = Math.max(0, this.positions.get(id).tick - a.ticks);
        this.#arrive(a, want, "restored");
        const reason = removed.length ? `${removed.join(", ")} went down` : "a crash";
        this.#remember(a, lost ? "amnesia" : "moved", lost
          ? `Woke up on ${want} after ${reason}. The last ${lost} ticks of my life are a blur.`
          : `Picked up by ${want} after ${reason}. Nothing forgotten.`);
        stats.restores++;
        stats.lost_ticks += lost;
        if (lost) { stats.amnesia++; forgetful.push([a, lost]); }
      }
      this.pods.get(want).agents.set(id, a);
      this.snapshots.set(id, structuredClone(a));
      this.#publishPosition(a, want);
    }
    const movedModulo = before.length ? ids.filter((i) => moduloOwner(i, before) !== moduloOwner(i, after)).length : 0;
    this.counts.handoffs += stats.handoffs;
    this.counts.restores += stats.restores;
    this.counts.lost_ticks += stats.lost_ticks;
    this.lastRebalance = { t: Date.now() / 1000, added, removed, agents: ids.length, moved, moved_modulo: movedModulo,
      pods_before: before.length, pods_after: after.length, ...stats };
    for (const [a, lost] of forgetful.slice(0, 6)) {
      this.#emit("amnesia", `${a.name} came back from a snapshot and lost ${lost} seconds of memories`, { agent: a.id });
    }
    const what = [...added.map((n) => `${n} joined`), ...removed.map((n) => `${n} left`)].join(", ");
    this.#emit("rebalance", `${what}: ${moved} of ${ids.length} agents moved. hash % N would have moved ${movedModulo}.`);
    this.listener(this.#frame());
  }

  #arrive(a, pod, how) {
    a.homes.push({ pod, how, tick: a.ticks });
    a.homes.splice(0, a.homes.length - 20);
  }

  // ---------- agents ----------

  #pick(list) { return list[Math.floor(this.random() * list.length)]; }
  #between(lo, hi) { return lo + this.random() * (hi - lo); }
  #spot(p) { return [p.x + 0.5 + this.random() * (p.w - 1), p.y + 0.5 + this.random() * (p.h - 1)]; }

  #remember(a, kind, text) {
    a.memories.push({ tick: a.ticks, kind, text });
    a.memories.splice(0, a.memories.length - 40);
  }

  #moveIn(count) {
    if (!this.ring.nodes.length) throw new Error("No servers are up yet. Wait for one to come back.");
    const room = MAX_AGENTS - Object.keys(this.roster).length;
    if (room <= 0) throw new Error(`The town is full at ${MAX_AGENTS} agents.`);
    const names = this.#spawn(Math.min(count, room));
    this.listener({ type: "roster", agents: this.roster });
    this.#emit("birth", `${names.length} new agents moved to town: ${names.slice(0, 4).join(", ")}${names.length > 4 ? "…" : ""}`);
    this.#publishState();
    this.listener(this.#frame());
    return { spawned: names };
  }

  #spawn(count) {
    const names = [];
    const taken = new Set(Object.values(this.roster).map((r) => r.name));
    for (let i = 0; i < count; i++) {
      const free = FIRST.filter((n) => !taken.has(n));
      const name = this.#pick(free.length ? free : FIRST);
      taken.add(name);
      const [role, emoji, interests] = this.#pick(ROLES);
      const start = this.#pick(TOWN.places);
      const [x, y] = this.#spot(start);
      const id = `${name.toLowerCase()}-${Math.floor(this.random() * 0x1000000).toString(16).padStart(6, "0")}`;
      const a = { id, name, role, emoji, trait: this.#pick(TRAITS), interests, x, y,
        needs: Object.fromEntries(NEEDS.map((n) => [n, this.#between(40, 95)])), goal: start.id, target: null,
        ticks: 0, memories: [], friends: {}, homes: [], cooldown: 0, talking: "" };
      this.#remember(a, "born", `Moved to AgentHive. First stop: the ${start.name}.`);
      this.roster[id] = { name, emoji, role, slot: this.ring.slotOf(id) };
      const pod = this.ring.ownerOfSlot(this.roster[id].slot);
      this.#arrive(a, pod, "born");
      this.pods.get(pod).agents.set(id, a);
      this.snapshots.set(id, structuredClone(a));
      this.#publishPosition(a, pod);
      names.push(name);
    }
    return names;
  }

  #publishPosition(a, pod) {
    this.positions.set(a.id, { x: a.x, y: a.y, pod, mood: mood(a), talking: a.talking, tick: a.ticks });
  }

  #find(id) {
    if (!this.roster[id]) throw new Error("That agent does not live here.");
    for (const [name, pod] of this.pods) if (pod.agents.has(id)) return [name, pod.agents.get(id)];
    throw new Error(`${this.roster[id].name}'s server is down. Give it a moment.`);
  }

  #tick() {
    const byPlace = {};
    for (const [id, p] of this.positions) (byPlace[placeAt(p.x, p.y)?.id] ??= []).push(id);
    const chats = [];
    for (const [pod, { agents }] of this.pods) {
      for (const a of agents.values()) {
        this.#step(a);
        // Staggered, so agents are not all saved on the same tick.
        if ((a.ticks + (this.roster[a.id].slot % SNAPSHOT_EVERY)) % SNAPSHOT_EVERY === 0) this.snapshots.set(a.id, structuredClone(a));
        const here = placeAt(a.x, a.y);
        if (a.cooldown === 0 && here && a.needs.social < 80 && this.random() < 0.18) {
          const nearby = (byPlace[here.id] || []).filter((i) => i !== a.id);
          const friends = nearby.filter((i) => a.friends[i]?.score > 0);
          if (nearby.length) {
            a.cooldown = 6 + Math.floor(this.random() * 7);
            chats.push([a, this.#pick(friends.length && this.random() < 0.6 ? friends : nearby), pod, here]);
          }
        }
        this.#publishPosition(a, pod);
      }
    }
    for (const [a, otherId, pod, place] of chats) this.#chat(a, otherId, pod, place);
    this.listener(this.#frame());
  }

  #step(a) {
    a.ticks++;
    a.cooldown = Math.max(0, a.cooldown - 1);
    if (a.ticks % 3 === 0) a.talking = "";
    for (const n of NEEDS) a.needs[n] = Math.max(0, a.needs[n] - this.#between(0.2, 1.1));
    const here = placeAt(a.x, a.y);
    if (here) for (const [n, amount] of Object.entries(here.restores)) a.needs[n] = clamp(a.needs[n] + amount);

    const lowest = NEEDS.reduce((m, n) => (a.needs[n] < a.needs[m] ? n : m));
    const goal = PLACE[a.goal];
    const satisfied = here === goal && Object.entries(goal.restores).every(([n, amount]) => amount <= 0 || a.needs[n] > 85);
    if (a.needs[lowest] < 45 && (satisfied || (goal.restores[lowest] || 0) <= 0)) {
      const options = TOWN.places.filter((p) => p.restores[lowest] > 0).sort((p, q) => q.restores[lowest] - p.restores[lowest]);
      const next = options.length === 1 || this.random() < 0.7 ? options[0] : options[1];
      a.goal = next.id;
      a.target = this.#spot(next);
    }
    a.target ??= this.#spot(PLACE[a.goal]);
    const [tx, ty] = a.target;
    const dist = Math.hypot(tx - a.x, ty - a.y);
    if (dist <= 1.4) {
      a.x = tx; a.y = ty;
      const place = PLACE[a.goal];
      if (here !== place) this.#remember(a, "arrived", `Arrived at the ${place.name}, ${place.blurb}.`);
      if (this.random() < 0.25) a.target = this.#spot(place);
    } else {
      a.x += ((tx - a.x) / dist) * 1.4;
      a.y += ((ty - a.y) / dist) * 1.4;
    }
  }

  // ---------- talking (the "rules" brain) ----------

  #chat(a, otherId, fromPod, place) {
    let toPod, b;
    try { [toPod, b] = this.#find(otherId); } catch { return; } // the listener's server is down
    const said = this.#opener(a, b.name, place.name, a.friends[b.id]?.score ?? 0);
    const score = this.#befriend(b, a, this.random() < 0.75 || ["upbeat", "chatty"].includes(b.trait) ? 1 : -1);
    const reply = this.#reply(b, a.name, place.name, score);
    this.#remember(b, "heard", `${a.name} said at the ${place.name}: "${said}" I answered: "${reply}"`);
    this.#remember(a, "chat", `Said to ${b.name} at the ${place.name}: "${said}" They answered: "${reply}"`);
    this.#befriend(a, b, this.random() < 0.8 ? 1 : -1);
    a.needs.social = clamp(a.needs.social + 12);
    b.needs.social = clamp(b.needs.social + 8);
    a.talking = b.id; b.talking = a.id;
    const cross = fromPod !== toPod;
    this.counts.messages++;
    this.counts.cross_pod += cross ? 1 : 0;
    this.#emit("chat", `${a.name} → ${b.name}: "${said}" — "${reply}"`,
      { src: a.id, dst: b.id, from_pod: fromPod, to_pod: toPod, cross, from_name: a.name, to_name: b.name, said, reply });
  }

  #befriend(a, other, delta) {
    const f = (a.friends[other.id] ??= { name: other.name, score: 0 });
    f.score = Math.max(-10, Math.min(10, f.score + delta));
    return f.score;
  }

  #opener(a, other, place, score) {
    const topic = this.#pick(a.interests);
    let lines;
    if (score >= 3) lines = [`${other}! Saved you a seat. Have you thought more about ${topic}?`,
      `My favourite person at the ${place}. Okay, ${topic}, go.`, `${other}, I've been dying to tell you about ${topic}.`];
    else if (score <= -3) lines = [`Oh. ${other}. Still wrong about ${topic}, I assume?`, `Let's keep this short, ${other}.`];
    else lines = [`Hi, I'm ${a.name}. Do you know anything about ${topic}?`, `Busy at the ${place} today. I'm here thinking about ${topic}.`,
      `Hey ${other}, quick question about ${topic}...`, `Hello! New theory about ${topic}, want to hear it?`];
    if (["grumpy", "frazzled"].includes(mood(a))) lines.push(`Long day. Talk to me about anything but ${topic}.`);
    return this.#pick(lines);
  }

  #reply(a, from, place, score) {
    if (score <= -3 || mood(a) === "frazzled") return this.#pick(["Mm-hm.", `Not now, ${from}.`, "I'm going to pretend I didn't hear that."]);
    const mine = this.#pick(a.interests);
    const lines = [`Ha, that reminds me of ${mine}.`, `Honestly, ${from}, as ${withArticle(a.role)} I have opinions.`,
      `Wild. Did I ever tell you about ${mine}?`, `Totally. The ${place} is the best spot for this conversation.`];
    if (a.trait === "sarcastic") lines.push("Fascinating. Truly. Tell me more. (Please don't.)");
    if (a.trait === "shy") lines.push("Oh! Um. Yes. Same.");
    return this.#pick(lines);
  }

  #visitorReply(a, visitor) {
    const lines = [];
    const best = Object.values(a.friends).sort((x, y) => y.score - x.score)[0];
    if (best?.score > 0) lines.push(`My closest friend here is ${best.name}.`);
    const recent = a.memories.findLast((m) => ["chat", "heard", "arrived", "amnesia"].includes(m.kind));
    if (recent) lines.push(`Most recent thing I remember: ${recent.text}`);
    const homes = new Set(a.homes.map((h) => h.pod)).size;
    if (homes > 1) lines.push(`My memories have lived on ${homes} different pods so far.`);
    while (lines.length > 2) lines.splice(Math.floor(this.random() * lines.length), 1);
    return [`Hi ${visitor}! I'm ${a.name}, ${persona(a)}.`,
      `I'm at the ${placeAt(a.x, a.y)?.name ?? "edge of town"} right now, feeling ${mood(a)}.`, ...lines].join(" ");
  }

  // ---------- messages to the page ----------

  #emit(kind, text, extra = {}) {
    const event = { id: (this.eventId = (this.eventId || 0) + 1), kind, text, t: Date.now() / 1000, ...extra };
    this.events.push(event);
    this.events.splice(0, this.events.length - 60);
    this.listener({ type: "event", event });
  }

  #publishState() { this.listener({ type: "state", ...this.#state() }); }

  #state() {
    const held = {};
    for (const p of this.positions.values()) held[p.pod] = (held[p.pod] || 0) + 1;
    return {
      provider: "browser",
      pods: [...this.pods].sort(([a], [b]) => ordinal(a) - ordinal(b))
        .map(([name, p]) => ({ name, status: p.status, on_ring: this.ring.has(name), agents: held[name] || 0 })),
      agents: Object.keys(this.roster).length, last_rebalance: this.lastRebalance, counts: { ...this.counts }, town: TOWN,
    };
  }

  #frame() {
    return { type: "frame", agents: Object.fromEntries([...this.positions].map(([id, p]) => [id, [p.x, p.y, p.pod, p.mood, p.talking]])) };
  }
}
