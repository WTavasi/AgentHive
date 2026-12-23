import { TownMap } from "./map.js";
import { AgentRing, moduloOwner } from "./ring.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
// Agents type straight quotes; the page sets them properly.
const say = (s) => esc(String(s ?? "").replace(/"([^"]*)"/g, "“$1”").replace(/'/g, "’").replace(/\.\.\./g, "…"));
const count = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const list = (items) => new Intl.ListFormat("en", { type: "conjunction" }).format(items);
const ordinal = (name) => Number(/(\d+)$/.exec(name || "")?.[1] ?? 0);

// ---------- where the town runs: this tab, or a real router ----------

const live = document.querySelector('meta[name="agenthive-source"]').content === "router";

function routerSource() {
  return {
    connect(listener) {
      const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
      ws.onmessage = (m) => { showError(""); listener(JSON.parse(m.data)); };
      ws.onclose = () => { showError("Lost the router. Trying to reconnect…"); setTimeout(() => this.connect(listener), 1500); };
    },
    setPaused() {},
    async api(method, path, body) {
      const r = await fetch(path, { method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.detail || r.statusText);
      return data;
    },
  };
}
const source = live ? routerSource() : new (await import("./sim.js")).BrowserTown();

const model = {
  town: null, ring: null, roster: {}, agents: {}, pods: [],
  isDown: (pod) => !model.ring.nodes.includes(pod) || model.pods.some((p) => p.name === pod && !["running", "draining", "starting"].includes(p.status)),
  isCrashed: (pod) => model.pods.some((p) => p.name === pod && p.status === "crashed"),
  color: (pod) => map.pods[ordinal(pod) % 8],
};
const map = new TownMap($("map"), model);
let paused = false;
let selected = null;

function onMessage(msg) {
  switch (msg.type) {
    case "hello":
      model.town = msg.town; model.ring = msg.ring; setRoster(msg.roster);
      events.length = 0; events.push(...msg.events); renderFeed();
      setState(msg); map.redrawBase(); break;
    case "frame": if (!paused) { model.agents = msg.agents; map.frame(msg.agents); } break;
    case "state": setState(msg); break;
    case "ring": model.ring = msg; map.redrawBase(); break;
    case "roster": setRoster(msg.agents); break;
    case "event": onEvent(msg.event); break;
  }
}

// ---------- servers ----------

const STATUS = { starting: "Starting up", draining: "Handing its agents over", crashed: "Crashed, restarting", terminating: "Handing its agents over" };
let downKey = "", outcomeKey = "";

function setState(s) {
  model.pods = s.pods;
  $("n-agents").textContent = s.agents;
  const rows = $("pods");
  for (const li of [...rows.children]) if (!s.pods.some((p) => p.name === li.dataset.pod)) li.remove();
  s.pods.forEach((p, i) => {
    let li = [...rows.children].find((el) => el.dataset.pod === p.name);
    if (!li) {
      li = document.createElement("li");
      li.dataset.pod = p.name;
      li.innerHTML = `<span class="dot"></span><div><div class="name" translate="no">${esc(p.name)}</div><div class="held"></div></div>
        <div class="acts"><button type="button" data-act="drain" aria-label="Drain ${esc(p.name)}">Drain</button>
        <button type="button" class="crash" data-act="crash" aria-label="Crash ${esc(p.name)}">Crash</button></div>`;
      rows.insertBefore(li, rows.children[i] || null);
    }
    const up = p.on_ring && !STATUS[p.status];
    li.classList.toggle("off", !up && p.status !== "draining");
    li.querySelector(".dot").style.background = model.color(p.name);
    li.querySelector(".held").textContent = up ? `Holds ${count(p.agents, "agent")}` : STATUS[p.status] || p.status;
    li.querySelectorAll("button").forEach((b) => { b.disabled = !up; });
  });
  const key = s.pods.map((p) => p.name + model.isDown(p.name)).join();
  if (key !== downKey) { downKey = key; map.redrawBase(); }
  setOutcome(s.last_rebalance);
}

function setOutcome(r) {
  if (!r || String(r.t) === outcomeKey) return;
  const first = !outcomeKey;
  outcomeKey = String(r.t);
  if (first && !r.pods_before) return; // the servers joining at start-up are not news
  const what = [r.added.length && `${list(r.added)} joined`, r.removed.length && `${list(r.removed)} ${r.removed.some(model.isCrashed) ? "crashed" : "left"}`].filter(Boolean).join(", ");
  const how = [r.handoffs && `${r.handoffs} handed over live`, r.restores && `${r.restores} restored from snapshots`].filter(Boolean);
  const forgot = r.amnesia
    ? `<span class="forgot">${count(r.amnesia, "agent")} forgot their last few seconds.</span>` : "Nobody forgot anything.";
  $("outcome").innerHTML = `<strong>${esc(what)}, and ${r.moved} of ${r.agents} agents moved</strong>
    <p>${how.length ? `${list(how)}. ` : ""}${forgot} Without the ring, ${r.moved_modulo} would have moved.</p>`;
}

function showError(text) { if ($("error").textContent !== text) $("error").textContent = text; }

async function act(method, path, body) {
  setPaused(false);
  showError("");
  try { await source.api(method, path, body); } catch (err) { showError(err.message); }
}
$("add-pod").onclick = () => act("POST", "/api/pods", {});
$("spawn").onclick = () => act("POST", "/api/agents", { count: 10 });
$("pods").onclick = (e) => {
  const button = e.target.closest("button");
  if (!button) return;
  const pod = button.closest("li").dataset.pod;
  if (button.dataset.act === "drain") act("DELETE", `/api/pods/${pod}`);
  else act("POST", `/api/pods/${pod}/crash`, {});
};

// ---------- the map ----------

$("map").addEventListener("pointermove", (e) => {
  const id = e.pointerType === "touch" ? null : map.at(e.offsetX, e.offsetY);
  map.hovered = id;
  $("map").style.cursor = id ? "pointer" : "";
  $("tip").hidden = !id;
  if (!id) return;
  const pod = model.agents[id]?.[2];
  $("tip").textContent = `${model.roster[id].name}, ${model.isDown(pod) ? `lost with ${pod}` : `on ${pod}`}`;
  $("tip").style.left = `${e.offsetX}px`;
  $("tip").style.top = `${e.offsetY}px`;
});
$("map").addEventListener("pointerleave", () => { map.hovered = null; $("tip").hidden = true; });
$("map").addEventListener("click", (e) => { const id = map.at(e.offsetX, e.offsetY); if (id) openAgent(id, $("find")); else closeAgent(); });

function setRoster(roster) {
  model.roster = roster;
  $("find").innerHTML = `<option value="">Choose a name…</option>` + Object.entries(roster).sort((a, b) => a[1].name.localeCompare(b[1].name))
    .map(([id, r]) => `<option value="${esc(id)}">${esc(r.name)}, ${esc(r.role)}</option>`).join("");
  $("find").value = selected || "";
  renderCompare();
}
$("find").onchange = (e) => { if (e.target.value) openAgent(e.target.value, e.target); else closeAgent(); };

function setPaused(next) {
  paused = next;
  map.paused = next;
  source.setPaused(next);
  $("pause").textContent = next ? "Play" : "Pause";
  $("pause").setAttribute("aria-pressed", String(next));
}
$("pause").onclick = () => setPaused(!paused);

function showTheme() {
  const night = document.documentElement.dataset.theme === "night";
  $("theme").textContent = night ? "Switch to day" : "Switch to night";
  document.querySelector('meta[name="theme-color"]').content = night ? "#12293d" : "#bfe1e6";
}
$("theme").onclick = () => {
  const next = document.documentElement.dataset.theme === "night" ? "day" : "night";
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem("agenthive-theme", next); } catch { /* private window: just do not remember */ }
  showTheme();
  map.readColors();
  renderFeed(); renderCompare(); setState({ ...lastState(), pods: model.pods });
};
const lastState = () => ({ agents: Object.keys(model.roster).length, last_rebalance: null });

