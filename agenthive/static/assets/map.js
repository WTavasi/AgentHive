// Draws the island, the hash ring around it, and everyone walking about.

const VIEW = 71; // town units across the whole canvas; the island is 56 wide
const RING = 32.6, RING_W = 2.5, SHORE = 28.6;
const SKIN = ["#f1c9a5", "#dba577", "#b97a4e", "#8a5534", "#5c3a26"];
const COLORS = ["lake", "ink", "ink-2", "sheet", "grass", "shore", "path", "lawn", "leaf", "leaf-2", "wall", "stone", "roof-1", "roof-2",
  "roof-3", "window", "water", "down", "halo"];

export class TownMap {
  constructor(canvas, model) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.model = model; // { town, ring, roster, agents, isDown(pod), color(pod) }
    this.still = matchMedia("(prefers-reduced-motion: reduce)");
    this.base = document.createElement("canvas");
    this.walkers = new Map(); // id -> { x, y, fromX, fromY, toX, toY, start }
    this.beams = [];
    this.bubbles = [];
    this.lines = [];
    this.selected = null;
    this.hovered = null;
    this.paused = false;
    this.readColors();
    new ResizeObserver(() => this.resize()).observe(canvas);
    document.fonts?.ready.then(() => this.redrawBase());
    requestAnimationFrame((t) => this.loop(t));
  }

  readColors() {
    const css = getComputedStyle(document.documentElement);
    this.c = Object.fromEntries(COLORS.map((k) => [k, css.getPropertyValue(`--${k}`).trim()]));
    this.pods = Array.from({ length: 8 }, (_, i) => css.getPropertyValue(`--s${i}`).trim());
    this.redrawBase();
  }

  resize() {
    const size = this.canvas.clientWidth;
    if (!size) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.size = size;
    this.dpr = dpr;
    this.canvas.width = this.canvas.height = this.base.width = this.base.height = Math.round(size * dpr);
    this.u = size / VIEW;
    this.redrawBase();
  }

  // Town units to pixels.
  px(x) { return (x - 28 + VIEW / 2) * this.u; }
  angle(slot) { return (slot / this.model.ring.slots) * Math.PI * 2 - Math.PI / 2; }
  onRing(slot, r) { const a = this.angle(slot); return [this.px(28 + Math.cos(a) * r), this.px(28 + Math.sin(a) * r)]; }

  // ---------- incoming ----------

  frame(agents) {
    const now = performance.now();
    for (const [id, [x, y, pod]] of Object.entries(agents)) {
      const w = this.walkers.get(id);
      if (!w) this.walkers.set(id, { x, y, fromX: x, fromY: y, toX: x, toY: y, start: now, pod });
      else {
        if (w.pod !== pod) { this.beams.push({ id, pod, t: now }); w.pod = pod; }
        Object.assign(w, { fromX: w.x, fromY: w.y, toX: x, toY: y, start: now });
      }
    }
    for (const id of this.walkers.keys()) if (!agents[id]) this.walkers.delete(id);
  }

  say(id, text, to, crossing) {
    const now = performance.now();
    if (to) this.lines.push({ from: id, to, crossing, t: now });
    if (this.bubbles.length < 2 && !this.bubbles.some((b) => now - b.t < 1200)) this.bubbles.push({ id, text, t: now });
  }

  at(mx, my) {
    let best = null, near = Math.max(16, this.u * 1.8) ** 2;
    for (const [id, w] of this.walkers) {
      const d = (this.px(w.x) - mx) ** 2 + (this.px(w.y) - this.u * 0.8 - my) ** 2;
      if (d < near) { near = d; best = id; }
    }
    return best;
  }

  // ---------- the parts that rarely change ----------

  redrawBase() {
    if (!this.u || !this.model.town || !this.model.ring) return;
    const g = this.base.getContext("2d"), c = this.c, u = this.u;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.clearRect(0, 0, this.size, this.size);
    const disc = (r, fill) => { g.beginPath(); g.arc(this.px(28), this.px(28), r * u, 0, 7); g.fillStyle = fill; g.fill(); };
    disc(SHORE, c.shore);
    disc(SHORE - 1.1, c.grass);
    this.#paths(g);
    this.#trees(g);
    for (const p of this.model.town.places) this.#place(g, p);

    const { arcs, nodes } = this.model.ring;
    g.lineCap = "butt";
    g.lineWidth = RING_W * u;
    if (!nodes.length) { g.strokeStyle = c.down; g.beginPath(); g.arc(this.px(28), this.px(28), RING * u, 0, 7); g.stroke(); }
    for (const [s, e, node] of arcs) {
      g.strokeStyle = this.model.isDown(node) ? c.down : this.model.color(node);
      g.beginPath(); g.arc(this.px(28), this.px(28), RING * u, this.angle(s) - 0.001, this.angle(e + 1) + 0.001); g.stroke();
    }
    g.strokeStyle = c.lake; g.lineWidth = Math.max(0.75, u * 0.1);
    for (const [s] of arcs) {
      const a = this.onRing(s, RING - RING_W / 2), b = this.onRing(s, RING + RING_W / 2);
      g.beginPath(); g.moveTo(...a); g.lineTo(...b); g.stroke();
    }
  }

  #paths(g) {
    g.strokeStyle = this.c.path; g.lineCap = "round"; g.lineJoin = "round"; g.lineWidth = 2 * this.u;
    const mid = this.model.town.places.map((p) => [p.x + p.w / 2, p.y + p.h / 2, p.id]);
    const plaza = mid.find((m) => m[2] === "plaza");
    const outer = mid.filter((m) => m !== plaza);
    for (const [x, y] of outer) { g.beginPath(); g.moveTo(this.px(plaza[0]), this.px(plaza[1])); g.lineTo(this.px(x), this.px(y)); g.stroke(); }
    g.lineWidth = 1.4 * this.u;
    g.beginPath(); outer.forEach(([x, y]) => g.lineTo(this.px(x), this.px(y))); g.closePath(); g.stroke();
  }

  #tree(g, x, y, s = 1) {
    const u = this.u * s, X = this.px(x), Y = this.px(y);
    g.fillStyle = this.c["leaf-2"]; g.beginPath(); g.arc(X, Y, 1.25 * u, 0, 7); g.fill();
    g.fillStyle = this.c.leaf; g.beginPath(); g.arc(X - 0.2 * u, Y - 0.4 * u, 1.05 * u, 0, 7); g.fill();
  }

  #trees(g) {
    const spots = [[17, 8.5], [14.5, 11], [38.5, 7.5], [41.5, 10.5], [51.5, 25], [52.5, 28.5], [51, 30.5], [16.5, 46.5], [13.5, 43.8], [39.5, 48],
      [42.5, 45.8], [4.5, 25.5], [3.8, 29], [5.5, 31], [22, 19], [34.8, 19.5], [20, 37.5], [36, 38.5], [19.3, 7], [37, 50.2]];
    spots.forEach(([x, y], i) => this.#tree(g, x, y, 0.8 + (i % 3) * 0.18));
  }

  #place(g, p) {
    const u = this.u, c = this.c, X = (dx) => this.px(p.x + dx), Y = (dy) => this.px(p.y + dy);
    const rect = (x, y, w, h, fill, r = 0) => { g.fillStyle = fill; g.beginPath(); g.roundRect(X(x), Y(y), w * u, h * u, r * u); g.fill(); };
    const poly = (pts, fill) => { g.fillStyle = fill; g.beginPath(); pts.forEach(([x, y]) => g.lineTo(X(x), Y(y))); g.closePath(); g.fill(); };
    const circle = (x, y, r, fill) => { g.fillStyle = fill; g.beginPath(); g.arc(X(x), Y(y), r * u, 0, 7); g.fill(); };
    const stripes = (x, y, w, h, n, a, b) => { for (let i = 0; i < n; i++) rect(x + (w / n) * i, y, w / n + 0.03, h, i % 2 ? b : a); };
    const house = (x, y, w, roof) => {
      rect(x, y, w, 1.9, c.wall);
      poly([[x - 0.3, y], [x + w / 2, y - 1.5], [x + w + 0.3, y]], roof);
      rect(x + w / 2 - 0.35, y + 0.8, 0.7, 1.1, roof);
      rect(x + 0.3, y + 0.45, 0.6, 0.6, c.window); rect(x + w - 0.9, y + 0.45, 0.6, 0.6, c.window);
    };
    if (p.id === "plaza") { circle(p.w / 2, p.h / 2, 5.6, c.path); circle(p.w / 2, p.h / 2, 5.6, c.stone + "66"); }
    else rect(0, 0, p.w, p.h, p.id === "park" ? c.lawn : c.path, 2.2);

    switch (p.id) {
      case "library":
        rect(2, 1.4, 8, 2.6, c.wall); poly([[1.5, 1.4], [6, -0.9], [10.5, 1.4]], c["roof-2"]);
        for (let i = 0; i < 5; i++) rect(2.5 + i * 1.6, 1.7, 0.6, 2.1, c.stone);
        rect(1.6, 3.8, 8.8, 0.45, c.stone); break;
      case "lab":
        circle(4.4, 2.7, 2.3, c["roof-2"]); rect(2, 2.7, 8, 1.6, c.wall); rect(6.8, 0.7, 3.2, 2.2, c.wall);
        for (let i = 0; i < 4; i++) rect(2.5 + i * 1.8, 3.1, 1, 0.6, c.window);
        rect(7.3, 1.2, 0.8, 0.8, c.window); rect(8.7, 1.2, 0.8, 0.8, c.window);
        rect(4.3, -0.6, 0.2, 1.4, c["ink-2"]); circle(4.4, -0.7, 0.4, c["roof-1"]); break;
      case "cafe":
        rect(2.2, 0.6, 7.6, 3.5, c.wall, 0.3); stripes(1.9, 0.6, 8.2, 1.2, 8, c["roof-1"], c.wall);
        rect(3, 2.3, 2.2, 1.1, c.window); rect(8, 2.2, 1, 1.9, c["roof-1"]); rect(5.8, 2.3, 1.6, 1.1, c.window);
        for (const x of [2.2, 5.6, 9.6]) { circle(x, 5.7, 0.8, c["roof-1"]); circle(x, 5.7, 0.28, c.wall); } break;
      case "market":
        [["roof-3", 0.8], ["roof-1", 4.5], ["roof-2", 8.2]].forEach(([roof, x]) => {
          rect(x + 0.2, 1.8, 2.6, 1.5, c.stone); stripes(x, 0.5, 3, 1.5, 6, c[roof], c.wall);
          for (let i = 0; i < 3; i++) circle(x + 0.7 + i * 0.8, 2.7, 0.3, c[roof]);
        }); break;
      case "homes":
        ["roof-1", "roof-3", "roof-2", "roof-1"].forEach((roof, i) => house(0.8 + i * 3.3, 1.7 + (i % 2) * 0.5, 2.5, c[roof])); break;
      case "park":
        g.fillStyle = c.water; g.beginPath(); g.ellipse(X(8), Y(5.8), 2.7 * u, 1.6 * u, 0, 0, 7); g.fill();
        [[1.8, 1.8], [4.4, 1], [7.2, 1.6], [10.4, 2]].forEach(([x, y]) => this.#tree(g, p.x + x, p.y + y, 1.15));
        rect(2, 6.4, 2.2, 0.35, c["roof-3"]); break;
      case "plaza":
        circle(7, 5, 2.1, c.stone); circle(7, 5, 1.7, c.water); circle(7, 5, 0.7, c.stone); circle(7, 4.8, 0.35, c.wall); break;
    }
    const size = Math.max(11, 1.45 * u);
    g.font = `700 ${size}px Gabarito, sans-serif`; g.textAlign = "center"; g.textBaseline = "alphabetic";
    g.lineWidth = size * 0.28; g.lineJoin = "round"; g.strokeStyle = p.id === "park" ? c.lawn : c.path; g.fillStyle = c.ink;
    const ty = Y(p.h - (p.id === "plaza" ? 1.6 : 0.7));
    g.strokeText(p.name, X(p.w / 2), ty); g.fillText(p.name, X(p.w / 2), ty);
  }

  // ---------- every frame ----------

  loop(now) {
    requestAnimationFrame((t) => this.loop(t));
    if (!this.u || !this.model.town || !this.model.ring) return;
    const { ctx: g, c, u, model } = this;
    if (!this.paused) {
      for (const w of this.walkers.values()) {
        const k = this.still.matches ? 1 : Math.min(1, (now - w.start) / 1000);
        w.x = w.fromX + (w.toX - w.fromX) * k;
        w.y = w.fromY + (w.toY - w.fromY) * k;
      }
    }
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, this.canvas.width, this.canvas.height);
    g.drawImage(this.base, 0, 0);
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    const focus = this.hovered || this.selected;
    for (const [id, info] of Object.entries(model.roster)) this.#pin(g, info.slot, this.walkers.get(id)?.pod, 0.38);

    this.beams = this.beams.filter((b) => now - b.t < 1600);
    for (const b of this.beams) {
      const w = this.walkers.get(b.id);
      if (!w) continue;
      g.globalAlpha = 1 - (now - b.t) / 1600;
      g.strokeStyle = model.color(b.pod); g.lineWidth = Math.max(1.5, u * 0.3); g.lineCap = "round";
      g.beginPath(); g.moveTo(this.px(w.x), this.px(w.y) - u); g.lineTo(...this.onRing(model.roster[b.id].slot, RING - RING_W / 2)); g.stroke();
      g.globalAlpha = 1;
    }
    this.lines = this.lines.filter((l) => now - l.t < 1500);
    for (const l of this.lines) {
      const a = this.walkers.get(l.from), b = this.walkers.get(l.to);
      if (!a || !b) continue;
      g.globalAlpha = 1 - (now - l.t) / 1500; g.strokeStyle = c.ink; g.lineWidth = Math.max(1, u * 0.18); g.setLineDash(l.crossing ? [u * 0.6, u * 0.5] : []);
      g.beginPath(); g.moveTo(this.px(a.x), this.px(a.y) - u); g.lineTo(this.px(b.x), this.px(b.y) - u); g.stroke();
      g.setLineDash([]); g.globalAlpha = 1;
    }
    if (focus) this.#route(g, focus);

    const order = [...this.walkers].sort((a, b) => a[1].y - b[1].y);
    for (const [id, w] of order) this.#person(g, id, w, now, id === focus);
    this.#bubbles(g, now);
  }

  #pin(g, slot, pod, r) {
    if (slot == null) return;
    const [x, y] = this.onRing(slot, RING - RING_W / 2 - 0.85);
    g.fillStyle = !pod || this.model.isDown(pod) ? this.c.down : this.model.color(pod);
    g.beginPath(); g.arc(x, y, Math.max(1.3, r * this.u), 0, 7); g.fill();
  }

  /** From an agent to its point on the ring, then clockwise to the server that holds it. */
  #route(g, id) {
    const w = this.walkers.get(id), info = this.model.roster[id], { vnodes, slots } = this.model.ring;
    if (!w || !info || !vnodes.length) return;
    const stop = vnodes.find(([s]) => s >= info.slot) || [vnodes[0][0] + slots, vnodes[0][1]];
    const color = this.model.color(stop[1]), u = this.u;
    g.strokeStyle = this.c.ink; g.lineWidth = Math.max(1.5, u * 0.22); g.lineCap = "round";
    g.beginPath(); g.moveTo(this.px(w.x), this.px(w.y) - u); g.lineTo(...this.onRing(info.slot, RING)); g.stroke();
    g.lineWidth = u * 0.5; g.beginPath(); g.arc(this.px(28), this.px(28), (RING + 1.75) * u, this.angle(info.slot), this.angle(stop[0])); g.stroke();
    const [x, y] = this.onRing(info.slot, RING);
    g.fillStyle = this.c.halo; g.beginPath(); g.arc(x, y, u * 0.85, 0, 7); g.fill();
    g.fillStyle = this.c.ink; g.beginPath(); g.arc(x, y, u * 0.5, 0, 7); g.fill();
    const [sx, sy] = this.onRing(stop[0], RING);
    g.fillStyle = this.c.halo; g.beginPath(); g.arc(sx, sy, u * 1.35, 0, 7); g.fill();
    g.fillStyle = color; g.beginPath(); g.arc(sx, sy, u, 0, 7); g.fill();
  }

  #person(g, id, w, now, big) {
    const down = this.model.isDown(w.pod), c = this.c;
    const s = Math.max(6.5, this.u * 0.95) * (big ? 1.5 : 1);
    const walking = !down && !this.paused && !this.still.matches && Math.hypot(w.toX - w.x, w.toY - w.y) > 0.05;
    const seed = this.model.roster[id]?.slot ?? 0;
    const x = this.px(w.x), y = this.px(w.y) - (walking ? Math.abs(Math.sin(now / 110 + seed)) * s * 0.18 : 0);
    const body = () => { g.beginPath(); g.roundRect(x - s * 0.52, y - s * 1.15, s * 1.04, s * 1.15, [s * 0.5, s * 0.5, s * 0.18, s * 0.18]); };
    const head = () => { g.beginPath(); g.arc(x, y - s * 1.5, s * 0.46, 0, 7); };
    g.strokeStyle = c.halo; g.lineWidth = Math.max(2, s * 0.32); g.lineJoin = "round";
    body(); g.stroke(); head(); g.stroke();
    g.fillStyle = down ? c.down : this.model.color(w.pod); body(); g.fill();
    g.fillStyle = down ? c.down : SKIN[seed % SKIN.length]; head(); g.fill();
    if (down) {
      g.fillStyle = c.ink; g.font = `700 ${s * 1.5}px Gabarito, sans-serif`; g.textAlign = "center"; g.textBaseline = "alphabetic";
      g.fillText("?", x, y - s * 2.25);
    }
  }

  #bubbles(g, now) {
    this.bubbles = this.bubbles.filter((b) => now - b.t < 3400);
    const size = Math.max(12, Math.min(15, this.u * 1.4));
    g.font = `400 ${size}px "Atkinson Hyperlegible Next", sans-serif`; g.textAlign = "left"; g.textBaseline = "middle";
    const max = Math.min(230, this.size * 0.55), taken = [];
    for (const b of this.bubbles) {
      const w = this.walkers.get(b.id);
      if (!w) continue;
      const rows = [""];
      for (const word of b.text.split(" ")) {
        const next = rows.at(-1) ? `${rows.at(-1)} ${word}` : word;
        if (g.measureText(next).width > max && rows.at(-1)) rows.push(word); else rows[rows.length - 1] = next;
      }
      const width = Math.max(...rows.map((r) => g.measureText(r).width)) + size * 1.5, height = rows.length * size * 1.3 + size * 0.9;
      const ax = this.px(w.x), ay = this.px(w.y) - this.u * 2.6;
      const x = Math.max(2, Math.min(this.size - width - 2, ax - width / 2)), y = Math.max(2, ay - height - 6);
      if (taken.some(([x2, y2, w2, h2]) => x < x2 + w2 && x2 < x + width && y < y2 + h2 && y2 < y + height)) continue;
      taken.push([x, y, width, height]);
      g.globalAlpha = Math.min(1, (3400 - (now - b.t)) / 350);
      g.fillStyle = this.c.sheet; g.strokeStyle = this.c.ink; g.lineWidth = 1.5; g.lineJoin = "round";
      g.beginPath(); g.roundRect(x, y, width, height, size * 0.8); g.fill(); g.stroke();
      const tip = Math.max(x + 12, Math.min(x + width - 12, ax));
      g.beginPath(); g.moveTo(tip - 5, y + height - 1); g.lineTo(ax, y + height + 6); g.lineTo(tip + 5, y + height - 1); g.fill(); g.stroke();
      g.fillRect(tip - 4.5, y + height - 2.5, 9, 2.5);
      g.fillStyle = this.c.ink;
      rows.forEach((r, i) => g.fillText(r, x + size * 0.75, y + size * 0.45 + size * 1.3 * (i + 0.5)));
      g.globalAlpha = 1;
    }
  }
}
