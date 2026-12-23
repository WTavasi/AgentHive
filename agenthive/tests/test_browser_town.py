"""The hosted demo runs the town in the browser. These tests keep its JavaScript honest:
the ring and the town layout must match the Python ones exactly."""

import json
import shutil
import subprocess
from pathlib import Path

import pytest

from agenthive.ring import AgentRing, modulo_owner
from agenthive.town import HEIGHT, PLACES, WIDTH

HERE = Path(__file__).parent
ASSETS = HERE.parent / "static" / "assets"
pytestmark = pytest.mark.skipif(not shutil.which("node"), reason="Node is not installed")


def node(script: str):
    out = subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True, check=True)
    return json.loads(out.stdout)


def test_ring_matches_python():
    keys = [f"agent-{i:06x}" for i in range(0, 4000, 13)] + ["café-ñ", "x" * 200, ""]
    js = node(f"""
        import {{ AgentRing, moduloOwner }} from "{(ASSETS / 'ring.js').as_uri()}";
        const keys = {json.dumps(keys)};
        const ring = new AgentRing();
        for (const n of ["hive-0", "hive-1", "hive-2", "hive-3", "hive-10"]) ring.add(n);
        ring.remove("hive-1");
        console.log(JSON.stringify({{ owners: keys.map((k) => ring.owner(k)), slots: keys.map((k) => ring.slotOf(k)),
          modulo: keys.map((k) => moduloOwner(k, ring.nodes)), arcs: ring.arcs(), vnodes: ring.vnodeSlots() }}));
    """)
    ring = AgentRing()
    for n in ["hive-0", "hive-1", "hive-2", "hive-3", "hive-10"]:
        ring.add(n)
    ring.remove("hive-1")
    assert js["owners"] == [ring.owner(k) for k in keys]
    assert js["slots"] == [ring.slot_of(k) for k in keys]
    assert js["modulo"] == [modulo_owner(k, ring.nodes) for k in keys]
    assert js["arcs"] == ring.arcs()
    assert js["vnodes"] == [list(v) for v in ring.vnode_slots()]


def test_town_layout_matches_python():
    js = node(f'import {{ TOWN }} from "{(ASSETS / "sim.js").as_uri()}"; console.log(JSON.stringify(TOWN));')
    assert (js["width"], js["height"]) == (WIDTH, HEIGHT)
    python = [{k: v for k, v in p.to_dict().items() if k != "emoji"} for p in PLACES]
    assert js["places"] == python


def test_simulated_cluster():
    result = subprocess.run(["node", "--test", str(HERE / "sim.test.mjs")], capture_output=True, text=True)
    assert result.returncode == 0, result.stdout + result.stderr
