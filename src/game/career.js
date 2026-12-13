import { RESEARCH } from '../data/research.js';
import { isResearchAvailable, getResearchSpeedMultiplier } from './research.js';

// One contextual action for the opening. Leave the rest of the career open
// ended once the player has earned the three-project expansion grant.
export function careerAction(game) {
  const s = game.state;
  // The first solve seats the operator. Before that, readiness still
  // describes the unstaffed map imported by the scenario editor.
  if (!s.scenarioRules?.career || s.tick === 0 || s.completedResearch.length >= 3) return null;
  const lines = game.registry.getAll();
  if (lines.length && !lines.some(e => e.status === 'running')) {
    const ready = lines.filter(e => e.beamState.canRun);
    if (ready.length) return { action: 'start', ids: ready.map(e => e.id) };
    return { action: 'operations', reason: lines[0].beamState.holdReason || 'Check beamline readiness' };
  }
  if (s.activeResearch) {
    const project = RESEARCH[s.activeResearch];
    if (!project) return null;
    return { action: 'research', name: project.name, category: project.category,
      percent: Math.min(99, Math.floor(100 * s.researchProgress / project.duration)) };
  }
  const candidates = Object.values(RESEARCH).filter(r =>
    isResearchAvailable(r.id, s) && getResearchSpeedMultiplier(r.id, s) !== null
    && (r.cost.reputation || 0) <= s.resources.reputation);
  const affordable = candidates.filter(r => (r.cost.funding || 0) <= s.resources.funding);
  if (!affordable.length) return { action: 'economy' };
  const next = affordable.reduce((a, b) => (a.cost.data || 0) <= (b.cost.data || 0) ? a : b);
  const target = next.cost.data || 0;
  if (s.resources.data < target) {
    const bottleneck = s.dataSystemSnapshot?.bottleneck;
    if (s.scenarioRules.career === 'university' && !s.completedObjectives.includes('campusSample')
        && (!bottleneck || bottleneck === 'Clear')) {
      return { action: 'sample', percent: Math.min(99, Math.floor((s.totalDataCollected || 0) * 100)) };
    }
    if (bottleneck && bottleneck !== 'Clear') return { action: 'operations', reason: bottleneck };
    return { action: 'collect', data: Math.floor(s.resources.data), target, category: next.category };
  }
  return { action: 'choose', category: next.category, count: s.completedResearch.length };
}

// Never invert already-running lines on a repeated click. Game revalidates
// the actual utility and staffing gates for each attempted start.
export function startReadyBeams(game) {
  const step = careerAction(game);
  if (step?.action !== 'start') return;
  for (const id of step.ids) {
    if (game.registry.get(id)?.status !== 'running') game.toggleBeam(id);
  }
}
