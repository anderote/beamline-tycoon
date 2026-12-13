// src/renderer3d/decoration-builder.js
// Renders decorations (trees, shrubs, etc.) as 3D geometry.
// THREE is a CDN global — do NOT import it.

import { DECORATIONS_RAW } from '../data/decorations.raw.js';
import { LIGHTING_DEFS } from '../data/placeables/lighting.js';
import { UTILITY_POLE_HV_TAP_MOUNT } from '../data/utility-port-anchors.js';
import { buildLightFixture, isAimedFixture } from './lighting-builder.js';
import { fixtureMountY, wallFixturePose } from './fixture-light-math.js';
import { buildHanging, hasHangingGeometry } from './hanging-builder.js';
import { contentKey } from './content-hash.js';
import { buildAuthoredGeometryLod } from './authored-geometry-lod.js';
import {
  createFarMergedMesh,
  farGeometryLayoutKey,
  mergedFarInstanceIndex,
} from './far-mesh-merge.js';

const SUB = 0.5; // 1 sub-tile = 0.5 world units

// Plant geometry is authored into world-space BatchedMeshes. One batch for an
// entire growable map defeats frustum culling: a tree at each extreme makes
// the batch intersect every camera and shadow frustum, so buying land can make
// every generated tree render forever. Material batches are therefore split
// into modest spatial chunks. A normal construction view sees only a handful;
// the chunk is still broad enough to keep draw-call overhead low.
export const PLANT_BATCH_CHUNK_TILES = 24;

const FAR_EVERGREEN_TYPES = new Set(['pineTree', 'cedarTree']);
const FAR_PLANT_COLORS = Object.freeze({
  oakTree: 0x3f7d35,
  mapleTree: 0xcd5929,
  elmTree: 0x4f8538,
  birchTree: 0x609447,
  willowTree: 0x638f45,
  smallTree: 0x4b853b,
  pineTree: 0x285f36,
  cedarTree: 0x32633a,
  shrub: 0x3f7a38,
});

const LIGHTING_DEFS_BY_ID = Object.fromEntries(LIGHTING_DEFS.map(d => [d.id, d]));

// --- Procedural bark + foliage textures ---------------------------------
// Shared module-level singletons. Materials clone color tint but reuse the
// same CanvasTexture map, so memory cost is one canvas per pattern.

function _mkCanvasTex(size) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  return canvas;
}

function _finalizeTex(canvas) {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false;
  return tex;
}

function gen_bark(size = 64) {
  const canvas = _mkCanvasTex(size);
  const ctx = canvas.getContext('2d');
  // Mid-brown base
  ctx.fillStyle = '#8b5a2b';
  ctx.fillRect(0, 0, size, size);
  // Vertical grooves of darker brown
  for (let i = 0; i < 55; i++) {
    const x = Math.floor(Math.random() * size);
    const y1 = Math.random() * size;
    const len = 6 + Math.random() * 20;
    ctx.fillStyle = `rgba(50, 32, 18, ${0.4 + Math.random() * 0.4})`;
    ctx.fillRect(x, y1, 1, len);
  }
  // Tan highlights
  for (let i = 0; i < 18; i++) {
    const x = Math.floor(Math.random() * size);
    const y1 = Math.random() * size;
    const len = 4 + Math.random() * 14;
    ctx.fillStyle = 'rgba(185, 130, 80, 0.55)';
    ctx.fillRect(x, y1, 1, len);
  }
  return _finalizeTex(canvas);
}

function gen_barkBirch(size = 64) {
  const canvas = _mkCanvasTex(size);
  const ctx = canvas.getContext('2d');
  // Near-white base
  ctx.fillStyle = '#e3dccb';
  ctx.fillRect(0, 0, size, size);
  // Horizontal black tick marks
  for (let i = 0; i < 30; i++) {
    const y = Math.floor(Math.random() * size);
    const x = Math.floor(Math.random() * size);
    const len = 3 + Math.floor(Math.random() * 10);
    ctx.fillStyle = 'rgba(25, 18, 12, 0.85)';
    ctx.fillRect(x, y, len, 1);
  }
  // Gray softeners
  for (let i = 0; i < 18; i++) {
    const y = Math.floor(Math.random() * size);
    const x = Math.floor(Math.random() * size);
    const len = 2 + Math.floor(Math.random() * 5);
    ctx.fillStyle = 'rgba(125, 115, 95, 0.5)';
    ctx.fillRect(x, y, len, 1);
  }
  return _finalizeTex(canvas);
}

// Foliage textures use near-neutral luminosity so the material's `color`
// tint fully controls hue (green for most trees, red/orange for maple).
// Only variance in lightness is baked into the map.

// Foliage textures are near-white with darker dapples; color tint on the
// material controls hue so a single map serves green oaks AND red maples.

function gen_foliageLeafy(size = 64) {
  const canvas = _mkCanvasTex(size);
  const ctx = canvas.getContext('2d');
  // White base preserves material color at full intensity in highlight areas
  ctx.fillStyle = '#f0f0f0';
  ctx.fillRect(0, 0, size, size);
  // Soft dapples read as leaf shadows regardless of tint — kept light so the
  // green doesn't pick up muddy black specks at distance.
  for (let i = 0; i < 140; i++) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    const r = 1 + Math.random() * 2;
    ctx.fillStyle = Math.random() < 0.5
      ? 'rgba(150, 150, 150, 0.4)'
      : 'rgba(200, 200, 200, 0.3)';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  return _finalizeTex(canvas);
}

function gen_stone(size = 64) {
  const canvas = _mkCanvasTex(size);
  const ctx = canvas.getContext('2d');
  // Warm cream stone with a 2-course running-bond hint. Each wall face
  // stretches one copy of this texture (no UV repeat), so baking exactly
  // 2 courses at size/2 makes the planter rim read as "two bricks tall".
  ctx.fillStyle = '#d4bf9c';
  ctx.fillRect(0, 0, size, size);
  // Soft mottled patches first — drawn before the mortar so the lines
  // stay crisp and readable on top.
  const patchCols = [
    'rgba(200, 180, 148, 0.55)',
    'rgba(224, 208, 180, 0.50)',
    'rgba(188, 168, 136, 0.45)',
    'rgba(216, 196, 164, 0.40)',
  ];
  for (let i = 0; i < 22; i++) {
    const cx = Math.random() * size;
    const cy = Math.random() * size;
    const r = 3 + Math.random() * 5;
    ctx.fillStyle = patchCols[Math.floor(Math.random() * patchCols.length)];
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }
  // Running-bond mortar lines. One horizontal seam between the two
  // courses; vertical seams every BW=16 px with a half-brick offset on
  // the bottom course.
  const courseH = size / 2;
  const BW = 16;
  ctx.fillStyle = 'rgba(120, 100, 78, 0.65)';
  // Horizontal mortar between courses.
  ctx.fillRect(0, courseH - 1, size, 1);
  // Top course: verticals at x = 0, 16, 32, 48.
  for (let x = 0; x < size; x += BW) {
    ctx.fillRect(x, 0, 1, courseH);
  }
  // Bottom course: offset by BW/2 so joints don't line up.
  for (let x = BW / 2; x < size + BW / 2; x += BW) {
    const xi = x % size;
    ctx.fillRect(xi, courseH, 1, courseH);
  }
  // Fine grain.
  for (let i = 0; i < 120; i++) {
    const x = Math.floor(Math.random() * size);
    const y = Math.floor(Math.random() * size);
    ctx.fillStyle = Math.random() < 0.5 ? 'rgba(0,0,0,0.06)' : 'rgba(255,255,255,0.05)';
    ctx.fillRect(x, y, 1, 1);
  }
  return _finalizeTex(canvas);
}

function gen_soil(size = 64) {
  const canvas = _mkCanvasTex(size);
  const ctx = canvas.getContext('2d');
  // Warm dark-brown base
  ctx.fillStyle = '#4a331e';
  ctx.fillRect(0, 0, size, size);
  // Freckles of lighter and darker dirt
  for (let i = 0; i < 180; i++) {
    const x = Math.floor(Math.random() * size);
    const y = Math.floor(Math.random() * size);
    const c = Math.random();
    ctx.fillStyle = c < 0.5 ? '#6b4a2c' : (c < 0.85 ? '#2e1f12' : '#8a6538');
    ctx.fillRect(x, y, 1, 1);
  }
  // Occasional pebbles
  for (let i = 0; i < 12; i++) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    ctx.fillStyle = 'rgba(150, 130, 105, 0.75)';
    ctx.beginPath();
    ctx.arc(x, y, 0.8 + Math.random() * 1.0, 0, Math.PI * 2);
    ctx.fill();
  }
  return _finalizeTex(canvas);
}

function gen_foliageNeedle(size = 64) {
  const canvas = _mkCanvasTex(size);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#e0e0e0';
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 220; i++) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    const a = Math.random() * Math.PI * 2;
    const len = 1.5 + Math.random() * 2.8;
    ctx.strokeStyle = Math.random() < 0.5
      ? 'rgba(130, 130, 130, 0.45)'
      : 'rgba(180, 180, 180, 0.4)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len);
    ctx.stroke();
  }
  return _finalizeTex(canvas);
}

// Lazy singletons — only instantiated in a browser with canvas + THREE.
let _texBark = null, _texBarkBirch = null, _texFoliageLeafy = null, _texFoliageNeedle = null, _texSoil = null, _texStone = null;
function _getTex(which) {
  if (typeof document === 'undefined' || typeof THREE === 'undefined') return null;
  switch (which) {
    case 'bark':           return (_texBark           ??= gen_bark());
    case 'barkBirch':      return (_texBarkBirch      ??= gen_barkBirch());
    case 'foliageLeafy':   return (_texFoliageLeafy   ??= gen_foliageLeafy());
    case 'foliageNeedle':  return (_texFoliageNeedle  ??= gen_foliageNeedle());
    case 'soil':           return (_texSoil           ??= gen_soil());
    case 'stone':          return (_texStone          ??= gen_stone());
  }
  return null;
}

// Small deterministic PRNG so flower placement is stable across renders —
// without determinism, every thumbnail rebuild reshuffles blooms and the
// preview looks different from the live ghost.
function _prng(seed) {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Hash a decoration's grid position into a stable seed so each placed
// instance gets consistent but unique variation — same tile always produces
// the same tree shape. Seed 0 means "no variation" — thumbnails use it to show
// the nominal designed form; ghosts must NOT, or the preview is a different
// tree than the one that lands.
export function decorationSeed(col, row, subCol, subRow) {
  let h = ((col | 0) * 73856093)
    ^ ((row | 0) * 19349663)
    ^ ((subCol | 0) * 83492791)
    ^ ((subRow | 0) * -1640531535);
  h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15;
  return (h >>> 0) || 1;
}

// Trees used to turn every coordinate seed into wholly new geometry. A
// generated map can contain thousands of them, so that meant thousands of
// nearly-identical vertex buffers and materials. Sixteen silhouettes per
// species retain visible variety while making prototype reuse practical.
export const TREE_VISUAL_VARIANTS = 16;
export function treeVisualSeed(typeId, seed) {
  if (!seed) return 0; // thumbnails keep the nominal authored form
  let typeHash = 2166136261;
  for (let i = 0; i < typeId.length; i++) {
    typeHash ^= typeId.charCodeAt(i);
    typeHash = Math.imul(typeHash, 16777619);
  }
  const bucket = (seed ^ (seed >>> 16)) & (TREE_VISUAL_VARIANTS - 1);
  let representative = Math.imul(typeHash ^ bucket, 0x9e3779b1) >>> 0;
  representative ^= representative >>> 15;
  return representative || 1;
}

// Shift a hex color's green channel by `delta` (clamped). Used for per-tree
// foliage hue variation — keeps R/B anchored so species palette (red maple,
// green oak) stays recognizable.
function _jitterGreen(hex, delta) {
  const r = (hex >> 16) & 0xff;
  const g = Math.max(0, Math.min(255, ((hex >> 8) & 0xff) + (delta | 0)));
  const b = hex & 0xff;
  return (r << 16) | (g << 8) | b;
}

// --- Face-texture loader (sign boards, bin labels, flag) ---------------
// PNGs live under assets/textures/decorations/ and are generated by
// tools/asset-gen/gen-decoration-faces.cjs. Clamp-wrapped, nearest-filtered
// for crisp pixel-art look consistent with bark/foliage.
let _faceLoader = null;
const _faceCache = {};
function loadFaceTex(name) {
  if (typeof THREE === 'undefined') return null;
  if (_faceCache[name]) return _faceCache[name];
  _faceLoader ??= new THREE.TextureLoader();
  const tex = _faceLoader.load(`assets/textures/decorations/${name}.png`);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  _faceCache[name] = tex;
  return tex;
}

// --- Helpers -------------------------------------------------------------

// Scale a geometry's UV attribute in place so a texture tiles more times
// across the surface. Used so bark/foliage maps have the right pixel
// density on cylinders and spheres regardless of mesh size.
function _scaleUVs(geo, uRepeat, vRepeat) {
  const uv = geo.attributes.uv;
  if (!uv) return;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, uv.getX(i) * uRepeat, uv.getY(i) * vRepeat);
  }
  uv.needsUpdate = true;
}

