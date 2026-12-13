import { OBJECTIVES } from '../data/objectives.js';

export function checkObjectives(state, log) {
  const completed = [];
  const career = state.scenarioRules?.career;
  for (const obj of OBJECTIVES) {
    if (state.completedObjectives.includes(obj.id)) continue;
    // The starter already has both systems built. Release these expansion
    // grants on the first and third project instead of paying on tick one.
    if (career && obj.id === 'fullUtilities' && state.completedResearch.length < 1) continue;
    if (career && obj.id === 'tenComponents' && state.completedResearch.length < 3) continue;
    try {
      if (obj.condition(state)) {
        state.completedObjectives.push(obj.id);
        const reduced = career === 'challenge' && obj.tier <= 2
          && obj.id !== 'firstResearch' && obj.id !== 'threeResearch';
        const reward = reduced && obj.reward.funding
          ? { ...obj.reward, funding: obj.reward.funding / 4 } : obj.reward;
        for (const [r, a] of Object.entries(reward))
          state.resources[r] = (state.resources[r] || 0) + a;
        log(`Goal complete: ${obj.name}!`, 'reward');
        completed.push(reward === obj.reward ? obj : { ...obj, reward });
      }
    } catch { /* objective condition may reference undefined state */ }
  }
  return completed;
}
