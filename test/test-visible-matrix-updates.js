import assert from 'node:assert/strict';
import test from 'node:test';
import { Scene, Group, Mesh, BoxGeometry, MeshBasicMaterial } from 'three';
import { installVisibleMatrixUpdates } from '../src/renderer3d/visible-matrix-updates.js';
test('hidden LOD trees skip render updates and catch up when shown', () => {
 const scene=new Scene(); installVisibleMatrixUpdates(scene);
 const root=new Group(), hidden=new Group(), mesh=new Mesh(new BoxGeometry(),new MeshBasicMaterial());
 scene.add(root);root.add(hidden);hidden.add(mesh);hidden.visible=false;mesh.position.x=4;
 let updates=0; const update=mesh.updateMatrixWorld;mesh.updateMatrixWorld=function(...args){updates++;return update.apply(this,args)};
 scene.updateMatrixWorld();assert.equal(updates,0);
 root.position.x=3;scene.updateMatrixWorld();hidden.visible=true;scene.updateMatrixWorld();
 assert.equal(mesh.matrixWorld.elements[12],7);assert.equal(updates,1);
 hidden.visible=false;mesh.position.x=6;scene.updateMatrixWorld(true);
 assert.equal(mesh.matrixWorld.elements[12],9,'explicit forced world update includes hidden meshes');
 mesh.position.x=8;hidden.updateWorldMatrix(true,true);
 assert.equal(mesh.matrixWorld.elements[12],11,'picking and batch transforms still resolve hidden sources');
});
test('visible animated children and newly inserted subtrees retain updates',()=>{
 const scene=new Scene(); installVisibleMatrixUpdates(scene);const root=new Group(),mesh=new Group();root.add(mesh);scene.add(root);
 for(let i=0;i<3;i++){root.position.y=i;mesh.position.x=i*2;scene.updateMatrixWorld();assert.equal(mesh.matrixWorld.elements[12],i*2);assert.equal(mesh.matrixWorld.elements[13],i)}
});