function _trunk(group, radius, height, color, texKey = 'bark') {
  const geo = new THREE.CylinderGeometry(radius * 0.7, radius, height, 8);
  // Bark tiles twice vertically; once around — so grooves read as vertical.
  _scaleUVs(geo, 1, Math.max(1, Math.round(height * 1.2)));
  const mat = new THREE.MeshStandardMaterial({
    color,
    map: _getTex(texKey),
    roughness: 0.95,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = height / 2;
  mesh.castShadow = true;
  group.add(mesh);
  return mesh;
}

function _sphere(group, radius, y, color, scaleY, texKey = 'foliageLeafy') {
  const geo = new THREE.SphereGeometry(radius, 8, 6);
  _scaleUVs(geo, 2, 1);
  const mat = new THREE.MeshStandardMaterial({
    color,
    map: _getTex(texKey),
    roughness: 0.85,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = y;
  if (scaleY != null) mesh.scale.y = scaleY;
  mesh.castShadow = true;
  group.add(mesh);
  return mesh;
}

function _cone(group, radius, height, y, color, texKey = 'foliageNeedle') {
  const geo = new THREE.ConeGeometry(radius, height, 8);
  _scaleUVs(geo, 2, Math.max(1, Math.round(height * 0.8)));
  const mat = new THREE.MeshStandardMaterial({
    color,
    map: _getTex(texKey),
    roughness: 0.85,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = y;
  mesh.castShadow = true;
  group.add(mesh);
  return mesh;
}

// --- Per-species tree builders -------------------------------------------

// Oak: broad irregular canopy with root flare and spreading lateral branches.
// Flared root base + tapered trunk + overlapping 7-sphere crown tinted
// dark→mid→bright bottom-to-top so the dome reads as lumpy rather than a
// smooth ball. Two lower side puffs evoke the horizontal branching of a
// mature oak.
function _oakTree(footW, footL, totalH, seed = 0) {
  const group = new THREE.Group();
  const s = Math.min(footW, footL);
  const rng = seed ? _prng(seed) : null;
  const trunkMul  = rng ? (0.75 + rng() * 0.5) : 1;
  const canopyMul = rng ? (0.75 + rng() * 0.5) : 1;
  const greenShift = rng ? Math.floor((rng() - 0.5) * 24) : 0;
  const jitter = (amp) => (rng ? (rng() - 0.5) * amp : 0);

  const trunkH = totalH * 0.4 * trunkMul;
  const barkMat = new THREE.MeshStandardMaterial({
    color: 0x7a4a24, map: _getTex('bark'), roughness: 0.95,
  });

  // Flared root base
  const flareH = trunkH * 0.22;
  const flareGeo = new THREE.CylinderGeometry(s * 0.15, s * 0.23, flareH, 10);
  _scaleUVs(flareGeo, 1, 1);
  const flare = new THREE.Mesh(flareGeo, barkMat);
  flare.position.y = flareH / 2;
  flare.castShadow = true;
  group.add(flare);

  // Tapered main trunk
  const mainH = trunkH - flareH;
  const trunkGeo = new THREE.CylinderGeometry(s * 0.10, s * 0.15, mainH, 10);
  _scaleUVs(trunkGeo, 1, Math.max(1, Math.round(mainH * 1.2)));
  const trunk = new THREE.Mesh(trunkGeo, barkMat);
  trunk.position.y = flareH + mainH / 2;
  trunk.castShadow = true;
  group.add(trunk);

  const r = s * 0.48 * canopyMul;
  const cy = trunkH + r * 0.35;
  const dark   = _jitterGreen(0x246b22, greenShift);
  const mid    = _jitterGreen(0x2f8b2d, greenShift);
  const bright = _jitterGreen(0x4aa63d, greenShift);

  // Wide flattened dark base
  _sphere(group, r, cy, dark, 0.65);

  // Ring of 4 mid-tone puffs for lumpy silhouette — per-puff jitter
  const ringR = r * 0.58;
  const ringY = cy + r * 0.25;
  const ringOffset = rng ? rng() * Math.PI * 2 : 0.4;
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + ringOffset + jitter(0.2);
    const rr = ringR + jitter(r * 0.1);
    const puff = _sphere(group, r * (0.55 + jitter(0.1)), ringY, mid, 0.78);
    puff.position.x = Math.cos(a) * rr;
    puff.position.z = Math.sin(a) * rr;
    puff.position.y = ringY + Math.sin(a * 2) * r * 0.06 + jitter(r * 0.08);
  }

  // Bright top highlights
  _sphere(group, r * 0.5, cy + r * 0.6, bright, 0.85);
  const topSide = _sphere(group, r * 0.38, cy + r * 0.5, bright, 0.75);
  topSide.position.x = r * 0.25 + jitter(r * 0.1);
  topSide.position.z = -r * 0.15 + jitter(r * 0.1);

  // Lower lateral branch puffs — horizontal-spread character
  const branchY = trunkH + r * 0.05;
  const lp1 = _sphere(group, r * 0.38, branchY, dark, 0.7);
  lp1.position.x = r * (0.75 + jitter(0.1));
  lp1.position.z = r * (0.1 + jitter(0.2));
  const lp2 = _sphere(group, r * 0.34, branchY, dark, 0.7);
  lp2.position.x = -r * (0.7 + jitter(0.1));
  lp2.position.z = -r * (0.2 + jitter(0.2));

  // Optional 5th canopy lump — adds ~50% silhouette variety between trees
  if (rng && rng() > 0.5) {
    const extra = _sphere(group, r * 0.42, cy + r * 0.4, mid, 0.75);
    const ea = rng() * Math.PI * 2;
    extra.position.x = Math.cos(ea) * r * 0.45;
    extra.position.z = Math.sin(ea) * r * 0.45;
  }

  if (rng) group.rotation.y = rng() * Math.PI * 2;
  return group;
}

// Maple: fiery autumn crown with strong per-tree variation. Seed drives
// season-tint bias (each maple leans red, orange, or yellow), canopy aspect
// (flat-wide vs tall-narrow), puff count (4–7), per-puff color picked from
// the palette so mixed-foliage trees emerge, and a subtle trunk lean so
// stands don't look like cloned soldiers.
function _mapleTree(footW, footL, totalH, seed = 0) {
  const group = new THREE.Group();
  const s = Math.min(footW, footL);
  const rng = seed ? _prng(seed) : null;
  const pick = (...opts) => (rng ? opts[Math.floor(rng() * opts.length)] : opts[0]);
  const jitter = (amp) => (rng ? (rng() - 0.5) * amp : 0);

  // Season bias — each tree leans toward one of 3 autumn palettes. Without a
  // bias, per-puff random tint averages out and every tree looks the same.
  const palettes = [
    // Crimson-red maple
    { deep: 0x7a2212, body: 0xb8371a, bright: 0xd85a28, extra: 0xe87a35 },
    // Orange-amber maple
    { deep: 0x8a3a14, body: 0xcc5522, bright: 0xe8832c, extra: 0xf0a83a },
    // Yellow-gold maple
    { deep: 0x966218, body: 0xd69a2a, bright: 0xe8c44a, extra: 0xd86a2a },
  ];
  const pal = rng ? palettes[Math.floor(rng() * palettes.length)] : palettes[1];
  const tints = [pal.deep, pal.body, pal.bright, pal.extra];

  const trunkMul  = rng ? (0.75 + rng() * 0.5) : 1;
  const canopyMul = rng ? (0.75 + rng() * 0.5) : 1;
  const aspectY   = rng ? (0.65 + rng() * 0.55) : 0.85; // flat → tall-narrow

  const trunkH = totalH * 0.42 * trunkMul;
  const trunkLean = rng ? (rng() - 0.5) * 0.18 : 0;
  const trunkYaw  = rng ? rng() * Math.PI * 2 : 0;

  // Trunk under a tiny pivot so it can lean without moving base
  const trunkPivot = new THREE.Group();
  trunkPivot.rotation.y = trunkYaw;
  trunkPivot.rotation.z = trunkLean;
  _trunk(trunkPivot, s * 0.11, trunkH, 0x7a4a28);
  group.add(trunkPivot);

  // Canopy offset follows the trunk tip (so crown sits atop the leaning trunk)
  const canopyOffX = Math.sin(trunkLean) * trunkH * Math.cos(trunkYaw);
  const canopyOffZ = Math.sin(trunkLean) * trunkH * Math.sin(trunkYaw);

  const r = s * 0.4 * canopyMul;
  const cy = trunkH * Math.cos(trunkLean) + r * 0.5;

  // Dark core base — always present, flattened per aspectY
  const core = _sphere(group, r, cy, pal.deep, aspectY * 0.8);
  core.position.x = canopyOffX;
  core.position.z = canopyOffZ;

  // Variable-count ring of puffs with per-puff random color
  const puffN = rng ? 4 + Math.floor(rng() * 4) : 5; // 4–7
  const ringOffset = rng ? rng() * Math.PI * 2 : 0;
  for (let i = 0; i < puffN; i++) {
    const a = (i / puffN) * Math.PI * 2 + ringOffset + jitter(0.35);
    const rr = r * (0.5 + jitter(0.25));
    const puffR = r * (0.45 + jitter(0.2));
    const puffY = cy + r * (0.2 + jitter(0.3)) * aspectY;
    const color = pick(...tints);
    const puff = _sphere(group, puffR, puffY, color, aspectY * (0.8 + jitter(0.2)));
    puff.position.x = canopyOffX + Math.cos(a) * rr;
    puff.position.z = canopyOffZ + Math.sin(a) * rr;
  }

  // 1-3 bright top highlights — count varies for silhouette differentiation
  const topN = rng ? 1 + Math.floor(rng() * 3) : 2;
  for (let i = 0; i < topN; i++) {
    const a = rng ? rng() * Math.PI * 2 : 0;
    const hi = _sphere(group, r * (0.3 + jitter(0.1)), cy + r * (0.5 + jitter(0.2)) * aspectY,
      pick(pal.bright, pal.extra), aspectY * 0.8);
    hi.position.x = canopyOffX + Math.cos(a) * r * 0.25;
    hi.position.z = canopyOffZ + Math.sin(a) * r * 0.25;
  }

  // ~30% of trees get a low asymmetric branch puff for a distinctive profile
  if (rng && rng() > 0.7) {
    const a = rng() * Math.PI * 2;
    const lp = _sphere(group, r * 0.38, trunkH + r * 0.1, pal.body, 0.7);
    lp.position.x = canopyOffX + Math.cos(a) * r * 0.8;
    lp.position.z = canopyOffZ + Math.sin(a) * r * 0.8;
  }

  if (rng) group.rotation.y = rng() * Math.PI * 2;
  return group;
}

// Elm: American-elm vase/fountain silhouette. A slender lower trunk splits
// into 3 sub-trunks leaning outward (the characteristic elm fork), topped
// with a spreading canopy — tall central mass + 5 outer puffs pulled down
// to suggest the drooping tips of the crown. Each sub-trunk is parented to
// a pivot group so Y-yaw spaces them radially while Z-lean tilts them out.
function _elmTree(footW, footL, totalH, seed = 0) {
  const group = new THREE.Group();
  const s = Math.min(footW, footL);
  const rng = seed ? _prng(seed) : null;
  const trunkMul  = rng ? (0.75 + rng() * 0.5) : 1;
  const canopyMul = rng ? (0.75 + rng() * 0.5) : 1;
  const greenShift = rng ? Math.floor((rng() - 0.5) * 24) : 0;
  const jitter = (amp) => (rng ? (rng() - 0.5) * amp : 0);

  const trunkH = totalH * 0.55 * trunkMul;
  const barkMat = new THREE.MeshStandardMaterial({
    color: 0x6b3a1a, map: _getTex('bark'), roughness: 0.95,
  });

  // Lower trunk — slender base of the vase
  const lowerH = trunkH * 0.55;
  const lowerGeo = new THREE.CylinderGeometry(s * 0.09, s * 0.12, lowerH, 10);
  _scaleUVs(lowerGeo, 1, Math.max(1, Math.round(lowerH * 1.2)));
  const lower = new THREE.Mesh(lowerGeo, barkMat);
  lower.position.y = lowerH / 2;
  lower.castShadow = true;
  group.add(lower);

  // Three sub-trunks diverging outward from the fork (jittered lean + yaw)
  const subH = trunkH - lowerH;
  const subR = s * 0.065;
  const baseLean = 0.32;
  const forkY = lowerH - s * 0.03;
  const yawOffset = rng ? rng() * Math.PI * 2 : 0;
  for (let i = 0; i < 3; i++) {
    const yaw = (i / 3) * Math.PI * 2 + yawOffset + jitter(0.25);
    const lean = baseLean + jitter(0.1);
    const pivot = new THREE.Group();
    pivot.position.y = forkY;
    pivot.rotation.y = yaw;
    pivot.rotation.z = lean;
    const geo = new THREE.CylinderGeometry(subR * 0.65, subR, subH, 8);
    _scaleUVs(geo, 1, Math.max(1, Math.round(subH * 1.2)));
    const mesh = new THREE.Mesh(geo, barkMat);
    mesh.position.y = subH / 2;
    mesh.castShadow = true;
    pivot.add(mesh);
    group.add(pivot);
  }

  // Canopy — spreading fan, drooping outer tips
  const canopyY = trunkH + s * 0.05;
  const fanR = s * 0.55 * canopyMul;
  const dark   = _jitterGreen(0x2a6e2a, greenShift);
  const mid    = _jitterGreen(0x3e9a3a, greenShift);
  const bright = _jitterGreen(0x5bba4d, greenShift);

  // Tall central mass
  _sphere(group, s * 0.32 * canopyMul, canopyY + s * 0.2, mid, 1.15);

  // Outer fan of 5 drooping puffs
  const fanOffset = rng ? rng() * Math.PI * 2 : 0.3;
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + fanOffset + jitter(0.15);
    const rr = fanR + jitter(s * 0.1);
    const puff = _sphere(group, s * (0.28 + jitter(0.08)), canopyY, dark, 0.85);
    puff.position.x = Math.cos(a) * rr;
    puff.position.z = Math.sin(a) * rr;
    puff.position.y = canopyY - s * (0.18 + jitter(0.08));
  }

  // Inner bright highlights on top
  const hi1 = _sphere(group, s * 0.24, canopyY + s * 0.4, bright, 0.9);
  hi1.position.x = s * (0.12 + jitter(0.15));
  hi1.position.z = jitter(s * 0.15);
  const hi2 = _sphere(group, s * 0.2, canopyY + s * 0.45, bright, 0.85);
  hi2.position.z = -s * (0.18 + jitter(0.15));
  hi2.position.x = jitter(s * 0.15);

  if (rng) group.rotation.y = rng() * Math.PI * 2;
  return group;
}

// Birch: clumping 2-3 slender white trunks (birches often grow in small
// clusters) with horizontal bark ticks; small oval canopy at the top of
// each trunk.
function _birchTree(footW, footL, totalH, seed = 0) {
  const group = new THREE.Group();
  const s = Math.min(footW, footL);
  const rng = seed ? _prng(seed) : null;
  const trunkMul  = rng ? (0.75 + rng() * 0.5) : 1;
  const canopyMul = rng ? (0.75 + rng() * 0.5) : 1;
  const greenShift = rng ? Math.floor((rng() - 0.5) * 20) : 0;
  const jitter = (amp) => (rng ? (rng() - 0.5) * amp : 0);

  const barkMat = new THREE.MeshStandardMaterial({
    color: 0xeae3d2, map: _getTex('barkBirch'), roughness: 0.9,
  });
  const foliageLight = _jitterGreen(0x66bb55, greenShift);
  const foliageDark  = _jitterGreen(0x55aa44, greenShift);

  // 2 or 3 trunks in a tight clump — deterministic-chaotic lean
  const clumpN = rng && rng() > 0.4 ? 3 : 2;
  const baseTrunkH = totalH * 0.55 * trunkMul;
  for (let i = 0; i < clumpN; i++) {
    const lean = jitter(0.12);
    const yaw  = (i / clumpN) * Math.PI * 2 + jitter(0.4);
    const offR = s * 0.12 * (i === 0 ? 0 : 1);
    const trunkH = baseTrunkH * (0.9 + (rng ? rng() * 0.2 : 0));
    const r = s * (0.065 + jitter(0.02));

    const pivot = new THREE.Group();
    pivot.position.x = Math.cos(yaw) * offR;
    pivot.position.z = Math.sin(yaw) * offR;
    pivot.rotation.y = yaw;
    pivot.rotation.z = lean;

    const geo = new THREE.CylinderGeometry(r * 0.7, r, trunkH, 8);
    _scaleUVs(geo, 1, Math.max(1, Math.round(trunkH * 1.2)));
    const trunk = new THREE.Mesh(geo, barkMat);
    trunk.position.y = trunkH / 2;
    trunk.castShadow = true;
    pivot.add(trunk);
    group.add(pivot);

    // Small canopy at top of each trunk — position in world via pivot math
    // simplified: place the sphere directly in parent group at the tipped tip
    const tipY = Math.cos(lean) * trunkH;
    const tipX = pivot.position.x + Math.sin(lean) * trunkH * Math.cos(yaw);
    const tipZ = pivot.position.z + Math.sin(lean) * trunkH * Math.sin(yaw);
    const cr = s * (0.24 + jitter(0.04)) * canopyMul;
    const low = _sphere(group, cr, tipY - cr * 0.2, foliageDark, 1.1);
    low.position.x = tipX;
    low.position.z = tipZ;
    const high = _sphere(group, cr * 0.65, tipY + cr * 0.4, foliageLight, 1.0);
    high.position.x = tipX + jitter(cr * 0.3);
    high.position.z = tipZ + jitter(cr * 0.3);
  }

  if (rng) group.rotation.y = rng() * Math.PI * 2;
  return group;
}

// Willow: thick trunk + drooping fountain canopy. Crown built from several
// overlapping spheres with a wide skirt hanging below, plus a handful of
// vertical "strand" planes for drooping-leaf character.
function _willowTree(footW, footL, totalH, seed = 0) {
  const group = new THREE.Group();
  const s = Math.min(footW, footL);
  const rng = seed ? _prng(seed) : null;
  const trunkMul  = rng ? (0.75 + rng() * 0.5) : 1;
  const canopyMul = rng ? (0.75 + rng() * 0.5) : 1;
  const greenShift = rng ? Math.floor((rng() - 0.5) * 20) : 0;
  const jitter = (amp) => (rng ? (rng() - 0.5) * amp : 0);

  const trunkH = totalH * 0.35 * trunkMul;
  _trunk(group, s * 0.12, trunkH, 0x8b5a2b);

  const r = s * 0.35 * canopyMul;
  const cy = trunkH + r * 0.7;
  const light = _jitterGreen(0x75c04a, greenShift);
  const dark  = _jitterGreen(0x55aa33, greenShift);

  // Multi-sphere crown for bumpy top
  _sphere(group, r, cy, light, 0.8);
  const puffs = 4;
  const ringOffset = rng ? rng() * Math.PI * 2 : 0;
  for (let i = 0; i < puffs; i++) {
    const a = (i / puffs) * Math.PI * 2 + ringOffset + jitter(0.15);
    const rr = r * (0.55 + jitter(0.1));
    const puff = _sphere(group, r * (0.5 + jitter(0.08)), cy + jitter(r * 0.1), light, 0.85);
    puff.position.x = Math.cos(a) * rr;
    puff.position.z = Math.sin(a) * rr;
  }

  // Drooping skirt — inverted cone
  const skirtR = s * 0.48 * canopyMul;
  const skirtH = totalH * (0.45 + jitter(0.08));
  const skirtGeo = new THREE.CylinderGeometry(r * 0.6, skirtR, skirtH, 10, 1, true);
  _scaleUVs(skirtGeo, 2, Math.max(1, Math.round(skirtH * 1.2)));
  const skirtMat = new THREE.MeshStandardMaterial({
    color: dark, roughness: 0.85, side: THREE.DoubleSide,
    map: _getTex('foliageLeafy'),
  });
  const skirt = new THREE.Mesh(skirtGeo, skirtMat);
  skirt.position.y = trunkH + r * 0.3 - skirtH * 0.15;
  skirt.castShadow = true;
  group.add(skirt);

  // Hanging "strands" — narrow vertical planes at skirt edge, randomly placed
  if (rng) {
    const strandN = 5 + Math.floor(rng() * 4);
    const strandMat = new THREE.MeshStandardMaterial({
      color: dark, roughness: 0.9, side: THREE.DoubleSide,
      map: _getTex('foliageLeafy'), transparent: false,
    });
    for (let i = 0; i < strandN; i++) {
      const a = rng() * Math.PI * 2;
      const rr = skirtR * (0.85 + rng() * 0.2);
      const h = skirtH * (0.4 + rng() * 0.3);
      const w = s * 0.1;
      const strandGeo = new THREE.PlaneGeometry(w, h);
      const strand = new THREE.Mesh(strandGeo, strandMat);
      strand.position.x = Math.cos(a) * rr;
      strand.position.z = Math.sin(a) * rr;
      strand.position.y = skirt.position.y - skirtH * 0.4;
      strand.rotation.y = a + Math.PI / 2;
      strand.castShadow = true;
      group.add(strand);
    }
  }

  if (rng) group.rotation.y = rng() * Math.PI * 2;
  return group;
}

// Small tree: compact round canopy made of 3-4 overlapping puffs so the
// silhouette isn't a perfect sphere; thin trunk.
function _smallTree(footW, footL, totalH, seed = 0) {
  const group = new THREE.Group();
  const s = Math.min(footW, footL);
  const rng = seed ? _prng(seed) : null;
  const trunkMul  = rng ? (0.75 + rng() * 0.5) : 1;
  const canopyMul = rng ? (0.75 + rng() * 0.5) : 1;
  const greenShift = rng ? Math.floor((rng() - 0.5) * 24) : 0;
  const jitter = (amp) => (rng ? (rng() - 0.5) * amp : 0);

  const trunkH = totalH * 0.45 * trunkMul;
  _trunk(group, s * 0.1, trunkH, 0x8b6530);

  const r = s * 0.38 * canopyMul;
  const cy = trunkH + r * 0.6;
  const body = _jitterGreen(0x33aa33, greenShift);
  const hi   = _jitterGreen(0x48bf44, greenShift);

  _sphere(group, r, cy, body, 0.95);
  const n = rng && rng() > 0.5 ? 4 : 3;
  const ringOffset = rng ? rng() * Math.PI * 2 : 0;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + ringOffset + jitter(0.2);
    const rr = r * (0.4 + jitter(0.1));
    const puff = _sphere(group, r * (0.55 + jitter(0.08)), cy + r * 0.15 + jitter(r * 0.15), hi, 0.9);
    puff.position.x = Math.cos(a) * rr;
    puff.position.z = Math.sin(a) * rr;
  }

  if (rng) group.rotation.y = rng() * Math.PI * 2;
  return group;
}

// Pine: tall narrow conical silhouette, short trunk
function _pineTree(footW, footL, totalH, seed = 0) {
  const group = new THREE.Group();
  const s = Math.min(footW, footL);
  const rng = seed ? _prng(seed) : null;
  const heightMul = rng ? (0.75 + rng() * 0.5) : 1;
  const canopyMul = rng ? (0.75 + rng() * 0.5) : 1;
  const greenShift = rng ? Math.floor((rng() - 0.5) * 20) : 0;

  const trunkH = totalH * 0.15 * heightMul;
  _trunk(group, s * 0.08, trunkH, 0x8b5a2b);
  const coneR = s * 0.38 * canopyMul;
  const coneH = totalH * 0.55 * heightMul;
  _cone(group, coneR, coneH, trunkH + coneH * 0.5, _jitterGreen(0x1a5c1a, greenShift));
  _cone(group, coneR * 0.65, coneH * 0.6, trunkH + coneH * 0.75, _jitterGreen(0x1f6b1f, greenShift));
  if (rng) group.rotation.y = rng() * Math.PI * 2;
  return group;
}

// Cedar: broad spreading shape — wide, shorter layered cones
function _cedarTree(footW, footL, totalH, seed = 0) {
  const group = new THREE.Group();
  const s = Math.min(footW, footL);
  const rng = seed ? _prng(seed) : null;
  const heightMul = rng ? (0.75 + rng() * 0.5) : 1;
  const canopyMul = rng ? (0.75 + rng() * 0.5) : 1;
  const greenShift = rng ? Math.floor((rng() - 0.5) * 20) : 0;

  const trunkH = totalH * 0.25 * heightMul;
  _trunk(group, s * 0.1, trunkH, 0x9b5533);
  const r = s * 0.46 * canopyMul;
  const lh = totalH * 0.3 * heightMul;
  _cone(group, r, lh, trunkH + lh * 0.5, _jitterGreen(0x1e6b2e, greenShift));
  _cone(group, r * 0.75, lh * 0.8, trunkH + lh * 0.95, _jitterGreen(0x237a33, greenShift));
  _cone(group, r * 0.45, lh * 0.55, trunkH + lh * 1.3, _jitterGreen(0x28853a, greenShift));
  if (rng) group.rotation.y = rng() * Math.PI * 2;
  return group;
}

// Lookup table — maps typeId → per-species builder
const TREE_BUILDERS = {
  oakTree:    _oakTree,
  mapleTree:  _mapleTree,
  elmTree:    _elmTree,
  birchTree:  _birchTree,
  willowTree: _willowTree,
  smallTree:  _smallTree,
  pineTree:   _pineTree,
  cedarTree:  _cedarTree,
};

function _shrub(footW, footL, totalH, seed = 0) {
  const group = new THREE.Group();
  const rBase = Math.min(footW, footL, totalH) * 0.42;
  const rng = seed ? _prng(seed) : null;
  const greenShift = rng ? Math.floor((rng() - 0.5) * 24) : 0;
  const jitter = (amp) => (rng ? (rng() - 0.5) * amp : 0);

  const dark = _jitterGreen(0x2f6b2e, greenShift);
  const mid  = _jitterGreen(0x3a7a3a, greenShift);
  const hi   = _jitterGreen(0x4c9c4a, greenShift);

  // Central blob
  _sphere(group, rBase, rBase * 0.85, mid, 0.85);

  // 3-5 side lumps for irregular bush silhouette
  const n = rng ? 3 + Math.floor(rng() * 3) : 4;
  const ringOffset = rng ? rng() * Math.PI * 2 : 0;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + ringOffset + jitter(0.25);
    const rr = rBase * (0.5 + jitter(0.15));
    const lumpR = rBase * (0.55 + jitter(0.1));
    const lump = _sphere(group, lumpR, rBase * (0.6 + jitter(0.3)), i % 2 ? dark : hi, 0.85);
    lump.position.x = Math.cos(a) * rr;
    lump.position.z = Math.sin(a) * rr;
  }

  if (rng) group.rotation.y = rng() * Math.PI * 2;
  return group;
}

// Bake one ordinary mesh per material. Reuse the same material layouts as
// the campus so zooming in doesn't compile a new instancing shader.
function _addFlowers(group, flowers) {
  const stem = new THREE.CylinderGeometry(1, 1, 1, 5);
  const leaf = new THREE.SphereGeometry(1, 5, 4);
  const bloom = new THREE.SphereGeometry(1, 7, 5);
  const stems = [], leaves = [];
  const blooms = new Map();
  const pose = new THREE.Matrix4();
  for (const { x, y, z, rotation, h, color } of flowers) {
    const stemH = h * 0.7;
    const stemR = Math.max(0.015, h * 0.06);
    const bloomR = Math.max(0.05, h * 0.28);
    const leafR = bloomR * 0.55;
    pose.makeRotationY(rotation).setPosition(x, y, z);
    stems.push({ geometry: stem, matrix: new THREE.Matrix4().makeScale(stemR, stemH, stemR)
      .setPosition(0, stemH / 2, 0).premultiply(pose) });
    leaves.push({ geometry: leaf, matrix: new THREE.Matrix4().makeScale(1.6 * leafR, 0.5 * leafR, 1.2 * leafR)
      .setPosition(stemR * 2, stemH * 0.35, 0).premultiply(pose) });
    if (!blooms.has(color)) blooms.set(color, []);
    blooms.get(color).push({ geometry: bloom, matrix: new THREE.Matrix4().makeScale(bloomR, bloomR, bloomR)
      .setPosition(0, stemH + bloomR * 0.85, 0).premultiply(pose) });
  }
  const add = (entries, options, lodGroup) => {
    const { mesh } = createFarMergedMesh(entries, new THREE.MeshStandardMaterial(options));
    mesh.userData.lodGroup = lodGroup;
    group.add(mesh);
    return mesh;
  };
  add(stems, { color: 0x2d6b2d, roughness: 0.85 }, 'stems');
  add(leaves, { color: 0x3e7a3e, roughness: 0.85 }, 'stems');
  for (const [color, entries] of blooms) {
    const heads = add(entries, { color, roughness: 0.55 }, 'blooms');
    heads.castShadow = true;
    // Reuse the same poses with a lower-poly flower head in the overview.
    heads.userData.bloomPoses = entries.map(({ matrix }) => matrix.toArray());
  }
}

// Build four stone walls arranged around the bed perimeter + one soil slab
// inside them — the whole thing reads as a raised planter box.
function _buildPlanter(footW, footL, soilH, stoneH, stoneW) {
  const group = new THREE.Group();
  const stoneMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: _getTex('stone'),
    roughness: 0.95,
  });
  const soilMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: _getTex('soil'),
    roughness: 0.95,
  });

  // Four stone walls (one per side)
  const addWall = (w, d, x, z) => {
    const geo = new THREE.BoxGeometry(w, stoneH, d);
    const mesh = new THREE.Mesh(geo, stoneMat);
    mesh.userData.lodGroup = 'planter';
    mesh.position.set(x, stoneH / 2, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  };
  const halfW = footW / 2;
  const halfL = footL / 2;
  addWall(footW, stoneW, 0, -halfL + stoneW / 2);        // north
  addWall(footW, stoneW, 0,  halfL - stoneW / 2);        // south
  addWall(stoneW, footL - 2 * stoneW, -halfW + stoneW / 2, 0); // west
  addWall(stoneW, footL - 2 * stoneW,  halfW - stoneW / 2, 0); // east

  // Soil slab inside the walls
  const soilGeo = new THREE.BoxGeometry(footW - 2 * stoneW, soilH, footL - 2 * stoneW);
  const soil = new THREE.Mesh(soilGeo, soilMat);
  soil.userData.lodGroup = 'foliage';
  soil.position.y = soilH / 2;
  soil.receiveShadow = true;
  group.add(soil);

  return { group, soilTop: soilH, innerW: footW - 2 * stoneW, innerL: footL - 2 * stoneW };
}

