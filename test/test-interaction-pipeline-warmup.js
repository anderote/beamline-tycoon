import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { precompileWorldPipelines } from '../src/renderer3d/interaction-pipeline-warmup.js';

test('mid-game world compilation does not submit a blocking render', async () => {
  const calls = [];
  const renderer = {
    backend: {
      isWebGPUBackend: true,
      device: { queue: { async onSubmittedWorkDone() { calls.push(['drained']); } } },
    },
    async compileAsync(...args) { calls.push(['compile', ...args]); },
    async renderAsync(...args) { calls.push(['renderAsync', ...args]); },
    render(...args) { calls.push(['render', ...args]); },
  };
  const scene = { name: 'expanded-world' };
  const camera = { name: 'camera' };

  assert.equal(await precompileWorldPipelines(renderer, scene, camera), true);
  assert.deepEqual(calls, [
    ['compile', scene, camera],
    ['renderAsync', scene, camera],
    ['drained'],
  ]);
});

test('later world growth reuses the warmed render context', async () => {
  const calls = [];
  const renderer = {
    backend: { isWebGPUBackend: true },
    async compileAsync() { calls.push('compile'); },
    async renderAsync() { calls.push('render'); },
  };
  assert.equal(await precompileWorldPipelines(renderer, {}, {}, {
    submit: false,
  }), true);
  assert.deepEqual(calls, ['compile']);
});

test('saved games warm only the final hydrated scene behind the title', () => {
  const source = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  const restoredView = source.indexOf('if (restoredView)');
  const refresh = source.indexOf('renderer.refresh();', restoredView);
  const hydration = source.indexOf('renderer.hydrateDeferredAssets()');
  const preparation = source.indexOf('renderer.prepareInteractiveLod()');
  assert.ok(restoredView >= 0 && restoredView < refresh && refresh < hydration);
  assert.ok(hydration < preparation);
  assert.doesNotMatch(source, /renderer\.renderPreparedWorldFrame\(/,
    'the untextured world must never trigger a synchronous draw during load');
});
