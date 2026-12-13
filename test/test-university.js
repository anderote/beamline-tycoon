import assert from 'node:assert/strict';
import '../scripts/balance-env.mjs';
import { Game } from '../src/game/Game.js';
import { BeamlineRegistry } from '../src/beamline/BeamlineRegistry.js';
import { launchScenario } from '../src/game/scenario-launch.js';
import { resolveScenario } from '../src/data/scenarios.js';
import { careerAction, startReadyBeams } from '../src/game/career.js';
import { currentGrant, suggestedPart, awardUniversityGrant, startExperiment, tickExperiment, availableExperiments, experimentHold } from '../src/game/university.js';
import { researchStartIssue } from '../src/game/research.js';
import { COMPONENTS } from '../src/data/components.js';

const create = seed => new Game(new BeamlineRegistry(), { seed });
for (const seed of [1, 7, 14, 17, 20260907]) {
  const game = create(seed);
  assert(launchScenario(game, resolveScenario('university')));
  const s = game.state;
  assert.equal(s.staffMembers.length, 2);
  assert.equal(game.registry.getAll().length, 1);
  assert.equal(s.scenarioRules.idealInfrastructure, false);
  const shelf = key => suggestedPart(s, key, COMPONENTS[key]);
  assert(shelf('source') && !shelf('solenoid') && !shelf('industrialLinac'));
  for (let tick = 0; tick < 100 && s.resources.data < 25; tick++) {
    game.tick();
    startReadyBeams(game);
  }
  assert.equal(careerAction(game)?.action, 'choose');
  assert(s.resources.data >= 25 && s.totalDataCollected < 5);
  const funds = { ...s.resources };
  assert.match(researchStartIssue('beamOptics', s), /[0-9]+ data/);
  assert(!game.startResearch('beamOptics'));
  assert.deepEqual(s.resources, funds);
  assert.equal(researchStartIssue('rfFundamentals', s), '');
  for (const project of ['rfFundamentals', 'basicVacuum', 'beamDiagnostics']) {
    assert(game.startResearch(project), project);
    for (let i = 0; i < 180 && s.activeResearch; i++) game.tick();
    assert(s.completedResearch.includes(project), project);
    assert(shelf('solenoid'));
  }
  assert(shelf('industrialLinac'));
  assert(game.isComponentUnlocked(COMPONENTS.wireScanner) && shelf('wireScanner'));
  assert.equal(currentGrant(s, game.registry.getAll()).id, 'campusSecondLine');
  assert.equal(awardUniversityGrant(s, game.registry.getAll()), null);
  game.save();
  const restored = create(seed);
  assert(restored.load());
  assert.equal(restored.state.scenarioRules.career, 'university');
  assert.deepEqual(restored.state.completedObjectives, s.completedObjectives);
  assert.equal(awardUniversityGrant(restored.state, restored.registry.getAll()), null);
}
for (const id of ['minorLab', 'sandbox', 'minorLab:challenge']) {
  assert.equal(currentGrant({ scenarioRules: resolveScenario(id).rules }, []), null);
}

// Contracts require consecutive time on one source. A pause in delivery
// resets the run and a second line cannot complete it on the first's behalf.
const game = create(42);
launchScenario(game, resolveScenario('university'));
const s = game.state;
const entry = game.registry.getAll()[0];
assert.equal(availableExperiments(s).length, 0);
s.completedResearch.push('rfFundamentals');
assert.equal(startExperiment(game, 'campusStability', 'missing'), false);
assert(startExperiment(game, 'campusStability', entry.sourceId));
assert(!startExperiment(game, 'campusEnergy', entry.sourceId));
entry.status = 'running';
Object.assign(entry.beamState, { canRun: true, beamCurrent: 2, effectiveDataRate: 0.1 });
for (let i = 0; i < 29; i++) assert(!tickExperiment(game));
const practical = availableExperiments(s).find(e => e.id === 'campusStability');
assert.equal(experimentHold(practical, entry), '');
assert.equal(experimentHold(practical, { ...entry, status: 'stopped' }), 'Start the beam');
entry.beamState.effectiveDataRate = 0;
assert.equal(experimentHold(practical, entry), 'Below target');
assert(!tickExperiment(game));
assert.equal(s.activeExperiment.elapsed, 0);
entry.beamState.effectiveDataRate = .1;
for (let i = 0; i < 29; i++) assert(!tickExperiment(game));
game.save();
const loaded = create(42);
assert(loaded.load());
assert.deepEqual(loaded.state.activeExperiment, s.activeExperiment);
const before = s.resources.funding;
assert.equal(tickExperiment(game).id, 'campusStability');
assert.equal(s.resources.funding, before + 350000);
assert(!startExperiment(game, 'campusStability', entry.sourceId));
assert(!tickExperiment(game));