/**
 * Shared bed builder: stone-walled planter + jittered grid of 3D blooms.
 * Deterministic (hash-seeded PRNG) so the palette thumbnail matches the
 * placement ghost and the in-world decoration.
 *
 * `colors` + `randomColors` drive flower hues:
 *   - randomColors=true  -> each bloom picks freely across a wide spectrum
 *   - randomColors=false -> bloom color cycles through `colors` deterministically
 */
function _buildFlowerBed(footW, footL, totalH, {
  seed,
  bloomHeight,
  bloomScale = 1,
  colors,
  randomColors = false,
  density,       // blooms per square meter (approx)
}) {
  const group = new THREE.Group();
  const stoneH = 0.18;
  const soilH = 0.12;
  const stoneW = 0.1;

  const { group: planter, soilTop, innerW, innerL } =
    _buildPlanter(footW, footL, soilH, stoneH, stoneW);
  group.add(planter);

  // Lay out blooms on a jittered grid inside the soil area.
  const area = innerW * innerL;
  const target = Math.max(4, Math.round(area * density));
  const ratio = innerW / innerL;
  const cols = Math.max(2, Math.round(Math.sqrt(target * ratio)));
  const rows = Math.max(2, Math.round(target / cols));
  const cellW = (innerW * 0.9) / cols;
  const cellL = (innerL * 0.9) / rows;
  const originX = -innerW * 0.45 + cellW * 0.5;
  const originZ = -innerL * 0.45 + cellL * 0.5;

  const rand = _prng(seed);
  const flowers = [];
  let colorIdx = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const jx = (rand() - 0.5) * cellW * 0.5;
      const jz = (rand() - 0.5) * cellL * 0.5;
      const x = originX + c * cellW + jx;
      const z = originZ + r * cellL + jz;
      const color = randomColors
        ? colors[Math.floor(rand() * colors.length)]
        : colors[(colorIdx++) % colors.length];
      const h = bloomHeight * (0.85 + rand() * 0.35) * bloomScale;
      flowers.push({ x, y: soilTop, z, rotation: rand() * Math.PI * 2, h, color });
    }
  }

  _addFlowers(group, flowers);
  return group;
}

// --- Variant builders ----------------------------------------------------

function _wildflowers(footW, footL, totalH) {
  // Full-spectrum meadow palette; randomColors=true so every bloom is a
  // surprise rather than a repeating row pattern.
  return _buildFlowerBed(footW, footL, totalH, {
    seed: 0xb0d0001,
    bloomHeight: 0.22,
    randomColors: true,
    colors: [
      0xff4466, 0xffaa22, 0xff66aa, 0xffdd33,
      0xaa44ff, 0xff6633, 0xffffff, 0x66aaff,
      0xff88cc, 0xddff55, 0xff3355,
    ],
    density: 20,
  });
}

function _roseBed(footW, footL, totalH) {
  return _buildFlowerBed(footW, footL, totalH, {
    seed: 0xb0d0002,
    bloomHeight: 0.24,
    colors: [0xcc2244, 0xff3355, 0xee1133, 0xaa1133, 0xff5577],
    density: 20,
  });
}

function _daisyBed(footW, footL, totalH) {
  return _buildFlowerBed(footW, footL, totalH, {
    seed: 0xb0d0003,
    bloomHeight: 0.2,
    // Whites with an occasional yellow "centered" daisy
    colors: [0xffffff, 0xf8f4e8, 0xffffff, 0xffffff, 0xfff0a0],
    density: 22,
  });
}

function _tulipBed(footW, footL, totalH) {
  return _buildFlowerBed(footW, footL, totalH, {
    seed: 0xb0d0004,
    bloomHeight: 0.26,
    colors: [0xff3344, 0xffcc22, 0xff77aa, 0xff7722, 0xaa44ff, 0xffffff],
    density: 20,
  });
}

function _sunflowerBed(footW, footL, totalH) {
  // Taller stems, bigger blooms, warm golden palette
  return _buildFlowerBed(footW, footL, totalH, {
    seed: 0xb0d0005,
    bloomHeight: 0.34,
    bloomScale: 1.25,
    colors: [0xffcc22, 0xffaa11, 0xffd447, 0xf0a500],
    density: 12,
  });
}

function _lavenderBed(footW, footL, totalH) {
  return _buildFlowerBed(footW, footL, totalH, {
    seed: 0xb0d0006,
    bloomHeight: 0.22,
    colors: [0x9966cc, 0xaa77dd, 0x7744aa, 0xbb88ee, 0x9055bb],
    density: 24,
  });
}

// --- Furniture -----------------------------------------------------------

// Park bench: cast-iron end supports with wooden slat seat and backrest.
function _parkBench(footW, footL /* , totalH */) {
  const group = new THREE.Group();
  // RCT2 golden-ochre wood slats with near-black cast-iron frame.
  const woodMat = new THREE.MeshStandardMaterial({ color: 0xd9a63a, roughness: 0.85 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x1e1e20, roughness: 0.5, metalness: 0.4 });
  const seatH = 0.45;
  const legGeo = new THREE.BoxGeometry(0.06, seatH, footL * 0.65);
  for (const xs of [-1, 1]) {
    const leg = new THREE.Mesh(legGeo, darkMat);
    leg.position.set(xs * footW * 0.4, seatH / 2, 0);
    leg.castShadow = true;
    group.add(leg);
  }
  const slatGeo = new THREE.BoxGeometry(footW * 0.95, 0.04, footL * 0.24);
  for (let i = -1; i <= 1; i++) {
    const slat = new THREE.Mesh(slatGeo, woodMat);
    slat.position.set(0, seatH, i * footL * 0.27);
    slat.castShadow = true;
    group.add(slat);
  }
  const backGeo = new THREE.BoxGeometry(footW * 0.95, 0.32, 0.04);
  const back = new THREE.Mesh(backGeo, woodMat);
  back.position.set(0, seatH + 0.18, -footL * 0.3);
  back.castShadow = true;
  group.add(back);
  const postGeo = new THREE.BoxGeometry(0.04, 0.34, 0.04);
  for (const xs of [-1, 1]) {
    const post = new THREE.Mesh(postGeo, darkMat);
    post.position.set(xs * footW * 0.4, seatH + 0.17, -footL * 0.3);
    post.castShadow = true;
    group.add(post);
  }
  return group;
}

// Picnic table: square top on 4 legs with benches on two sides.
function _picnicTable(footW, footL /* , totalH */) {
  const group = new THREE.Group();
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x9a7a4a, roughness: 0.85 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x6a4e2c, roughness: 0.85 });
  const tableH = 0.55;
  const benchH = 0.32;
  const tableW = footW * 0.7;
  const tableL = footL * 0.85;
  const slatGeo = new THREE.BoxGeometry(tableW, 0.03, tableL / 4 - 0.015);
  for (let i = 0; i < 4; i++) {
    const slat = new THREE.Mesh(slatGeo, woodMat);
    slat.position.set(0, tableH, (i - 1.5) * (tableL / 4));
    slat.castShadow = true;
    group.add(slat);
  }
  const legGeo = new THREE.BoxGeometry(0.05, tableH, 0.05);
  for (const xs of [-1, 1]) for (const zs of [-1, 1]) {
    const leg = new THREE.Mesh(legGeo, darkMat);
    leg.position.set(xs * tableW * 0.45, tableH / 2, zs * tableL * 0.42);
    leg.castShadow = true;
    group.add(leg);
  }
  const benchGeo = new THREE.BoxGeometry(tableW * 1.05, 0.04, 0.18);
  for (const zs of [-1, 1]) {
    const bench = new THREE.Mesh(benchGeo, woodMat);
    bench.position.set(0, benchH, zs * (tableL * 0.5 + 0.08));
    bench.castShadow = true;
    group.add(bench);
    for (const xs of [-1, 1]) {
      const bLeg = new THREE.Mesh(new THREE.BoxGeometry(0.04, benchH, 0.04), darkMat);
      bLeg.position.set(xs * tableW * 0.4, benchH / 2, zs * (tableL * 0.5 + 0.08));
      bLeg.castShadow = true;
      group.add(bLeg);
    }
  }
  return group;
}

// Fountain: circular basin with central pedestal and upper tier.
function _fountain(footW, footL /* , totalH */) {
  const group = new THREE.Group();
  const stoneMat = new THREE.MeshStandardMaterial({ color: 0x9a9488, roughness: 0.9 });
  const stoneDark = new THREE.MeshStandardMaterial({ color: 0x7a7468, roughness: 0.9 });
  const waterMat = new THREE.MeshStandardMaterial({
    color: 0x3a80b8, roughness: 0.2, metalness: 0.1, transparent: true, opacity: 0.75,
  });
  const r = Math.min(footW, footL) * 0.45;
  const basin = new THREE.Mesh(new THREE.CylinderGeometry(r, r * 0.95, 0.3, 20), stoneMat);
  basin.position.y = 0.15;
  basin.castShadow = true;
  group.add(basin);
  const recess = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.85, r * 0.82, 0.08, 20), stoneDark);
  recess.position.y = 0.3;
  group.add(recess);
  const water = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.82, r * 0.82, 0.02, 20), waterMat);
  water.position.y = 0.3;
  group.add(water);
  const ped = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.2, r * 0.26, 0.6, 10), stoneMat);
  ped.position.y = 0.6;
  ped.castShadow = true;
  group.add(ped);
  const upper = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.45, r * 0.3, 0.15, 14), stoneMat);
  upper.position.y = 0.95;
  upper.castShadow = true;
  group.add(upper);
  const fin = new THREE.Mesh(new THREE.SphereGeometry(r * 0.11, 10, 8), stoneDark);
  fin.position.y = 1.1;
  group.add(fin);
  return group;
}

