// A grant is awarded once, using the same save ledger and notification as
// ordinary milestones. Real measured data, not grant credit, qualifies a run.
const grants = [
  {
    id: 'campusSample', name: 'First sample', goal: 'Collect 1 data with the teaching linac',
    reward: { data: 24 }, progress: s => s.totalDataCollected, target: 1,
  },
  {
    id: 'campusStudy', name: 'Faculty fellowship', goal: 'Finish a research project',
    reward: { data: 25 }, progress: s => s.completedResearch.length, target: 1,
  },
  {
    id: 'campusInstrument', name: 'Instrumentation grant', goal: 'Finish a second project',
    reward: { data: 105 }, progress: s => s.completedResearch.length, target: 2,
  },
  {
    id: 'campusExpansion', name: 'New experimental hall', goal: 'Finish three projects',
    reward: { funding: 1500000 }, progress: s => s.completedResearch.length, target: 3,
  },
  {
    id: 'campusSecondLine', name: 'Shared facility', goal: 'Run two beamlines at once',
    reward: { data: 180, funding: 2000000 },
    progress: (_, lines) => lines.filter(e => e.status === 'running' && e.beamState.canRun).length, target: 2,
  },
  {
    id: 'campusUsers', name: 'External users', goal: 'Earn service revenue or make a discovery',
    reward: { funding: 3500000, reputation: 12 },
    progress: (s, lines) => Number(s.discoveries > 0 || lines.some(e =>
      e.status === 'running' && e.beamState.canRun && e.beamState.serviceRevenue > 0)), target: 1,
  },
  {
    id: 'campusInstitute', name: 'National institute', goal: 'Complete 10 research projects',
    reward: { data: 300, funding: 8000000 }, progress: s => s.completedResearch.length, target: 10,
  },
];

export function currentGrant(state, lines) {
  if (state.scenarioRules?.career !== 'university') return null;
  const grant = grants.find(g => !state.completedObjectives.includes(g.id));
  if (!grant) return null;
  const { progress, ...details } = grant;
  return { ...details, value: progress(state, lines) || 0 };
}

export function awardUniversityGrant(state, lines) {
  const grant = currentGrant(state, lines);
  if (!grant || grant.value < grant.target) return null;
  state.completedObjectives.push(grant.id);
  for (const [key, amount] of Object.entries(grant.reward)) state.resources[key] += amount;
  return grant;
}

// Suggested shelf only. Search, the full catalogue, and typed builds keep
// using the canonical gates. Always retain newly researched instruments.
const basic = new Set(['source', 'drift', 'buncher', 'pillboxCavity', 'quadrupole', 'bpm', 'faradayCup', 'beamStop']);
const optics = new Set(['screen', 'ict', 'aperture', 'solenoid', 'bellows', 'rfCavity']);
const applications = new Set(['dcPhotoGun', 'ncRfGun', 'dcInjector', 'sbandStructure',
  'industrialLinac', 'dipole', 'materialsTestStation', 'eBeamIrradiationVault', 'xRayConverterStation']);

export function equipmentStage(state) {
  const n = state.completedResearch.length;
  if (n >= 6) return 3;
  if (n >= 3) return 2;
  return n ? 1 : 0;
}

export function suggestedPart(state, key, comp) {
  const stage = equipmentStage(state);
  return !!comp.requires || basic.has(key) || (stage >= 1 && optics.has(key))
    || (stage >= 2 && applications.has(key)) || stage === 3;
}

// Optional one-time contracts. A run belongs to one source, never whichever
// beamline the player happens to have selected in the HUD that tick.
const experiments = [
  { id: 'campusStability', name: 'Student practical', goal: 'Deliver ≥1 mA with data',
    seconds: 30, reward: { funding: 350000 }, qualifies: b => b.beamCurrent >= 1 && b.effectiveDataRate > 0 },
  { id: 'campusEnergy', name: 'Energy study', goal: 'Deliver ≥1 MeV with data',
    seconds: 60, reward: { data: 120 }, qualifies: b => b.beamEnergy >= .001 && b.effectiveDataRate > 0 },
  { id: 'campusIndustry', name: 'Industry partner', goal: 'Earn ≥$500/s in service fees',
    seconds: 90, reward: { funding: 2500000, reputation: 10 }, qualifies: b => b.serviceRevenue >= 500 },
];

export function availableExperiments(s) {
  if (s.scenarioRules?.career !== 'university' || !s.completedResearch.length) return [];
  return experiments.filter(e => !s.completedObjectives.includes(e.id));
}

export function startExperiment(game, id, sourceId) {
  const s = game.state;
  if (s.activeExperiment || !availableExperiments(s).some(e => e.id === id)
      || !sourceId || !game.registry.getBySourceId(sourceId)) return false;
  s.activeExperiment = { id, sourceId, elapsed: 0 };
  return true;
}

export function cancelExperiment(game) {
  game.state.activeExperiment = null;
}

export function experimentHold(exp, line) {
  if (!line) return 'Select line';
  if (!line.beamState.canRun) return line.beamState.holdReason || 'Waiting for beam';
  if (line.status !== 'running') return 'Start the beam';
  return exp.qualifies(line.beamState) ? '' : 'Below target';
}

export function tickExperiment(game) {
  const s = game.state;
  const run = s.activeExperiment;
  if (!run) return null;
  const exp = availableExperiments(s).find(e => e.id === run.id);
  const line = game.registry.getBySourceId(run.sourceId);
  if (!line || !exp) {
    s.activeExperiment = null;
    return null;
  }
  run.elapsed = experimentHold(exp, line) ? 0 : run.elapsed + 1;
  if (run.elapsed < exp.seconds) return null;
  s.activeExperiment = null;
  s.completedObjectives.push(exp.id);
  for (const [key, amount] of Object.entries(exp.reward)) s.resources[key] += amount;
  const { id, name, reward } = exp;
  return { id, name, reward };
}
