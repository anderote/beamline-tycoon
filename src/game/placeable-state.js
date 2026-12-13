// Canonicalize compact or older persisted placeable records at world-load
// boundaries. Scenario generators intentionally may omit fields that the
// ordinary placement command derives from the catalogue, while runtime
// consumers require the complete instance contract.

import { usesFloorOccupancy } from './placement.js';
import { PLACEABLES } from '../data/placeables/index.js';

export function normalizePlaceableInstances(entries) {
  if (!Array.isArray(entries)) return [];

  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const def = PLACEABLES[entry.type];
    const kind = def?.kind ?? entry.kind ?? entry.category ?? null;

    if (kind) {
      entry.kind = kind;
      // Runtime instances use category as a legacy alias for kind, not as
      // the catalogue/palette category carried by the definition.
      entry.category = kind;
    }

    entry.subCol ??= 0;
    entry.subRow ??= 0;
    entry.dir ??= entry.rotated ? 1 : 0;
    entry.placeY ??= 0;
    entry.stackParentId ??= null;
    entry.stackChildren ??= [];

    if ((!Array.isArray(entry.cells) || entry.cells.length === 0)
        && typeof def?.footprintCells === 'function') {
      entry.cells = def.footprintCells(
        entry.col, entry.row, entry.subCol, entry.subRow, entry.dir,
      );
    }
  }

  return entries;
}

// The original teaching line placed its half-tile cup against the north
// edge. Only repair that exact starter connection, before rebuilding the
// occupancy index. Leave edited layouts and occupied destinations alone.
export function alignTeachingCup(state) {
  if (state.scenarioRules?.career !== 'university') return;
  const pipe = state.beamPipes.find(p => p.path?.length === 2
    && p.path[0].col === -6 && p.path[0].row === 0
    && p.path[1].col === 0 && p.path[1].row === 0
    && p.start?.portName === 'exit' && p.end?.portName === 'entry');
  if (!pipe) return;
  const source = state.placeables.find(p => p.id === pipe.start.junctionId);
  const cup = state.placeables.find(p => p.id === pipe.end.junctionId);
  if (source?.type !== 'source' || source.col !== -6 || source.row !== 0
      || source.dir !== 3 || source.subCol || source.subRow || source.level
      || cup?.type !== 'faradayCup' || cup.dir !== 3 || cup.col !== 0 || cup.row !== 0
      || cup.subCol || cup.subRow || cup.level || cup.stackParentId || cup.stackChildren?.length) return;
  const cells = PLACEABLES.faradayCup.footprintCells(0, 0, 0, 1, 3);
  const conflict = state.placeables.some(p => p !== cup && !p.level && !p.stackParentId
    && usesFloorOccupancy(PLACEABLES[p.type]) && p.cells?.some(c =>
      cells.some(target => target.col === c.col && target.row === c.row
        && target.subCol === c.subCol && target.subRow === c.subRow)));
  if (!conflict) {
    cup.subRow = 1;
    cup.cells = cells;
  }
}