// Statue: simple humanoid silhouette on a pedestal.
function _statue(footW, footL /* , totalH */) {
  const group = new THREE.Group();
  const stoneMat = new THREE.MeshStandardMaterial({ color: 0xb0aca2, roughness: 0.95 });
  const stoneDark = new THREE.MeshStandardMaterial({ color: 0x807c72, roughness: 0.95 });
  const pedW = Math.min(footW, footL) * 0.55;
  const pedH = 0.5;
  const ped = new THREE.Mesh(new THREE.BoxGeometry(pedW, pedH, pedW), stoneDark);
  ped.position.y = pedH / 2;
  ped.castShadow = true;
  group.add(ped);
  const cap = new THREE.Mesh(new THREE.BoxGeometry(pedW * 1.15, 0.05, pedW * 1.15), stoneMat);
  cap.position.y = pedH + 0.025;
  group.add(cap);
  const body = new THREE.Mesh(new THREE.CylinderGeometry(pedW * 0.22, pedW * 0.32, 0.7, 10), stoneMat);
  body.position.y = pedH + 0.4;
  body.castShadow = true;
  group.add(body);
  const head = new THREE.Mesh(new THREE.SphereGeometry(pedW * 0.22, 12, 10), stoneMat);
  head.position.y = pedH + 0.87;
  head.castShadow = true;
  group.add(head);
  const armGeo = new THREE.CylinderGeometry(pedW * 0.08, pedW * 0.08, 0.4, 6);
  for (const xs of [-1, 1]) {
    const arm = new THREE.Mesh(armGeo, stoneMat);
    arm.position.set(xs * pedW * 0.28, pedH + 0.45, 0);
    arm.rotation.z = xs * 0.22;
    arm.castShadow = true;
    group.add(arm);
  }
  return group;
}

// --- Bins & signs --------------------------------------------------------

function _binBase(bodyHex, lidHex, hatchHex, hingeHex) {
  const group = new THREE.Group();
  const h = 0.80;
  const topR = 0.19;
  const botR = 0.15;
  const mkMat = (hex) => new THREE.MeshStandardMaterial({ color: hex, roughness: 0.85, metalness: 0.02 });

  const body = new THREE.Mesh(new THREE.CylinderGeometry(topR, botR, h, 16), mkMat(bodyHex));
  body.position.y = h / 2;
  body.castShadow = true;
  group.add(body);

  const lid = new THREE.Mesh(
    new THREE.SphereGeometry(topR * 1.08, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2),
    mkMat(lidHex),
  );
  lid.position.y = h;
  lid.castShadow = true;
  group.add(lid);

  const hinge = new THREE.Mesh(
    new THREE.CylinderGeometry(topR * 1.04, topR * 1.04, 0.025, 16),
    mkMat(hingeHex),
  );
  hinge.position.y = h - 0.015;
  group.add(hinge);

  const hatchW = 0.17;
  const hatchH = 0.22;
  const hatchD = 0.015;
  const hatchY = h * 0.42;
  const rAtHatch = botR + (topR - botR) * (hatchY / h);
  const hatch = new THREE.Mesh(new THREE.BoxGeometry(hatchW, hatchH, hatchD), mkMat(hatchHex));
  hatch.position.set(0, hatchY, rAtHatch + hatchD / 2 - 0.003);
  group.add(hatch);

  return group;
}

function _trashCan(/* footW, footL, totalH */) {
  return _binBase(0x2d7a3e, 0x256433, 0x225c2f, 0x163d1f);
}

function _recyclingBin(/* footW, footL, totalH */) {
  return _binBase(0x2a5d9e, 0x224c82, 0x1f4676, 0x152e4f);
}

function _boardSign(postMat, boardMat, postH, boardW, boardH, boardD, faceTexName) {
  const group = new THREE.Group();
  const post = new THREE.Mesh(new THREE.BoxGeometry(0.06, postH, 0.06), postMat);
  post.position.y = postH / 2;
  post.castShadow = true;
  group.add(post);
  const board = new THREE.Mesh(new THREE.BoxGeometry(boardW, boardH, boardD), boardMat);
  board.position.y = postH + boardH / 2 - 0.05;
  board.castShadow = true;
  group.add(board);
  const tex = loadFaceTex(faceTexName);
  if (tex) {
    const faceMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6 });
    const faceGeo = new THREE.PlaneGeometry(boardW * 0.9, boardH * 0.88);
    for (const zs of [1, -1]) {
      const face = new THREE.Mesh(faceGeo, faceMat);
      face.position.set(0, postH + boardH / 2 - 0.05, zs * (boardD / 2 + 0.001));
      if (zs < 0) face.rotation.y = Math.PI;
      group.add(face);
    }
  }
  return group;
}

function _infoSign(/* footW, footL, totalH */) {
  const postMat = new THREE.MeshStandardMaterial({ color: 0x6a4e2c, roughness: 0.85 });
  const boardMat = new THREE.MeshStandardMaterial({ color: 0x28507c, roughness: 0.7 });
  return _boardSign(postMat, boardMat, 1.2, 0.55, 0.4, 0.04, 'info_sign_face');
}

function _directionSign(/* footW, footL, totalH */) {
  const postMat = new THREE.MeshStandardMaterial({ color: 0x4e4e4e, roughness: 0.5, metalness: 0.5 });
  const boardMat = new THREE.MeshStandardMaterial({ color: 0x2e7840, roughness: 0.7 });
  // Thin metal pole swapped in (cylinder feels nicer but using box helper keeps code shared)
  const group = _boardSign(postMat, boardMat, 1.1, 0.55, 0.22, 0.03, 'direction_sign_face');
  return group;
}

function _flagpole(_footW, _footL, totalH) {
  const group = new THREE.Group();
  const poleMat = new THREE.MeshStandardMaterial({ color: 0xd0d0d0, roughness: 0.3, metalness: 0.8 });
  const baseMat = new THREE.MeshStandardMaterial({ color: 0x4a4a4a, roughness: 0.8 });
  const finialMat = new THREE.MeshStandardMaterial({ color: 0xc8a84a, roughness: 0.3, metalness: 0.9 });
  // Honor data-driven height (subH * SUB). Default to 6m if unspecified.
  const poleH = Math.max((totalH ?? 6) - 0.1, 1);
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 0.06, 12), baseMat);
  base.position.y = 0.03;
  base.castShadow = true;
  group.add(base);
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.035, poleH, 8), poleMat);
  pole.position.y = poleH / 2 + 0.06;
  pole.castShadow = true;
  group.add(pole);
  const fin = new THREE.Mesh(new THREE.SphereGeometry(0.05, 12, 10), finialMat);
  fin.position.y = poleH + 0.09;
  group.add(fin);
  const flagTex = loadFaceTex('flag');
  if (flagTex) {
    const flagMat = new THREE.MeshStandardMaterial({
      map: flagTex, roughness: 0.8, side: THREE.DoubleSide,
    });
    // Flag scales with pole — ~30% of pole height, 1.7:1 aspect ratio.
    const flagH = Math.max(poleH * 0.3, 0.6);
    const flagW = flagH * 1.7;
    const flag = new THREE.Mesh(new THREE.PlaneGeometry(flagW, flagH), flagMat);
    flag.position.set(flagW / 2 + 0.025, poleH - flagH / 2 + 0.04, 0);
    group.add(flag);
  }
  return group;
}

// --- Site utilities + security ------------------------------------------

function _siteMat(color, { metalness = 0.05, roughness = 0.72, emissive = 0x000000 } = {}) {
  return new THREE.MeshStandardMaterial({ color, metalness, roughness, emissive });
}

function _siteBox(group, size, pos, material, rotation = null) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(size[0], size[1], size[2]), material);
  mesh.position.set(pos[0], pos[1], pos[2]);
  if (rotation) mesh.rotation.set(rotation[0] || 0, rotation[1] || 0, rotation[2] || 0);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);
  return mesh;
}

function _siteCylinder(group, radiusTop, radiusBottom, height, pos, material, axis = 'y', segments = 12) {
  const mesh = new THREE.Mesh(
    new THREE.CylinderGeometry(radiusTop, radiusBottom, height, segments),
    material,
  );
  mesh.position.set(pos[0], pos[1], pos[2]);
  if (axis === 'x') mesh.rotation.z = Math.PI / 2;
  else if (axis === 'z') mesh.rotation.x = Math.PI / 2;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);
  return mesh;
}

function _siteSphere(group, radius, pos, material, scale = null) {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 16, 12), material);
  mesh.position.set(pos[0], pos[1], pos[2]);
  if (scale) mesh.scale.set(scale[0], scale[1], scale[2]);
  mesh.castShadow = true;
  group.add(mesh);
  return mesh;
}

function _siteBeam(group, from, to, radius, material, segments = 8) {
  const a = new THREE.Vector3(from[0], from[1], from[2]);
  const b = new THREE.Vector3(to[0], to[1], to[2]);
  const delta = b.clone().sub(a);
  const length = delta.length();
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, length, segments), material);
  mesh.position.copy(a.add(b).multiplyScalar(0.5));
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), delta.normalize());
  mesh.castShadow = true;
  group.add(mesh);
  return mesh;
}

function _propaneTank(footW, footL, totalH) {
  const group = new THREE.Group();
  const tankMat = _siteMat(0xe8e8df, { metalness: 0.42, roughness: 0.38 });
  const dark = _siteMat(0x343a3f, { metalness: 0.65, roughness: 0.42 });
  const concrete = _siteMat(0x8a8b86, { roughness: 0.95 });
  const pipe = _siteMat(0xc7b445, { metalness: 0.55, roughness: 0.38 });
  const tankLength = footW * 0.74;
  const radius = Math.min(footL * 0.32, totalH * 0.23);
  const tankY = Math.max(radius + 0.34, totalH * 0.44);

  _siteBox(group, [footW * 0.9, 0.12, footL * 0.82], [0, 0.06, 0], concrete);
  for (const x of [-tankLength * 0.28, tankLength * 0.28]) {
    _siteBox(group, [0.22, tankY - radius, radius * 1.5], [x, (tankY - radius) / 2 + 0.12, 0], dark);
    _siteBox(group, [0.5, 0.13, radius * 1.8], [x, 0.19, 0], dark);
  }
  _siteCylinder(group, radius, radius, tankLength, [0, tankY, 0], tankMat, 'x', 20);
  _siteSphere(group, radius, [-tankLength / 2, tankY, 0], tankMat, [0.45, 1, 1]);
  _siteSphere(group, radius, [tankLength / 2, tankY, 0], tankMat, [0.45, 1, 1]);
  _siteCylinder(group, 0.055, 0.055, 0.32, [0.45, tankY + radius + 0.16, 0], pipe);
  _siteBox(group, [0.3, 0.11, 0.12], [0.45, tankY + radius + 0.34, 0], pipe);
  _siteCylinder(group, 0.06, 0.06, 0.18, [-tankLength * 0.32, tankY + radius + 0.09, 0], dark);
  return group;
}

export function buildUtilityPoleModel(footW, _footL, totalH) {
  const group = new THREE.Group();
  const wood = _siteMat(0x75512f, { roughness: 0.92 });
  const metal = _siteMat(0x667078, { metalness: 0.72, roughness: 0.42 });
  const ceramic = _siteMat(0xd7e0e4, { roughness: 0.24 });
  const poleH = totalH * 0.94;
  const armW = Math.max(footW * 2.6, 1.25);
  _siteCylinder(group, 0.075, 0.12, poleH, [0, poleH / 2, 0], wood, 'y', 10);
  _siteBox(group, [armW, 0.11, 0.13], [0, poleH * 0.82, 0], wood);
  _siteBox(group, [armW * 0.68, 0.09, 0.11], [0, poleH * 0.68, 0], wood);
  for (const y of [poleH * 0.82, poleH * 0.68]) {
    for (const x of [-armW * 0.35, armW * 0.35]) {
      _siteCylinder(group, 0.045, 0.055, 0.18, [x, y + 0.14, 0], ceramic, 'y', 10);
      _siteSphere(group, 0.055, [x, y + 0.24, 0], metal);
    }
  }
  // Pole-mount transformer plate. The service box's own inlet lands directly
  // on this shallow mount, just below the lower crossarm.
  const tapY = UTILITY_POLE_HV_TAP_MOUNT.y;
  _siteBox(group, [0.16, 0.16, 0.03], [0, tapY, 0.085], metal);
  _siteCylinder(group, 0.04, 0.04, 0.04, [0, tapY, 0.12], ceramic, 'z', 10);
  return group;
}

function _utilityPole2WayModel(_footW, _footL, totalH) {
  const group = new THREE.Group();
  const wood = _siteMat(0x75512f, { roughness: 0.92 });
  const metal = _siteMat(0x667078, { metalness: 0.72, roughness: 0.42 });
  const ceramic = _siteMat(0xd7e0e4, { roughness: 0.24 });
  const poleH = totalH * 0.94;
  const armEnd = 0.91;
  _siteCylinder(group, 0.075, 0.12, poleH, [0, poleH / 2, 0], wood, 'y', 10);

  // The two short arms are literally the positive-side half of the full wood
  // pole's two crossarms. Their terminal caps match the authored presentation
  // anchors at 6.4064 m and 5.3536 m.
  for (const y of [poleH * 0.82, poleH * 0.68]) {
    _siteBox(group, [armEnd + 0.08, 0.10, 0.12],
      [(armEnd - 0.08) / 2, y, 0], wood);
    _siteCylinder(group, 0.045, 0.055, 0.18,
      [armEnd, y + 0.14, 0], ceramic, 'y', 10);
    _siteSphere(group, 0.055, [armEnd, y + 0.24, 0], metal);
  }

  const tapY = UTILITY_POLE_HV_TAP_MOUNT.y;
  _siteBox(group, [0.16, 0.16, 0.03], [0, tapY, 0.085], metal);
  _siteCylinder(group, 0.04, 0.04, 0.04, [0, tapY, 0.12], ceramic, 'z', 10);
  return group;
}

export function buildTransmissionTowerModel(footW, footL, totalH) {
  const group = new THREE.Group();
  const steel = _siteMat(0x707980, { metalness: 0.82, roughness: 0.38 });
  const darkSteel = _siteMat(0x41494f, { metalness: 0.86, roughness: 0.34 });
  const concrete = _siteMat(0x858985, { roughness: 0.94 });
  const ceramic = _siteMat(0xd8e0e2, { roughness: 0.24 });
  const towerH = totalH * 0.93;
  const baseX = footW * 0.40;
  const baseZ = footL * 0.40;
  const topX = footW * 0.09;
  const topZ = footL * 0.09;
  const legRadius = 0.055;
  const braceRadius = 0.026;

  const corner = (sx, sz, t) => [
    sx * (baseX + (topX - baseX) * t),
    0.22 + towerH * t,
    sz * (baseZ + (topZ - baseZ) * t),
  ];

  // Four flared lattice legs on individual concrete footings.
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      _siteBox(group, [0.48, 0.22, 0.48], [sx * baseX, 0.11, sz * baseZ], concrete);
      _siteBeam(group, corner(sx, sz, 0), corner(sx, sz, 1), legRadius, darkSteel, 7);
    }
  }

  // Horizontal rings and crossed diagonals turn the tapered frame into a
  // readable steel lattice instead of a four-legged pylon silhouette.
  const levels = [0, 0.18, 0.37, 0.57, 0.75, 0.89, 1];
  for (let index = 0; index < levels.length; index++) {
    const t = levels[index];
    const points = [corner(-1, -1, t), corner(1, -1, t), corner(1, 1, t), corner(-1, 1, t)];
    for (let side = 0; side < 4; side++) {
      _siteBeam(group, points[side], points[(side + 1) % 4], braceRadius, steel, 6);
    }
    if (index === levels.length - 1) continue;
    const nextT = levels[index + 1];
    // X braces on all four faces, alternating over every vertical bay.
    for (const zSign of [-1, 1]) {
      _siteBeam(group, corner(-1, zSign, t), corner(1, zSign, nextT), braceRadius, steel, 6);
      _siteBeam(group, corner(1, zSign, t), corner(-1, zSign, nextT), braceRadius, steel, 6);
    }
    for (const xSign of [-1, 1]) {
      _siteBeam(group, corner(xSign, -1, t), corner(xSign, 1, nextT), braceRadius, steel, 6);
      _siteBeam(group, corner(xSign, 1, t), corner(xSign, -1, nextT), braceRadius, steel, 6);
    }
  }

  // Three broad conductor tiers, stepped inward toward the peak like the
  // reference tower. Triangular underslung braces support each crossarm.
  const armTiers = [
    { t: 0.62, width: footW * 1.18 },
    { t: 0.78, width: footW * 1.00 },
    { t: 0.92, width: footW * 0.82 },
  ];
  for (const { t, width } of armTiers) {
    const y = 0.22 + towerH * t;
    const half = width / 2;
    _siteBeam(group, [-half, y, 0], [half, y, 0], 0.052, darkSteel, 7);
    _siteBeam(group, [-half, y, 0], [-topX, y - 0.75, 0], 0.034, steel, 6);
    _siteBeam(group, [half, y, 0], [topX, y - 0.75, 0], 0.034, steel, 6);
    for (const x of [-half, half]) {
      // A short chain of ceramic sheds hangs the conductor below each arm.
      _siteBeam(group, [x, y, 0], [x, y - 0.68, 0], 0.028, darkSteel, 6);
      for (let shed = 0; shed < 4; shed++) {
        _siteCylinder(group, 0.09, 0.09, 0.035,
          [x, y - 0.15 - shed * 0.14, 0], ceramic, 'y', 10);
      }
      _siteSphere(group, 0.065, [x, y - 0.72, 0], darkSteel);
    }
  }

  // Peaked earth-wire mast above the phase-conductor arms.
  _siteBeam(group, [-topX, towerH + 0.22, 0], [0, totalH, 0], 0.035, darkSteel, 6);
  _siteBeam(group, [topX, towerH + 0.22, 0], [0, totalH, 0], 0.035, darkSteel, 6);
  return group;
}

