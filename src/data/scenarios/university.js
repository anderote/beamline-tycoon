import { generateSmallBeamlineFacility, setupSmallBeamlineFacility } from './smallBeamlineFacility.js';

// Keep the compact teaching linac and its real services. Only this career
// adds the staffed, powered acquisition station needed for self-funded science.
export function generateUniversity() {
  const map = generateSmallBeamlineFacility();
  map.placeables.find(p => p.type === 'serverRack').type = 'daqRack';
  return map;
}

export function setupUniversity(game) {
  setupSmallBeamlineFacility(game, { teaching: true });
  const s = game.state;
  if (game.registry.getAll().length !== 1 || s.beamPipes.length !== 1) {
    throw new Error('University Laboratory acquisition station could not be connected');
  }
  // The existing teaching line was pumped down before the first shift.
  // Seed only its initial gas inventory. Subsequent volume changes, vents
  // and the dynamic vacuum solve stay live.
  game.solveRunner.runSolve(s);
  for (const network of s.utilityNetworkState.values()) {
    if (network.evacuatedVolumeL > 0) {
      network.gasInventoryMbarL = network.evacuatedVolumeL * 1e-7;
      network.pressureHistory = [];
    }
  }
  s.resources.funding = 2500000;
  if (!game.hireStaff('scientist') ||
      !game.assignStaff(s.staffMembers.find(m => m.profession === 'scientist').id, 'controlRoom')) {
    throw new Error('University Laboratory needs a data scientist');
  }
}
