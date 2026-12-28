/* ==========================================================================
   Plan → 3D viewer
   Builds the model from an analysis (see analyse.js) and renders it with
   configurable representation, finish, elements, lighting and view styles.
   ========================================================================== */
import * as THREE from 'three';
import { OrbitControls } from '../../vendor/addons/OrbitControls.js';
import { analysePlan, rasterise } from './analyse.js';
import { guessRoomTypes, furnishRoom, Collector, ROOM_TYPES } from './furnish.js';
import { createWalk } from './walk.js';
import { kelvinRgb, STYLES } from './interior.js';
import { RoomEnvironment } from '../../vendor/addons/environments/RoomEnvironment.js';
import { EffectComposer } from '../../vendor/addons/postprocessing/EffectComposer.js';
import { RenderPass } from '../../vendor/addons/postprocessing/RenderPass.js';
import { GTAOPass } from '../../vendor/addons/postprocessing/GTAOPass.js';
import { OutputPass } from '../../vendor/addons/postprocessing/OutputPass.js';
import { UnrealBloomPass } from '../../vendor/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from '../../vendor/addons/postprocessing/ShaderPass.js';
import { physical, skyEnvironment, skyEquirect, GradeShader } from './realism.js';
import { mergeGeometries } from '../../vendor/addons/utils/BufferGeometryUtils.js';
import { itemParts, hasModel, plantParts, tableLampParts, pendantParts, curtainParts, treeParts, shrubParts, carParts, personParts,
  bollardParts, gateParts } from './models.js';

const DEG = Math.PI / 180;
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const SLAB = 0.15;
const MAX_LIGHTS = 8;

/* ---------- geometry batching ---------- */
class BoxBatch {
  constructor() { this.p = []; this.nm = []; this.uv = []; this.c = []; this.side = []; this.top = []; this.v = 0; }
  add(x0, x1, y0, y1, z0, z1, tint = 1) {
    if (x1 - x0 < 1e-4 || y1 - y0 < 1e-4 || z1 - z0 < 1e-4) return;
    const face = (corners, normal, u, v, isTop) => {
      corners.forEach(([x, y, z], k) => {
        this.p.push(x, y, z); this.nm.push(...normal);
        this.uv.push(k === 1 || k === 2 ? u : 0, k >= 2 ? v : 0);
        if (typeof tint === 'number') this.c.push(tint, tint, tint); else this.c.push(tint[0], tint[1], tint[2]);
      });
      const b = this.v;
      (isTop ? this.top : this.side).push(b, b + 1, b + 2, b, b + 2, b + 3);
      this.v += 4;
    };
    const w = x1 - x0, h = y1 - y0, d = z1 - z0;
    face([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [0, 0, 1], w, h);
    face([[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]], [0, 0, -1], w, h);
    face([[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]], [1, 0, 0], d, h);
    face([[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], [-1, 0, 0], d, h);
    face([[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]], [0, 1, 0], w, d, true);
    face([[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], [0, -1, 0], w, d);
  }
  build(materials, opts = {}) {
    if (!this.v) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    if (opts.colors) g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setIndex([...this.side, ...this.top]);
    g.addGroup(0, this.side.length, 0);
    g.addGroup(this.side.length, this.top.length, 1);
    const m = new THREE.Mesh(g, Array.isArray(materials) ? materials : [materials, materials]);
    m.castShadow = opts.shadow !== false;
    m.receiveShadow = true;
    return m;
  }
}

/* ---------- textures (1 uv unit = 1 m) ---------- */
let seed = 9;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
function canvasTexture(size, paint, repeat) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  paint(c.getContext('2d'), size);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat, repeat);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}
const TEX = {
  brick: () => canvasTexture(256, (g, s) => {
    g.fillStyle = '#d9c8b4'; g.fillRect(0, 0, s, s);
    const rows = 16, bh = s / rows, bw = s / 4;
    for (let r = 0; r < rows; r++) for (let k = -1; k < 4; k++) {
      g.fillStyle = `hsl(${18 + rnd() * 6} 55% ${40 + rnd() * 9}%)`;
      g.fillRect(k * bw + (r % 2 ? bw / 2 : 0) + 1.5, r * bh + 1.5, bw - 3, bh - 3);
    }
  }, 1 / 1.2),
  concrete: () => canvasTexture(256, (g, s) => {
    g.fillStyle = '#fff'; g.fillRect(0, 0, s, s);
    for (let r = 0; r < 8; r++) {
      g.fillStyle = `rgba(60,66,54,${0.02 + rnd() * 0.06})`; g.fillRect(0, r * 32, s, 32);
      g.fillStyle = 'rgba(60,66,54,0.16)'; g.fillRect(0, r * 32, s, 1);
    }
    g.fillStyle = 'rgba(60,66,54,0.28)';
    [[64, 80], [192, 80], [64, 208], [192, 208]].forEach(([x, y]) => { g.beginPath(); g.arc(x, y, 2.4, 0, 7); g.fill(); });
  }, 1 / 1.2),
  planks: () => canvasTexture(256, (g, s) => {
    for (let r = 0; r < 8; r++) {
      g.fillStyle = `hsl(28 ${38 + rnd() * 10}% ${54 + rnd() * 10}%)`; g.fillRect(0, r * 32, s, 32);
      g.fillStyle = 'rgba(60,40,20,0.3)'; g.fillRect(0, r * 32, s, 1.5); g.fillRect(rnd() * s, r * 32, 1.5, 32);
    }
  }, 1 / 1.6),
  slabs: () => canvasTexture(256, (g) => {
    for (let r = 0; r < 2; r++) for (let k = 0; k < 2; k++) {
      g.fillStyle = `hsl(60 ${6 + rnd() * 6}% ${72 + rnd() * 6}%)`; g.fillRect(k * 128, r * 128, 128, 128);
    }
    g.strokeStyle = 'rgba(60,66,54,0.22)'; g.lineWidth = 2;
    for (let r = 0; r < 2; r++) for (let k = 0; k < 2; k++) g.strokeRect(k * 128, r * 128, 128, 128);
  }, 1 / 1.2),
  tiles: () => canvasTexture(256, (g, s) => {
    g.fillStyle = '#efe6d8'; g.fillRect(0, 0, s, s);
    for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) {
      g.fillStyle = `hsl(22 ${45 + rnd() * 10}% ${60 + rnd() * 6}%)`; g.fillRect(k * 64 + 2, r * 64 + 2, 60, 60);
    }
  }, 1 / 1.2),
  // neutral (near-white) floor textures for the interior designer: the vertex colour carries the tint
  stoneN: () => canvasTexture(256, (g) => {
    for (let r = 0; r < 2; r++) for (let k = 0; k < 2; k++) {
      const l = 90 + rnd() * 7; g.fillStyle = `hsl(0 0% ${l}%)`; g.fillRect(k * 128, r * 128, 128, 128);
      for (let n = 0; n < 160; n++) { g.fillStyle = `rgba(0,0,0,${0.02 + rnd() * 0.04})`; g.fillRect(k * 128 + rnd() * 128, r * 128 + rnd() * 128, 2, 2); }
    }
    g.strokeStyle = 'rgba(0,0,0,0.2)'; g.lineWidth = 1.5;
    for (let r = 0; r < 2; r++) for (let k = 0; k < 2; k++) g.strokeRect(k * 128, r * 128, 128, 128);
  }, 1 / 1.2),
  tileN: () => canvasTexture(256, (g) => {
    for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) { g.fillStyle = `hsl(0 0% ${88 + rnd() * 8}%)`; g.fillRect(k * 64, r * 64, 64, 64); }
    g.strokeStyle = 'rgba(0,0,0,0.28)'; g.lineWidth = 2;
    for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) g.strokeRect(k * 64, r * 64, 64, 64);
  }, 1 / 1.2),
  marbleN: () => canvasTexture(256, (g, s) => {
    g.fillStyle = '#fafafa'; g.fillRect(0, 0, s, s);
    for (let n = 0; n < 14; n++) {
      g.strokeStyle = `rgba(90,90,90,${0.06 + rnd() * 0.14})`; g.lineWidth = 0.6 + rnd() * 1.4;
      g.beginPath(); let x = rnd() * s, y = 0; g.moveTo(x, y);
      while (y < s) { x += (rnd() - 0.5) * 40; y += 12 + rnd() * 20; g.lineTo(x, y); }
      g.stroke();
    }
    g.strokeStyle = 'rgba(0,0,0,0.1)'; g.lineWidth = 1; g.strokeRect(0, 0, s, s); g.strokeRect(0, 0, s / 2, s);
  }, 1 / 1.6),
  woodN: () => canvasTexture(256, (g, s) => {
    for (let r = 0; r < 8; r++) {
      g.fillStyle = `hsl(0 0% ${84 + rnd() * 12}%)`; g.fillRect(0, r * 32, s, 32);
      for (let n = 0; n < 6; n++) { g.fillStyle = 'rgba(0,0,0,0.05)'; g.fillRect(0, r * 32 + rnd() * 32, s, 1); }
      g.fillStyle = 'rgba(0,0,0,0.3)'; g.fillRect(0, r * 32, s, 1.5); g.fillRect(rnd() * s, r * 32, 1.5, 32);
    }
  }, 1 / 1.6),
  herringN: () => canvasTexture(256, (g, s) => {
    g.fillStyle = '#ddd'; g.fillRect(0, 0, s, s);
    const L = 64, T = 16;
    for (let y = -L; y < s + L; y += T * 2) for (let x = -L; x < s + L; x += L) {
      [[x, y, 0], [x + L / 2, y + T, 1]].forEach(([px, py, o]) => {
        g.save(); g.translate(px, py); g.rotate(o ? -Math.PI / 4 : Math.PI / 4);
        g.fillStyle = `hsl(0 0% ${82 + rnd() * 14}%)`; g.fillRect(0, 0, L * 0.7, T * 0.7);
        g.strokeStyle = 'rgba(0,0,0,0.25)'; g.strokeRect(0, 0, L * 0.7, T * 0.7); g.restore();
      });
    }
  }, 1 / 1.4),
  terrazzoN: () => canvasTexture(256, (g, s) => {
    g.fillStyle = '#f4f4f4'; g.fillRect(0, 0, s, s);
    for (let n = 0; n < 520; n++) { const v = 40 + rnd() * 150; g.fillStyle = `rgb(${v},${v},${v})`; const r = 0.8 + rnd() * 3; g.beginPath(); g.arc(rnd() * s, rnd() * s, r, 0, 7); g.fill(); }
  }, 1 / 1.2),
  cementN: () => canvasTexture(256, (g, s) => {
    g.fillStyle = '#e8e8e8'; g.fillRect(0, 0, s, s);
    for (let n = 0; n < 40; n++) { g.fillStyle = `rgba(0,0,0,${rnd() * 0.04})`; g.beginPath(); g.arc(rnd() * s, rnd() * s, 10 + rnd() * 40, 0, 7); g.fill(); }
  }, 1 / 2),
  lawn: () => canvasTexture(128, (g, s) => {
    g.fillStyle = '#9fb08a'; g.fillRect(0, 0, s, s);
    for (let k = 0; k < 900; k++) { g.fillStyle = `rgba(${60 + rnd() * 40},${90 + rnd() * 40},${50 + rnd() * 30},0.25)`; g.fillRect(rnd() * s, rnd() * s, 1.5, 1.5); }
  }, 1 / 2)
};

/* ---------- finishes ---------- */
export const FINISHES = {
  plaster: { label: 'Lime plaster', wall: 0xefebe3, floor: 'planks', floorColor: 0xffffff, poche: 0x6e3511, frame: 0x333b2f, leaf: 0x8a5a3a, slab: 0xdedad2,
    fabric: 0x8c9a7f, accent: 0xc98b5a, wood: 0x9a6b45, linen: 0xf3efe6, rug: 0xd8c8ad, cabinet: 0xe9e4da, counter: 0xcfcac0 },
  concrete: { label: 'Exposed concrete', wall: 0xd6d4cd, wallMap: 'concrete', floor: 'slabs', floorColor: 0xffffff, poche: 0x6e3511, frame: 0x2b302a, leaf: 0x7a4f33, slab: 0xc9c7c0,
    fabric: 0x5d625a, accent: 0xb9894e, wood: 0x7a5236, linen: 0xecebe6, rug: 0xb9b4a8, cabinet: 0x50554e, counter: 0xd9d6cf },
  brick: { label: 'Red brick', wall: 0xffffff, wallMap: 'brick', floor: 'tiles', floorColor: 0xffffff, poche: 0x333b2f, frame: 0x5a3a24, leaf: 0x6b4429, slab: 0xd6d3cb,
    fabric: 0x6a795d, accent: 0xe0b15a, wood: 0x6b4429, linen: 0xf1ece2, rug: 0xc9a27c, cabinet: 0xefe9dd, counter: 0x3a3d38 },
  card: { label: 'White card model', wall: 0xfbfaf6, floor: null, floorColor: 0xe8dcc4, poche: 0x8b8f86, frame: 0xf2f0ea, leaf: 0xe2d6bd, slab: 0xf4f2ec,
    fabric: 0xf2efe8, accent: 0xe6dccb, wood: 0xe2d6bd, linen: 0xfbfaf6, rug: 0xefe9de, cabinet: 0xf4f2ec, counter: 0xece8df, card: true }
};
const COMMON = { dark: 0x3a3f38, steel: 0xb9bdb6, ceramic: 0xf7f7f4, screen: 0x1f2320, mirror: 0xa9c3c0, leafGreen: 0x6a795d, leafLight: 0x8c9a7f,
  pot: 0xa0522d, lawn: 0x9fb08a, paving: 0xd8d4c8, trunk: 0x4a4136, lamp: 0xfff1d6,
  lampShade: 0xf2e8d5, curtain: 0xe8e0d0, leafDark: 0x4d5d43, flower: 0xd98a8f, carPaint: 0x3d4b5a, carGlass: 0x1c252b, tyre: 0x1e201f,
  tailLight: 0x9e2a22, personLeg: 0x3b4652, personTop0: 0xcdb999, personTop1: 0x7f927b, personTop2: 0xb5695b, skin: 0xc49a7b, hair: 0x2b231e,
  gate: 0x2e3330, plinth: 0x8d8a82, band: 0xf1efe9, coping: 0xd9d5cc, pillar: 0xe9e5dc };
