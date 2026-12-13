// A live WebGL thumbnail includes a synchronous pixel readback. Spread cold
// previews across frames, and let a new variant replace pending work for the
// same card. Cached previews never need to enter the queue.
export function createThumbnailQueue(scope = globalThis) {
  const pending = new Map();
  let scheduled = false;
  function schedule() {
    if (scheduled || !pending.size) return;
    scheduled = true;
    scope.requestAnimationFrame(flush);
  }
  function flush() {
    scheduled = false;
    const deadline = scope.performance.now() + 3;
    for (const [card, paint] of pending) {
      pending.delete(card);
      if (!card.isConnected) continue;
      try { paint(); }
      catch (error) { console.warn('Palette preview unavailable', error); }
      if (scope.performance.now() >= deadline) break;
    }
    schedule();
  }
  return (card, paint, cached) => {
    pending.delete(card);
    if (cached || !scope.requestAnimationFrame) return paint();
    pending.set(card, paint);
    schedule();
  };
}