// ---------- overheard ----------

const events = [];
let filter = "talk";
const isTalk = (e) => e.kind === "chat" || e.kind === "visitor";
const shown = (e) => (filter === "talk" ? isTalk(e) && e.said : !isTalk(e) && e.kind !== "walk");
const tag = (pod) => `<span class="tag" translate="no"><i style="background:${model.color(pod)}"></i>${esc(pod)}</span>`;

function onEvent(e) {
  events.push(e);
  if (events.length > 200) events.shift();
  if (paused) return;
  if (e.kind === "chat") map.say(e.src, e.said, e.dst, e.cross);
  if (e.kind === "visitor") map.say(e.agent, e.reply.split(". ")[0]);
  if (shown(e)) {
    $("feed").prepend(eventRow(e));
    if ($("feed").children.length > 60) $("feed").lastChild.remove();
  }
}

function eventRow(e) {
  const li = document.createElement("li");
  if (!isTalk(e)) { li.innerHTML = `<div class="log">${esc(e.text)}</div>`; return li; }
  const route = e.kind === "visitor" ? tag(e.pod) : e.cross ? `${tag(e.from_pod)} to ${tag(e.to_pod)}` : `Both on ${tag(e.from_pod)}`;
  li.innerHTML = `<div><div class="who">${esc(e.from_name)} to ${esc(e.to_name)}</div><div class="route">${route}</div></div>
    <div><q>${say(e.said)}</q> <span class="answer"><q>${say(e.reply)}</q></span></div>`;
  return li;
}
function renderFeed() { $("feed").replaceChildren(...events.filter(shown).slice(-60).reverse().map(eventRow)); }
document.querySelectorAll("[data-filter]").forEach((b, _, all) => {
  b.onclick = () => {
    filter = b.dataset.filter;
    all.forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    renderFeed();
    if (!$("feed").children.length) $("feed").innerHTML = `<li><div class="log">No server has joined or left yet. Crash one above.</div></li>`;
  };
});

