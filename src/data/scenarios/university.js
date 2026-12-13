import { setupSmallBeamlineFacility } from './smallBeamlineFacility.js';
export { universityCampus as generateUniversity } from './university-campus.js';

export function setupUniversity(game) {
  setupSmallBeamlineFacility(game, { teaching: true });
  // Mount artwork after the utility pass so real fixtures get first
  // choice of wall slots. Placement resolves side, offset and span.
  for (const [type, col, row, edge] of [
    ['acceleratorBlueprint', -8, 4, 'n'],
    ['beamlinePhotograph', -4, 6, 's'],
    ['noticeBoard', 1, 4, 'n'],
    ['wallWhiteboard', 5, 4, 'n'],
    ['landscapePainting', 0, 6, 's'],
  ]) {
    if (!game.placePlaceable({ type, col, row, wallMount: { col, row, edge, off: 0 }, free: true, silent: true })) {
      throw new Error('University Laboratory could not mount ' + type);
    }
  }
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
  // A fresh physics solve alone reports a ready machine even while the
  // operator is walking. Publish the same staffing gate Start will check.
  game.refreshInfrastructureGate();
}
