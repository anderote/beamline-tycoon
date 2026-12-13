import assert from 'node:assert/strict';
import '../scripts/balance-env.mjs';
import { Game } from '../src/game/Game.js';
import { BeamlineRegistry } from '../src/beamline/BeamlineRegistry.js';

const game = new Game(new BeamlineRegistry(), { seed: 20 });
for (const edge of ['n', 's', 'e', 'w']) assert(game.placeWall(200, 200, edge, 'officeWall'));
const check = expected => {
  game.tick();
  assert.equal(game.state.furnishingMorale, expected);
};
check(0);
assert(game.placeWindow(200, 200, 'n', 'officeWindow'));
check(0.4);
check(0.4);
assert(game.removeWindow(200, 200, 'n'));
check(0);
assert(game.placeWindow(200, 200, 's', 'officeWindow'));
check(0.4);
assert(game.removeWall(200, 200, 'e'));
check(0);
