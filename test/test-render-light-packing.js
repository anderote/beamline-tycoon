import assert from 'node:assert/strict';
import { PerspectiveCamera, SpotLight, PointLight } from 'three/webgpu';
import { PackedPointLightDataNode } from '../src/renderer3d/lighting/packed-point-light-data-node.js';
import { PackedSpotLightDataNode } from '../src/renderer3d/lighting/packed-spot-light-data-node.js';
import { resolveLightingQuality } from '../src/renderer3d/lighting-quality.js';
import config from '../vite.config.js';

// DynamicLightsNode dispatches on constructor.name, including during refresh.
assert.equal(config.build.rolldownOptions.output.keepNames, true);
const caps = { backend: 'webgpu', deviceMemory: 8, hardwareConcurrency: 16, maxTextureSize: 8192 };
const automatic = resolveLightingQuality('auto', caps);
assert.equal(automatic.fixtureShadowCount, 0);
assert.equal(automatic.fixtureLightCount, resolveLightingQuality('ultra', caps).fixtureLightCount);
assert.equal(automatic.sunShadowMapSize, resolveLightingQuality('ultra', caps).sunShadowMapSize);
assert.equal(resolveLightingQuality('ultra', caps).fixtureShadowCount, 12);
assert.equal(resolveLightingQuality('auto', { ...caps, hardwareConcurrency: 2 }).fixtureShadowCount, 0);

const camera = new PerspectiveCamera();
for (const [Node, Light] of [[PackedPointLightDataNode, PointLight], [PackedSpotLightDataNode, SpotLight]]) {
  const node = new Node(3);
  const lights = [0, 2, 0].map(n => new Light(0xffffff, n));
  node.setLights(lights);
  node.update({ camera });
  assert.equal(node.countNode.value, 1);
  assert.equal(node.recordsNode.array[0].x, 2);
  lights[1].intensity = 0;
  node.update({ camera });
  assert.equal(node.countNode.value, 0);
  lights[2].intensity = 3;
  node.update({ camera });
  assert.equal(node.countNode.value, 1);
  assert.equal(node.recordsNode.array[0].x, 3);
}