function _overheadPowerSpan(footW, footL, totalH) {
  const group = new THREE.Group();
  const wood = _siteMat(0x6d4a2c, { roughness: 0.94 });
  const wire = _siteMat(0x171a1c, { metalness: 0.6, roughness: 0.5 });
  const ceramic = _siteMat(0xcbd8dd, { roughness: 0.28 });
  const poleH = totalH * 0.9;
  const poleX = footW * 0.46;
  const armW = Math.max(footL * 1.45, 1.1);
  const wireZ = [-armW * 0.34, 0, armW * 0.34];

  for (const x of [-poleX, poleX]) {
    _siteCylinder(group, 0.07, 0.12, poleH, [x, poleH / 2, 0], wood, 'y', 10);
    _siteBox(group, [0.12, 0.12, armW], [x, poleH * 0.82, 0], wood);
    for (const z of wireZ) {
      _siteCylinder(group, 0.04, 0.05, 0.17, [x, poleH * 0.82 + 0.14, z], ceramic, 'y', 8);
    }
  }
  for (const z of wireZ) {
    _siteBeam(group, [-poleX, poleH * 0.82 + 0.24, z], [poleX, poleH * 0.82 + 0.24, z], 0.018, wire, 6);
  }
  _siteBeam(group, [-poleX, poleH * 0.56, 0], [poleX, poleH * 0.56, 0], 0.014, wire, 6);
  return group;
}

function _outdoorPipeRack(footW, footL, totalH) {
  const group = new THREE.Group();
  const steel = _siteMat(0x606b72, { metalness: 0.7, roughness: 0.46 });
  const pad = _siteMat(0x858681, { roughness: 0.96 });
  const pipeMats = [
    _siteMat(0x2d79a7, { metalness: 0.35, roughness: 0.45 }),
    _siteMat(0xb18a35, { metalness: 0.35, roughness: 0.45 }),
    _siteMat(0x8d4940, { metalness: 0.35, roughness: 0.45 }),
    _siteMat(0x4d8a58, { metalness: 0.35, roughness: 0.45 }),
  ];
  const rackH = totalH * 0.78;
  _siteBox(group, [footW * 0.96, 0.1, footL * 0.92], [0, 0.05, 0], pad);
  for (const x of [-footW * 0.4, 0, footW * 0.4]) {
    for (const z of [-footL * 0.34, footL * 0.34]) {
      _siteBox(group, [0.1, rackH, 0.1], [x, rackH / 2 + 0.1, z], steel);
    }
    for (const y of [rackH * 0.48, rackH]) {
      _siteBox(group, [0.13, 0.1, footL * 0.86], [x, y, 0], steel);
    }
  }
  const runs = [
    [-footL * 0.27, rackH * 0.42],
    [footL * 0.27, rackH * 0.42],
    [-footL * 0.27, rackH * 0.9],
    [footL * 0.27, rackH * 0.9],
  ];
  runs.forEach(([z, y], i) => {
    _siteCylinder(group, 0.075, 0.075, footW * 0.9, [0, y, z], pipeMats[i], 'x', 10);
  });
  return group;
}

function _backupGenerator(footW, footL, totalH) {
  const group = new THREE.Group();
  const shell = _siteMat(0x596b53, { metalness: 0.45, roughness: 0.52 });
  const dark = _siteMat(0x252b2e, { metalness: 0.62, roughness: 0.46 });
  const pad = _siteMat(0x858681, { roughness: 0.96 });
  const warning = _siteMat(0xd9b43b, { metalness: 0.25, roughness: 0.52 });
  const bodyW = footW * 0.82;
  const bodyL = footL * 0.78;
  const bodyH = totalH * 0.68;
  _siteBox(group, [footW * 0.94, 0.12, footL * 0.92], [0, 0.06, 0], pad);
  _siteBox(group, [bodyW, bodyH, bodyL], [0, bodyH / 2 + 0.12, 0], shell);
  _siteBox(group, [0.05, bodyH * 0.72, bodyL * 0.72], [-bodyW / 2 - 0.028, bodyH * 0.52, 0], dark);
  for (let i = -3; i <= 3; i++) {
    _siteBox(group, [0.025, bodyH * 0.52, 0.035], [-bodyW / 2 - 0.058, bodyH * 0.52, i * bodyL * 0.085], shell);
  }
  _siteBox(group, [bodyW * 0.34, bodyH * 0.72, 0.035], [bodyW * 0.16, bodyH * 0.52, -bodyL / 2 - 0.02], dark);
  _siteBox(group, [bodyW * 0.1, bodyH * 0.18, 0.04], [bodyW * 0.16, bodyH * 0.58, -bodyL / 2 - 0.045], warning);
  _siteCylinder(group, 0.075, 0.085, totalH * 0.3, [bodyW * 0.28, bodyH + totalH * 0.15, 0], dark, 'y', 10);
  _siteCylinder(group, 0.11, 0.075, 0.12, [bodyW * 0.28, bodyH + totalH * 0.31, 0], dark, 'y', 10);
  return group;
}

function _guardTower(footW, footL, totalH) {
  const group = new THREE.Group();
  const steel = _siteMat(0x59646b, { metalness: 0.65, roughness: 0.46 });
  const cabin = _siteMat(0x697a76, { metalness: 0.28, roughness: 0.62 });
  const glass = _siteMat(0x477c91, { metalness: 0.2, roughness: 0.18, emissive: 0x071820 });
  const roof = _siteMat(0x31383c, { metalness: 0.48, roughness: 0.5 });
  const concrete = _siteMat(0x878883, { roughness: 0.96 });
  const deckY = totalH * 0.67;
  const legX = footW * 0.34;
  const legZ = footL * 0.34;

  _siteBox(group, [footW * 0.92, 0.12, footL * 0.92], [0, 0.06, 0], concrete);
  for (const x of [-legX, legX]) {
    for (const z of [-legZ, legZ]) {
      _siteBox(group, [0.13, deckY, 0.13], [x, deckY / 2 + 0.12, z], steel);
    }
  }
  for (const z of [-legZ, legZ]) {
    _siteBeam(group, [-legX, 0.3, z], [legX, deckY - 0.15, z], 0.045, steel);
    _siteBeam(group, [legX, 0.3, z], [-legX, deckY - 0.15, z], 0.045, steel);
  }
  _siteBox(group, [footW * 0.9, 0.18, footL * 0.9], [0, deckY, 0], steel);

  const cabinW = footW * 0.62;
  const cabinL = footL * 0.62;
  const cabinH = totalH * 0.22;
  _siteBox(group, [cabinW, cabinH, cabinL], [0, deckY + cabinH / 2 + 0.12, 0], cabin);
  const windowY = deckY + cabinH * 0.62;
  _siteBox(group, [cabinW * 0.72, cabinH * 0.45, 0.035], [0, windowY, -cabinL / 2 - 0.02], glass);
  _siteBox(group, [cabinW * 0.72, cabinH * 0.45, 0.035], [0, windowY, cabinL / 2 + 0.02], glass);
  _siteBox(group, [0.035, cabinH * 0.45, cabinL * 0.72], [-cabinW / 2 - 0.02, windowY, 0], glass);
  _siteBox(group, [0.035, cabinH * 0.45, cabinL * 0.72], [cabinW / 2 + 0.02, windowY, 0], glass);
  const roofMesh = new THREE.Mesh(new THREE.ConeGeometry(Math.max(cabinW, cabinL) * 0.72, totalH * 0.07, 4), roof);
  roofMesh.position.y = deckY + cabinH + totalH * 0.055;
  roofMesh.rotation.y = Math.PI / 4;
  roofMesh.castShadow = true;
  group.add(roofMesh);

  const railY = deckY + 0.65;
  for (const z of [-footL * 0.43, footL * 0.43]) {
    _siteBeam(group, [-footW * 0.42, railY, z], [footW * 0.42, railY, z], 0.025, steel, 6);
  }
  for (const x of [-footW * 0.43, footW * 0.43]) {
    _siteBeam(group, [x, railY, -footL * 0.42], [x, railY, footL * 0.42], 0.025, steel, 6);
  }
  const ladderX = footW * 0.42;
  for (const z of [-0.18, 0.18]) {
    _siteBeam(group, [ladderX, 0.15, z], [ladderX, deckY, z], 0.025, steel, 6);
  }
  for (let y = 0.45; y < deckY; y += 0.42) {
    _siteBeam(group, [ladderX, y, -0.18], [ladderX, y, 0.18], 0.018, steel, 6);
  }
  return group;
}

function _securityGatehouse(footW, footL, totalH) {
  const group = new THREE.Group();
  const wall = _siteMat(0xd0d2cc, { roughness: 0.72 });
  const trim = _siteMat(0x3e4b51, { metalness: 0.48, roughness: 0.5 });
  const glass = _siteMat(0x4c8298, { metalness: 0.18, roughness: 0.2, emissive: 0x07161d });
  const pad = _siteMat(0x878883, { roughness: 0.96 });
  const arm = _siteMat(0xe7d8b2, { roughness: 0.55 });
  const bodyW = footW * 0.58;
  const bodyL = footL * 0.72;
  const bodyH = totalH * 0.66;
  _siteBox(group, [footW * 0.94, 0.1, footL * 0.92], [0, 0.05, 0], pad);
  _siteBox(group, [bodyW, bodyH, bodyL], [-footW * 0.12, bodyH / 2 + 0.1, 0], wall);
  _siteBox(group, [bodyW * 0.78, bodyH * 0.45, 0.035], [-footW * 0.12, bodyH * 0.64, -bodyL / 2 - 0.02], glass);
  _siteBox(group, [0.035, bodyH * 0.45, bodyL * 0.65], [-footW * 0.12 + bodyW / 2 + 0.02, bodyH * 0.64, 0], glass);
  _siteBox(group, [bodyW * 1.26, 0.16, bodyL * 1.18], [-footW * 0.12, bodyH + 0.18, 0], trim);
  _siteBox(group, [bodyW * 0.28, bodyH * 0.7, 0.045], [-footW * 0.12 - bodyW * 0.2, bodyH * 0.42, bodyL / 2 + 0.025], trim);
  const pivotX = footW * 0.37;
  _siteBox(group, [0.26, 0.8, 0.3], [pivotX, 0.5, footL * 0.24], trim);
  _siteBox(group, [footW * 0.55, 0.1, 0.12], [pivotX + footW * 0.26, 0.92, footL * 0.24], arm, [0, 0, 0.08]);
  for (let i = 0; i < 4; i++) {
    _siteBox(group, [0.24, 0.105, 0.125], [pivotX + 0.22 + i * 0.34, 0.92 + i * 0.027, footL * 0.24 - 0.002], _siteMat(0xd45a43));
  }
  return group;
}

function _securityCameraMast(_footW, _footL, totalH) {
  const group = new THREE.Group();
  const steel = _siteMat(0x566169, { metalness: 0.72, roughness: 0.42 });
  const housing = _siteMat(0xd5d8d4, { metalness: 0.28, roughness: 0.52 });
  const lens = _siteMat(0x10171b, { metalness: 0.3, roughness: 0.16, emissive: 0x061018 });
  const poleH = totalH * 0.84;
  _siteCylinder(group, 0.2, 0.24, 0.12, [0, 0.06, 0], steel, 'y', 12);
  _siteCylinder(group, 0.045, 0.075, poleH, [0, poleH / 2 + 0.12, 0], steel, 'y', 10);
  _siteCylinder(group, 0.14, 0.14, 0.16, [0, poleH + 0.18, 0], steel, 'y', 10);
  const cameras = [
    [0.28, poleH + 0.22, 0, 0],
    [-0.14, poleH + 0.32, 0.24, Math.PI * 2 / 3],
    [-0.14, poleH + 0.32, -0.24, -Math.PI * 2 / 3],
  ];
  for (const [x, y, z, yaw] of cameras) {
    const camera = new THREE.Group();
    _siteBox(camera, [0.38, 0.18, 0.2], [0, 0, 0], housing);
    _siteCylinder(camera, 0.055, 0.055, 0.04, [0.2, 0, 0], lens, 'x', 12);
    camera.position.set(x, y, z);
    camera.rotation.y = yaw;
    group.add(camera);
  }
  return group;
}

function _vehicleBarrier(footW, footL, totalH) {
  const group = new THREE.Group();
  const concrete = _siteMat(0xa6a49b, { roughness: 0.96 });
  const stripe = _siteMat(0xd87932, { roughness: 0.68 });
  const lowerH = totalH * 0.48;
  const upperH = totalH * 0.42;
  _siteBox(group, [footW * 0.96, lowerH, footL * 0.88], [0, lowerH / 2, 0], concrete);
  _siteBox(group, [footW * 0.84, upperH, footL * 0.46], [0, lowerH + upperH / 2, 0], concrete);
  for (let x = -footW * 0.34; x <= footW * 0.34; x += footW * 0.17) {
    _siteBox(group, [footW * 0.08, totalH * 0.22, 0.025], [x, lowerH * 0.56, -footL * 0.45], stripe, [0, 0, 0.32]);
  }
  return group;
}

function _securityBollard(_footW, _footL, totalH) {
  const group = new THREE.Group();
  const yellow = _siteMat(0xd6a62f, { metalness: 0.42, roughness: 0.48 });
  const dark = _siteMat(0x252a2d, { metalness: 0.62, roughness: 0.42 });
  const h = totalH * 0.84;
  _siteCylinder(group, 0.14, 0.18, 0.12, [0, 0.06, 0], dark, 'y', 12);
  _siteCylinder(group, 0.1, 0.12, h, [0, h / 2 + 0.12, 0], yellow, 'y', 12);
  _siteCylinder(group, 0.105, 0.105, 0.08, [0, h * 0.5 + 0.12, 0], dark, 'y', 12);
  _siteSphere(group, 0.105, [0, h + 0.12, 0], yellow, [1, 0.45, 1]);
  return group;
}

const ITEM_BUILDERS = {
  parkBench:     _parkBench,
  picnicTable:   _picnicTable,
  fountain:      _fountain,
  statue:        _statue,
  trashCan:      _trashCan,
  recyclingBin:  _recyclingBin,
  infoSign:      _infoSign,
  directionSign: _directionSign,
  flagpole:      _flagpole,
  propaneTank:   _propaneTank,
  utilityPole2Way: _utilityPole2WayModel,
  utilityPole:   buildUtilityPoleModel,
  transmissionTower: buildTransmissionTowerModel,
  overheadPowerSpan: _overheadPowerSpan,
  outdoorPipeRack: _outdoorPipeRack,
  backupGenerator: _backupGenerator,
  guardTower: _guardTower,
  securityGatehouse: _securityGatehouse,
  securityCameraMast: _securityCameraMast,
  vehicleBarrier: _vehicleBarrier,
  securityBollard: _securityBollard,
};

export function hasDedicatedDecorationGeometry(typeId) {
  return Boolean(
    LIGHTING_DEFS_BY_ID[typeId]
    || TREE_BUILDERS[typeId]
    || _isFlowerBedType(typeId)
    || ITEM_BUILDERS[typeId]
    || hasHangingGeometry(typeId)
    || typeId === 'shrub'
  );
}

function _defaultBox(footW, footL, totalH) {
  const group = new THREE.Group();
  const geo = new THREE.BoxGeometry(footW * 0.6, totalH * 0.6, footL * 0.6);
  const mat = new THREE.MeshStandardMaterial({ color: 0x888888, roughness: 0.7 });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = totalH * 0.3;
  mesh.castShadow = true;
  group.add(mesh);
  return group;
}

// --- Module-level dispatch (shared by DecorationBuilder and thumbnail) ---

// Ordered to match the `variants` array in decorations.raw.js entries so
// the variant index from the palette flyout indexes directly into this list.
const FLOWER_BED_VARIANTS = [
  _wildflowers,  // 0 — Wildflowers
  _roseBed,      // 1 — Roses
  _daisyBed,     // 2 — Daisies
  _tulipBed,     // 3 — Tulips
  _sunflowerBed, // 4 — Sunflowers
  _lavenderBed,  // 5 — Lavender
];

function _isFlowerBedType(typeId) {
  return typeId === 'flowerBed' || typeId === 'largeFlowerBed' || typeId === 'longFlowerBed';
}

export function buildDecorationGroup(typeId, category, footW, footL, totalH, variant = 0, seed = 0, dir = 0) {
  // Routed on the def actually carrying a `light` block (LIGHTING_DEFS_BY_ID
  // only contains ids that do), not on `category === 'lighting'` — the
  // mounted fixtures (wallSconce, bulkheadLight, ceilingPanel, highBay) are
  // moving to a different palette category, and category is UI grouping,
  // not a structural signal. `def.light != null` is what the def validator
  // already keys on.
  const lightDef = LIGHTING_DEFS_BY_ID[typeId];
  if (lightDef) return buildLightFixture(lightDef, { dir });
  const hanging = buildHanging(typeId, footW, footL, totalH);
  if (hanging) return hanging;
  if (TREE_BUILDERS[typeId]) {
    return TREE_BUILDERS[typeId](footW, footL, totalH, treeVisualSeed(typeId, seed));
  }
  if (_isFlowerBedType(typeId)) {
    const builder = FLOWER_BED_VARIANTS[variant ?? 0] || FLOWER_BED_VARIANTS[0];
    return builder(footW, footL, totalH);
  }
  if (ITEM_BUILDERS[typeId]) return ITEM_BUILDERS[typeId](footW, footL, totalH);
  if (category === 'treesPlants') {
    if (totalH > 1.5) return _oakTree(footW, footL, totalH, seed);
  }
  if (typeId === 'shrub') {
    return _shrub(footW, footL, totalH, treeVisualSeed(typeId, seed));
  }
  if (category === 'treesPlants') {
    return _shrub(footW, footL, totalH, treeVisualSeed(typeId, seed));
  }
  return _defaultBox(footW, footL, totalH);
}

function _isBatchablePlant(typeId) {
  return !!TREE_BUILDERS[typeId] || typeId === 'shrub';
}

function _geometrySignature(geometry) {
  const attrs = Object.entries(geometry.attributes || {})
    .map(([name, attr]) => `${name}:${attr.itemSize}:${attr.normalized ? 1 : 0}:${attr.array?.constructor?.name || ''}`)
    .sort()
    .join(',');
  return `${geometry.getIndex?.() ? 'indexed' : 'plain'}|${attrs}`;
}

function _materialSignature(material, geometry) {
  const map = material?.map;
  return [
    _geometrySignature(geometry),
    material?.type || 'Material',
    map?.uuid || 'no-map',
    material?.roughness ?? '', material?.metalness ?? '',
    material?.side ?? '', material?.transparent ? 1 : 0,
    material?.opacity ?? 1, material?.alphaTest ?? 0,
    material?.flatShading ? 1 : 0,
  ].join('|');
}

