/**
 * Three updates hidden LOD source trees on every scene render. Those sources
 * are retained for picking and instancing, but need no world-matrix work until
 * visible. Limit the shortcut to implicit scene updates: explicit forced
 * updates and updateWorldMatrix used by builders/picking retain normal behavior.
 */
export function installVisibleMatrixUpdates(scene) {
  let rendering = false;
  const installed = new WeakSet();
  const install = object => {
    if (installed.has(object)) return;
    installed.add(object);
    const update = object.updateMatrixWorld;
    object.updateMatrixWorld = function(force) {
      if (rendering && this.visible === false) {
        this.matrixWorldNeedsUpdate = true;
        return;
      }
      return update.call(this, force);
    };
    object.addEventListener('childadded', event => install(event.child));
    for (const child of object.children) install(child);
  };
  install(scene);
  const update = scene.updateMatrixWorld;
  scene.updateMatrixWorld = function(force) {
    const previous = rendering;
    rendering = force !== true;
    try { return update.call(this, force); }
    finally { rendering = previous; }
  };
}