/* surface response for the physically based ("high") look: [roughness, metalness] */
const PBR = { wall: [0.92, 0], floor: [0.5, 0], slab: [0.85, 0], ceiling: [0.95, 0], frame: [0.45, 0.2], leaf: [0.55, 0],
  fabric: [0.95, 0], upholstery: [0.9, 0], accent: [0.85, 0], linen: [0.95, 0], rug: [1, 0], curtain: [0.95, 0],
  wood: [0.55, 0], cabinet: [0.45, 0], counter: [0.25, 0], dark: [0.5, 0.3], steel: [0.28, 0.85], metal: [0.32, 0.9],
  ceramic: [0.12, 0], screen: [0.18, 0.2], mirror: [0.03, 1], glass: [0.05, 0], lamp: [0.4, 0], lampShade: [0.8, 0], art: [0.6, 0],
  pot: [0.75, 0], leafGreen: [0.7, 0], leafLight: [0.7, 0], leafDark: [0.7, 0], flower: [0.7, 0], trunk: [0.95, 0], lawn: [1, 0], paving: [0.9, 0],
  carPaint: [0.25, 0.55], carGlass: [0.05, 0.3], tyre: [0.9, 0], tailLight: [0.3, 0], gate: [0.45, 0.6], skin: [0.7, 0], hair: [0.8, 0],
  plinth: [0.9, 0], band: [0.85, 0], coping: [0.8, 0], pillar: [0.9, 0], paint: [0.9, 0], tinted: [0.75, 0] };
const LEGS = { block: 'chunky', slim: 'slim', tapered: 'tapered' };

/* ==========================================================================
   VIEWER
   ========================================================================== */
