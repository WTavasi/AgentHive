"""The town the agents live in: a round island with a plaza and six places around it.

The dashboard draws the hash ring around the island, so everything here has to
fit inside a circle. static/assets/sim.js has a copy of this layout for the
hosted demo; tests/test_browser_town.py checks the two match.

Each place restores some needs. Agents walk to whichever place fixes the need
they are lowest on, which is enough to make the town look busy and to put
agents next to each other so they start conversations.
"""

import random
from dataclasses import dataclass, field

WIDTH = 56
HEIGHT = 56


@dataclass(frozen=True)
class Place:
    id: str
    name: str
    emoji: str
    x: int
    y: int
    w: int
    h: int
    restores: dict = field(default_factory=dict)  # need -> points per tick
    blurb: str = ""

    def contains(self, x: float, y: float) -> bool:
        return self.x <= x < self.x + self.w and self.y <= y < self.y + self.h

    def random_spot(self, rng: random.Random) -> tuple:
        return (self.x + 0.5 + rng.random() * (self.w - 1),
                self.y + 0.5 + rng.random() * (self.h - 1))

    def to_dict(self) -> dict:
        return {"id": self.id, "name": self.name, "emoji": self.emoji, "x": self.x, "y": self.y,
                "w": self.w, "h": self.h, "restores": self.restores, "blurb": self.blurb}


PLACES = [
    Place("library", "Library", "📚", 22, 6, 12, 9, {"curiosity": 7}, "quiet, mostly"),
    Place("lab", "Lab", "🧪", 37, 15, 12, 9, {"curiosity": 5, "energy": -1}, "where the GPUs hum"),
    Place("park", "Park", "🌳", 37, 32, 12, 10, {"energy": 5, "social": 2}, "naps under the oak"),
    Place("homes", "Old Town", "🏠", 21, 41, 14, 9, {"energy": 8}, "everyone sleeps here"),
    Place("market", "Market", "🛒", 7, 32, 12, 9, {"hunger": 8}, "fresh dumplings"),
    Place("cafe", "Byte Café", "☕", 7, 15, 12, 9, {"social": 6, "hunger": 4}, "oat lattes and gossip"),
    Place("plaza", "Plaza", "⛲", 21, 23, 14, 11, {"social": 7}, "the middle of everything"),
]
PLACES_BY_ID = {p.id: p for p in PLACES}
NEEDS = ("energy", "hunger", "social", "curiosity")


def place_at(x: float, y: float):
    for p in PLACES:
        if p.contains(x, y):
            return p
    return None


def best_place_for(need: str, rng: random.Random) -> Place:
    options = [p for p in PLACES if p.restores.get(need, 0) > 0]
    options.sort(key=lambda p: -p.restores[need])
    # Usually the best place, sometimes the runner up, so crowds do not form in one spot.
    return options[0] if len(options) == 1 or rng.random() < 0.7 else options[1]
