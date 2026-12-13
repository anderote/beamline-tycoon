// Isolate the running campus (including utility solves, staff, and autosaves)
// from scene construction, the browser, and Python worker latency.
import './balance-env.mjs';
import assert from 'node:assert/strict';
import { Game } from '../src/game/Game.js';
import { BeamlineRegistry } from '../src/beamline/BeamlineRegistry.js';
import { SCENARIOS } from '../src/data/scenarios.js';
import { launchScenario } from '../src/game/scenario-launch.js';

const game = new Game(new BeamlineRegistry(), { seed: 20260907 });
assert(launchScenario(game, SCENARIOS.find(s => s.id === 'minorLab')));
const samples = [];
for (let i = 0; i < 330; i++) {
  const start = performance.now();
  game.tick();
  if (i >= 30) samples.push(performance.now() - start);
  await new Promise(resolve => setImmediate(resolve));
  for (const entry of game.registry.getAll()) {
    if (entry.status !== 'running') game.toggleBeam(entry.id);
  }
}
assert(game.state.infraCanRun && game.state.beamOn && game.registry.getAll().every(entry => entry.status === 'running'));
samples.sort((a, b) => a - b);
const percentile = p => samples[Math.ceil(p * samples.length) - 1];
console.log(JSON.stringify({
  ticks: samples.length, meanMs: samples.reduce((a, b) => a + b) / samples.length,
  p50Ms: percentile(.5), p95Ms: percentile(.95), maxMs: percentile(1),
  resources: game.state.resources, morale: game.state.furnishingMorale,
}));
