import assert from 'node:assert/strict';
import { createThumbnailQueue } from '../src/ui/palette-thumbnails.js';

const frames = [], painted = [];
let now = 0;
const enqueue = createThumbnailQueue({
  requestAnimationFrame: callback => frames.push(callback),
  performance: { now: () => now },
});
const preview = () => ({ isConnected: true });
const [tree, desk, lamp, wall] = Array.from({ length: 4 }, preview);
const paint = name => () => { painted.push(name); now += 4; };
enqueue(tree, paint('tree'));
enqueue(desk, paint('desk'));
enqueue(lamp, paint('lamp'));
enqueue(wall, paint('wall'));
tree.isConnected = false;
enqueue(lamp, paint('new lamp'));
enqueue(wall, paint('cached wall'), true);
assert.deepEqual(painted, ['cached wall']);
assert.equal(frames.length, 1);
frames.shift()();
assert.deepEqual(painted, ['cached wall', 'desk']);
frames.shift()();
assert.deepEqual(painted, ['cached wall', 'desk', 'new lamp']);
assert.equal(frames.length, 0);