function _geometryWithBakedColor(geometry, material) {
  const copy = geometry.clone();
  const count = copy.getAttribute('position').count;
  const color = material?.color || new THREE.Color(0xffffff);
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    colors[i * 3] = color.r;
    colors[i * 3 + 1] = color.g;
    colors[i * 3 + 2] = color.b;
  }
  copy.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return copy;
}

function _batchMaterial(source) {
  const material = source.clone();
  if (material.color) material.color.setHex(0xffffff);
  material.vertexColors = true;
  return material;
}

/**
 * Placement transform for one snapshot decoration. Geometry is authored
 * unrotated (geoW × geoL along +X/+Z) and the whole group is spun by rotY, so
 * the centering extents swap on dir 1/3 to match Placeable.footprintCells.
 * Pure and exported so tests can pin it without a THREE global.
 * @param {{col?:number,row?:number,subCol?:number,subRow?:number,subW?:number,subL?:number,subH?:number,dir?:number}} dec
 */
export function decorationPlacement(dec) {
  const dir = dec.dir || 0;
  const swap = dir === 1 || dir === 3;
  const geoW = (dec.subW ?? 4) * SUB;
  const geoL = (dec.subL ?? 4) * SUB;
  const footW = swap ? geoL : geoW;
  const footL = swap ? geoW : geoL;
  return {
    geoW,
    geoL,
    totalH: (dec.subH ?? 4) * SUB,
    footW,
    footL,
    x: (dec.col ?? 0) * 2 + (dec.subCol ?? 0) * SUB + footW / 2,
    z: (dec.row ?? 0) * 2 + (dec.subRow ?? 0) * SUB + footL / 2,
    rotY: -dir * (Math.PI / 2),
    seed: decorationSeed(dec.col ?? 0, dec.row ?? 0, dec.subCol ?? 0, dec.subRow ?? 0),
  };
}

/**
 * Final placement yaw for a lighting fixture. Ground decorations normally
 * take a deterministic random yaw from their seed for visual variety (see
 * _oakTree above) — but a cone-shaped ground fixture (floodLight) is AIMED
 * by `dir`, and stacking random yaw on top of an aim silently destroys it,
 * because the whole point of rotating at placement is to point the beam
 * somewhere specific. So: cone fixtures opt out entirely and use `rotY`
 * (the dir-derived aim) unchanged; point fixtures may keep the jitter.
 * Pure and exported so tests can pin the opt-out without a THREE global.
 */
export function lightingYaw(def, rotY, seed) {
  if (def?.mount !== 'ground' || isAimedFixture(def)) return rotY;
  return rotY + _prng(seed)() * Math.PI * 2;
}

const FAR_DECORATION_COLORS = Object.freeze({
  dark: 0x30383d,
  metal: 0x8b969c,
  wood: 0x856446,
  concrete: 0x8e9494,
  light: 0xf1d27a,
  water: 0x4f9eb3,
  security: 0xd8a52a,
});

/** Explicit facility-scale policy for every non-tree decoration definition. */
export function decorationFarPresentation(typeId) {
  if (_isBatchablePlant(typeId)) return 'plant-silhouette';
  const def = LIGHTING_DEFS_BY_ID[typeId] || DECORATIONS_RAW[typeId];
  if (!def) return 'hidden';
  if (def.category === 'hangings') return 'hidden';
  if (def.mount === 'wall' || def.mount === 'overhead' || def.mount === 'surface') return 'hidden';
  if (/trashCan|recyclingBin|bollardLight|floorLamp|arcFloorLamp|torchiere/i.test(typeId)) {
    return 'hidden';
  }
  return 'silhouette';
}

