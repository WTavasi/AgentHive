// The hash ring, in JavaScript. A line-for-line match of lb/hash_ring.py (SHA-256 mode) and
// agenthive/ring.py: agenthive/tests/test_browser_town.py checks both give the same answers.

const K = [];
const H0 = [];
{
  // First 32 bits of the fractional parts of the cube / square roots of the first primes.
  const frac = (x) => ((x - Math.floor(x)) * 0x100000000) | 0;
  for (let n = 2; K.length < 64; n++) {
    let prime = true;
    for (let d = 2; d * d <= n; d++) if (n % d === 0) { prime = false; break; }
    if (!prime) continue;
    if (H0.length < 8) H0.push(frac(Math.sqrt(n)));
    K.push(frac(Math.cbrt(n)));
  }
}

/** SHA-256 of a string as eight unsigned 32-bit words. */
export function sha256(text) {
  const bytes = new TextEncoder().encode(text);
  const total = (((bytes.length + 8) >> 6) + 1) * 64;
  const data = new Uint8Array(total);
  data.set(bytes);
  data[bytes.length] = 0x80;
  const view = new DataView(data.buffer);
  view.setUint32(total - 4, bytes.length * 8);
  const h = H0.slice();
  const w = new Int32Array(64);
  const rot = (x, n) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getInt32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rot(w[i - 15], 7) ^ rot(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rot(w[i - 2], 17) ^ rot(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (rot(e, 6) ^ rot(e, 11) ^ rot(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const t2 = ((rot(a, 2) ^ rot(a, 13) ^ rot(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    [a, b, c, d, e, f, g, hh].forEach((v, i) => { h[i] = (h[i] + v) | 0; });
  }
  return h.map((x) => x >>> 0);
}

/** The whole 256-bit digest modulo n. */
export function hashMod(text, n) {
  return sha256(text).reduce((r, word) => (r * 0x100000000 + word) % n, 0);
}

export const SLOTS = 4096;
export const VNODES = 48;

export class AgentRing {
  constructor(slots = SLOTS, vnodes = VNODES) {
    this.slots = slots;
    this.vnodes = vnodes;
    this.version = 0;
    this.owners = new Array(slots).fill(null);
    this.placed = new Map(); // node -> its slots
  }

  get nodes() { return [...this.placed.keys()].sort(); }
  has(node) { return this.placed.has(node); }

  add(node) {
    if (this.has(node)) throw new Error(`${node} is already on the ring`);
    const mine = [];
    for (let j = 0; j < this.vnodes; j++) {
      const slot = this.#freeSlot(hashMod(`${node}#${j}`, this.slots));
      this.owners[slot] = node;
      mine.push(slot);
    }
    this.placed.set(node, mine);
    this.version++;
  }

  remove(node) {
    for (const slot of this.placed.get(node)) this.owners[slot] = null;
    this.placed.delete(node);
    this.version++;
  }

  slotOf(key) { return hashMod(`req-${key}`, this.slots); }
  owner(key) { return this.ownerOfSlot(this.slotOf(key)); }

  ownerOfSlot(slot) {
    if (!this.placed.size) throw new Error("no servers on the ring");
    while (this.owners[slot] === null) slot = (slot + 1) % this.slots;
    return this.owners[slot];
  }

  vnodeSlots() { return this.owners.flatMap((node, slot) => (node ? [[slot, node]] : [])); }

  /** The ring as [start, end, node] runs: every slot in a run is served by node. */
  arcs() {
    if (!this.placed.size) return [];
    const served = new Array(this.slots);
    let current = this.ownerOfSlot(0);
    for (let i = this.slots - 1; i >= 0; i--) {
      if (this.owners[i]) current = this.owners[i];
      served[i] = current;
    }
    const runs = [];
    let start = 0;
    for (let i = 1; i <= this.slots; i++) {
      if (i === this.slots || served[i] !== served[start]) {
        runs.push([start, i - 1, served[start]]);
        start = i;
      }
    }
    return runs;
  }

  view() {
    return { slots: this.slots, version: this.version, nodes: this.nodes, arcs: this.arcs(), vnodes: this.vnodeSlots() };
  }

  #freeSlot(start) {
    for (let k = 0; k < this.slots; k++) {
      const slot = (start + k * k) % this.slots;
      if (this.owners[slot] === null) return slot;
    }
    for (let k = 0; k < this.slots; k++) {
      const slot = (start + k) % this.slots;
      if (this.owners[slot] === null) return slot;
    }
    throw new Error("ring is full");
  }
}

/** What plain `hash(key) % N` would pick. Only used for comparison. */
export function moduloOwner(key, nodes) {
  const sorted = [...nodes].sort();
  return sorted[hashMod(key, sorted.length)];
}
