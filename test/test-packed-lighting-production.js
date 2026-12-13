import assert from 'node:assert/strict';
import test from 'node:test';
import { PointLight, SpotLight } from 'three/webgpu';
import { PackedDynamicLighting } from '../src/renderer3d/lighting/packed-dynamic-lighting.js';
import { PackedPointLightDataNode } from '../src/renderer3d/lighting/packed-point-light-data-node.js';
import { PackedSpotLightDataNode } from '../src/renderer3d/lighting/packed-spot-light-data-node.js';

test('minified light constructors still use one packed node per light type',()=>{
 class a extends PointLight {}
 class b extends SpotLight {}
 const lights=[...Array.from({length:32},()=>new a()),...Array.from({length:52},()=>new b())];
 const lighting=new PackedDynamicLighting();
 const node=lighting.createNode(lights);
 const nodes=node.getLightNodes({renderer:{library:{getLightNodeClass(){assert.fail('ordinary lights must stay packed in production')}}}});
 assert.equal(nodes.length,2);
 assert.ok(nodes.some(n=>n instanceof PackedPointLightDataNode));
 assert.ok(nodes.some(n=>n instanceof PackedSpotLightDataNode));
});