// ---------- ring against remainder ----------

function renderCompare() {
  const from = Number($("grow").value), ids = Object.keys(model.roster).slice(0, 48);
  const names = Array.from({ length: from + 1 }, (_, i) => `hive-${i}`), old = names.slice(0, from);
  const small = new AgentRing(), large = new AgentRing();
  old.forEach((n) => small.add(n));
  names.forEach((n) => large.add(n));
  $("grow-label").textContent = `${from} to ${from + 1} servers`;
  const draw = (cells, caption, before, after) => {
    let moved = 0;
    $(cells).innerHTML = ids.map((id) => {
      const b = after(id), changed = before(id) !== b;
      moved += changed;
      return `<i class="${changed ? "moved" : ""}" style="color:${model.color(b)}"></i>`;
    }).join("");
    $(caption).textContent = `moves ${moved} of ${ids.length}`;
  };
  draw("cells-ring", "cap-ring", (id) => small.owner(id), (id) => large.owner(id));
  draw("cells-mod", "cap-mod", (id) => moduloOwner(id, old), (id) => moduloOwner(id, names));
}
$("grow").oninput = renderCompare;

// ---------- one agent ----------

const VISITORS = ["Sam", "Robin", "Alex", "Jo", "Kit", "Max", "Noa", "Ren"];
const me = VISITORS[Math.floor(Math.random() * VISITORS.length)];
let returnTo = null, refresher = null;

