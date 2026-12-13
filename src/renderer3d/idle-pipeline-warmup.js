// Compile offscreen objects one idle task at a time against the real scene's
// lighting/cache context. Never submit a frame or delay playable startup.
export class IdlePipelineWarmup {
  constructor({ scope = globalThis, busy = () => false } = {}) {
    this.scope = scope; this.busy = busy; this.token = 0; this.handle = null;
    this.completed = 0; this.remaining = 0;
  }
  cancel() {
    this.token++;
    if (this.handle !== null) {
      if (this.scope.requestIdleCallback) this.scope.cancelIdleCallback?.(this.handle);
      else this.scope.clearTimeout?.(this.handle);
    }
    this.handle = null; this.remaining = 0;
  }
  schedule(renderer, scene, camera, detailGroup = null) {
    this.cancel();
    if (!renderer?.backend?.isWebGPUBackend || !renderer.compileAsync) return;
    const objects = [];
    // Near components can sit under hidden roots at the opening zoom.
    // Prioritize one example of each material before walking visible scenery.
    // Compile only leaves so the hidden parent never becomes visible.
    const prepared = new Set();
    const enqueue = object => {
      const key = object.isInstancedMesh ? object : object.material;
      if (!object.isMesh || !object.material || object.material.visible === false
          || prepared.has(key)) return;
      prepared.add(key);
      objects.push(object);
    };
    // Each instance buffer has its own shader bindings. Prepare those
    // batches before ordinary meshes, even at the far zoom where hidden.
    detailGroup?.traverse(object => {
      if (object.userData?.batchedComponents && object.visible === false) enqueue(object);
    });
    detailGroup?.traverse(object => {
      if (object.visible !== false && !object.userData?.instancedRoleSource) enqueue(object);
    });
    scene.traverseVisible(enqueue);
    const token = this.token;
    this.completed = 0; this.remaining = objects.length;
    const queue = callback => {
      this.handle = this.scope.requestIdleCallback
        ? this.scope.requestIdleCallback(callback, { timeout: 1000 })
        : this.scope.setTimeout(callback, 32);
    };
    let index = 0;
    const step = async () => {
      if (token !== this.token) return;
      this.handle = null;
      if (this.busy()) { queue(step); return; }
      const object = objects[index++];
      if (!object) return;
      // A rebuild may have removed this batch while the queue was busy.
      if (object.parent === null && object.userData?.batchedComponents) {
        this.remaining = objects.length - index;
        if (this.remaining) queue(step);
        return;
      }
      const previous = object.frustumCulled;
      const visible = object.visible;
      try {
        // compileAsync constructs its render list before its first asynchronous
        // node-build wait. Restore culling immediately so ordinary frames keep
        // their normal visibility while compilation completes.
        object.frustumCulled = false;
        if (object.userData?.batchedComponents) object.visible = true;
        let pending;
        try { pending = renderer.compileAsync(object, camera, scene); }
        finally {
          object.frustumCulled = previous;
          if (object.userData?.batchedComponents) object.visible = visible;
        }
        await pending;
      } catch (error) {
        console.warn('[renderer] Idle pipeline preparation skipped:', error);
      }
      if (token !== this.token) return;
      this.completed++; this.remaining = objects.length - index;
      if (this.remaining) queue(step);
    };
    if (this.remaining) queue(step);
  }
}
