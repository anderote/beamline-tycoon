import assert from 'node:assert/strict';
import '../scripts/balance-env.mjs';
import { Game } from '../src/game/Game.js';
import { BeamlineRegistry } from '../src/beamline/BeamlineRegistry.js';
import { launchScenario } from '../src/game/scenario-launch.js';
import { CHALLENGE_ID, resolveScenario, stageScenarioSelection } from '../src/data/scenarios.js';
import { careerAction, startReadyBeams } from '../src/game/career.js';
import { checkObjectives } from '../src/game/objectives.js';
import { OBJECTIVES } from '../src/data/objectives.js';

const makeGame = (seed = 20260907) => new Game(new BeamlineRegistry(), { seed });

// Include a low-skill operator and two scientists whose default labs lack
// data consoles. Exercise the same reset as title-screen New Game.
for (const seed of [1, 6, 7, 14, 17]) {
  const game = makeGame(seed);
  assert(game.resetForNewSession());
  assert(launchScenario(game, resolveScenario('minorLab')));
  assert.equal(careerAction(game), null);
  game.tick();
  assert.equal(careerAction(game).ids.length, 2);
  startReadyBeams(game);
  for (let i = 0; i < 30 && !game.state.resources.data; i++) game.tick();
  assert(game.state.resources.data > 0, `seed ${seed} must collect data`);
}
for (const id of ['minorLab', CHALLENGE_ID]) {
  const game = makeGame();
  const challenge = id === CHALLENGE_ID;
  const scenario = stageScenarioSelection(id);
  assert.equal(scenario.id, id);
  assert(launchScenario(game, resolveScenario(scenario.id)));
  assert.equal(game.state.resources.funding, (challenge ? 1500000 : 5000000) - 2500);
  game.tick();
  assert(game.state.infraCanRun);
  assert.deepEqual(game.state.completedObjectives, []);
  assert.equal(careerAction(game).ids.length, 2);
  startReadyBeams(game);
  startReadyBeams(game);
  assert(game.registry.getAll().every(e => e.status === 'running'));
  for (let i = 0; i < 150 && careerAction(game)?.action !== 'choose'; i++) game.tick();
  assert.equal(careerAction(game).action, 'choose', 'fallback physics must support the first project');
  assert(!game.state.completedObjectives.includes('fullUtilities'));
  assert(game.startResearch('rfFundamentals'));
  assert.equal(careerAction(game).action, 'research');
  for (let i = 0; i < 80 && game.state.activeResearch; i++) game.tick();
  assert(game.state.completedResearch.includes('rfFundamentals'));
  assert(game.state.completedObjectives.includes('fullUtilities'));
  assert(!game.state.completedObjectives.includes('tenComponents'));
  game.save();
  const restored = makeGame();
  assert(restored.load());
  assert.equal(restored.state.scenarioRules.career, challenge ? 'challenge' : 'standard');
  assert(restored.state.completedObjectives.includes('fullUtilities'));
  assert.equal(restored.state.resources.funding, game.state.resources.funding);

  // Both starting budgets must support this route using only the original
  // campus. The guide should retire when the second grant is earned.
  for (const project of ['basicVacuum', 'cryoFundamentals']) {
    for (let i = 0; i < 600 && careerAction(game)?.action !== 'choose'; i++) game.tick();
    assert.equal(careerAction(game)?.action, 'choose', project);
    assert(game.startResearch(project), project);
    for (let i = 0; i < 100 && game.state.activeResearch; i++) game.tick();
    assert(game.state.completedResearch.includes(project), project);
  }
  assert(game.state.completedObjectives.includes('tenComponents'));
  assert.equal(careerAction(game), null);
}

const sandbox = makeGame();
launchScenario(sandbox, resolveScenario('sandbox'));
assert.equal(careerAction(sandbox), null);

const objective = OBJECTIVES.find(o => o.id === 'tenComponents');
for (const career of [undefined, 'standard', 'challenge']) {
  const state = {
    scenarioRules: { career }, beamline: Array(10).fill({}), resources: {},
    completedObjectives: OBJECTIVES.filter(o => o !== objective).map(o => o.id),
    completedResearch: [],
  };
  const check = () => checkObjectives(state, () => {});
  if (career) {
    assert.equal(check().length, 0);
    state.completedResearch.push('rfFundamentals', 'beamOptics', 'basicVacuum');
  }
  const award = check()[0];
  assert.equal(award.reward.funding, career === 'challenge' ? 100000 : 400000);
  assert.deepEqual(award.reward, state.resources);
  assert.equal(check().length, 0);
}
assert.equal(objective.reward.funding, 400000);
