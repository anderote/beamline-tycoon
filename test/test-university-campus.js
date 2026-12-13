import { portWorldPosition } from '../src/beamline/junctions.js';
import { alignTeachingCup } from '../src/game/placeable-state.js';
import assert from 'node:assert/strict';
import '../scripts/balance-env.mjs';
import { Game, DAY_LENGTH_TICKS } from '../src/game/Game.js';
import { BeamlineRegistry } from '../src/beamline/BeamlineRegistry.js';
import { launchScenario } from '../src/game/scenario-launch.js';
import { resolveScenario } from '../src/data/scenarios.js';
import { ZONES } from '../src/data/facility.js';
import { floorSupportsZone, FLOORS } from '../src/data/structure.js';
import { PLACEABLES } from '../src/data/placeables/index.js';
import { physicalWallKey, usesFloorOccupancy } from '../src/game/placement.js';
import { getNavGrid, isReachable } from '../src/game/staff/nav.js';
import { getStationIndex } from '../src/game/staff/stations.js';

const game = new Game(new BeamlineRegistry(), { seed: 42 });
assert(launchScenario(game, resolveScenario('university')));
const s = game.state;
assert.equal(game.registry.getAll()[0].beamState.canRun, false, 'Wait for the operator before offering Start');
const cooling = s.utilityNetworkData.get('coolingWater');
assert.equal(cooling.size, 2);
for (const loop of cooling.values()) {
  assert(loop.totalCapacity >= loop.totalDemand && loop.totalDemand > 0, loop.waterCircuit);
}
const floors = new Map();
for (const f of s.floors) {
  const key = [f.col, f.row].join();
  assert(!floors.has(key), 'Stacked floor at ' + key);
  assert(FLOORS[f.type] && f.variant < (FLOORS[f.type].variants?.length ?? 1));
  floors.set(key, f.type);
}
for (const z of s.zones) {
  assert(floorSupportsZone(floors.get([z.col, z.row].join()), ZONES[z.type].requiredFloor), z.type);
}

const walls = new Set(s.walls.map(physicalWallKey));
assert.equal(walls.size, s.walls.length);
for (const opening of [...s.doors, ...s.windows]) {
  assert(walls.delete(physicalWallKey(opening)), 'Missing or shared wall at ' + physicalWallKey(opening));
}
const occupied = new Map();
for (const item of s.placeables) {
  const def = PLACEABLES[item.type];
  if (item.wallMount) assert(walls.has(physicalWallKey(item.wallMount)), item.type + ' blocks an opening');
  if (!usesFloorOccupancy(def)) continue;
  for (const cell of item.cells) {
    const { col, row, subCol, subRow } = cell;
    const key = [col, row, subCol, subRow].join();
    assert(!occupied.has(key), item.type + ' collides with ' + occupied.get(key) + ' at ' + key);
    occupied.set(key, item.type);
    const zones = def.zoneTypes ?? (def.zoneType ? [def.zoneType] : []);
    if (zones.length) assert(zones.includes(s.zoneOccupied[[col, row].join()]), item.type + ' outside its room');
  }
}

// Walk from the front garden through real doors to every work and meal seat.
const nav = getNavGrid(s);
const garden = { col: -1, row: 8, subCol: 1, subRow: 0 };
const stations = getStationIndex(s);
for (const station of Object.values(stations.byKey)) {
  assert(isReachable(nav, garden, station.node), station.defId + ' is inaccessible');
}
for (const [job, seats] of [['runBeam', 2], ['eat', 8], ['analyze', 4]]) {
  assert.equal(stations.byJob[job].filter(ref => ref.seated).length, seats);
}
assert.equal(s.timeOfDay, 9 / 24);
game.tick();
game.save();
const loaded = new Game(new BeamlineRegistry());
assert(loaded.load());
loaded.tick();
assert.equal(loaded.state.timeOfDay, (DAY_LENGTH_TICKS * 9 / 24 + 2) / DAY_LENGTH_TICKS);
assert.equal(loaded.state.windows.length, s.windows.length);
assert.equal(loaded.state.placeables.length, s.placeables.length);

// Both the entrance and the emitted beam must share the same axis. Test
// the actual subcell footprint so a mesh offset cannot hide a bad placement.
function checkCup(state) {
  const pipe = state.beamPipes[0];
  const cup = state.placeables.find(p => p.id === pipe.end.junctionId);
  const port = portWorldPosition(cup, pipe.end.portName);
  assert.equal(port.z, pipe.path.at(-1).row * 2 + 1);
  assert.equal(cup.cells.length, 8);
  assert.deepEqual([...new Set(cup.cells.map(c => c.subRow))], [1, 2]);
  for (const c of cup.cells) {
    assert.equal(state.subgridOccupied[[c.col, c.row, c.subCol, c.subRow].join()].id, cup.id);
  }
}
checkCup(s);
checkCup(loaded.state);
const oldSave = JSON.parse(game.serialize());
const oldCup = oldSave.state.placeables.find(p => p.type === 'faradayCup');
oldCup.subRow = 0;
oldCup.cells = PLACEABLES.faradayCup.footprintCells(0, 0, 0, 0, 3);
localStorage.setItem('beamlineTycoon', JSON.stringify(oldSave));
const repaired = new Game(new BeamlineRegistry());
assert(repaired.load());
checkCup(repaired.state);
assert.equal(repaired.state.subgridOccupied['0,0,0,0'], undefined);
oldSave.state.placeables.push({ type: 'desk', cells: [{ col: 0, row: 0, subCol: 0, subRow: 2 }] });
alignTeachingCup(oldSave.state);
assert.equal(oldCup.subRow, 0, 'an occupied destination blocks save repair');
