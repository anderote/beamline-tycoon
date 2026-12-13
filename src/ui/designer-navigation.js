// viewZoom = 1 spreads five 70px symbols plus margins over the viewport.
// Use the very same symbol widths (including trimmed drifts) as the hit test.
export function fitZoom(width, symbolPixels) {
  if (!(width > 40 && symbolPixels > 0)) return 1;
  return Math.min(1, (width - 40) * 390 / (width * symbolPixels));
}

export function zoomAroundCursor(viewX, oldZoom, newZoom, width, fraction) {
  if (!(width > 0 && oldZoom > 0 && newZoom > 0)) return viewX;
  const local = (fraction * width - 20) * 390 / width;
  return viewX + local * (1 / oldZoom - 1 / newZoom);
}

export function nextTunableIndex(nodes, selected, direction, controls) {
  const start = selected < 0 && direction < 0 ? 0 : selected;
  for (let offset = 1; offset <= nodes.length; offset++) {
    const i = (start + direction * offset + nodes.length) % nodes.length;
    if (controls(nodes[i]).length) return i;
  }
  return -1;
}