function _farDecorationGeometry(def) {
  const id = def.id || '';
  const width = Math.max(0.25, (def.subW ?? 2) * SUB);
  const height = Math.max(0.25, (def.subH ?? 2) * SUB);
  const depth = Math.max(0.25, (def.subL ?? 2) * SUB);
  const accent = def.spriteColor || def.color || 0x748087;
  const parts = [];
  const roles = [];
  const add = (role, geometry, x, y, z, color) => {
    geometry.translate(x, y, z);
    parts.push({ geometry, color: new THREE.Color(color) });
    roles.push(role);
  };
  const box = (role, w, h, d, x, y, z, color = accent) =>
    add(role, new THREE.BoxGeometry(w, h, d), x, y, z, color);
  const cylinder = (role, radius, length, axis, x, y, z, color = accent) => {
    const geometry = new THREE.CylinderGeometry(radius, radius, length, 7);
    if (axis === 'x') geometry.rotateZ(Math.PI / 2);
    if (axis === 'z') geometry.rotateX(Math.PI / 2);
    add(role, geometry, x, y, z, color);
  };
  let kind = 'grounds-object';

  if (/utilityPole|transmissionTower|guardTower|CameraMast|flagpole|MastLight|lamppost/i.test(id)) {
    kind = /Tower|tower/i.test(id) ? 'tower' : 'pole';
    const shaftH = height * 0.92;
    cylinder('shaft', Math.max(0.055, width * 0.07), shaftH, 'y',
      0, shaftH * 0.5, 0, FAR_DECORATION_COLORS.dark);
    box('crossarm', Math.max(width * 0.76, 0.38), 0.08, 0.10,
      0, shaftH * 0.80, 0, FAR_DECORATION_COLORS.metal);
    if (/light|lamppost/i.test(id)) {
      box('lamp', Math.max(0.18, width * 0.32), 0.11, Math.max(0.18, depth * 0.32),
        0, shaftH, 0, FAR_DECORATION_COLORS.light);
    } else {
      box('accent', Math.max(width * 0.34, 0.18), 0.08, 0.12,
        0, shaftH * 0.94, 0, FAR_DECORATION_COLORS.security);
    }
  } else if (/overheadPowerSpan/i.test(id)) {
    kind = 'power-span';
    const poleX = width * 0.46;
    const armW = Math.max(depth * 1.45, 1.1);
    const wireZs = [-armW * 0.34, 0, armW * 0.34];
    for (const x of [-poleX, poleX]) {
      cylinder('pole', Math.max(0.06, depth * 0.06), height * 0.90, 'y',
        x, height * 0.45, 0, FAR_DECORATION_COLORS.dark);
      box('crossarm', 0.12, 0.12, armW,
        x, height * 0.82, 0, FAR_DECORATION_COLORS.metal);
      for (const z of wireZs) {
        cylinder('insulator', 0.04, 0.17, 'y',
          x, height * 0.84, z, FAR_DECORATION_COLORS.metal);
      }
    }
    for (const z of wireZs) {
      cylinder('wire', 0.025, poleX * 2, 'x',
        0, height * 0.72, z, FAR_DECORATION_COLORS.dark);
    }
  } else if (/Tank/i.test(id)) {
    kind = 'utility-tank';
    cylinder('tank', Math.min(height * 0.34, depth * 0.38), width * 0.78, 'x',
      0, height * 0.48, 0, accent);
    for (const x of [-width * 0.25, width * 0.25]) {
      box('stand', 0.10, height * 0.30, depth * 0.44,
        x, height * 0.15, 0, FAR_DECORATION_COLORS.dark);
    }
  } else if (/PipeRack/i.test(id)) {
    kind = 'outdoor-pipe-rack';
    for (const x of [-width * 0.38, width * 0.38]) {
      box('stand', 0.10, height * 0.72, depth * 0.66,
        x, height * 0.36, 0, FAR_DECORATION_COLORS.dark);
    }
    for (const z of [-depth * 0.22, 0, depth * 0.22]) {
      cylinder('pipe', 0.075, width * 0.82, 'x',
        0, height * 0.64, z, z === 0 ? accent : FAR_DECORATION_COLORS.metal);
    }
  } else if (/Generator|Gatehouse/i.test(id)) {
    kind = /Gatehouse/i.test(id) ? 'gatehouse' : 'generator';
    box('body', width * 0.84, height * 0.76, depth * 0.80,
      0, height * 0.38, 0, accent);
    box('front', width * 0.48, height * 0.34, 0.07,
      0, height * 0.42, depth * 0.42, FAR_DECORATION_COLORS.dark);
    box('accent', width * 0.30, 0.08, 0.08,
      0, height * 0.60, depth * 0.46, FAR_DECORATION_COLORS.security);
  } else if (/Barrier|Bollard/i.test(id)) {
    kind = 'security-barrier';
    for (const x of [-width * 0.36, width * 0.36]) {
      box('post', 0.11, height * 0.82, 0.11,
        x, height * 0.41, 0, FAR_DECORATION_COLORS.dark);
    }
    box('barrier', width * 0.82, 0.12, depth * 0.24,
      0, height * 0.62, 0, FAR_DECORATION_COLORS.security);
  } else if (/Bench|Table/i.test(id)) {
    kind = /Bench/i.test(id) ? 'outdoor-bench' : 'picnic-table';
    box('surface', width * 0.88, 0.12, depth * 0.72,
      0, height * 0.58, 0, FAR_DECORATION_COLORS.wood);
    for (const x of [-width * 0.30, width * 0.30]) {
      box('stand', 0.10, height * 0.58, depth * 0.56,
        x, height * 0.29, 0, FAR_DECORATION_COLORS.dark);
    }
    if (/Bench/i.test(id)) {
      box('back', width * 0.84, height * 0.34, 0.10,
        0, height * 0.78, depth * 0.28, FAR_DECORATION_COLORS.wood);
    }
  } else if (/Fountain/i.test(id)) {
    kind = 'fountain';
    cylinder('basin', width * 0.40, height * 0.18, 'y',
      0, height * 0.09, 0, FAR_DECORATION_COLORS.concrete);
    cylinder('water', width * 0.06, height * 0.58, 'y',
      0, height * 0.47, 0, FAR_DECORATION_COLORS.water);
  } else if (/Statue/i.test(id)) {
    kind = 'statue';
    box('plinth', width * 0.70, height * 0.30, depth * 0.70,
      0, height * 0.15, 0, FAR_DECORATION_COLORS.concrete);
    cylinder('figure', width * 0.20, height * 0.62, 'y',
      0, height * 0.61, 0, accent);
  } else if (/Sign/i.test(id)) {
    kind = 'sign';
    box('post', 0.09, height * 0.62, 0.09,
      0, height * 0.31, 0, FAR_DECORATION_COLORS.dark);
    box('sign', width * 0.82, height * 0.36, Math.max(0.07, depth * 0.18),
      0, height * 0.76, 0, accent);
  } else if (/floodLight/i.test(id)) {
    kind = 'flood-light';
    box('stand', 0.09, height * 0.70, 0.09,
      0, height * 0.35, 0, FAR_DECORATION_COLORS.dark);
    box('lamp', width * 0.64, height * 0.22, depth * 0.42,
      0, height * 0.79, 0, FAR_DECORATION_COLORS.light);
  } else {
    box('body', width * 0.80, height * 0.76, depth * 0.76,
      0, height * 0.38, 0, accent);
    box('accent', width * 0.54, Math.max(0.06, height * 0.08), depth * 0.80,
      0, height * 0.58, 0, FAR_DECORATION_COLORS.dark);
  }

  const positions = [];
  const normals = [];
  const colors = [];
  for (const part of parts) {
    const geometry = part.geometry.index ? part.geometry.toNonIndexed() : part.geometry;
    const position = geometry.attributes.position;
    const normal = geometry.attributes.normal;
    for (const value of position.array) positions.push(value);
    for (const value of normal.array) normals.push(value);
    for (let index = 0; index < position.count; index++) {
      colors.push(part.color.r, part.color.g, part.color.b);
    }
    if (geometry !== part.geometry) geometry.dispose();
    part.geometry.dispose();
  }
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  merged.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  merged.userData.farSilhouetteKind = kind;
  merged.userData.farPartRoles = [...new Set(roles)];
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

function _decorationFarRole(child, material) {
  const name = child.name || '';
  if (child.userData?.role === 'glow' || /lamp|light|glow|screen/i.test(name)) return 'glow';
  if (/wire|cable|conductor/i.test(name)) return 'metal';
  if (/trunk|wood|bench|table/i.test(name)) return 'surface';
  if (/post|pole|frame|stand|brace|rail|leg/i.test(name)) return 'frame';
  if ((material?.metalness ?? 0) > 0.45) return 'metal';
  return child.userData?.role || 'body';
}

/** Export the largest original meshes from an already-built decoration. */
function _authoredFarDecorationGeometry(def, source) {
  if (!source?.traverse) return null;
  source.updateMatrixWorld(true);
  const inverseRoot = source.matrixWorld.clone().invert();
  const parts = [];
  source.traverse(child => {
    if (!child.isMesh || !child.geometry?.attributes?.position) return;
    const material = Array.isArray(child.material) ? child.material[0] : child.material;
    // Keep the bed's authored colour pattern and positions in a single
    // merged draw. Individual stems and leaves are subpixel at this scale.
    const group = child.userData.lodGroup;
    if (group === 'stems') return;
    const local = inverseRoot.clone().multiply(child.matrixWorld);
    const role = _decorationFarRole(child, material);
    if (group === 'blooms') {
      const matrix = new THREE.Matrix4();
      for (const pose of child.userData.bloomPoses) {
        matrix.fromArray(pose);
        const color = material.color.clone();
        parts.push({
          geometry: new THREE.OctahedronGeometry(1.35).applyMatrix4(matrix.premultiply(local)),
          role, color, name: role, groupKey: group,
        });
      }
      return;
    }
    const geometry = child.geometry.clone().applyMatrix4(local);
    parts.push({
      geometry,
      material: group === 'foliage' || group === 'planter' ? null : child.material,
      color: group === 'foliage' ? 0x447738 : group === 'planter' ? 0xa8967d : material?.color?.clone?.()
        || new THREE.Color(def.spriteColor || def.color || 0x748087),
      role,
      name: child.name || role,
      groupKey: child.userData?.lodGroup,
      importance: child.userData?.lodImportance
        ?? (role === 'glow' ? 1.35 : 1),
    });
  });
  const geometry = buildAuthoredGeometryLod(parts, {
    footprintArea: Math.max(0.25, (def.subW ?? 2) * SUB)
      * Math.max(0.25, (def.subL ?? 2) * SUB),
    sourcePartCount: parts.length,
    requiredGroupKeys: _isFlowerBedType(def.id) ? ['planter', 'foliage', 'blooms'] : [],
  });
  for (const part of parts) part.geometry.dispose?.();
  return geometry;
}

// --- Public builder class -----------------------------------------------

export class DecorationBuilder {
  constructor() {
    /** @type {THREE.Group[]} */
    this._groups = [];
    /** Placeable id → group, for hover/demolish/move mesh lookups. @type {Map<string, THREE.Group>} */
    this._groupsById = new Map();
    /** Ordinary (non-batched-plant) placeable id → rendered group. */
    this._ordinaryGroupsById = new Map();
    /** Ordinary placeable id → structural snapshot signature. */
    this._ordinarySignaturesById = new Map();
    /** Compatibility-only groups for old/test snapshot records without IDs. */
    this._anonymousGroups = [];
    /** Lighting fixtures built by the last `build()` call, for lighting systems to
     * enumerate without re-scanning every decoration.
     * @type {Array<{id: string|number, def: object, group: THREE.Group, indoors: boolean}>} */
    this._lightingFixtures = [];
    /** Fixture placeable id → canonical lighting registry record. */
    this._fixturesById = new Map();
    this._anonymousFixtures = [];
    /** Material-compatible BatchedMeshes used by trees and shrubs. */
    this._plantBatches = [];
    /** Low-poly InstancedMeshes used in distant large-world views. */
    this._farPlantBatches = [];
    /** Type-batched silhouettes for non-plant grounds and fixture objects. */
    this._farOrdinaryBatches = [];
    this._farOrdinarySource = null;
    this._farOrdinarySignature = null;
    this._builtFarOrdinarySignature = null;
    this._farOrdinaryMaterial = null;
    /** IDs represented by the current shared plant batches. */
    this._plantIds = new Set();
    this._plantSignature = null;
    /** Small reusable silhouette library: species × visual variant. */
    this._plantPrototypes = new Map();
    /** Immutable render parts derived once from each retained prototype. */
    this._plantPrototypeParts = new WeakMap();
    this._plantColoredGeometries = new Set();
    /** Material programs survive forest batch replacement and land growth. */
    this._plantBatchMaterials = new Map();
    this._farPlantMaterials = new Map();
    this._batchStats = {
      plantCount: 0, batchCount: 0, chunkCount: 0,
      partCount: 0, geometryCount: 0, prototypeCount: 0, farBatchCount: 0,
      nearTriangleCount: 0, farTriangleCount: 0,
    };
    this._showDetail = true;
  }

  /** The rendered group for a placeable id, or null. Mirrors ComponentBuilder's _meshMap lookup. */
  getGroup(id) {
    return this._groupsById.get(id) || null;
  }

  /** Lighting fixtures placed by the last `build()` call. */
  getLightingFixtures() {
    return this._lightingFixtures;
  }

  getBatchStats() {
    return { ...this._batchStats };
  }

  resolveBatchHit(hit) {
    if (!hit?.object?.userData?.batchedPlants
        && !hit?.object?.userData?.batchedDecorations) return null;
    const index = hit.object.userData.batchedDecorations
      ? mergedFarInstanceIndex(hit)
      : (hit.batchId ?? hit.instanceId);
    if (!Number.isInteger(index)) return null;
    const nodeId = hit.object.userData.batchNodeIds?.[index] ?? null;
    return {
      nodeId,
      rootObj: nodeId != null ? (this.getGroup(nodeId) || hit.object) : hit.object,
    };
  }

  /**
   * Build a single decoration group from type + footprint dims (world units).
   */
  _buildOne(typeId, category, footW, footL, totalH, variant = 0, seed = 0, dir = 0) {
    return buildDecorationGroup(typeId, category, footW, footL, totalH, variant, seed, dir);
  }

  /**
   * Create a ghost preview for placement. Looks up footprint from defs.
   * `pos` is the hovered {col,row,subCol,subRow,dir}; when supplied the ghost
   * is seeded from that cell so the previewed silhouette is the one `build`
   * will produce there. Without it the ghost falls back to seed 0 (nominal
   * form), which is a DIFFERENT tree than gets placed. `pos.dir` also drives
   * a floodLight's aim, so the ghost turns as the player rotates it.
   * Geometry is authored unrotated — the caller applies rotY.
   */
  _createGhost(typeId, placeable, variant = 0, pos = null) {
    const raw = DECORATIONS_RAW[typeId] || LIGHTING_DEFS_BY_ID[typeId];
    if (!raw) return null;
    const sw = raw.subW ?? 4;
    const sl = raw.subL ?? 4;
    const sh = raw.subH ?? 4;
    const seed = pos
      ? decorationSeed(pos.col ?? 0, pos.row ?? 0, pos.subCol ?? 0, pos.subRow ?? 0)
      : 0;
    return this._buildOne(typeId, raw.category, sw * SUB, sl * SUB, sh * SUB, variant, seed, pos?.dir ?? 0);
  }

  _addOrdinaryDecoration(dec, parentGroup) {
    const p = decorationPlacement(dec);
    // Keyed on the def carrying a `light` block, not `dec.category` —
    // category is palette grouping and is being reshuffled independently
    // of which defs are actually light fixtures.
    const lightDef = LIGHTING_DEFS_BY_ID[dec.type] || null;
    const def = lightDef || DECORATIONS_RAW[dec.type] || null;
    const group = this._buildOne(
      dec.type, dec.category, p.geoW, p.geoL, p.totalH, dec.variant ?? 0, p.seed, dec.dir ?? 0,
    );
    group.userData ||= {};
    group.userData.nodeId = dec.id ?? null;
    group.userData.ordinaryDecoration = true;

    // Ground fixtures sit on the floor. Wall/overhead fixture geometry is
    // authored around its mounting point, so lift that origin to the
    // definition's mount height even though all fixtures still share the
    // ordinary decoration placement store.
    const floorY = (dec.y ?? 0) + (dec.placeY || 0) * SUB;
    const groupY = def?.mount === 'wall'
      ? fixtureMountY(def, floorY)
      : lightDef?.mount === 'overhead' && Number.isFinite(dec.overheadMountY)
        ? dec.overheadMountY
        : lightDef
          ? fixtureMountY(def, floorY)
          : floorY;
    const wallPose = def?.mount === 'wall' ? wallFixturePose(dec.wallMount) : null;
    group.position.set(wallPose?.x ?? p.x, groupY, wallPose?.z ?? p.z);
    group.rotation.y = wallPose?.yaw
      ?? (lightDef ? lightingYaw(lightDef, p.rotY, p.seed) : p.rotY);
    if (lightDef) {
      const fixture = {
        id: dec.id,
        def: lightDef,
        group,
        floorY,
        indoors: dec.indoors === true,
      };
      if (dec.id != null) this._fixturesById.set(dec.id, fixture);
      else this._anonymousFixtures.push(fixture);
    }

    parentGroup.add(group);
    if (dec.id != null) {
      this._ordinaryGroupsById.set(dec.id, group);
      this._groupsById.set(dec.id, group);
    } else this._anonymousGroups.push(group);
    return group;
  }

  _disposeFarOrdinaryBatches() {
    for (const mesh of this._farOrdinaryBatches) {
      mesh.parent?.remove(mesh);
      mesh.dispose?.();
      mesh.geometry?.dispose?.();
    }
    this._farOrdinaryBatches = [];
    this._builtFarOrdinarySignature = null;
  }

  _queueFarOrdinaryBatches(ordinary, parentGroup) {
    const signature = contentKey(ordinary || []);
    this._farOrdinarySource = { ordinary: ordinary || [], parentGroup };
    this._farOrdinarySignature = signature;
    if (this._builtFarOrdinarySignature
        && this._builtFarOrdinarySignature !== signature) {
      this._disposeFarOrdinaryBatches();
    }
    if (!this._showDetail) this._rebuildFarOrdinaryBatches();
  }

  _rebuildFarOrdinaryBatches() {
    if (!this._farOrdinarySource) return;
    if (this._builtFarOrdinarySignature === this._farOrdinarySignature) {
      for (const mesh of this._farOrdinaryBatches) mesh.visible = !this._showDetail;
      return;
    }
    this._disposeFarOrdinaryBatches();
    const { ordinary, parentGroup } = this._farOrdinarySource;
    const buckets = new Map();
    for (const dec of ordinary) {
      if (decorationFarPresentation(dec.type) !== 'silhouette') continue;
      const def = LIGHTING_DEFS_BY_ID[dec.type] || DECORATIONS_RAW[dec.type];
      if (!def) continue;
      const key = _isFlowerBedType(dec.type) ? dec.type + ':' + (dec.variant ?? 0) : dec.type;
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = { def, entries: [] };
        buckets.set(key, bucket);
      }
      bucket.entries.push(dec);
    }

    const position = new THREE.Vector3();
    const rotation = new THREE.Quaternion();
    const scale = new THREE.Vector3(1, 1, 1);
    const matrix = new THREE.Matrix4();
    const yAxis = new THREE.Vector3(0, 1, 0);
    const presentations = [];
    for (const { def, entries } of buckets.values()) {
      const type = def.id;
      const source = entries[0]?.id != null
        ? this._ordinaryGroupsById.get(entries[0].id)
        : null;
      const geometry = _authoredFarDecorationGeometry(def, source)
        || _farDecorationGeometry(def);
      this._farOrdinaryMaterial ??= new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        roughness: 0.72,
        metalness: 0.12,
      });
      this._farOrdinaryMaterial.userData.sharedFarMaterial = true;
      const metadata = {
        type,
        farSilhouetteKind: geometry.userData.farSilhouetteKind,
        farPartRoles: geometry.userData.farPartRoles,
        farPartCount: geometry.userData.farPartCount || 1,
        farPrimitiveCount: geometry.userData.farPrimitiveCount
          || geometry.userData.farPartCount || 1,
        farSourcePartCount: geometry.userData.farSourcePartCount || 1,
        farSelectedPartNames: geometry.userData.farSelectedPartNames || [],
        farSelectedGroupNames: geometry.userData.farSelectedGroupNames || [],
        localBounds: geometry.boundingBox?.clone?.() || null,
        vertexCount: geometry.attributes.position.count,
        hasVertexColors: !!geometry.attributes.color,
      };
      for (const dec of entries) {
        const p = decorationPlacement(dec);
        const floorY = (dec.y ?? 0) + (dec.placeY || 0) * SUB;
        position.set(p.x, floorY, p.z);
        rotation.setFromAxisAngle(yAxis,
          LIGHTING_DEFS_BY_ID[type] ? lightingYaw(def, p.rotY, p.seed) : p.rotY);
        matrix.compose(position, rotation, scale);
        presentations.push({
          geometry,
          matrix: matrix.clone(),
          dec,
          metadata,
          layout: farGeometryLayoutKey(geometry),
        });
      }
    }

    const byLayout = new Map();
    for (const entry of presentations) {
      let batchEntries = byLayout.get(entry.layout);
      if (!batchEntries) {
        batchEntries = [];
        byLayout.set(entry.layout, batchEntries);
      }
      batchEntries.push(entry);
    }
    for (const [layout, batchEntries] of byLayout) {
      const built = createFarMergedMesh(batchEntries, this._farOrdinaryMaterial);
      if (!built) continue;
      const { mesh, instanceIds } = built;
      mesh.name = `decoration-far-batch-${this._farOrdinaryBatches.length}`;
      mesh.visible = !this._showDetail;
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      mesh.userData.batchedDecorations = true;
      mesh.userData.lod = 'decoration-far';
      mesh.userData.batchNodeIds = [];
      mesh.userData.types = [];
      mesh.userData.farMetadata = [];
      mesh.userData.farMetadataByType = {};
      mesh.userData.farMatrices = [];
      mesh.userData.geometryLayout = layout;
      for (let index = 0; index < batchEntries.length; index++) {
        const entry = batchEntries[index];
        const batchId = instanceIds[index];
        mesh.userData.batchNodeIds[batchId] = entry.dec.id ?? null;
        mesh.userData.types[batchId] = entry.dec.type;
        mesh.userData.farMetadata[batchId] = entry.metadata;
        mesh.userData.farMetadataByType[entry.dec.type] = entry.metadata;
        mesh.userData.farMatrices[batchId] = entry.matrix.clone();
      }
      parentGroup.add(mesh);
      this._farOrdinaryBatches.push(mesh);
    }
    for (const geometry of new Set(presentations.map(entry => entry.geometry))) {
      geometry.dispose?.();
    }
    this._builtFarOrdinarySignature = this._farOrdinarySignature;
  }

  _disposeOrdinaryDecoration(id, parentGroup) {
    const group = this._ordinaryGroupsById.get(id);
    if (!group) return;
    parentGroup.remove(group);
    group.traverse(child => {
      if (child.geometry) child.geometry.dispose();
      if (child.material) child.material.dispose();
    });
    this._ordinaryGroupsById.delete(id);
    this._ordinarySignaturesById.delete(id);
    this._fixturesById.delete(id);
    this._groupsById.delete(id);
  }

  _disposePlantBatches(parentGroup) {
    for (const batch of this._plantBatches) {
      parentGroup.remove(batch);
      batch.dispose?.();
    }
    for (const mesh of this._farPlantBatches) {
      parentGroup.remove(mesh);
      mesh.dispose?.();
      mesh.geometry?.dispose?.();
    }
    this._plantBatches = [];
    this._farPlantBatches = [];
    for (const id of this._plantIds) this._groupsById.delete(id);
    this._plantIds.clear();
    this._plantSignature = null;
    this._batchStats = {
      plantCount: 0, batchCount: 0, chunkCount: 0, partCount: 0,
      geometryCount: 0, prototypeCount: this._plantPrototypes.size, farBatchCount: 0,
      nearTriangleCount: 0, farTriangleCount: 0,
    };
  }

  _syncPublicCollections({ lightingChanged = false } = {}) {
    this._groups = [...this._groupsById.values(), ...this._anonymousGroups];
    if (lightingChanged) {
      this._lightingFixtures = [...this._fixturesById.values(), ...this._anonymousFixtures];
    }
  }

  _plantPrototype(dec, p) {
    const visualSeed = treeVisualSeed(dec.type, p.seed);
    const key = [dec.type, p.geoW, p.geoL, p.totalH, visualSeed].join('|');
    let prototype = this._plantPrototypes.get(key);
    if (prototype) return prototype;
    prototype = TREE_BUILDERS[dec.type]
      ? TREE_BUILDERS[dec.type](p.geoW, p.geoL, p.totalH, visualSeed)
      : _shrub(p.geoW, p.geoL, p.totalH, visualSeed);
    prototype.updateMatrixWorld(true);
    this._plantPrototypes.set(key, prototype);
    return prototype;
  }

  _plantBatchMaterial(signature, source) {
    let material = this._plantBatchMaterials.get(signature);
    if (!material) {
      material = _batchMaterial(source);
      this._plantBatchMaterials.set(signature, material);
    }
    return material;
  }

  _farPlantMaterial(kind) {
    let material = this._farPlantMaterials.get(kind);
    if (!material) {
      material = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.92,
        metalness: 0,
      });
      this._farPlantMaterials.set(kind, material);
    }
    return material;
  }

  _partsForPlantPrototype(prototype) {
    let parts = this._plantPrototypeParts.get(prototype);
    if (parts) return parts;
    parts = [];
    prototype.updateMatrixWorld(true);
    prototype.traverse((child) => {
      if (!child.isMesh || !child.geometry || !child.material) return;
      const sourceMaterial = Array.isArray(child.material) ? child.material[0] : child.material;
      if (!sourceMaterial) return;
      const geometry = _geometryWithBakedColor(child.geometry, sourceMaterial);
      this._plantColoredGeometries.add(geometry);
      parts.push({
        geometry,
        material: sourceMaterial,
        materialSignature: _materialSignature(sourceMaterial, geometry),
        matrix: child.matrixWorld.clone(),
        castShadow: child.castShadow,
        receiveShadow: child.receiveShadow,
        triangleCount: (child.geometry.index?.count
          || child.geometry.attributes?.position?.count || 0) / 3,
      });
    });
    this._plantPrototypeParts.set(prototype, parts);
    return parts;
  }

  _buildPlantBatches(plants, parentGroup, { append = false } = {}) {
    if (!plants.length) return;
    const buckets = new Map();
    const placementMatrix = new THREE.Matrix4();
    const worldMatrix = new THREE.Matrix4();
    const rotation = new THREE.Quaternion();
    const unitScale = new THREE.Vector3(1, 1, 1);
    let partCount = append ? this._batchStats.partCount : 0;
    let geometryCount = append ? this._batchStats.geometryCount : 0;
    let nearTriangleCount = append ? this._batchStats.nearTriangleCount : 0;

    for (const dec of plants) {
      const p = decorationPlacement(dec);
      const chunkCol = Math.floor((dec.col ?? 0) / PLANT_BATCH_CHUNK_TILES);
      const chunkRow = Math.floor((dec.row ?? 0) / PLANT_BATCH_CHUNK_TILES);
      const chunkKey = `${chunkCol},${chunkRow}`;
      const floorY = (dec.y ?? 0) + (dec.placeY || 0) * SUB;
      const root = new THREE.Group();
      root.position.set(p.x, floorY, p.z);
      root.rotation.y = p.rotY;
      root.userData.nodeId = dec.id ?? null;
      root.userData.batchedPlantRoot = true;
      root.userData.outlineBounds = {
        width: p.geoW, height: p.totalH, depth: p.geoL,
      };
      this._groups.push(root);
      if (dec.id != null) {
        this._groupsById.set(dec.id, root);
        this._plantIds.add(dec.id);
      } else this._anonymousGroups.push(root);

      rotation.setFromAxisAngle(new THREE.Vector3(0, 1, 0), p.rotY);
      placementMatrix.compose(root.position, rotation, unitScale);
      const prototype = this._plantPrototype(dec, p);
      for (const part of this._partsForPlantPrototype(prototype)) {
        const { geometry, materialSignature } = part;
        const signature = `${chunkKey}|${materialSignature}`;
        let bucket = buckets.get(signature);
        if (!bucket) {
          bucket = {
            material: this._plantBatchMaterial(materialSignature, part.material), entries: [],
            chunkCol, chunkRow,
          };
          buckets.set(signature, bucket);
        }
        bucket.entries.push({
          geometry,
          matrix: worldMatrix.multiplyMatrices(placementMatrix, part.matrix).clone(),
          nodeId: dec.id ?? null,
          castShadow: part.castShadow,
          receiveShadow: part.receiveShadow,
        });
        partCount++;
        nearTriangleCount += part.triangleCount;
      }
    }

    for (const bucket of buckets.values()) {
      const entries = bucket.entries;
      // A bounded tree silhouette is repeated across many placements. Store
      // each prototype part once per material/spatial batch, then point every
      // matching instance at that geometry ID. Adding the geometry once per
      // entry made Minor Lab reserve 9,218 geometry copies for 9,218 parts,
      // despite having only 123 source prototypes.
      const geometries = [...new Set(entries.map(entry => entry.geometry))];
      const maxVertices = geometries.reduce(
        (sum, geometry) => sum + geometry.getAttribute('position').count, 0);
      const maxIndices = geometries.reduce(
        (sum, geometry) => sum + (geometry.getIndex()?.count || 0), 0);
      const batch = new THREE.BatchedMesh(
        entries.length,
        maxVertices,
        Math.max(maxIndices, maxVertices),
        bucket.material,
      );
      batch.name = 'batched-trees-plants';
      batch.visible = this._showDetail;
      batch.castShadow = entries.some(e => e.castShadow);
      batch.receiveShadow = entries.some(e => e.receiveShadow);
      batch.userData.batchedPlants = true;
      batch.userData.lod = 'plant-near';
      batch.userData.plantChunk = { col: bucket.chunkCol, row: bucket.chunkRow };
      batch.userData.batchNodeIds = [];
      const geometryIds = new Map();
      for (const geometry of geometries) {
        geometryIds.set(geometry, batch.addGeometry(geometry));
      }
      for (const entry of entries) {
        const batchId = batch.addInstance(geometryIds.get(entry.geometry));
        batch.setMatrixAt(batchId, entry.matrix);
        batch.userData.batchNodeIds[batchId] = entry.nodeId;
      }
      batch.computeBoundingBox();
      batch.computeBoundingSphere();
      parentGroup.add(batch);
      this._plantBatches.push(batch);
      geometryCount += geometries.length;
    }

    const farStats = this._buildFarPlantBatches(plants, parentGroup);
    const allChunks = new Set([
      ...this._plantBatches.map(batch => {
        const chunk = batch.userData.plantChunk;
        return `${chunk.col},${chunk.row}`;
      }),
      ...this._farPlantBatches.map(mesh => {
        const chunk = mesh.userData.plantChunk;
        return `${chunk.col},${chunk.row}`;
      }),
    ]);
    this._batchStats = {
      plantCount: (append ? this._batchStats.plantCount : 0) + plants.length,
      batchCount: this._plantBatches.length,
      chunkCount: allChunks.size,
      partCount,
      geometryCount,
      prototypeCount: this._plantPrototypes.size,
      farBatchCount: this._farPlantBatches.length,
      nearTriangleCount,
      farTriangleCount: (append ? this._batchStats.farTriangleCount : 0)
        + farStats.triangleCount,
    };
  }

  /**
   * Build a three-draws-per-chunk forest silhouette for distant views: one
   * trunk mesh plus deciduous and evergreen crowns. Authored near trees often
   * contain dozens of branch/canopy meshes each; these proxies retain height,
   * footprint, species color, picking identity, and spatial frustum culling
   * while dropping both their triangle load and all distant shadow casters.
   */
  _buildFarPlantBatches(plants, parentGroup) {
    const chunks = new Map();
    const rotation = new THREE.Quaternion();
    const matrix = new THREE.Matrix4();
    const yAxis = new THREE.Vector3(0, 1, 0);
    const position = new THREE.Vector3();
    const scale = new THREE.Vector3();

    for (const dec of plants) {
      const p = decorationPlacement(dec);
      const chunkCol = Math.floor((dec.col ?? 0) / PLANT_BATCH_CHUNK_TILES);
      const chunkRow = Math.floor((dec.row ?? 0) / PLANT_BATCH_CHUNK_TILES);
      const key = `${chunkCol},${chunkRow}`;
      let chunk = chunks.get(key);
      if (!chunk) {
        chunk = { chunkCol, chunkRow, trunk: [], deciduous: [], evergreen: [] };
        chunks.set(key, chunk);
      }
      const floorY = (dec.y ?? 0) + (dec.placeY || 0) * SUB;
      const isShrub = dec.type === 'shrub';
      const isEvergreen = FAR_EVERGREEN_TYPES.has(dec.type);
      const crownKind = isEvergreen ? 'evergreen' : 'deciduous';
      // Keep the canopy broad at campus scale. Vary proportions by the
      // same stable tree seed as the close model, retaining one instance.
      const random = _prng(treeVisualSeed(dec.type, p.seed));
      const spread = isShrub ? 0.9 : (isEvergreen ? 1.1 : 1.35) * (0.88 + random() * 0.24);
      const crownWidth = Math.max(0.35, p.geoW * spread);
      const crownDepth = Math.max(0.35, p.geoL * spread);
      const crownHeight = Math.max(0.35, p.totalH * (isShrub ? 0.82 : (isEvergreen ? 0.78 : 0.56)) * (0.88 + random() * 0.24));
      const trunkHeight = isShrub ? 0 : Math.max(0.24, p.totalH * (isEvergreen ? 0.28 : 0.4));
      const trunkWidth = Math.max(0.08, Math.min(p.geoW, p.geoL) * 0.1);
      rotation.setFromAxisAngle(yAxis, p.rotY);

      if (!isShrub) {
        position.set(p.x, floorY + trunkHeight / 2, p.z);
        scale.set(trunkWidth, trunkHeight, trunkWidth);
        matrix.compose(position, rotation, scale);
        chunk.trunk.push({ id: dec.id ?? null, matrix: matrix.clone(), color: 0x765034 });
      }

      const crownY = isShrub
        ? floorY + crownHeight / 2
        : floorY + trunkHeight + crownHeight * (isEvergreen ? 0.42 : 0.48);
      position.set(p.x, crownY, p.z);
      scale.set(crownWidth, crownHeight, crownDepth);
      matrix.compose(position, rotation, scale);
      chunk[crownKind].push({
        id: dec.id ?? null,
        matrix: matrix.clone(),
        color: FAR_PLANT_COLORS[dec.type] ?? FAR_PLANT_COLORS.shrub,
      });
    }

    const geometries = {
      trunk: () => new THREE.CylinderGeometry(0.5, 0.72, 1, 5),
      deciduous: () => new THREE.SphereGeometry(0.5, 6, 4),
      evergreen: () => new THREE.ConeGeometry(0.5, 1, 6),
    };
    let triangleCount = 0;
    for (const chunk of chunks.values()) {
      for (const kind of ['trunk', 'deciduous', 'evergreen']) {
        const entries = chunk[kind];
        if (!entries.length) continue;
        const geometry = geometries[kind]();
        const material = this._farPlantMaterial(kind);
        const mesh = new THREE.InstancedMesh(geometry, material, entries.length);
        mesh.name = `plant-far-${kind}`;
        mesh.visible = !this._showDetail;
        mesh.castShadow = false;
        mesh.receiveShadow = true;
        mesh.userData.batchedPlants = true;
        mesh.userData.lod = 'plant-far';
        mesh.userData.plantChunk = { col: chunk.chunkCol, row: chunk.chunkRow };
        mesh.userData.batchNodeIds = [];
        for (let i = 0; i < entries.length; i++) {
          const entry = entries[i];
          mesh.setMatrixAt(i, entry.matrix);
          mesh.setColorAt(i, new THREE.Color(entry.color));
          mesh.userData.batchNodeIds[i] = entry.id;
        }
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        mesh.computeBoundingBox();
        mesh.computeBoundingSphere();
        parentGroup.add(mesh);
        this._farPlantBatches.push(mesh);
        triangleCount += ((geometry.index?.count
          || geometry.attributes?.position?.count || 0) / 3) * entries.length;
      }
    }
    return { triangleCount };
  }

  /** Swap authored objects for low-poly, shadow-free silhouettes at distance. */
  setDetailLevel(showDetail) {
    this._showDetail = !!showDetail;
    for (const batch of this._plantBatches) batch.visible = this._showDetail;
    for (const mesh of this._farPlantBatches) mesh.visible = !this._showDetail;
    for (const group of this._ordinaryGroupsById.values()) {
      group.visible = this._showDetail;
    }
    for (const group of this._anonymousGroups) {
      if (group.userData?.ordinaryDecoration) group.visible = this._showDetail;
    }
    if (!this._showDetail) this._rebuildFarOrdinaryBatches();
    for (const mesh of this._farOrdinaryBatches) mesh.visible = !this._showDetail;
  }

  /** Build dormant ordinary silhouettes during an idle startup slice. */
  prepareFarPresentation() {
    this._rebuildFarOrdinaryBatches();
    for (const mesh of this._farOrdinaryBatches) mesh.visible = !this._showDetail;
  }

  /**
   * Build decoration groups from snapshot data.
   * @param {Array} decorationData - Array of decoration objects from WorldSnapshot
   * @param {THREE.Group} parentGroup
   */
  build(decorationData, parentGroup, { changes = null } = {}) {
    if (!decorationData) {
      this.dispose(parentGroup);
      return { decorationsChanged: true, lightingChanged: true, plantsRebuilt: true };
    }
    const canBatch = typeof THREE !== 'undefined' && typeof THREE.BatchedMesh === 'function';
    const plants = canBatch ? decorationData.filter(dec => _isBatchablePlant(dec.type)) : [];
    const plantSet = new Set(plants);
    const ordinary = decorationData.filter(dec => !plantSet.has(dec));
    const byId = new Map(decorationData
      .filter(dec => dec.id != null)
      .map(dec => [dec.id, dec]));
    let decorationsChanged = false;
    let lightingChanged = false;
    let plantsRebuilt = false;

    // Stable IDs are a production snapshot contract, but a few pure builder
    // tests and old integrations still pass anonymous records. Keep their
    // historical full-build behavior instead of silently dropping geometry.
    if (decorationData.some(dec => dec.id == null)) {
      this.dispose(parentGroup);
      for (const dec of ordinary) this._addOrdinaryDecoration(dec, parentGroup);
      if (canBatch) this._buildPlantBatches(plants, parentGroup);
      this._plantSignature = contentKey(plants);
      this._queueFarOrdinaryBatches(ordinary, parentGroup);
      this.setDetailLevel(this._showDetail);
      this._syncPublicCollections({ lightingChanged: true });
      return { decorationsChanged: true, lightingChanged: true, plantsRebuilt: true };
    }

    const replaceOrdinary = (id, dec) => {
      const previousFixture = this._fixturesById.has(id);
      const signature = dec ? contentKey(dec) : null;
      if (dec && this._ordinaryGroupsById.has(id)
          && this._ordinarySignaturesById.get(id) === signature) return;
      if (this._ordinaryGroupsById.has(id)) this._disposeOrdinaryDecoration(id, parentGroup);
      if (dec) {
        this._addOrdinaryDecoration(dec, parentGroup);
        this._ordinarySignaturesById.set(id, signature);
      }
      decorationsChanged = true;
      if (previousFixture || this._fixturesById.has(id)) lightingChanged = true;
    };

    // Exact placeable patches are the common placement/move/demolish path.
    // They avoid even hashing unrelated benches, signs, and fixture housings.
    const exactChanges = changes instanceof Map && changes.size > 0
      && Array.from(changes.values()).every(change => change.kind != null);
    if (exactChanges) {
      let plantTouched = false;
      let appendOnlyPlants = true;
      const addedPlants = [];
      for (const change of changes.values()) {
        if (change.kind !== 'decoration') continue;
        const dec = byId.get(change.id) || null;
        const isPlantNow = !!dec && canBatch && _isBatchablePlant(dec.type);
        const wasPlant = this._plantIds.has(change.id);
        if (wasPlant || isPlantNow) {
          plantTouched = true;
          if (change.action === 'added' && isPlantNow && !wasPlant) {
            addedPlants.push(dec);
          } else {
            appendOnlyPlants = false;
          }
        }
        replaceOrdinary(change.id, isPlantNow ? null : dec);
      }
      if (plantTouched) {
        if (appendOnlyPlants && addedPlants.length > 0) {
          this._buildPlantBatches(addedPlants, parentGroup, { append: true });
        } else {
          this._disposePlantBatches(parentGroup);
          if (canBatch) this._buildPlantBatches(plants, parentGroup);
        }
        this._plantSignature = contentKey(plants);
        decorationsChanged = true;
        plantsRebuilt = true;
      }
      this._queueFarOrdinaryBatches(ordinary, parentGroup);
      this.setDetailLevel(this._showDetail);
      this._syncPublicCollections({ lightingChanged });
      return { decorationsChanged, lightingChanged, plantsRebuilt };
    }

    // Broad changes (load/restore, zone context, terrain, old callers) still
    // reconcile by stable id. Only entries whose structural content changed
    // allocate new geometry; removed entries are disposed individually.
    const desiredOrdinary = new Set();
    for (const dec of ordinary) {
      if (dec.id == null) continue;
      desiredOrdinary.add(dec.id);
      replaceOrdinary(dec.id, dec);
    }
    for (const id of [...this._ordinaryGroupsById.keys()]) {
      if (!desiredOrdinary.has(id)) replaceOrdinary(id, null);
    }

    const plantSignature = contentKey(plants);
    if (plantSignature !== this._plantSignature) {
      this._disposePlantBatches(parentGroup);
      if (canBatch) this._buildPlantBatches(plants, parentGroup);
      this._plantSignature = plantSignature;
      decorationsChanged = true;
      plantsRebuilt = true;
    }
    this._queueFarOrdinaryBatches(ordinary, parentGroup);
    this.setDetailLevel(this._showDetail);
    this._syncPublicCollections({ lightingChanged });
    return { decorationsChanged, lightingChanged, plantsRebuilt };
  }

  /**
   * Remove all groups and dispose their geometry and materials.
   * @param {THREE.Group} parentGroup
   */
  dispose(parentGroup) {
    this._disposeFarOrdinaryBatches();
    this._disposePlantBatches(parentGroup);
    for (const geometry of this._plantColoredGeometries) geometry.dispose?.();
    this._plantColoredGeometries.clear();
    this._plantPrototypeParts = new WeakMap();
    for (const material of this._plantBatchMaterials.values()) material.dispose?.();
    for (const material of this._farPlantMaterials.values()) material.dispose?.();
    this._plantBatchMaterials.clear();
    this._farPlantMaterials.clear();
    this._farOrdinaryMaterial?.dispose?.();
    this._farOrdinaryMaterial = null;
    for (const id of [...this._ordinaryGroupsById.keys()]) {
      this._disposeOrdinaryDecoration(id, parentGroup);
    }
    for (const group of this._anonymousGroups) {
      parentGroup.remove(group);
      if (group.userData?.batchedPlantRoot) continue;
      group.traverse(child => {
        if (child.geometry) child.geometry.dispose();
        if (child.material) child.material.dispose();
      });
    }
    this._anonymousGroups = [];
    this._groups = [];
    this._groupsById.clear();
    this._ordinaryGroupsById.clear();
    this._ordinarySignaturesById.clear();
    this._lightingFixtures = [];
    this._fixturesById.clear();
    this._anonymousFixtures = [];
    this._farOrdinarySource = null;
    this._farOrdinarySignature = null;
    this._batchStats = {
      plantCount: 0, batchCount: 0, chunkCount: 0, partCount: 0,
      geometryCount: 0, prototypeCount: this._plantPrototypes.size, farBatchCount: 0,
      nearTriangleCount: 0, farTriangleCount: 0,
    };
  }
}