function openAgent(id, from) {
  selected = map.selected = id;
  returnTo = from;
  $("find").value = id;
  const { name, role } = model.roster[id];
  $("inspector").hidden = false;
  // The form is built once and only the parts around it refresh, so typing is never interrupted.
  $("inspector").innerHTML = `
    <div class="ins-head"><div><h2 id="who">${esc(name)}</h2><p id="ins-sub">${esc(role)}</p></div>
      <button type="button" id="ins-close">Close</button></div>
    <p id="ins-home" style="margin-top:1rem"></p>
    <h3><label for="talk-input">Talk to ${esc(name)}</label></h3>
    <form class="talk" id="talk"><input id="talk-input" name="message" maxlength="200" autocomplete="off" placeholder="Say something as ${me}…"><button class="primary">Send</button></form>
    <div id="reply" aria-live="polite"></div>
    <div id="ins-rest"></div>`;
  $("ins-close").onclick = closeAgent;
  $("talk").onsubmit = async (e) => {
    e.preventDefault();
    const text = $("talk-input").value.trim();
    if (!text) { $("talk-input").focus(); return; }
    $("talk-input").value = "";
    try {
      const r = await source.api("POST", `/api/agents/${id}/chat`, { visitor: me, text });
      if (id !== selected) return;
      $("reply").innerHTML = `<div class="reply">${say(r.reply)}<small>Answered by ${tag(r.pod)}</small></div>`;
      refreshAgent();
    } catch (err) { if (id === selected) $("reply").innerHTML = `<div class="reply">${esc(err.message)}</div>`; }
  };
  $("inspector").scrollTop = 0;
  $("inspector").focus({ preventScroll: true });
  // On a phone the sheet covers the lower half, so bring the map up above it.
  if (innerWidth <= 620) $("map-wrap").scrollIntoView({ block: "start" });
  refreshAgent();
  clearInterval(refresher);
  refresher = setInterval(() => { if (!paused) refreshAgent(); }, 2000);
}

function closeAgent() {
  if (!selected) return;
  selected = map.selected = null;
  clearInterval(refresher);
  $("inspector").hidden = true;
  $("find").value = "";
  returnTo?.focus({ preventScroll: true });
}
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeAgent(); });

const HOW = { born: "started on", handoff: "handed over to", restored: "restored on" };

async function refreshAgent() {
  const id = selected;
  if (!id) return;
  let data;
  try { data = await source.api("GET", `/api/agents/${id}`); } catch (err) {
    if (id === selected) $("ins-home").textContent = live ? "Moving between servers…" : err.message;
    return;
  }
  if (id !== selected) return;
  const a = data.agent;
  const friends = Object.values(a.friends).filter((f) => f.score > 0).sort((x, y) => y.score - x.score).slice(0, 5).map((f) => f.name);
  $("ins-sub").textContent = `${data.persona[0].toUpperCase()}${data.persona.slice(1)}. Feeling ${data.mood}.`;
  $("ins-home").innerHTML = `Lives on ${tag(data.pod)}, at slot ${data.slot} of ${model.ring.slots}.`;
  $("ins-rest").innerHTML = `
    <h3>Memories</h3><ul class="memories">${a.memories.slice(-12).reverse().map((m) => `<li class="${esc(m.kind)}">${say(m.text)}</li>`).join("")}</ul>
    <h3>Friends</h3><p>${friends.length ? esc(list(friends)) : "Nobody yet"}</p>
    <h3>Needs</h3><dl class="needs">${Object.entries(a.needs).map(([k, v]) => `<dt>${esc(k)}</dt><dd role="img" aria-label="${Math.round(v)} out of 100"><i style="width:${v}%"></i></dd>`).join("")}</dl>
    <h3>Every server so far</h3><p>${a.homes.map((h, i) => `${i ? HOW[h.how] || "moved to" : "Started on"} ${tag(h.pod)}`).join(", ")}</p>`;
}

if (live) $("source-note").textContent = "You are looking at the real thing: this page is connected to a running router, and every server listed above is a separate process, container or Kubernetes pod.";
showTheme();
source.connect(onMessage);