export function createPlanViewer(canvas, { labelsEl, onPick, mapCanvas, onWalk } = {}) {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.localClippingEnabled = false;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 3000);
  // "high" graphics: physically based materials lit by a studio environment, with ambient occlusion
  let hq = false, ultra = false, envTex = null, composer = null, gtao = null, bloom = null, grade = null, skyEnv = null, skyKey = '';
  let tracer = null;
  // soft daylight through each outside window (area lights), for Ultra walkthroughs; the LTC tables load on first use
  let areaReady = false, areaLoading = false;
  const windowLights = [];
  function ensureAreaLights() {
    if (areaReady || areaLoading) return;
    areaLoading = true;
    import('../../vendor/addons/lights/RectAreaLightUniformsLib.js').then(({ RectAreaLightUniformsLib }) => {
      RectAreaLightUniformsLib.init();
      areaReady = true;
      if (analysis && ultra) build();
    }).catch(() => {});
  }   // the path tracer while a photo render is running
  // on a device that cannot keep up, ambient occlusion steps aside and the pixel ratio drops (not in ?debug test runs)
  let aoOff = false, slow = 0;
  const autoQuality = !/[?&]debug/.test(location.search);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envMap = () => (envTex = envTex || pmrem.fromScene(new RoomEnvironment(), 0.04).texture);
  function ensureComposer() {
    if (composer) return composer;
    const sz = renderer.getDrawingBufferSize(new THREE.Vector2());
    const rt = new THREE.WebGLRenderTarget(sz.x, sz.y, { type: THREE.HalfFloatType, samples: 4 });
    composer = new EffectComposer(renderer, rt);
    composer.setPixelRatio(renderer.getPixelRatio());
    composer.setSize(canvas.clientWidth || sz.x, canvas.clientHeight || sz.y);
    composer.addPass(new RenderPass(scene, camera));
    gtao = new GTAOPass(scene, camera, sz.x, sz.y);
    gtao.updateGtaoMaterial({ radius: 0.55, distanceExponent: 1.6, thickness: 1.2, scale: 1, samples: 16 });
    gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, radiusExponent: 1, rings: 2, samples: 16 });
    gtao.blendIntensity = 0.85;
    composer.addPass(gtao);
    bloom = new UnrealBloomPass(new THREE.Vector2(sz.x, sz.y), 0.3, 0.6, 0.92);
    composer.addPass(bloom);
    composer.addPass(new OutputPass());
    grade = new ShaderPass(GradeShader);
    composer.addPass(grade);
    return composer;
  }
  function draw() {
    if (hq) {
      ensureComposer();
      gtao.enabled = !aoOff && !(cfg && cfg.xray < 1 && !walk.active);
      bloom.enabled = grade.enabled = ultra;
      if (ultra) {
        const night = cfg.lighting === 'night';
        // only true highlights bloom: lamps, the sun's glint on glass and lacquer
        bloom.strength = night ? 0.55 : 0.18;
        bloom.threshold = night ? 0.85 : 1.6;
        grade.uniforms.vignette.value = walk.active ? 0.38 : 0.24;
      }
      composer.render();
    } else renderer.render(scene, camera);
  }
  camera.position.set(20, 20, 20);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = !reduced;
  controls.dampingFactor = 0.09;
  controls.maxPolarAngle = 89 * DEG;
  controls.screenSpacePanning = true;
  controls.autoRotateSpeed = 0.7;

  const hemi = new THREE.HemisphereLight(0xffffff, 0xc2c8b8, 1.9);
  const sun = new THREE.DirectionalLight(0xfff3e0, 1.4);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.03;
  // soft room light for the walkthrough: interiors under a ceiling get no sky light otherwise
  const walkFill = new THREE.AmbientLight(0xfff4e6, 0);
  scene.add(hemi, sun, sun.target, walkFill);
  const lamps = Array.from({ length: MAX_LIGHTS }, () => {
    const l = new THREE.PointLight(0xffc98a, 0, 9, 1.6);
    scene.add(l);
    return l;
  });

  const clipPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 1e6);
  const root = new THREE.Group();          // exported content
  scene.add(root);

  let analysis = null, cfg = null, source = null;
  let model = null, plate = null, plateTex = null;
  let roomTypes = [];
  const overrides = new Map();
  const hits = [];
  const storeyGroups = [];
  const pocheMeshes = [];
  const ceilings = [];
  const leaves = [];
  let lastFurn = null;
  let interior = null;          // design from interior.js, or null
  let interiorRooms = [];       // per room: { placed, side, sketch }
  const toLin = (hex) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };
  let labelEls = [];
  let mats = {};
  let size = 12, grow = 1, sunT = 0.35;

  const texCache = {};
  const tex = (name) => (texCache[name] = texCache[name] || TEX[name]());
  const hitMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, colorWrite: false });

  const disposeTree = (o) => o.traverse((c) => {
    if (c.geometry) c.geometry.dispose();
  });
  const typeOf = (op) => overrides.get(op.key) || op.type;

  /* ---------- materials ---------- */
  function buildMaterials() {
    Object.values(mats).forEach((m) => m.dispose());
    mats = {};
    const F = FINISHES[cfg.finish];
    const rs = cfg.render;
    const night = cfg.lighting === 'night' && rs === 'realistic';
    const C = { ...COMMON, ...F };
    if (F.card) Object.assign(C, { lampShade: 0xfbfaf6, curtain: 0xf4f2ec, leafDark: 0xd6d2c6, flower: 0xe8e4d8, carPaint: 0xe6e3dc, carGlass: 0xcfd6d6,
      tyre: 0xb9b5ad, tailLight: 0xdedad2, personLeg: 0xd2ccbf, personTop0: 0xe2ddd2, personTop1: 0xe2ddd2, personTop2: 0xe2ddd2, skin: 0xeeeae2, hair: 0xd2ccbf,
      gate: 0xcfcac0, plinth: 0xe0ddd6, band: 0xfbfaf6, coping: 0xf2f0ea, pillar: 0xf4f2ec });
    if (F.card) Object.assign(C, { dark: 0xcfcac0, steel: 0xe0ddd6, screen: 0xd9d5cc, ceramic: 0xfbfaf6, pot: 0xe6dccb, leafGreen: 0xdcd8cc, leafLight: 0xe8e4d8, trunk: 0xd2ccbf, lawn: 0xece9e0, paving: 0xf3f1ea });

    const lambert = (color, extra = {}) => new THREE.MeshLambertMaterial({ color, ...extra });
    const roles = {
      wall: () => lambert(C.wall, { map: F.wallMap ? tex(F.wallMap) : null }),
      floor: () => lambert(C.floorColor, { map: F.floor ? tex(F.floor) : null, vertexColors: true }),
      slab: () => lambert(C.slab), ceiling: () => lambert(F.card ? 0xfbfaf6 : 0xf7f5ef, { emissive: night ? 0x1a1610 : 0x8f8b82 }), frame: () => lambert(C.frame), leaf: () => lambert(C.leaf),
      fabric: () => lambert(C.fabric), accent: () => lambert(C.accent), wood: () => lambert(C.wood), linen: () => lambert(C.linen),
      rug: () => lambert(C.rug), cabinet: () => lambert(C.cabinet), counter: () => lambert(C.counter), dark: () => lambert(C.dark),
      steel: () => lambert(C.steel), ceramic: () => lambert(C.ceramic), screen: () => lambert(C.screen),
      mirror: () => lambert(C.mirror), pot: () => lambert(C.pot), leafGreen: () => lambert(C.leafGreen, { flatShading: true }),
      leafLight: () => lambert(C.leafLight, { flatShading: true }), trunk: () => lambert(C.trunk),
      lawn: () => lambert(0xffffff, { map: F.card ? null : tex('lawn'), color: F.card ? C.lawn : 0xffffff }),
      paving: () => lambert(C.paving), compound: () => lambert(C.wall, { map: F.wallMap ? tex(F.wallMap) : null }),
      person: () => lambert(0xc9c0b2),
      lampShade: () => lambert(C.lampShade, { emissive: night ? 0xffc27a : 0x000000, emissiveIntensity: night ? 0.9 : 0, side: THREE.DoubleSide }),
      curtain: () => lambert(C.curtain), leafDark: () => lambert(C.leafDark, { flatShading: true }), flower: () => lambert(C.flower),
      carPaint: () => lambert(C.carPaint), carGlass: () => lambert(C.carGlass), tyre: () => lambert(C.tyre),
      tailLight: () => lambert(C.tailLight, { emissive: night ? 0x8a1a10 : 0x000000 }),
      personLeg: () => lambert(C.personLeg), personTop0: () => lambert(C.personTop0), personTop1: () => lambert(C.personTop1),
      personTop2: () => lambert(C.personTop2), skin: () => lambert(C.skin), hair: () => lambert(C.hair), gate: () => lambert(C.gate),
      plinth: () => lambert(C.plinth, { map: F.card ? null : tex('stoneN') }), band: () => lambert(C.band), coping: () => lambert(C.coping),
      pillar: () => lambert(C.pillar, { map: F.wallMap ? tex(F.wallMap) : null }),
      upholstery: () => lambert(C.fabric), metal: () => lambert(F.card ? C.steel : 0xb08d57), art: () => lambert(C.accent),
      paint: () => lambert(0xffffff, { vertexColors: true }),
      tinted: () => lambert(0xffffff, { vertexColors: true }),
      glass: () => lambert(0x9fc4c0, { transparent: true, opacity: F.card ? 0.22 : 0.4, depthWrite: false,
        emissive: night ? 0xffbf73 : 0x000000, emissiveIntensity: night ? 0.55 : 0 }),
      lamp: () => lambert(C.lamp, { emissive: night ? 0xffd9a0 : 0x000000, emissiveIntensity: night ? 1.4 : 0 }),
      poche: () => new THREE.MeshBasicMaterial({ color: C.poche, side: THREE.BackSide }),
      pocheTop: () => lambert(C.poche),
      line: () => new THREE.LineBasicMaterial({ color: C.poche }),
      edge: () => new THREE.LineBasicMaterial({ color: rs === 'blueprint' ? 0xe6f0fb : 0x2a2f28, transparent: true, opacity: rs === 'blueprint' ? 0.85 : 0.75 })
    };
    Object.entries(roles).forEach(([k, f]) => { mats[k] = f(); });

    if (rs === 'sketch') {
      Object.keys(mats).forEach((k) => {
        if (['edge', 'line', 'poche', 'glass'].includes(k)) return;
        mats[k].dispose();
        mats[k] = lambert(k === 'floor' ? 0xecebe6 : k === 'lawn' ? 0xf1f0eb : 0xf8f7f3, k === 'floor' ? { vertexColors: true } : {});
      });
      mats.glass.color.set(0xd5e3e6); mats.glass.opacity = 0.35;
      mats.poche.color.set(0x2a2f28);
    } else if (rs === 'blueprint') {
      Object.keys(mats).forEach((k) => {
        if (['edge'].includes(k)) return;
        mats[k].dispose();
        mats[k] = k === 'poche'
          ? new THREE.MeshBasicMaterial({ color: 0x9cc2e6, side: THREE.BackSide })
          : k === 'line' ? new THREE.LineBasicMaterial({ color: 0xe6f0fb })
            : new THREE.MeshBasicMaterial({ color: 0x5b8fc4, transparent: true, opacity: k === 'floor' || k === 'lawn' ? 0.08 : 0.16, depthWrite: false });
      });
    }
    // physically based materials for the high-quality look
    hq = cfg.quality !== 'standard' && rs === 'realistic';
    ultra = hq && cfg.quality === 'ultra' && !F.card;
    if (ultra) ensureAreaLights();
    if (hq) Object.keys(mats).forEach((k) => { if (mats[k].isMeshLambertMaterial) { const m = ultra ? physical(mats[k], k) : toStd(mats[k], k); mats[k].dispose(); mats[k] = m; } });
    // ultra: finer, softer shadows
    const want = ultra ? 4096 : 2048;
    if (sun.shadow.mapSize.x !== want) { sun.shadow.mapSize.set(want, want); if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; } }
    // x-ray
    if (cfg.xray < 1) {
      mats.wall.transparent = true; mats.wall.opacity = Math.min(mats.wall.opacity, cfg.xray); mats.wall.depthWrite = false;
    }
    return mats;
  }

  /** a Lambert material re-made as a physically based one with the role's surface response */
  function toStd(m, k) {
    const [roughness, metalness] = PBR[k] || PBR[k.replace(/^(tint-|floor-)/, '')] || [0.85, 0];
    return new THREE.MeshStandardMaterial({ color: m.color, map: m.map, vertexColors: m.vertexColors, transparent: m.transparent, opacity: m.opacity,
      depthWrite: m.depthWrite, emissive: m.emissive, emissiveIntensity: m.emissiveIntensity, flatShading: m.flatShading, side: m.side,
      roughness: k.startsWith('floor-') ? 0.42 : roughness, metalness });
  }
  /** a material made at build time (floors, tinted parts), matching the current look */
  function mkMat(key, params) {
    const m = new THREE.MeshLambertMaterial(params);
    if (!hq) return m;
    const s = ultra ? physical(m, key) : toStd(m, key); m.dispose(); return s;
  }

  /* ---------- lights / background ---------- */
  let skyTex = null;
  function skyTexture(top, bottom) {
    const c = document.createElement('canvas');
    c.width = 2; c.height = 256;
    const g = c.getContext('2d');
    const gr = g.createLinearGradient(0, 0, 0, 256);
    gr.addColorStop(0, top); gr.addColorStop(1, bottom);
    g.fillStyle = gr; g.fillRect(0, 0, 2, 256);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }
  function applyLighting() {
    const night = cfg.lighting === 'night', golden = cfg.lighting === 'golden';
    const t = golden ? 0.1 : sunT;
    const a = Math.PI * clamp(t, 0.03, 0.97), h = Math.sin(a);
    const dir = new THREE.Vector3(Math.cos(a) * 0.9, h * 0.95 + 0.12, 0.45).normalize();
    sun.position.copy(dir).multiplyScalar(size * 2.5);
    sun.target.position.set(0, 0, 0);
    if (night) {
      sun.color.set(0x8fa6d6); sun.intensity = 0.25; sun.position.set(-size, size * 1.6, size * 0.8);
      hemi.color.set(0x5a6f99); hemi.groundColor.set(0x1d2433); hemi.intensity = 0.55;
    } else {
      sun.color.setRGB(1, lerp(0.7, 0.96, golden ? 0.15 : h), lerp(0.5, 0.9, golden ? 0.1 : h));
      sun.intensity = golden ? 1.5 : 0.7 + 1.0 * h;
      hemi.color.set(golden ? 0xffe2c4 : 0xffffff); hemi.groundColor.set(0xc2c8b8);
      hemi.intensity = golden ? 1.35 : 1.7 + 0.35 * h;
    }
    sun.castShadow = cfg.shadows && cfg.render !== 'blueprint';
    // high: the studio environment carries much of the fill light, so the sky dome steps back
    renderer.toneMapping = hq ? THREE.NeutralToneMapping : THREE.NoToneMapping;
    renderer.toneMappingExposure = 1;
    scene.environment = hq ? envMap() : null;
    scene.environmentIntensity = night ? 0.12 : golden ? 0.45 : 0.6;
    if (hq) { hemi.intensity *= night ? 0.8 : 0.5; sun.intensity *= 1.25; }
    sun.shadow.radius = hq ? 3 : 1;
    if (ultra) {
      // a physical sky, baked for this sun, lights the scene: blue fill from above, warm bounce near the horizon
      const key = `${cfg.lighting}|${t.toFixed(2)}`;
      if (key !== skyKey) { if (skyEnv) skyEnv.dispose(); skyEnv = skyEnvironment(pmrem, dir, cfg.lighting); skyKey = key; }
      scene.environment = skyEnv;
      scene.environmentIntensity = night ? 0.45 : golden ? 0.32 : 0.26;
      hemi.intensity *= night ? 0.6 : 0.35;
      sun.intensity *= night ? 1 : 1.35;
      renderer.toneMappingExposure = night ? 1.1 : 1.0;
    }

    if (skyTex) { skyTex.dispose(); skyTex = null; }
    if (cfg.render === 'blueprint') scene.background = new THREE.Color(0x17395c);
    else if (night) { skyTex = skyTexture('#0b1220', '#26324a'); scene.background = skyTex; }
    else if (cfg.background === 'sky' && ultra) scene.background = skyEnv;
    else if (cfg.background === 'sky') { skyTex = golden ? skyTexture('#f3c99a', '#fbeee0') : skyTexture('#bcd3e6', '#f4f6f2'); scene.background = skyTex; }
    else scene.background = null;
  }

  /* ---------- interior design ---------- */
  const PALETTE_ROLES = { wood: 1, fabric: 1, upholstery: 1, accent: 1, linen: 1, rug: 1, cabinet: 1, counter: 1, dark: 1, metal: 1, art: 1 };
  const paletteColour = (base, p) => ({ wood: p.wood, fabric: p.fabric, upholstery: p.fabric, accent: p.cushion, linen: p.linen, rug: p.rug,
    cabinet: p.cabinet, counter: p.counter, dark: p.metal, metal: p.metal, art: p.art })[base];

  /** paint every wall face a room touches; the furnish back wall gets the accent finish, plus a skirting all round */
  function paintWalls(b, A, X, Z, y0, H, furn, dzOf = (i) => interior.rooms[i]) {
    const { gw, gh, wall, roomOf, cell } = A;
    const t = 0.012, sk = 0.1, top = y0 + H - 0.01;
    const D = { N: [0, -1], S: [0, 1], W: [-1, 0], E: [1, 0] };
    Object.entries(D).forEach(([side, [dx, dy]]) => {
      const horiz = dy !== 0;
      const outer = horiz ? gh : gw, inner = horiz ? gw : gh;
      for (let a = 0; a < outer; a++) {
        let start = -1, id = 0;
        const flush = (endK) => {
          if (start < 0) return;
          const dz = dzOf(id - 1);
          if (dz) strip(b, dz, side, a, start, endK, horiz, X, Z, y0, t, sk, top, furn.sides[id - 1] === side, H, cell);
          start = -1;
        };
        for (let k = 0; k <= inner; k++) {
          let rid = 0;
          if (k < inner) {
            const x = horiz ? k : a, y = horiz ? a : k;
            const nx = x + dx, ny = y + dy;
            const r = roomOf[y * gw + x];
            if (r && nx >= 0 && ny >= 0 && nx < gw && ny < gh && wall[ny * gw + nx]) rid = r;
          }
          if (rid !== id || !rid) { flush(k); if (rid) { start = k; } id = rid; }
        }
      }
    });
  }
  function strip(b, dz, side, a, k0, k1, horiz, X, Z, y0, t, sk, top, accent, H, cell) {
    const skirt = toLin(dz.walls.skirting);
    // face plane and inward normal
    let box;
    if (horiz) {
      const zf = side === 'N' ? Z(a) : Z(a + 1), s = side === 'N' ? 1 : -1;
      const xa = X(k0), xb = X(k1);
      box = (d0, d1, ya, yb, tint, from = xa, to = xb) => b.add(from, to, ya, yb, Math.min(zf + s * d0, zf + s * d1), Math.max(zf + s * d0, zf + s * d1), tint);
    } else {
      const xf = side === 'W' ? X(a) : X(a + 1), s = side === 'W' ? 1 : -1;
      const za = Z(k0), zb = Z(k1);
      box = (d0, d1, ya, yb, tint, from = za, to = zb) => b.add(Math.min(xf + s * d0, xf + s * d1), Math.max(xf + s * d0, xf + s * d1), ya, yb, from, to, tint);
    }
    box(0, 0.02, y0, y0 + sk, skirt);
    if (dz.walls.skirtOnly) return;
    const base = toLin(dz.walls.base);
    const finish = accent && dz.walls.accent ? dz.walls.finish : null;
    if (!finish) { box(0, t, y0 + sk, top, base); return; }
    const acc = toLin(dz.walls.accent);
    if (finish === 'paint') { box(0, t, y0 + sk, top, acc); return; }
    if (finish === 'wainscot') {
      const wh = Math.min(1.1, H * 0.38);
      box(0, 0.025, y0 + sk, y0 + wh, acc);
      box(0, 0.04, y0 + wh, y0 + wh + 0.04, skirt);
      box(0, t, y0 + wh + 0.04, top, base);
      return;
    }
    // slats: battens over a darker backing
    box(0, t, y0 + sk, top, acc.map((v) => v * 0.55));
    const lo = horiz ? X(k0) : Z(k0), hi = horiz ? X(k1) : Z(k1);
    for (let p = lo + 0.03; p + 0.045 <= hi - 0.02; p += 0.09) box(t, t + 0.03, y0 + sk, top, acc, p, p + 0.045);
    void cell;
  }
  /** room-local furniture boxes for the 2D sketches, and what the layout managed to fit */
  function sketchOf(furn, r, i, X, Z) {
    const cell = analysis.cell;
    const x0 = X(r.rect.x), z0 = Z(r.rect.y), w = r.rect.w * cell, d = r.rect.h * cell;
    const boxes = [];
    Object.entries(furn.boxes).forEach(([role, list]) => {
      const tg = role.split('@')[1];
      list.forEach(([a, bb, c, dd, e, f]) => {
        const mx = (a + bb) / 2 - x0, mz = (e + f) / 2 - z0;
        if (tg !== undefined ? +tg === i : mx > 0 && mz > 0 && mx < w && mz < d) boxes.push([role, a - x0, bb - x0, c, dd, e - z0, f - z0]);
      });
    });
    const plants = furn.plants.filter((p) => p.x > x0 && p.x < x0 + w && p.z > z0 && p.z < z0 + d).map((p) => ({ x: p.x - x0, z: p.z - z0, s: p.s }));
    const doors = analysis.openings.filter((op) => (op.roomA === r.id || op.roomB === r.id) && ['door', 'opening'].includes(typeOf(op)))
      .map((op) => ({ x: X(op.x + op.w / 2) - x0, z: Z(op.y + op.h / 2) - z0 }));
    return { placed: [...(furn.placed[i] || [])], side: furn.sides[i] || null, sketch: { w, d, boxes, plants, doors } };
  }

  /* ---------- detailed models: parts merged per material ---------- */
  const _m4 = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _one = new THREE.Vector3(1, 1, 1), _up = new THREE.Vector3(0, 1, 0);
  const KEEP = new Set(['position', 'normal', 'uv']);
  const NO_SHADOW = new Set(['rug', 'glass', 'mirror', 'lamp', 'carGlass', 'curtain']);
  function partBin() {
    const bins = {};
    return {
      /** parts in a model frame, placed at (x, y, z) and turned by rot about y; tint(role) → linear rgb or null */
      add(parts, x, y, z, rot = 0, tint = null) {
        _m4.compose(_p.set(x, y, z), _q.setFromAxisAngle(_up, rot), _one);
        parts.forEach(({ role, geo }) => {
          let g = geo;
          if (g.index) { g = geo.toNonIndexed(); geo.dispose(); }
          Object.keys(g.attributes).forEach((k) => { if (!KEEP.has(k)) g.deleteAttribute(k); });
          {
            const pos = g.attributes.position, nrm = g.attributes.normal, n = pos.count, uv = new Float32Array(n * 2);
            for (let i = 0; i < n; i++) {
              const ax = Math.abs(nrm.getX(i)), ay = Math.abs(nrm.getY(i)), az = Math.abs(nrm.getZ(i));
              if (ay >= ax && ay >= az) { uv[i * 2] = pos.getX(i); uv[i * 2 + 1] = pos.getZ(i); }
              else if (ax >= az) { uv[i * 2] = pos.getZ(i); uv[i * 2 + 1] = pos.getY(i); }
              else { uv[i * 2] = pos.getX(i); uv[i * 2 + 1] = pos.getY(i); }
            }
            g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
          }
          g.applyMatrix4(_m4);
          const c = tint && tint(role);
          let key = role;
          if (c) {
            key = `tint-${role}`;
            const n = g.attributes.position.count, arr = new Float32Array(n * 3);
            for (let i = 0; i < n; i++) { arr[i * 3] = c[0]; arr[i * 3 + 1] = c[1]; arr[i * 3 + 2] = c[2]; }
            g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
          }
          (bins[key] = bins[key] || []).push(g);
        });
      },
      /** merged geometry per material key */
      merge() {
        const out = [];
        Object.entries(bins).forEach(([key, list]) => {
          const geo = mergeGeometries(list, false);
          list.forEach((g) => g.dispose());
          if (geo) out.push({ key, geo });
        });
        return out;
      }
    };
  }
  function matFor(key) {
    if (mats[key]) return mats[key];
    if (key.startsWith('tint-')) {
      const base = mats[key.slice(5)] || mats.wood;
      const m = base.clone();
      m.color.set(0xffffff); m.vertexColors = true; m.map = null;
      return (mats[key] = m);
    }
    return mats.wood;
  }
  /** meshes for merged parts, added to a group at height y0 */
  function addParts(g, merged, name, y0 = 0, { shadow = true, edges = false } = {}) {
    return merged.map(({ key, geo }) => {
      const m = new THREE.Mesh(geo, matFor(key));
      m.position.y = y0;
      m.castShadow = shadow && !NO_SHADOW.has(key.replace(/^tint-/, ''));
      m.receiveShadow = true;
      m.name = `${name}-${key}`;
      if (edges) m.userData.edges = true;
      g.add(m);
      return m;
    });
  }
  const tintOf = (dz) => (role) => (PALETTE_ROLES[role] ? toLin(paletteColour(role, dz.palette)) : role === 'curtain' ? toLin(dz.palette.linen) : null);
  /** floors for rooms whose use asks for a different surface than the house finish */
  const TYPE_FLOOR = { bath: ['tileN', 0xe3e6e4], kitchen: ['stoneN', 0xdcd6cb], balcony: ['terrazzoN', 0xd2cbbd], utility: ['cementN', 0xcfcbc3],
    store: ['cementN', 0xcfcbc3], pooja: ['marbleN', 0xf1ede6] };

  /**
   * A clean copy of what is on screen for the path tracer: every visible mesh baked to world space, split
   * into one mesh per material, with the same attributes everywhere (position, normal, uv, colour).
   */
  function photoScene(eq) {
    const out = new THREE.Scene();
    out.environment = eq; out.background = eq;
    const shown = (o) => { for (let q = o; q; q = q.parent) if (!q.visible) return false; return true; };
    scene.updateMatrixWorld(true);
    const add = (geo, mat, m) => {
      if (!mat || mat.visible === false || mat.colorWrite === false || mat.isMeshBasicMaterial || mat.isLineBasicMaterial) return;
      let g = geo.index ? geo.toNonIndexed() : geo.clone();
      Object.keys(g.attributes).forEach((k) => { if (!['position', 'normal', 'uv', 'color'].includes(k)) g.deleteAttribute(k); });
      const n = g.attributes.position.count;
      if (!g.attributes.normal) g.computeVertexNormals();
      if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
      if (!g.attributes.color) g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3).fill(1), 3));
      g.clearGroups();
      g.applyMatrix4(m);
      const mesh = new THREE.Mesh(g, mat);
      out.add(mesh);
    };
    root.traverse((o) => {
      if (!o.isMesh || o.isInstancedMesh || !shown(o) || hits.includes(o) || o.userData.poche) return;
      const geo = o.geometry;
      if (Array.isArray(o.material)) {
        const groups = geo.groups.length ? geo.groups : [{ start: 0, count: Infinity, materialIndex: 0 }];
        const src = geo.index ? geo.toNonIndexed() : geo;   // group ranges index the (now expanded) triangle list
        groups.forEach((gr) => {
          const mat = o.material[gr.materialIndex];
          const start = gr.start, end = Math.min(gr.start + gr.count, src.attributes.position.count);
          if (end <= start) return;
          const part = new THREE.BufferGeometry();
          Object.entries(src.attributes).forEach(([k, at]) => part.setAttribute(k, new THREE.BufferAttribute(at.array.slice(start * at.itemSize, end * at.itemSize), at.itemSize)));
          add(part, mat, o.matrixWorld);
          part.dispose();
        });
        if (src !== geo) src.dispose();
      } else add(geo, o.material, o.matrixWorld);
    });
    // lights: the sun and any lamps that are on
    [sun, ...lamps].forEach((l) => {
      if (!l.visible || l.intensity <= 0) return;
      const c = l.clone();
      c.position.copy(l.getWorldPosition(new THREE.Vector3()));
      if (l.isDirectionalLight) { c.target = new THREE.Object3D(); c.target.position.copy(l.target.getWorldPosition(new THREE.Vector3())); out.add(c.target); }
      out.add(c);
    });
    out.updateMatrixWorld(true);
    return out;
  }

  /* ---------- model ---------- */
  function build() {
    if (model) { root.remove(model); disposeTree(model); }
    hits.length = 0; windowLights.length = 0; storeyGroups.length = 0; pocheMeshes.length = 0; ceilings.length = 0; leaves.length = 0;
    buildMaterials();
    const A = analysis, F = FINISHES[cfg.finish], M = mats;
    const cell = A.cell;
    const X = (gx) => (gx - A.cx) * cell, Z = (gy) => (gy - A.cy) * cell;
    model = new THREE.Group();
    model.name = 'plan-model';

    const mode = cfg.mode;
    const storeys = mode === 'cut' ? 1 : cfg.storeys;
    const H = cfg.wallHeight;
    const doorH = Math.min(2.1, H - 0.2), sill = 0.9;
    const elements = mode !== 'massing';

    // furniture & lamps, laid out once per room in storey-local coordinates
    const furn = new Collector();
    if (elements) {
      A.rooms.forEach((r, i) => {
        const rect = { x0: X(r.rect.x), x1: X(r.rect.x + r.rect.w), z0: Z(r.rect.y), z1: Z(r.rect.y + r.rect.h) };
        const doors = A.openings.filter((op) => (op.roomA === r.id || op.roomB === r.id) && ['door', 'opening'].includes(typeOf(op)))
          .map((op) => ({ x: X(op.x + op.w / 2), z: Z(op.y + op.h / 2) }));
        const dz = interior && interior.rooms[i];
        furnishRoom(roomTypes[i], rect, doors, { furniture: cfg.furniture, rugs: cfg.rugs, plants: cfg.plants, lights: cfg.lights, height: H,
          d: dz ? dz.layout : undefined, tag: interior ? i : undefined, prefer: dz ? dz.prefer : null }, furn);
      });
    }
    const coloured = !!interior && cfg.render === 'realistic';
    interiorRooms = interior && elements ? A.rooms.map((r, i) => sketchOf(furn, r, i, X, Z)) : [];

    lastFurn = elements ? furn : null;
    const realistic = cfg.render === 'realistic' && !F.card;
    const detailed = elements && cfg.detail !== 'simple';
    const modelled = new Set();
    let itemGeo = [], accGeo = [], pendGeo = [];
    if (detailed) {
      const items = partBin(), acc = partBin(), pend = partBin();
      furn.items.forEach((it) => {
        if (!hasModel(it.kind)) return;
        const dz = interior && it.tag !== undefined ? interior.rooms[it.tag] : null;
        const st = dz && STYLES[dz.style];
        const parts = itemParts({ ...it, legs: it.legs || (st && LEGS[st.traits.legs]) || undefined });
        if (!parts) return;
        modelled.add(it.id);
        items.add(parts, it.x, it.y || 0, it.z, it.rot, coloured && dz ? tintOf(dz) : null);
      });
      furn.plants.forEach((p, k) => acc.add(plantParts(p, k + 1), p.x, 0, p.z, k * 1.3));
      if (cfg.lights) furn.lamps.forEach((l) => {
        const [x, z] = l.at;
        if (l.table) acc.add(tableLampParts(), x, l.y, z);
        else pend.add(pendantParts(Math.max(0.3, H - l.y - 0.14), Math.round(x * 3 + z * 7)), x, H - 0.004, z);
      });
      itemGeo = items.merge(); accGeo = acc.merge(); pendGeo = pend.merge();
    }
    const dzDefault = { walls: { skirtOnly: true, skirting: F.wood } };
    for (let s = 0; s < storeys; s++) {
      const g = new THREE.Group();
      g.name = `storey-${s}`;
      const y0 = s * (H + SLAB);
      const top = s === storeys - 1;
      const walls = new BoxBatch(), floors = new BoxBatch(), frames = new BoxBatch(), glass = new BoxBatch(), slabs = new BoxBatch(), shades = new BoxBatch(), bands = new BoxBatch();

      A.wallRects.forEach(([x, y, w, h]) => walls.add(X(x), X(x + w), y0, y0 + H, Z(y), Z(y + h)));
      const floorsByTex = {};
      if (cfg.floors && elements) {
        A.roomRects.forEach(([x, y, w, h, id]) => {
          const dz = coloured && interior.rooms[id - 1];
          const tf = !dz && detailed && realistic && !interior && TYPE_FLOOR[roomTypes[id - 1]];
          if (!dz && !tf) { floors.add(X(x), X(x + w), y0, y0 + 0.03, Z(y), Z(y + h), 0.9 + ((id * 37) % 11) / 75); return; }
          const [ft, tint] = dz ? [dz.floor.tex, toLin(dz.floor.tint)] : [tf[0], toLin(tf[1])];
          const fbt = (floorsByTex[ft] = floorsByTex[ft] || new BoxBatch());
          fbt.add(X(x), X(x + w), y0, y0 + 0.03, Z(y), Z(y + h), tint);
        });
      }
      const paint = new BoxBatch();
      if (coloured) paintWalls(paint, A, X, Z, y0, H, furn);
      else if (detailed && realistic) paintWalls(paint, A, X, Z, y0, H, furn, () => dzDefault);
      const curtains = partBin();

      A.openings.forEach((op, i) => {
        let type = typeOf(op);
        if (s > 0 && op.exterior && type === 'door') type = 'window';
        const x0 = X(op.x), x1 = X(op.x + op.w), z0 = Z(op.y), z1 = Z(op.y + op.h);
        const along = op.dir === 'h', L = op.length;
        if (s === 0) {
          const hh = H;
          const hit = new THREE.Mesh(new THREE.BoxGeometry(x1 - x0 + 0.1, hh, z1 - z0 + 0.1), hitMat);
          hit.position.set((x0 + x1) / 2, hh / 2, (z0 + z1) / 2);
          hit.userData.opening = i;
          hit.layers.set(1);
          hits.push(hit); g.add(hit);
        }
        if (!elements) return;
        if (type === 'wall') { walls.add(x0, x1, y0, y0 + H, z0, z1); return; }
        const lintel = (from) => { if (from < H) walls.add(x0, x1, y0 + from, y0 + H, z0, z1); };
        if (type === 'opening') { lintel(Math.min(2.4, H)); return; }

        // sunshade (chajja) over exterior openings, projecting outwards
        if (cfg.shades && op.exterior) {
          const out = -op.swing, p = 0.6, t = 0.08, yy = y0 + doorH + 0.05;
          if (along) { const zf = out < 0 ? z0 : z1; shades.add(x0 - 0.15, x1 + 0.15, yy, yy + t, Math.min(zf, zf + out * p), Math.max(zf, zf + out * p)); }
          else { const xf = out < 0 ? x0 : x1; shades.add(Math.min(xf, xf + out * p), Math.max(xf, xf + out * p), yy, yy + t, z0 - 0.15, z1 + 0.15); }
        }

        if (type === 'window') {
          walls.add(x0, x1, y0, y0 + Math.min(sill, H), z0, z1);
          lintel(doorH);
          const gTop = Math.min(doorH, H);
          if (cfg.windows && gTop > sill) {
            const mx = (x0 + x1) / 2, mz = (z0 + z1) / 2, t = 0.025;
            if (along) glass.add(x0, x1, y0 + sill, y0 + gTop, mz - t, mz + t);
            else glass.add(mx - t, mx + t, y0 + sill, y0 + gTop, z0, z1);
            const panes = Math.max(1, Math.round(L / 0.9));
            for (let k = 0; k <= panes; k++) {
              const f = k / panes, fw = 0.05;
              if (along) { const xx = lerp(x0, x1, f); frames.add(xx - fw / 2, xx + fw / 2, y0 + sill, y0 + gTop, mz - 0.04, mz + 0.04); }
              else { const zz = lerp(z0, z1, f); frames.add(mx - 0.04, mx + 0.04, y0 + sill, y0 + gTop, zz - fw / 2, zz + fw / 2); }
            }
            [sill, gTop - 0.05].forEach((yy) => {
              if (along) frames.add(x0, x1, y0 + yy, y0 + yy + 0.05, mz - 0.04, mz + 0.04);
              else frames.add(mx - 0.04, mx + 0.04, y0 + yy, y0 + yy + 0.05, z0, z1);
            });
            if (ultra && areaReady && op.exterior && cfg.lighting !== 'night') {
              const inn = op.swing, gl = cfg.lighting === 'golden';
              const wl = new THREE.RectAreaLight(gl ? 0xffd2a0 : 0xe4ecff, gl ? 3.2 : 4.2, L * 0.92, gTop - sill);
              const cy = y0 + (sill + gTop) / 2;
              if (along) { const zf = (inn > 0 ? z1 : z0) + inn * 0.02; wl.position.set(mx, cy, zf); wl.lookAt(mx, cy, zf + inn); }
              else { const xf = (inn > 0 ? x1 : x0) + inn * 0.02; wl.position.set(xf, cy, mz); wl.lookAt(xf + inn, cy, mz); }
              wl.visible = false;
              windowLights.push(wl);
              g.add(wl);
            }
            // curtains on the room side of outside windows, drawn back to either side
            const rid = op.roomA || op.roomB;
            if (detailed && op.exterior && H - sill > 0.6 && !['bath', 'kitchen', 'store', 'utility'].includes(roomTypes[rid - 1])) {
              const inn = op.swing, dz = coloured && rid ? interior.rooms[rid - 1] : null;
              const ch = H - 0.12, pw = Math.min(0.42, 0.18 + L * 0.12), tint = dz ? tintOf(dz) : null;
              const rodParts = [{ role: 'metal', geo: new THREE.CylinderGeometry(0.012, 0.012, L + 0.5, 8).rotateZ(Math.PI / 2) }];
              const fx = along ? (inn > 0 ? z1 : z0) + inn * 0.1 : (inn > 0 ? x1 : x0) + inn * 0.1;
              const rot = along ? 0 : Math.PI / 2;
              if (along) {
                curtains.add(rodParts, mx, ch + 0.04, fx, rot);
                curtains.add(curtainParts(pw, ch - 0.02), x0 - 0.2 + pw / 2, 0.02, fx, rot, tint);
                curtains.add(curtainParts(pw, ch - 0.02), x1 + 0.2 - pw / 2, 0.02, fx, rot, tint);
              } else {
                curtains.add(rodParts, fx, ch + 0.04, mz, rot);
                curtains.add(curtainParts(pw, ch - 0.02), fx, 0.02, z0 - 0.2 + pw / 2, rot, tint);
                curtains.add(curtainParts(pw, ch - 0.02), fx, 0.02, z1 + 0.2 - pw / 2, rot, tint);
              }
            }
            // projecting stone sill on the outside face
            if (op.exterior) {
              const out = -op.swing;
              if (along) { const zf = out < 0 ? z0 : z1; frames.add(x0 - 0.05, x1 + 0.05, y0 + sill - 0.05, y0 + sill, Math.min(zf, zf + out * 0.06), Math.max(zf, zf + out * 0.06)); }
              else { const xf = out < 0 ? x0 : x1; frames.add(Math.min(xf, xf + out * 0.06), Math.max(xf, xf + out * 0.06), y0 + sill - 0.05, y0 + sill, z0 - 0.05, z1 + 0.05); }
            }
          }
          return;
        }

        // door: lintel, frame and an open leaf
        lintel(doorH);
        if (!cfg.doors) return;
        const leafH = Math.min(doorH, H) - 0.02, Lw = L - 0.06;
        const mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
        if (along) { frames.add(x0, x0 + 0.04, y0, y0 + doorH, z0, z1); frames.add(x1 - 0.04, x1, y0, y0 + doorH, z0, z1); }
        else { frames.add(x0, x1, y0, y0 + doorH, z0, z0 + 0.04); frames.add(x0, x1, y0, y0 + doorH, z1 - 0.04, z1); }
        const ang = mode === 'cut' ? 90 * DEG : 72 * DEG;
        const hx = along ? x0 + 0.04 : mx, hz = along ? mz : z0 + 0.04;
        const ad = along ? [1, 0] : [0, 1], sd = along ? [0, op.swing] : [op.swing, 0];
        const d = [ad[0] * Math.cos(ang) + sd[0] * Math.sin(ang), ad[1] * Math.cos(ang) + sd[1] * Math.sin(ang)];
        const leaf = new THREE.Mesh(new THREE.BoxGeometry(Lw, leafH, 0.045).translate(Lw / 2, leafH / 2, 0), M.leaf);
        leaf.position.set(hx, y0 + 0.01, hz);
        leaf.rotation.y = Math.atan2(-d[1], d[0]);
        // fully open in the walkthrough: folded back flat against the wall face, out of every doorway
        const back = [-ad[0], -ad[1]];
        leaf.userData.rotModel = leaf.rotation.y;
        leaf.userData.rotWalk = Math.atan2(-back[1], back[0]);
        leaf.userData.posModel = leaf.position.clone();
        const off = (along ? z1 - z0 : x1 - x0) / 2 + 0.03;
        leaf.userData.posWalk = new THREE.Vector3(along ? x0 : hx + sd[0] * off, y0 + 0.01, along ? hz + sd[1] * off : z0);
        leaves.push(leaf);
        leaf.castShadow = leaf.receiveShadow = true;
        leaf.userData.edges = true;
        if (detailed) {
          [[0.08, 0.4], [0.47, 0.92]].forEach(([a, b]) => {
            const pnl = new THREE.Mesh(new THREE.BoxGeometry(Lw - 0.22, leafH * (b - a), 0.062).translate(Lw / 2, leafH * (a + b) / 2, 0), M.leaf);
            pnl.castShadow = pnl.receiveShadow = true;
            leaf.add(pnl);
          });
          const lever = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.018, 0.13).translate(Lw - 0.13, 1.0, 0), M.steel);
          const rose = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.085, 16).rotateX(Math.PI / 2).translate(Lw - 0.07, 1.0, 0), M.steel);
          leaf.add(lever, rose);
        }
        g.add(leaf);
        if (mode === 'cut') {
          const pts = [];
          for (let k = 0; k <= 24; k++) {
            const a = (k / 24) * (Math.PI / 2);
            pts.push(new THREE.Vector3(hx + (ad[0] * Math.cos(a) + sd[0] * Math.sin(a)) * Lw, y0 + 0.05, hz + (ad[1] * Math.cos(a) + sd[1] * Math.sin(a)) * Lw));
          }
          g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), M.line));
        }
      });

      // slab over this storey: always between storeys, on top only with a roof
      if (mode === 'full' && (!top || cfg.roof)) {
        A.footRects.forEach(([x, y, w, h]) => slabs.add(X(x), X(x + w), y0 + H, y0 + H + SLAB, Z(y), Z(y + h)));
        if (top && cfg.parapet) A.ringRects.forEach(([x, y, w, h]) => walls.add(X(x), X(x + w), y0 + H + SLAB, y0 + H + SLAB + 0.9, Z(y), Z(y + h)));
        // floor band: the slab edge reads as a projecting moulding; the parapet gets a coping
        if (detailed && realistic) {
          const e = 0.06;
          A.ringRects.forEach(([x, y, w, h]) => {
            bands.add(X(x) - e, X(x + w) + e, y0 + H + 0.004, y0 + H + SLAB - 0.004, Z(y) - e, Z(y + h) + e);
            if (top && cfg.parapet) bands.add(X(x) - 0.04, X(x + w) + 0.04, y0 + H + SLAB + 0.9, y0 + H + SLAB + 0.96, Z(y) - 0.04, Z(y + h) + 0.04);
          });
        }
      }

      // ceiling: only shown in the walkthrough, so rooms read as rooms from inside
      const ceil = new BoxBatch();
      A.footRects.forEach(([x, y, w, h]) => ceil.add(X(x), X(x + w), y0 + H - 0.02, y0 + H - 0.004, Z(y), Z(y + h)));
      const cm = ceil.build(M.ceiling);
      if (cm) { cm.name = 'ceiling'; cm.visible = false; cm.userData.walkOnly = true; g.add(cm); ceilings.push(cm); }

      // furniture boxes
      const fb = {};
      const tintedBoxes = new BoxBatch(), tintedRugs = new BoxBatch();
      Object.entries(furn.boxes).forEach(([role, list]) => {
        const [base, tg] = role.split('@');
        const dz = tg !== undefined && interior ? interior.rooms[+tg] : null;
        if (base === 'art' && detailed) {                                   // framed prints: frame, white mount, two-tone canvas
          const frame = coloured && dz ? toLin(paletteColour('wood', dz.palette)) : toLin(F.card ? 0xe2d6bd : 0x2f2b27);
          const mount = toLin(F.card ? 0xfbfaf6 : 0xf4f1ea);
          const c1 = coloured && dz ? toLin(paletteColour('art', dz.palette)) : toLin(F.accent), c2 = coloured && dz ? toLin(dz.palette.cushion) : toLin(F.fabric);
          list.forEach(([a, bb, c, d, e, f]) => {
            const thinX = bb - a < f - e, t = 0.012;
            const inset = (m, grow, y0 = c + m, y1 = d - m) => thinX ? [a - grow, bb + grow, y0, y1, e + m, f - m] : [a + m, bb - m, y0, y1, e - grow, f + grow];
            tintedBoxes.add(...[a, bb, y0 + c, y0 + d, e, f], frame);
            const [m0, m1, m2, m3, m4, m5] = inset(0.03, t); tintedBoxes.add(m0, m1, y0 + m2, y0 + m3, m4, m5, mount);
            const split = c + 0.08 + (d - c - 0.16) * 0.42;
            const [p0, p1, p2, p3, p4, p5] = inset(0.08, 2 * t, c + 0.08, split); tintedBoxes.add(p0, p1, y0 + p2, y0 + p3, p4, p5, c2);
            const [q0, q1, q2, q3, q4, q5] = inset(0.08, 2 * t, split, d - 0.08); tintedBoxes.add(q0, q1, y0 + q2, y0 + q3, q4, q5, c1);
          });
          return;
        }
        if (coloured && dz && PALETTE_ROLES[base]) {
          const tint = toLin(paletteColour(base, dz.palette));
          const b = base === 'rug' ? tintedRugs : tintedBoxes;
          list.forEach(([a, bb, c, d, e, f, id]) => { if (!modelled.has(id)) b.add(a, bb, y0 + c, y0 + d, e, f, tint); });
          return;
        }
        const b = (fb[base] = fb[base] || new BoxBatch());
        list.forEach(([a, bb, c, d, e, f, id]) => { if (!modelled.has(id)) b.add(a, bb, y0 + c, y0 + d, e, f); });
      });
      if (cfg.lights && elements && !detailed) {
        const lb = fb.lamp || (fb.lamp = new BoxBatch()), db = fb.dark || (fb.dark = new BoxBatch());
        furn.lamps.forEach((l) => {
          const [x, z] = l.at;
          if (l.table) { db.add(x - 0.06, x + 0.06, y0 + l.y, y0 + l.y + 0.2, z - 0.06, z + 0.06); lb.add(x - 0.13, x + 0.13, y0 + l.y + 0.2, y0 + l.y + 0.4, z - 0.13, z + 0.13); }
          else if (cfg.lighting === 'night') { db.add(x - 0.01, x + 0.01, y0 + l.y + 0.14, y0 + H, z - 0.01, z + 0.01); lb.add(x - 0.15, x + 0.15, y0 + l.y, y0 + l.y + 0.14, z - 0.15, z + 0.15); }
        });
      }

      const add = (mesh, name, opts = {}) => {
        if (!mesh) return null;
        mesh.name = name;
        if (opts.edges) mesh.userData.edges = true;
        if (opts.poche) { const p = new THREE.Mesh(mesh.geometry, M.poche); p.visible = false; p.userData.poche = true; g.add(p); pocheMeshes.push(p); }
        g.add(mesh);
        return mesh;
      };
      // massing reads best with poché wall tops
      add(walls.build([M.wall, mode === 'massing' ? M.pocheTop : M.wall]), 'walls', { edges: true, poche: true });
      add(floors.build([M.floor, M.floor], { colors: true, shadow: false }), 'floors', { edges: cfg.render !== 'realistic' });
      Object.entries(floorsByTex).forEach(([t, b]) => {
        const key = `floor-${t}`;
        if (!M[key]) M[key] = mkMat(key, { color: 0xffffff, map: tex(t), vertexColors: true });
        add(b.build([M[key], M[key]], { colors: true, shadow: false }), `floors-${t}`);
      });
      add(paint.build(M.paint, { colors: true, shadow: false }), 'interior-paint');
      add(tintedBoxes.build(M.tinted, { colors: true }), 'furniture-interior', { edges: true });
      add(tintedRugs.build(M.tinted, { colors: true, shadow: false }), 'furniture-interior-rugs');
      add(frames.build(M.frame), 'frames', { edges: cfg.render === 'blueprint' });
      add(glass.build(M.glass, { shadow: false }), 'glass');
      add(slabs.build(M.slab), 'slabs', { edges: true, poche: true });
      add(bands.build(M.band), 'floor-bands', { edges: true });
      add(shades.build(M.slab), 'sunshades', { edges: true });
      Object.entries(fb).forEach(([role, b]) => add(b.build(M[role] || M.wood, { shadow: role !== 'rug' && role !== 'glass' && role !== 'mirror' }), `furniture-${role}`, { edges: role !== 'rug' }));

      if (detailed) {
        addParts(g, itemGeo, 'furniture-model', y0, { edges: !realistic });
        addParts(g, accGeo, 'accessories', y0);
        addParts(g, curtains.merge(), 'curtains', y0);
        const night = cfg.lighting === 'night' && cfg.render === 'realistic';
        addParts(g, pendGeo, 'pendants', y0, { shadow: false }).forEach((m) => { if (!night) { m.visible = false; m.userData.walkOnly = true; ceilings.push(m); } });
      }
      // plants (instanced foliage)
      if (furn.plants.length && !detailed) {
        const pots = new BoxBatch();
        furn.plants.forEach((p) => pots.add(p.x - 0.16 * p.s, p.x + 0.16 * p.s, y0, y0 + 0.36 * p.s, p.z - 0.16 * p.s, p.z + 0.16 * p.s));
        add(pots.build(M.pot), 'plant-pots', { edges: true });
        const leaves2 = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.32, 0), M.leafGreen, furn.plants.length);
        const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), pos = new THREE.Vector3();
        furn.plants.forEach((p, k) => {
          q.setFromEuler(new THREE.Euler(0, k * 1.7, 0));
          sc.set(p.s, p.s * 1.35, p.s);
          pos.set(p.x, y0 + 0.36 * p.s + 0.36 * p.s, p.z);
          leaves2.setMatrixAt(k, m4.compose(pos, q, sc));
        });
        leaves2.castShadow = true;
        leaves2.name = 'plant-foliage';
        g.add(leaves2);
      }
      model.add(g);
      storeyGroups.push(g);
    }

    if (elements) buildSite();
    if (cfg.render !== 'realistic') addEdges();

    root.add(model);
    model.scale.y = grow < 1 ? 0.0001 : 1;

    const plateTop = plate.material[2];
    plateTop.map = cfg.underlay ? plateTex : null;
    plateTop.color.set(cfg.render === 'blueprint' ? 0x1f4a73 : cfg.underlay ? 0xffffff : cfg.landscape ? 0xb9c4a8 : 0xe6ebe0);
    plateTop.transparent = cfg.render === 'blueprint';
    plateTop.opacity = cfg.render === 'blueprint' ? 0.35 : 1;
    plateTop.needsUpdate = true;

    applyLighting();
    walk.invalidate();
    applyLive();
    buildLabels();
    return stats();
  }

  /* ---------- site: lawn, trees, entrance path, compound wall, people ---------- */
  function buildSite() {
    const A = analysis, M = mats, cell = A.cell;
    const g = new THREE.Group();
    g.name = 'site';
    const fx0 = (A.bbox.x0 - A.cx) * cell, fx1 = (A.bbox.x1 - A.cx) * cell;
    const fz0 = (A.bbox.y0 - A.cy) * cell, fz1 = (A.bbox.y1 - A.cy) * cell;
    const off = 3.5;
    const detailed = cfg.detail !== 'simple';
    const realistic = cfg.render === 'realistic' && !FINISHES[cfg.finish].card;
    const site = partBin();
    const X = (gx) => (gx - A.cx) * cell, Z = (gy) => (gy - A.cy) * cell;
    const foot = A.footRects.map(([x, y, w, h]) => [X(x), X(x + w), Z(y), Z(y + h)]);
    const clash = (x0, x1, z0, z1, m = 0) => foot.some(([a, b, c, d]) => x1 > a - m && x0 < b + m && z1 > c - m && z0 < d + m);
    const entrance = A.openings.find((op) => op.exterior && typeOf(op) === 'door');
    let path = null;
    if (entrance) {
      const out = -entrance.swing;
      const w = entrance.length + 0.5;
      if (entrance.dir === 'h') {
        const xc = X(entrance.x + entrance.w / 2), zf = out < 0 ? Z(entrance.y) : Z(entrance.y + entrance.h);
        path = { x0: xc - w / 2, x1: xc + w / 2, z0: Math.min(zf, zf + out * (Math.abs((out < 0 ? fz0 : fz1) - zf) + off + 1)), z1: Math.max(zf, zf + out * (Math.abs((out < 0 ? fz0 : fz1) - zf) + off + 1)), axis: 'z', side: out < 0 ? 'N' : 'S' };
      } else {
        const zc = Z(entrance.y + entrance.h / 2), xf = out < 0 ? X(entrance.x) : X(entrance.x + entrance.w);
        path = { z0: zc - w / 2, z1: zc + w / 2, x0: Math.min(xf, xf + out * (Math.abs((out < 0 ? fx0 : fx1) - xf) + off + 1)), x1: Math.max(xf, xf + out * (Math.abs((out < 0 ? fx0 : fx1) - xf) + off + 1)), axis: 'x', side: out < 0 ? 'W' : 'E' };
      }
    }

    if (cfg.landscape) {
      const S = Math.max(fx1 - fx0, fz1 - fz0) + off * 2 + 20;
      const lawn = new THREE.Mesh(new THREE.BoxGeometry(S, 0.1, S).translate(0, -0.17, 0), M.lawn);
      M.lawn.map && M.lawn.map.repeat.set(S / 2, S / 2);
      if (M.lawn.normalMap) { M.lawn.normalMap = M.lawn.normalMap.clone(); M.lawn.normalMap.repeat.set(S / 0.7, S / 0.7); M.lawn.normalMap.needsUpdate = true; }
      lawn.receiveShadow = true; lawn.name = 'lawn';
      g.add(lawn);
      const pb = new BoxBatch();
      if (path) pb.add(path.x0, path.x1, -0.12, -0.1, path.z0, path.z1);
      const avoid = [];
      if (detailed) {
        // plinth: a stone band where the house meets the ground
        const pl = new BoxBatch();
        foot.forEach(([a, b, c, d]) => pl.add(a - 0.05, b + 0.05, -0.12, 0.02, c - 0.05, d + 0.05));
        const pm = pl.build(M.plinth); pm.name = 'plinth'; pm.userData.edges = true; g.add(pm);
        if (path) {                                                         // entrance step, bollard lights along the path
          const L = path.axis === 'z' ? path.z1 - path.z0 : path.x1 - path.x0;
          const near = path.side === 'N' || path.side === 'W' ? 1 : 0;    // the house end of the path
          const st = new BoxBatch(), sd = 0.4;
          if (path.axis === 'z') { const zf = near ? path.z1 : path.z0, k = near ? -1 : 1; st.add(path.x0, path.x1, -0.12, -0.05, Math.min(zf, zf + k * sd), Math.max(zf, zf + k * sd)); }
          else { const xf = near ? path.x1 : path.x0, k = near ? -1 : 1; st.add(Math.min(xf, xf + k * sd), Math.max(xf, xf + k * sd), -0.12, -0.05, path.z0, path.z1); }
          const sm = st.build(M.plinth); sm.name = 'entrance-step'; sm.userData.edges = true; g.add(sm);
          for (let t = 1.6; t < L - 1; t += 2.4) {
            [-1, 1].forEach((sgn) => {
              const x = path.axis === 'z' ? (sgn < 0 ? path.x0 - 0.25 : path.x1 + 0.25) : (near ? path.x1 - t : path.x0 + t);
              const z = path.axis === 'z' ? (near ? path.z1 - t : path.z0 + t) : (sgn < 0 ? path.z0 - 0.25 : path.z1 + 0.25);
              if (!clash(x - 0.1, x + 0.1, z - 0.1, z + 0.1, 0.3)) site.add(bollardParts(), x, -0.1, z);
            });
          }
          // a parked car on a paved pad beside the path, between the house and the boundary
          const along = path.axis === 'z';
          const mid = along ? (path.side === 'N' ? fz0 - off / 2 : fz1 + off / 2) : (path.side === 'W' ? fx0 - off / 2 : fx1 + off / 2);
          const lim0 = (along ? fx0 : fz0) - off + 0.5, lim1 = (along ? fx1 : fz1) + off - 0.5;
          const p0 = along ? path.x0 : path.z0, p1 = along ? path.x1 : path.z1;
          for (const c of [p1 + 3.2, p0 - 3.2]) {
            if (c - 2.5 < lim0 || c + 2.5 > lim1) continue;
            const r = along ? [c - 2.5, c + 2.5, mid - 1.25, mid + 1.25] : [mid - 1.25, mid + 1.25, c - 2.5, c + 2.5];
            if (clash(r[0], r[1], r[2], r[3], 0.2)) continue;
            pb.add(r[0], r[1], -0.12, -0.1, r[2], r[3]);
            avoid.push(r);
            site.add(carParts(), along ? c : mid, -0.1, along ? mid : c, along ? 0 : Math.PI / 2);
            break;
          }
        }
        // hedges and shrubs along the house, kept clear of the path
        let seedS = 1;
        const sides = [['N', fz0 - 0.65], ['S', fz1 + 0.65], ['W', fx0 - 0.65], ['E', fx1 + 0.65]];
        sides.forEach(([side, at]) => {
          const horiz = side === 'N' || side === 'S';
          const a0 = horiz ? fx0 : fz0, a1 = horiz ? fx1 : fz1;
          for (let a = a0 + 0.3; a + 1.2 <= a1 - 0.3; a += 1.9) {
            const r = horiz ? [a, a + 1.2, at - 0.35, at + 0.35] : [at - 0.35, at + 0.35, a, a + 1.2];
            if (clash(r[0], r[1], r[2], r[3], 0.15)) continue;
            if (avoid.some((q) => r[1] > q[0] && r[0] < q[1] && r[3] > q[2] && r[2] < q[3])) continue;
            if (path && r[1] > path.x0 - 0.8 && r[0] < path.x1 + 0.8 && r[3] > path.z0 - 0.8 && r[2] < path.z1 + 0.8) continue;
            site.add(shrubParts(1.2, seedS++), (r[0] + r[1]) / 2, -0.12, (r[2] + r[3]) / 2, horiz ? 0 : Math.PI / 2);
          }
        });
      }
      if (path || detailed) {
        const m = pb.build(M.paving, { shadow: false });
        if (m) { m.name = 'path'; m.userData.edges = true; g.add(m); }
      }
      // trees on a loose ring around the house, kept off the path
      const trees = [];
      const per = 2 * (fx1 - fx0 + fz1 - fz0) + 8 * off;
      const count = clamp(Math.round(per / 9), 4, 14);
      let sd = 7;
      const r = () => { sd = (sd * 16807) % 2147483647; return sd / 2147483647; };
      for (let k = 0; k < count * 3 && trees.length < count; k++) {
        const side = k % 4, t = r();
        const d = off + 1.2 + r() * 3;
        let x, z;
        if (side === 0) { x = lerp(fx0 - d, fx1 + d, t); z = fz0 - d; }
        else if (side === 1) { x = fx1 + d; z = lerp(fz0 - d, fz1 + d, t); }
        else if (side === 2) { x = lerp(fx0 - d, fx1 + d, t); z = fz1 + d; }
        else { x = fx0 - d; z = lerp(fz0 - d, fz1 + d, t); }
        if (path && x > path.x0 - 1.6 && x < path.x1 + 1.6 && z > path.z0 - 1.6 && z < path.z1 + 1.6) continue;
        if (trees.some((q) => Math.hypot(q.x - x, q.z - z) < 3.2)) continue;
        trees.push({ x, z, s: 0.6 + r() * 0.45 });
      }
      if (trees.length && detailed) trees.forEach((t, k) => site.add(treeParts(t, k + 1), t.x, -0.12, t.z, k * 1.1));
      else if (trees.length) {
        const trunk = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.1, 0.16, 1, 6).translate(0, 0.5, 0), M.trunk, trees.length);
        const crown = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), M.leafLight, trees.length);
        const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), pos = new THREE.Vector3();
        trees.forEach((t, k) => {
          trunk.setMatrixAt(k, m4.compose(pos.set(t.x, -0.12, t.z), q, sc.set(t.s, 2.2 * t.s, t.s)));
          crown.setMatrixAt(k, m4.compose(pos.set(t.x, 2.2 * t.s + 0.8 * t.s, t.z), q.setFromEuler(new THREE.Euler(0, k, 0)), sc.set(1.15 * t.s, 1.0 * t.s, 1.15 * t.s)));
          q.identity();
        });
        trunk.castShadow = crown.castShadow = true;
        trunk.name = 'tree-trunks'; crown.name = 'tree-crowns';
        g.add(trunk, crown);
      }
    }

    if (cfg.compound) {
      const cb = new BoxBatch(), t = 0.2, h = 1.2, y = -0.12;
      const X0 = fx0 - off, X1 = fx1 + off, Z0 = fz0 - off, Z1 = fz1 + off;
      const gate = path ? { a: (path.axis === 'z' ? path.x0 : path.z0) - 0.5, b: (path.axis === 'z' ? path.x1 : path.z1) + 0.5, side: path.side } : null;
      const run = (side, a0, a1, fixed) => {
        const segs = gate && gate.side === side ? [[a0, gate.a], [gate.b, a1]] : [[a0, a1]];
        segs.forEach(([a, b]) => {
          if (b - a < 0.05) return;
          if (side === 'N' || side === 'S') cb.add(a, b, y, y + h, fixed - t / 2, fixed + t / 2);
          else cb.add(fixed - t / 2, fixed + t / 2, y, y + h, a, b);
        });
      };
      run('N', X0, X1, Z0); run('S', X0, X1, Z1); run('W', Z0, Z1, X0); run('E', Z0, Z1, X1);
      const m = cb.build(M.compound); m.name = 'compound-wall'; m.userData.edges = true; g.add(m);
      if (detailed) {
        // pillars at the corners, every few metres and either side of the gate; a coping on top; a steel gate
        const pil = new BoxBatch(), cop = new BoxBatch(), ps = 0.36;
        const pillar = (x, z) => pil.add(x - ps / 2, x + ps / 2, y, y + h + 0.18, z - ps / 2, z + ps / 2);
        const line = (side, a0, a1, fixed) => {
          const horiz = side === 'N' || side === 'S';
          const stops = [a0, a1];
          const n = Math.max(1, Math.round((a1 - a0) / 3.2));
          for (let k = 1; k < n; k++) stops.push(a0 + ((a1 - a0) * k) / n);
          if (gate && gate.side === side) stops.push(gate.a, gate.b);
          stops.forEach((a) => {
            if (gate && gate.side === side && a > gate.a + 0.1 && a < gate.b - 0.1) return;
            if (horiz) pillar(a, fixed); else pillar(fixed, a);
          });
          const segs = gate && gate.side === side ? [[a0, gate.a], [gate.b, a1]] : [[a0, a1]];
          segs.forEach(([a, b]) => {
            if (b - a < 0.05) return;
            if (horiz) cop.add(a, b, y + h, y + h + 0.06, fixed - t / 2 - 0.04, fixed + t / 2 + 0.04);
            else cop.add(fixed - t / 2 - 0.04, fixed + t / 2 + 0.04, y + h, y + h + 0.06, a, b);
          });
        };
        line('N', X0, X1, Z0); line('S', X0, X1, Z1); line('W', Z0, Z1, X0); line('E', Z0, Z1, X1);
        const pm = pil.build(M.pillar); pm.name = 'compound-pillars'; pm.userData.edges = true; g.add(pm);
        const cm = cop.build(M.coping); cm.name = 'compound-coping'; cm.userData.edges = true; g.add(cm);
        if (gate) {
          const gw = gate.b - gate.a - ps, gc = (gate.a + gate.b) / 2, fixed = gate.side === 'N' ? Z0 : gate.side === 'S' ? Z1 : gate.side === 'W' ? X0 : X1;
          const horiz = gate.side === 'N' || gate.side === 'S';
          [-1, 1].forEach((sg) => {
            const a = gc + sg * gw / 4;
            site.add(gateParts(gw / 2 - 0.03, h + 0.05), horiz ? a : fixed, y, horiz ? fixed : a, horiz ? 0 : Math.PI / 2);
          });
        }
      }
    }

    if (cfg.people) {
      const spots = [];
      if (path) spots.push(path.axis === 'z' ? [(path.x0 + path.x1) / 2 + 0.4, -0.12, path.side === 'N' ? path.z0 + 1.2 : path.z1 - 1.2] : [path.side === 'W' ? path.x0 + 1.2 : path.x1 - 1.2, -0.12, (path.z0 + path.z1) / 2 + 0.4]);
      const byArea = A.rooms.map((r, i) => ({ r, i })).filter(({ i }) => ['living', 'dining', 'kitchen', 'balcony'].includes(roomTypes[i])).sort((a, b) => b.r.area - a.r.area);
      byArea.slice(0, 2).forEach(({ r }) => {
        const rx = (r.rect.x + r.rect.w * 0.5 - A.cx) * cell, rz = (r.rect.y + r.rect.h * 0.62 - A.cy) * cell;
        spots.push([rx + 0.4, 0.03, rz]);
      });
      const tones = [0xb7a58f, 0x8f9a86, 0xc7b49a, 0x9a8f86];
      if (detailed) {
        spots.forEach(([x, y, z], k) => {
          const pg = partBin();
          pg.add(personParts(1.62 + (k % 3) * 0.08, k), x, y, z, k * 2.1 + 0.6);
          const grp = new THREE.Group();
          grp.name = 'person';
          addParts(grp, pg.merge(), 'person-part', 0);
          g.add(grp);
        });
      } else spots.forEach(([x, y, z], k) => {
        const mat = cfg.render === 'realistic' && !FINISHES[cfg.finish].card ? mkMat('person', { color: tones[k % tones.length] }) : M.person;
        if (mat !== M.person) mats[`person${k}`] = mat;
        const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.17, 1.05, 4, 10), mat);
        body.position.set(x, y + 0.17 + 0.525, z);
        const head = new THREE.Mesh(new THREE.SphereGeometry(0.11, 12, 8), mat);
        head.position.set(x, y + 1.6, z);
        body.castShadow = head.castShadow = true;
        body.name = head.name = 'person';
        g.add(body, head);
      });
    }
    addParts(g, site.merge(), 'site', 0, { edges: !realistic });
    model.add(g);
  }

  function addEdges() {
    const lines = [];
    model.traverse((o) => {
      if (!o.isMesh || !o.userData.edges || o.userData.poche) return;
      const e = new THREE.LineSegments(new THREE.EdgesGeometry(o.geometry, 25), mats.edge);
      e.userData.isEdge = true;
      // door leaves turn in the walkthrough: their outline rides along as a child
      if (o.userData.rotWalk !== undefined) { lines.push([o, e]); return; }
      e.position.copy(o.position); e.rotation.copy(o.rotation); e.scale.copy(o.scale);
      lines.push([o.parent, e]);
    });
    lines.forEach(([p, e]) => p.add(e));
  }

  /* ---------- live settings (no rebuild) ---------- */
  function sectionY() {
    if (cfg.mode === 'cut') return 1.2;
    if (cfg.section) return cfg.sectionHeight;
    return null;
  }
  function applyLive() {
    const walking = walk.active;
    const cut = walking ? null : sectionY();
    renderer.clippingPlanes = cut === null ? [] : [clipPlane];
    clipPlane.constant = cut === null ? 1e6 : cut;
    pocheMeshes.forEach((p) => { p.visible = cut !== null; });
    ceilings.forEach((c) => { c.visible = walking; });
    windowLights.forEach((l) => { l.visible = walking && !tracer; });
    // ultra: outdoors the sky lights the model; indoors a neutral fill, with daylight coming in through the windows
    if (ultra && skyEnv && !tracer) {
      scene.environment = walking ? envMap() : skyEnv;
      scene.environmentIntensity = walking ? (cfg.lighting === 'night' ? 0.08 : 0.35) : cfg.lighting === 'night' ? 0.45 : cfg.lighting === 'golden' ? 0.32 : 0.26;
    }
    leaves.forEach((l) => { l.rotation.y = walking ? l.userData.rotWalk : l.userData.rotModel; l.position.copy(walking ? l.userData.posWalk : l.userData.posModel); });
    walkFill.intensity = walking ? (cfg.lighting === 'night' ? 0.25 : cfg.render === 'realistic' ? (ultra ? 0.18 : hq ? 0.35 : 1.05) : 0.6) : 0;
    if (model) model.traverse((o) => { if (o.name === 'person') o.visible = !walking; });
    if (mats.wall && cfg.render !== 'blueprint') {
      const x = cfg.xray < 1 && !walking;
      mats.wall.transparent = x; mats.wall.opacity = x ? cfg.xray : 1; mats.wall.depthWrite = !x; mats.wall.needsUpdate = true;
      if (mats.paint) { mats.paint.transparent = x; mats.paint.opacity = x ? cfg.xray : 1; mats.paint.depthWrite = !x; mats.paint.needsUpdate = true; }
    }
    const H = cfg.wallHeight;
    storeyGroups.forEach((g, k) => { g.position.y = k * (cfg.mode === 'full' ? cfg.explode : 0); });
    controls.autoRotate = !!cfg.autoRotate && !reduced && !walking;
    // interior lights at night, in the storey whose floor is visible
    const night = cfg.lighting === 'night' && cfg.render === 'realistic' && cfg.mode !== 'massing';
    const k = labelStorey();
    const yBase = k * (H + SLAB) + k * (cfg.mode === 'full' ? cfg.explode : 0);
    const rooms = analysis ? analysis.rooms.map((r, i) => ({ r, i })).filter(({ i }) => roomTypes[i] !== 'empty').sort((a, b) => b.r.area - a.r.area) : [];
    lamps.forEach((l, i) => {
      const it = rooms[i];
      if (!night || !it) { l.intensity = 0; l.castShadow = false; return; }
      const A = analysis;
      l.position.set((it.r.lx + 0.5 - A.cx) * A.cell, yBase + Math.min(H - 0.5, (cut ?? 99) - 0.2), (it.r.ly + 0.5 - A.cy) * A.cell);
      l.intensity = clamp(it.r.area * 0.9, 6, 22);
      const dz = interior && interior.rooms[it.i];
      if (dz) { const [r, g, b] = kelvinRgb(dz.kelvin); l.color.setRGB(r, g, b * 0.92, THREE.SRGBColorSpace); } else l.color.set(0xffc98a);
      l.distance = Math.sqrt(it.r.area) * 2.2 + 2;
      l.castShadow = ultra && i < 2;
      if (l.castShadow) { l.shadow.mapSize.set(512, 512); l.shadow.bias = -0.002; l.shadow.radius = 4; }
    });
  }
  function labelStorey() {
    if (walk.active) return walk.storey;
    const storeys = cfg.mode === 'cut' ? 1 : cfg.storeys;
    const cut = sectionY();
    if (cut !== null) return clamp(Math.floor(cut / (cfg.wallHeight + SLAB)), 0, storeys - 1);
    return storeys - 1;
  }

  function stats() {
    const count = (t) => analysis.openings.filter((op) => typeOf(op) === t).length;
    return {
      doors: count('door'), windows: count('window'), openings: count('opening'),
      rooms: analysis.rooms.length, width: analysis.width, depth: analysis.depth,
      builtUp: analysis.builtUp, carpet: analysis.carpet, coverage: analysis.coverage,
      walls: analysis.wallRects.length, grid: analysis.grid
    };
  }

  /* ---------- labels: room names/areas and overall dimensions ---------- */
  function buildLabels() {
    labelEls.forEach((l) => l.el.remove());
    labelEls = [];
    if (!labelsEl) return;
    const A = analysis;
    const roofed = cfg.mode === 'full' && cfg.roof && sectionY() === null;
    if (cfg.labels && !roofed) {
      A.rooms.forEach((r, i) => {
        if (r.area < 1.5) return;
        const el = document.createElement('span');
        el.className = A.rooms.length > 12 ? 'room-pin compact' : 'room-pin';
        el.innerHTML = `<b>${i + 1}</b><span>${ROOM_TYPES[roomTypes[i]] || 'Room'}</span><em>${r.area.toFixed(1)} m²</em>`;
        labelsEl.appendChild(el);
        labelEls.push({ el, at: new THREE.Vector3((r.lx + 0.5 - A.cx) * A.cell, 0, (r.ly + 0.5 - A.cy) * A.cell), room: true });
      });
    }
    if (dimLines) { root.remove(dimLines); dimLines.geometry.dispose(); dimLines = null; }
    if (cfg.dimensions) {
      const fx0 = (A.bbox.x0 - A.cx) * A.cell, fx1 = (A.bbox.x1 - A.cx) * A.cell;
      const fz0 = (A.bbox.y0 - A.cy) * A.cell, fz1 = (A.bbox.y1 - A.cy) * A.cell;
      const o = 1.3, y = 0.02, t = 0.25, pts = [];
      const seg = (a, b) => pts.push(a[0], y, a[1], b[0], y, b[1]);
      seg([fx0, fz1 + o], [fx1, fz1 + o]); seg([fx0, fz1 + o - t], [fx0, fz1 + o + t]); seg([fx1, fz1 + o - t], [fx1, fz1 + o + t]);
      seg([fx1 + o, fz0], [fx1 + o, fz1]); seg([fx1 + o - t, fz0], [fx1 + o + t, fz0]); seg([fx1 + o - t, fz1], [fx1 + o + t, fz1]);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      dimLines = new THREE.LineSegments(geo, cfg.render === 'blueprint' ? mats.edge : mats.line);
      dimLines.name = 'dimensions';
      root.add(dimLines);
      [[`${(fx1 - fx0).toFixed(2)} m`, [(fx0 + fx1) / 2, fz1 + o]], [`${(fz1 - fz0).toFixed(2)} m`, [fx1 + o, (fz0 + fz1) / 2]]].forEach(([txt, [x, z]]) => {
        const el = document.createElement('span');
        el.className = 'dim-pin';
        el.textContent = txt;
        labelsEl.appendChild(el);
        labelEls.push({ el, at: new THREE.Vector3(x, y, z), room: false });
      });
    }
  }
  let dimLines = null;

  function makePlate(src) {
    if (plate) { root.remove(plate); disposeTree(plate); }
    if (plateTex) plateTex.dispose();
    plateTex = new THREE.CanvasTexture(rasterise(src, 2048));
    plateTex.colorSpace = THREE.SRGBColorSpace;
    plateTex.anisotropy = 8;
    const A = analysis, W = A.gw * A.cell, D = A.gh * A.cell;
    const edge = new THREE.MeshLambertMaterial({ color: 0xe6ebe0 });
    const top = new THREE.MeshLambertMaterial({ map: plateTex });
    plate = new THREE.Mesh(new THREE.BoxGeometry(W, 0.1, D).translate(0, -0.06, 0), [edge, edge, top, edge, edge, edge]);
    plate.position.set((A.gw / 2 - A.cx) * A.cell, -0.005, (A.gh / 2 - A.cy) * A.cell);
    plate.receiveShadow = true;
    plate.name = 'drawing';
    root.add(plate);
    size = Math.max(A.width, A.depth) + 8;
    const r = size * 0.85;
    Object.assign(sun.shadow.camera, { left: -r, right: r, top: r, bottom: -r, near: 0.5, far: size * 6 });
    sun.shadow.camera.updateProjectionMatrix();
    camera.far = size * 25;
    camera.updateProjectionMatrix();
    controls.maxDistance = size * 5;
    controls.minDistance = 1;
  }

  /* ---------- camera ---------- */
  let tween = null;
  function viewPose(name) {
    const A = analysis;
    const s = Math.max(A.width, A.depth);
    const storeys = cfg.mode === 'cut' ? 1 : cfg.storeys;
    const tall = storeys * (cfg.wallHeight + SLAB) + (cfg.mode === 'full' ? (storeys - 1) * cfg.explode : 0);
    const k = Math.max(1, 1.05 / Math.max(0.3, camera.aspect));
    if (name === 'top') return { pos: new THREE.Vector3(0, s * 2.1 * k + tall, 0.001), target: new THREE.Vector3(0, 0, 0) };
    if (name === 'front') {
      const d = Math.max(s, tall * 2) * 2.0 * k;
      return { pos: new THREE.Vector3(0, tall * 0.55 + 1.2, A.depth / 2 + d), target: new THREE.Vector3(0, tall * 0.45, 0) };
    }
    if (name === 'eye') {
      const room = A.rooms.reduce((a, b) => (b.area > a.area ? b : a), A.rooms[0]);
      const ls = labelStorey();
      const base = ls * (cfg.wallHeight + SLAB + (cfg.mode === 'full' ? cfg.explode : 0));
      const eyeY = base + Math.min(1.6, (sectionY() ?? 99) - 0.2);
      if (!room) return { pos: new THREE.Vector3(0, eyeY, s), target: new THREE.Vector3(0, base + 1, 0) };
      const W = (gx) => (gx - A.cx) * A.cell, D = (gy) => (gy - A.cy) * A.cell;
      const { x, y, w, h } = room.rect;
      const pz = D(room.ly + 0.5), px = W(room.lx + 0.5);
      if (w >= h) return { pos: new THREE.Vector3(W(x + w * 0.06), eyeY, pz), target: new THREE.Vector3(W(x + w), eyeY - 0.2, pz) };
      return { pos: new THREE.Vector3(px, eyeY, D(y + h * 0.06)), target: new THREE.Vector3(px, eyeY - 0.2, D(y + h)) };
    }
    const d = s * 1.7 * k + tall * 1.1;
    return { pos: new THREE.Vector3(d * 0.55, d * 0.95 + tall * 0.3, d * 0.72), target: new THREE.Vector3(0, tall * 0.35, 0) };
  }
  function goTo(name, snap) {
    if (name === 'eye') { grow = 1; if (model) model.scale.y = 1; walk.enter(walk.active ? walk.storey : labelStorey()); return; }
    if (walk.active) walk.exit();
    const p = viewPose(name);
    if (snap || reduced) { camera.position.copy(p.pos); controls.target.copy(p.target); controls.update(); tween = null; return; }
    tween = { fromP: camera.position.clone(), fromT: controls.target.clone(), toP: p.pos, toT: p.target, t: 0 };
  }

  /* ---------- walkthrough ---------- */
  const walk = createWalk({
    camera, canvas, controls, mapCanvas,
    ctx: {
      analysis: () => analysis,
      cfg: () => cfg,
      typeOf,
      roomTypes: () => roomTypes,
      furniture: () => lastFurn,
      storeys: () => (cfg.mode === 'cut' ? 1 : cfg.storeys),
      storeyBase: (k) => k * (cfg.wallHeight + SLAB) + (storeyGroups[k] ? storeyGroups[k].position.y : 0),
      onToggle: () => { applyLive(); },
      onChange: (st) => onWalk && onWalk(st)
    }
  });

  /* ---------- picking openings ---------- */
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  ray.layers.enable(1);
  let down = null;
  const pick = (e) => {
    const r = canvas.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hit = ray.intersectObjects(hits, false)[0];
    return hit ? hit.object.userData.opening : -1;
  };
  canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; });
  canvas.addEventListener('pointerup', (e) => {
    if (!down || !analysis || cfg.mode === 'massing' || walk.active) return;
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
    down = null;
    if (moved > 5) return;
    const i = pick(e);
    if (i < 0) return;
    const op = analysis.openings[i];
    const order = ['door', 'window', 'opening', 'wall'];
    const next = order[(order.indexOf(typeOf(op)) + 1) % order.length];
    if (next === op.type) overrides.delete(op.key); else overrides.set(op.key, next);
    const st = build();
    onPick && onPick(next, st);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (e.buttons || !analysis || cfg.mode === 'massing' || walk.active) { canvas.style.cursor = ''; return; }
    canvas.style.cursor = pick(e) >= 0 ? 'pointer' : '';
  });

  /* ---------- render loop ---------- */
  let aspect = 1, visible = true;
  const resize = () => {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    aspect = w / h;
    renderer.setSize(w, h, false);
    if (composer) composer.setSize(w, h);
    camera.aspect = aspect;
    camera.updateProjectionMatrix();
  };
  new ResizeObserver(resize).observe(canvas);
  resize();
  new IntersectionObserver((es) => { visible = es[0].isIntersecting; }).observe(canvas);

  const v = new THREE.Vector3();
  let prev = performance.now();
  const loop = (now) => {
    const raw = (now - prev) / 1000, dt = Math.min(0.05, raw);
    prev = now;
    if (hq && autoQuality && !aoOff && visible && !document.hidden) {
      slow = raw > 0.07 && raw < 1 ? slow + 1 : Math.max(0, slow - 1);
      if (slow > 40) { aoOff = true; renderer.setPixelRatio(1); if (composer) composer.setPixelRatio(1); resize(); }
    }
    if (tracer) {
      if (tracer.samples < tracer.maxSamples) {
        tracer.renderSample();
        if (tracer.onProgress) tracer.onProgress(Math.floor(tracer.samples), tracer.maxSamples);
      }
      requestAnimationFrame(loop);
      return;
    }
    if (visible && !document.hidden && model) {
      if (grow < 1) { grow = Math.min(1, grow + dt / 1.3); model.scale.y = Math.max(0.0001, 1 - Math.pow(1 - grow, 3)); }
      if (walk.active) { tween = null; walk.update(dt); }
      else if (tween) {
        tween.t = Math.min(1, tween.t + dt / 0.9);
        const k = 1 - Math.pow(1 - tween.t, 3);
        camera.position.lerpVectors(tween.fromP, tween.toP, k);
        controls.target.lerpVectors(tween.fromT, tween.toT, k);
        if (tween.t >= 1) tween = null;
      }
      if (!walk.active) controls.update();
      draw();
      if (labelEls.length && walk.active) labelEls.forEach((l) => { l.el.style.opacity = 0; });
      else if (labelEls.length) {
        const w = canvas.clientWidth, h = canvas.clientHeight;
        const ls = labelStorey();
        const ly = ls * (cfg.wallHeight + SLAB + (cfg.mode === 'full' ? cfg.explode : 0)) + 0.1;
        const cut = sectionY();
        const inside = camera.position.y < (cut ?? (cfg.mode === 'cut' ? 1.2 : (ls + 1) * (cfg.wallHeight + SLAB)));
        labelEls.forEach((l) => {
          v.copy(l.at);
          if (l.room) v.y = ly * model.scale.y;
          v.project(camera);
          const off = (l.room && inside) || v.z > 1 || Math.abs(v.x) > 1.05 || Math.abs(v.y) > 1.05;
          l.el.style.opacity = off ? 0 : 1;
          l.el.style.transform = `translate(${((v.x * 0.5 + 0.5) * w).toFixed(1)}px, ${((-v.y * 0.5 + 0.5) * h).toFixed(1)}px) translate(-50%, -50%)`;
        });
      }
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);

  /* ---------- API ---------- */
  const api = {
    load(src, config) {
      cfg = { ...config };
      const a = analysePlan(src, cfg);
      if (!a) return null;
      if (walk.active) walk.exit();
      analysis = a; source = src;
      overrides.clear();
      interior = null;
      roomTypes = guessRoomTypes(analysis);
      makePlate(src);
      grow = reduced ? 1 : 0;
      const st = build();
      goTo('axo', true);
      return st;
    },
    reanalyse(config) {
      if (!source) return null;
      const reframe = Math.abs(config.width - cfg.width) / cfg.width > 0.15;
      cfg = { ...config };
      const a = analysePlan(source, cfg);
      if (!a) return null;
      analysis = a;
      interior = null;
      roomTypes = guessRoomTypes(analysis);
      makePlate(source);
      const st = build();
      if (reframe) goTo('axo');
      return st;
    },
    configure(config) {
      if (!analysis) return null;
      const reframe = config.storeys !== cfg.storeys || config.mode !== cfg.mode;
      cfg = { ...config };
      const st = build();
      if (reframe) goTo('axo');
      return st;
    },
    /** settings that change without rebuilding geometry */
    live(config) {
      if (!analysis) return;
      const relabel = config.section !== cfg.section || config.sectionHeight !== cfg.sectionHeight || config.explode !== cfg.explode;
      const reframe = config.explode !== cfg.explode && !tween;
      cfg = { ...config };
      sun.castShadow = cfg.shadows && cfg.render !== 'blueprint';
      applyLive();
      if (relabel) buildLabels();
      if (reframe && Math.abs(config.explode - (this._lastFrameExplode ?? 0)) > 0.8) { this._lastFrameExplode = config.explode; goTo('axo'); }
    },
    setSun(t) { sunT = t; if (cfg) applyLighting(); },
    setRoomType(i, type) { roomTypes[i] = type; return build(); },
    /** the choices made on the plan itself (room types, doors/windows switched), for saving */
    planState() { return { roomTypes: roomTypes.slice(), overrides: [...overrides] }; },
    /** puts saved choices back on the plan that is loaded now */
    restorePlan({ roomTypes: rt, overrides: ov } = {}) {
      if (!analysis) return null;
      if (Array.isArray(rt) && rt.length === analysis.rooms.length) roomTypes = rt.map((t, i) => (ROOM_TYPES[t] ? t : roomTypes[i]));
      overrides.clear();
      (ov || []).forEach(([k, v]) => overrides.set(k, v));
      return build();
    },
    /** apply a design from interior.js (or null to go back to the default furnishing) */
    setInterior(design) { interior = design || null; return analysis ? build() : null; },
    get interior() { return interior; },
    interiorRooms: () => interiorRooms,
    get roomTypes() { return roomTypes.slice(); },
    view: (name) => analysis && goTo(name),
    walk: {
      get active() { return walk.active; },
      enter: () => analysis && goTo('eye'),
      exit: () => walk.exit(),
      rooms: () => (analysis ? walk.rooms() : []),
      goToRoom: (i) => walk.goToRoom(i),
      stepRoom: (d) => walk.stepRoom(d),
      setStorey: (k) => walk.setStorey(k),
      setEye: (n) => walk.setEye(n),
      setLens: (n) => walk.setLens(n),
      pad: (d, on) => walk.pad(d, on),
      refreshMap: () => walk.refreshMap(),
      state: () => walk.state()
    },
    replay() { if (!reduced && model) grow = 0; },
    resetOpenings() { overrides.clear(); return analysis ? build() : null; },
    get analysis() { return analysis; },
    /**
     * Photo render: a progressive, physically based path trace of the current view (exterior or walkthrough).
     * Light bounces between surfaces, glass refracts, fabrics and lacquer respond as they would in a photograph.
     */
    async startPhoto({ samples = 600, onProgress, tiles = 2 } = {}) {
      if (!analysis || tracer) return false;
      const { WebGLPathTracer } = await import('three-gpu-pathtracer');
      const saved = { cfg, background: scene.background, exposure: renderer.toneMappingExposure, controls: controls.enabled, labels: labelsEl ? labelsEl.style.visibility : '' };
      if (cfg.quality !== 'ultra' || cfg.render !== 'realistic' || cfg.detail === 'simple' || FINISHES[cfg.finish].card) {
        cfg = { ...cfg, quality: 'ultra', render: 'realistic', detail: 'detailed', finish: FINISHES[cfg.finish].card ? 'plaster' : cfg.finish };
        build();
      }
      const hidden = [];
      root.traverse((o) => { if (o.visible && (o.isRectAreaLight || hits.includes(o) || o.userData.isEdge || o.userData.poche || o.isLine || o.isPoints)) { o.visible = false; hidden.push(o); } });
      // the path tracer lights the scene from an equirectangular sky (the live view uses a baked cube map)
      const eq = skyEquirect(cfg.lighting);
      saved.environment = scene.environment;
      scene.environment = eq;
      scene.background = eq;
      renderer.toneMappingExposure = walk.active ? 2.6 : 1.05;
      controls.enabled = false;
      if (labelsEl) labelsEl.style.visibility = 'hidden';
      const pt = new WebGLPathTracer(renderer);
      pt.tiles.set(tiles, tiles);
      pt.bounces = walk.active ? 7 : 5;
      pt.filterGlossyFactor = 0.5;
      pt.minSamples = 0;
      pt.renderDelay = 0;
      pt.fadeDuration = 0;
      pt.dynamicLowRes = false;
      pt.textureSize.set(512, 512);
      const ptScene = photoScene(eq);
      pt.setScene(ptScene, camera);
      pt.maxSamples = samples;
      pt.onProgress = onProgress;
      pt.restore = () => {
        hidden.forEach((o) => { o.visible = true; });
        scene.background = saved.background;
        scene.environment = saved.environment;
        eq.dispose();
        renderer.toneMappingExposure = saved.exposure;
        controls.enabled = saved.controls;
        if (labelsEl) labelsEl.style.visibility = saved.labels;
        if (cfg !== saved.cfg) { cfg = saved.cfg; build(); }
      };
      pt.ptScene = ptScene;
      tracer = pt;
      return true;
    },
    /** the photo so far, as a PNG (the canvas holds the path-traced image while a render is open) */
    photoBlob() { return new Promise((res) => canvas.toBlob(res, 'image/png')); },
    get photoSamples() { return tracer ? Math.floor(tracer.samples) : 0; },
    stopPhoto() {
      if (!tracer) return;
      const pt = tracer;
      tracer = null;
      pt.restore();
      pt.ptScene.traverse((o) => { if (o.isMesh) o.geometry.dispose(); });
      try { pt.dispose(); } catch { /* the library's dispose trips over buffers it never made; nothing is left running */ }
    },
    /** draw-call and triangle counts of the last frame (for diagnostics) */
    renderInfo: () => ({ ...renderer.info.render }),
    get source() { return source; },
    typeOf,
    snapshot() {
      if (!tracer) draw();
      return new Promise((res) => canvas.toBlob(res, 'image/png'));
    },
    async exportGLB() {
      const { GLTFExporter } = await import('../../vendor/addons/GLTFExporter.js');
      const hidden = [];
      root.traverse((o) => { if ((hits.includes(o) || o.userData.poche || o.userData.isEdge) && o.visible) { o.visible = false; hidden.push(o); } });
      try {
        const out = await new GLTFExporter().parseAsync(root, { binary: true, onlyVisible: true });
        return new Blob([out], { type: 'model/gltf-binary' });
      } finally {
        hidden.forEach((o) => { o.visible = true; });
      }
    }
  };
  return api;
}
