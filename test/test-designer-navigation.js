import assert from 'node:assert/strict';
import { fitZoom, nextTunableIndex, zoomAroundCursor } from '../src/ui/designer-navigation.js';
for (const width of [800, 1280, 1920]) {
  const span = 1340;
  const zoom = fitZoom(width, span);
  assert(Math.abs(span * zoom * width / 390 + 40 - width) < 1e-8);
  for (const cursor of [.12, .67, .93]) {
    const before = (width * cursor - 20) * 390 / width / zoom + 100;
    const pan = zoomAroundCursor(100, zoom, 1.8, width, cursor);
    assert(Math.abs((before - pan) * 1.8 * width / 390 + 20 - width * cursor) < 1e-8);
  }
}
const parts = [[1], [], [], [1], []];
assert.equal(nextTunableIndex(parts, 0, 1, n => n), 3);
assert.equal(nextTunableIndex(parts, 0, -1, n => n), 3);
assert.equal(nextTunableIndex(parts, 3, 1, n => n), 0);
assert.equal(nextTunableIndex([[]], -1, 1, n => n), -1);