// --- Thumbnail renderer --------------------------------------------------
// Same isometric ortho camera + rig used by component-builder.js for the
// build-menu palette, so decoration previews read identically to component
// previews. Static PNGs under assets/textures/thumbnails/ override the live
// render — bake them via gen-thumbnails.html for zero-cost palette loads.

// Vite rewrites the glob call at build time; under plain node (the test
// runner) `import.meta.glob` is undefined, so guard it or the whole module
// fails to evaluate and none of the placement math is testable.
let _staticDecorationThumbs = {};
try {
  _staticDecorationThumbs = import.meta.glob(
    '/assets/textures/thumbnails/*.png',
    { eager: true, query: '?url', import: 'default' }
  );
} catch { /* no bundler — thumbnails fall back to live renders */ }
const _staticDecorationThumbMap = {};
for (const [p, v] of Object.entries(_staticDecorationThumbs)) {
  const id = p.split('/').pop().replace('.png', '');
  _staticDecorationThumbMap[id] = typeof v === 'string' ? v : (v && v.default) || v;
}

const _decThumbCache = new Map();
let _decThumbRenderer = null;
let _decThumbScene = null;
let _decThumbCamera = null;

/** Pure framing math shared by the live decoration thumbnail renderer and tests. */
export function decorationThumbnailFrame(size) {
  const x = Number.isFinite(size?.x) ? size.x : 0;
  const y = Number.isFinite(size?.y) ? size.y : 0;
  const z = Number.isFinite(size?.z) ? size.z : 0;
  const maxDim = Math.max(x, y, z, 0.01);
  const projW = (x + z) / Math.SQRT2;
  const projH = (x + 2 * y + z) / Math.sqrt(6);
  const halfFrame = Math.max(projW, projH, 0.01) * 0.55;
  const isoDist = maxDim * 4;
  // Camera position offsets by isoDist on all three axes, so its actual
  // distance is sqrt(3) times that value. Tall towers exceeded the old fixed
  // 100 m far plane and disappeared from the palette entirely.
  const far = Math.max(100, isoDist * Math.sqrt(3) + maxDim * 2);
  return { maxDim, halfFrame, isoDist, far };
}

function _getDecThumbRenderer(size) {
  if (!THREE.WebGLRenderer) return null;
  if (!_decThumbRenderer) {
    _decThumbRenderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
    _decThumbScene = new THREE.Scene();
    _decThumbScene.add(new THREE.AmbientLight(0xffffff, 1.05));
    const key = new THREE.DirectionalLight(0xffffff, 1.15);
    key.position.set(-5, 8, 4);
    _decThumbScene.add(key);
    const fill = new THREE.DirectionalLight(0xffffff, 0.55);
    fill.position.set(6, 3, -4);
    _decThumbScene.add(fill);
    const rim = new THREE.DirectionalLight(0xffffff, 0.4);
    rim.position.set(0, -4, -2);
    _decThumbScene.add(rim);
    _decThumbCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
  }
  _decThumbRenderer.setSize(size * 2, size * 2);
  _decThumbRenderer.setClearColor(0x000000, 0);
  return { renderer: _decThumbRenderer, scene: _decThumbScene, camera: _decThumbCamera };
}

/**
 * Render a decoration's 3D model to a data URL thumbnail. Returns null if
 * the typeId isn't a known decoration or THREE is unavailable.
 *
 * @param {string} typeId   Key in DECORATIONS_RAW or LIGHTING_DEFS (e.g. 'oakTree', 'lamppost')
 * @param {number} [size=96]  Output PNG edge length in CSS pixels (rendered at 2x)
 * @param {number} [variant=0]  Variant index (flower bed color palette, etc.)
 * @returns {string|null} data: URL, static asset URL, or null
 */
export function cachedDecorationThumbnail(typeId, variant = 0) {
  return variant ? _decThumbCache.get(typeId + ':' + variant)
    : _staticDecorationThumbMap[typeId] || _decThumbCache.get(typeId);
}

export function renderDecorationThumbnail(typeId, size = 96, variant = 0) {
  const cached = cachedDecorationThumbnail(typeId, variant);
  if (cached) return cached;
  if (typeof THREE === 'undefined') return null;
  const cacheKey = variant ? typeId + ':' + variant : typeId;

  // Lighting fixtures live in LIGHTING_DEFS, not DECORATIONS_RAW (see
  // src/data/placeables/lighting.js) — fall back so the palette gets a live
  // 3D thumbnail for them too, same as any other decoration.
  const raw = DECORATIONS_RAW[typeId] || LIGHTING_DEFS_BY_ID[typeId];
  if (!raw) return null;
  const sw = raw.subW ?? 4;
  const sl = raw.subL ?? 4;
  const sh = raw.subH ?? 4;
  const model = buildDecorationGroup(typeId, raw.category, sw * SUB, sl * SUB, sh * SUB, variant);
  if (!model) return null;

  const thumb = _getDecThumbRenderer(size);
  if (!thumb) return null;
  const { renderer, scene, camera } = thumb;
  scene.add(model);

  const box = new THREE.Box3().setFromObject(model);
  const center = box.getCenter(new THREE.Vector3());
  const bSize = box.getSize(new THREE.Vector3());
  const { halfFrame, isoDist, far } = decorationThumbnailFrame(bSize);

  camera.left = -halfFrame;
  camera.right = halfFrame;
  camera.top = halfFrame;
  camera.bottom = -halfFrame;
  camera.far = far;
  camera.updateProjectionMatrix();

  camera.position.set(center.x + isoDist, center.y + isoDist, center.z + isoDist);
  camera.lookAt(center);

  renderer.render(scene, camera);
  const dataUrl = renderer.domElement.toDataURL('image/png');
  _decThumbCache.set(cacheKey, dataUrl);

  scene.remove(model);
  model.traverse(child => {
    if (child.geometry) child.geometry.dispose();
    if (child.material) child.material.dispose();
  });

  return dataUrl;
}
