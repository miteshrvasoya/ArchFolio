/* ==========================================================================
   Ultra graphics: physically based materials with surface relief.
   Every surface gets a normal map (and a roughness map where it matters),
   generated here from tiny procedural height fields, so walls read as
   plaster, sofas as woven fabric, wood as grained timber and tiled floors
   show their grout — with no image downloads. Textures follow the viewer's
   convention: 1 uv unit = 1 metre.
   ========================================================================== */
import * as THREE from 'three';
import { Sky } from '../../vendor/addons/objects/Sky.js';

/* ---------- height fields ---------- */
let sd = 77;
const rnd = () => { sd = (sd * 16807) % 2147483647; return sd / 2147483647; };

/** tileable value noise: octaves of a random lattice, smoothly interpolated */
function noiseField(size, cells, octaves = 4, gain = 0.5) {
  const out = new Float32Array(size * size);
  let amp = 1, total = 0;
  for (let o = 0; o < octaves; o++) {
    const n = cells << o;
    const lat = new Float32Array(n * n).map(() => rnd());
    for (let y = 0; y < size; y++) {
      const fy = (y / size) * n, y0 = Math.floor(fy), ty = fy - y0, sy = ty * ty * (3 - 2 * ty);
      for (let x = 0; x < size; x++) {
        const fx = (x / size) * n, x0 = Math.floor(fx), tx = fx - x0, sx = tx * tx * (3 - 2 * tx);
        const a = lat[(y0 % n) * n + (x0 % n)], b = lat[(y0 % n) * n + ((x0 + 1) % n)];
        const c = lat[((y0 + 1) % n) * n + (x0 % n)], d = lat[((y0 + 1) % n) * n + ((x0 + 1) % n)];
        out[y * size + x] += amp * ((a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy);
      }
    }
    total += amp; amp *= gain;
  }
  for (let i = 0; i < out.length; i++) out[i] /= total;
  return out;
}

const HEIGHTS = {
  // woven fabric: warp and weft over a slubby noise
  fabric(size) {
    const n = noiseField(size, 8, 3), h = new Float32Array(size * size), k = 16;
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const u = (x / size) * k * Math.PI * 2, v = (y / size) * k * Math.PI * 2;
      const over = Math.floor((x / size) * k) + Math.floor((y / size) * k) & 1;
      const warp = Math.abs(Math.sin(u)), weft = Math.abs(Math.sin(v));
      h[y * size + x] = (over ? warp * 0.75 + weft * 0.25 : weft * 0.75 + warp * 0.25) * 0.8 + n[y * size + x] * 0.35;
    }
    return h;
  },
  // timber: long grain lines along u, with growth rings warped by noise
  wood(size) {
    const n = noiseField(size, 4, 4), f = noiseField(size, 32, 2), h = new Float32Array(size * size);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const ring = Math.sin(((y / size) * 26 + n[i] * 5) * Math.PI * 2);
      h[i] = ring * 0.25 + 0.5 + (f[i] - 0.5) * 0.35 + Math.sin((y / size) * 340 + n[i] * 30) * 0.06;
    }
    return h;
  },
  plaster: (size) => noiseField(size, 6, 6, 0.6),
  stone: (size) => noiseField(size, 4, 6, 0.55),
  grass(size) {
    const n = noiseField(size, 64, 2), m = noiseField(size, 8, 3), h = new Float32Array(size * size);
    for (let i = 0; i < h.length; i++) h[i] = n[i] * 0.8 + m[i] * 0.4;
    return h;
  },
  // brushed metal: fine scratches along u
  brushed(size) {
    const h = new Float32Array(size * size), row = new Float32Array(size).map(() => rnd());
    const n = noiseField(size, 4, 2);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) h[y * size + x] = row[y] * 0.8 + n[y * size + x] * 0.2;
    return h;
  },
  leaf(size) {
    const h = new Float32Array(size * size), n = noiseField(size, 16, 3);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) h[y * size + x] = Math.abs(Math.sin((x / size) * Math.PI * 6)) * 0.4 + n[y * size + x] * 0.6;
    return h;
  }
};

/** a tangent-space normal map from a height field (wraps at the edges) */
function normalTexture(h, size, strength) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d'), img = g.createImageData(size, size), d = img.data;
  const at = (x, y) => h[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const dx = (at(x + 1, y) - at(x - 1, y)) * strength, dy = (at(x, y + 1) - at(x, y - 1)) * strength;
    const l = Math.hypot(dx, dy, 1), i = (y * size + x) * 4;
    d[i] = (-dx / l * 0.5 + 0.5) * 255; d[i + 1] = (dy / l * 0.5 + 0.5) * 255; d[i + 2] = (1 / l * 0.5 + 0.5) * 255; d[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return tex(c);
}
/** a roughness map: rougher in the low parts of the height field */
function roughTexture(h, size, lo, hi) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d'), img = g.createImageData(size, size), d = img.data;
  for (let i = 0; i < size * size; i++) { const v = (lo + (hi - lo) * (1 - h[i])) * 255; d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v; d[i * 4 + 3] = 255; }
  g.putImageData(img, 0, 0);
  return tex(c);
}
function tex(c) {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.NoColorSpace;
  t.anisotropy = 8;
  return t;
}
/** height from an existing colour texture: dark lines (grout, joints, mortar) become recesses */
function heightFromImage(image, size) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  g.drawImage(image, 0, 0, size, size);
  const d = g.getImageData(0, 0, size, size).data, h = new Float32Array(size * size);
  let lo = 1, hi = 0;
  for (let i = 0; i < size * size; i++) { h[i] = (d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11) / 255; lo = Math.min(lo, h[i]); hi = Math.max(hi, h[i]); }
  const span = hi - lo || 1;
  const n = noiseField(size, 8, 4);
  for (let i = 0; i < h.length; i++) h[i] = ((h[i] - lo) / span) * 0.85 + n[i] * 0.15;
  return h;
}

/* ---------- map sets, cached ---------- */
const SETS = {};
const KINDS = {
  //          size, metres per tile, normal strength, roughness range
  fabric: [256, 0.09, 6, [0.75, 1]],
  wood: [512, 1.1, 2.2, [0.35, 0.7]],
  plaster: [256, 1.4, 1.6, null],
  stone: [256, 0.9, 2.4, [0.15, 0.45]],
  grass: [256, 0.7, 5, null],
  brushed: [256, 0.4, 1.2, [0.22, 0.42]],
  leaf: [128, 0.25, 3, null]
};
function mapSet(kind) {
  if (SETS[kind]) return SETS[kind];
  const [size, metres, strength, rough] = KINDS[kind];
  const h = HEIGHTS[kind](size);
  const set = { normal: normalTexture(h, size, strength), rough: rough ? roughTexture(h, size, rough[0], rough[1]) : null, repeat: 1 / metres };
  [set.normal, set.rough].forEach((t) => t && t.repeat.set(set.repeat, set.repeat));
  return (SETS[kind] = set);
}
const derived = new WeakMap();
function mapFromColour(map, strength = 3) {
  if (derived.has(map)) return derived.get(map);
  const h = heightFromImage(map.image, 256);
  const n = normalTexture(h, 256, strength);
  n.repeat.copy(map.repeat);
  derived.set(map, n);
  return n;
}

/* ---------- material families ---------- */
const FAMILY = {
  fabric: 'fabric', upholstery: 'fabric', linen: 'fabric', rug: 'fabric', curtain: 'fabric', accent: 'fabric', lampShade: 'fabric',
  personTop0: 'fabric', personTop1: 'fabric', personTop2: 'fabric', personLeg: 'fabric',
  wood: 'wood', leaf: 'wood', art: 'canvas',
  cabinet: 'lacquer', counter: 'stoneTop', ceramic: 'ceramic', pot: 'terracotta',
  wall: 'plaster', paint: 'plaster', ceiling: 'plaster', compound: 'plaster', pillar: 'plaster', band: 'plaster', coping: 'stone', slab: 'plaster',
  steel: 'metal', metal: 'metal', gate: 'metal', frame: 'frame', dark: 'darkMetal',
  glass: 'glass', carGlass: 'glass', mirror: 'mirror', carPaint: 'carPaint', tyre: 'rubber', screen: 'screen',
  leafGreen: 'foliage', leafLight: 'foliage', leafDark: 'foliage', flower: 'foliage', trunk: 'bark',
  lawn: 'grass', paving: 'paving', plinth: 'paving', skin: 'skin', hair: 'fabric', lamp: 'lamp', tailLight: 'lamp'
};
const WOODY_FLOORS = /planks|woodN|herringN/;

/**
 * A physically based remake of a viewer material (Lambert or Standard) for the given role key
 * (plain role, `tint-<role>` or `floor-<texture>`), keeping its colour, map, vertex colours and emission.
 */
export function physical(src, key) {
  const role = key.replace(/^tint-/, '');
  const floor = role.startsWith('floor') || role === 'floor';
  const fam = floor ? 'floor' : FAMILY[role] || 'plain';
  const p = {
    color: src.color, map: src.map || null, vertexColors: src.vertexColors, transparent: src.transparent, opacity: src.opacity,
    depthWrite: src.depthWrite, emissive: src.emissive, emissiveIntensity: src.emissiveIntensity, flatShading: false, side: src.side,
    roughness: 0.85, metalness: 0
  };
  const use = (kind, scale, withRough = false) => {
    const s = mapSet(kind);
    p.normalMap = s.normal; p.normalScale = new THREE.Vector2(scale, scale);
    if (withRough && s.rough) { p.roughnessMap = s.rough; }
  };
  switch (fam) {
    case 'fabric':
      use('fabric', role === 'rug' ? 1.1 : 0.7);
      Object.assign(p, { roughness: 0.92, sheen: 1, sheenRoughness: 0.55, sheenColor: new THREE.Color(src.color).lerp(new THREE.Color(0xffffff), 0.35) });
      if (role === 'curtain' || role === 'lampShade') p.side = THREE.DoubleSide;
      break;
    case 'wood': use('wood', 0.45, true); Object.assign(p, { roughness: 1, clearcoat: 0.3, clearcoatRoughness: 0.32 }); break;
    case 'canvas': use('fabric', 0.4); p.roughness = 0.9; break;
    case 'lacquer': use('plaster', 0.08); Object.assign(p, { roughness: 0.38, clearcoat: 0.75, clearcoatRoughness: 0.1 }); break;
    case 'stoneTop': use('stone', 0.18, true); Object.assign(p, { roughness: 1, clearcoat: 0.9, clearcoatRoughness: 0.05 }); break;
    case 'ceramic': Object.assign(p, { roughness: 0.12, clearcoat: 1, clearcoatRoughness: 0.03 }); break;
    case 'terracotta': use('stone', 0.6); p.roughness = 0.85; break;
    case 'plaster':
      if (p.map) { p.normalMap = mapFromColour(p.map, 2.2); p.normalScale = new THREE.Vector2(0.8, 0.8); }
      else use('plaster', role === 'ceiling' ? 0.12 : 0.3);
      p.roughness = 0.93; break;
    case 'stone': use('stone', 0.5); p.roughness = 0.8; break;
    case 'metal': use('brushed', 0.12, true); Object.assign(p, { metalness: 0.92, roughness: 1 }); break;
    case 'frame': use('brushed', 0.08); Object.assign(p, { metalness: 0.65, roughness: 0.38 }); break;
    case 'darkMetal': use('brushed', 0.08); Object.assign(p, { metalness: 0.55, roughness: 0.42 }); break;
    case 'glass':
      Object.assign(p, { transparent: false, opacity: 1, depthWrite: true, roughness: 0.03, metalness: 0, transmission: 0.96, ior: 1.5, thickness: 0.012,
        color: new THREE.Color(src.color).lerp(new THREE.Color(0xffffff), role === 'carGlass' ? 0 : 0.7) });
      if (role === 'carGlass') { p.transmission = 0.6; p.roughness = 0.05; }
      break;
    case 'mirror': Object.assign(p, { metalness: 1, roughness: 0.02, color: new THREE.Color(0xe8eeee) }); break;
    case 'carPaint': Object.assign(p, { metalness: 0.55, roughness: 0.38, clearcoat: 1, clearcoatRoughness: 0.03 }); break;
    case 'rubber': p.roughness = 0.95; break;
    case 'screen': Object.assign(p, { roughness: 0.08, clearcoat: 1, clearcoatRoughness: 0.02 }); break;
    case 'foliage': use('leaf', 0.6); Object.assign(p, { roughness: 0.55, sheen: 0.4, sheenRoughness: 0.4, sheenColor: new THREE.Color(0xc8e0a0), side: THREE.DoubleSide }); break;
    case 'bark': use('stone', 1.4); p.roughness = 0.95; break;
    case 'grass': use('grass', 1.2); p.roughness = 1; break;
    case 'paving':
      if (p.map) p.normalMap = mapFromColour(p.map, 2.5); else use('stone', 0.7);
      p.normalScale = p.normalScale || new THREE.Vector2(1, 1); p.roughness = 0.88; break;
    case 'skin': Object.assign(p, { roughness: 0.6, sheen: 0.3, sheenRoughness: 0.5, sheenColor: new THREE.Color(0xffd9c4) }); break;
    case 'lamp': p.roughness = 0.35; break;
    case 'floor': {
      const woody = p.map && WOODY_FLOORS.test(key);
      if (p.map) { p.normalMap = mapFromColour(p.map, woody ? 2 : 3.5); p.normalScale = new THREE.Vector2(1, 1); }
      Object.assign(p, woody ? { roughness: 0.5, clearcoat: 0.35, clearcoatRoughness: 0.25 } : { roughness: 0.32, clearcoat: 0.5, clearcoatRoughness: 0.12 });
      if (p.map && woody) { const s = mapSet('wood'); p.roughnessMap = s.rough; p.roughness = 1; }
      break;
    }
    default: break;
  }
  return new THREE.MeshPhysicalMaterial(p);
}

/* ---------- sky light ---------- */
let skyScene = null, sky = null;
/**
 * A physically based sky for the sun direction, baked to an environment map: blue sky fill,
 * a warm low sun at golden hour, a deep blue dusk at night.
 */
export function skyEnvironment(pmrem, sunDir, mode) {
  skyEnvironmentSetup(sunDir, mode);
  return pmrem.fromScene(skyScene, 0, 0.1, 2000).texture;
}
function skyEnvironmentSetup(sunDir, mode) {
  if (!skyScene) {
    skyScene = new THREE.Scene();
    sky = new Sky();
    sky.scale.setScalar(1000);
    skyScene.add(sky);
  }
  const u = sky.material.uniforms;
  const night = mode === 'night', golden = mode === 'golden';
  u.turbidity.value = golden ? 6 : night ? 2 : 3.2;
  u.rayleigh.value = golden ? 2.6 : night ? 0.4 : 1.4;
  u.mieCoefficient.value = golden ? 0.008 : 0.004;
  u.mieDirectionalG.value = 0.82;
  const d = sunDir.clone().normalize();
  if (night) d.set(-0.3, -0.06, 0.2).normalize();
  u.sunPosition.value.copy(d);
}

/* ---------- final grade: gentle contrast, warmth and vignette ---------- */
export const GradeShader = {
  uniforms: { tDiffuse: { value: null }, vignette: { value: 0.28 }, warmth: { value: 0.015 }, contrast: { value: 1.05 } },
  vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float vignette; uniform float warmth; uniform float contrast; varying vec2 vUv;
    void main() {
      vec4 c = texture2D(tDiffuse, vUv);
      vec3 col = (c.rgb - 0.5) * contrast + 0.5;
      col += vec3(warmth, warmth * 0.3, -warmth);
      vec2 q = vUv - 0.5;
      col *= 1.0 - vignette * dot(q, q) * 1.6;
      gl_FragColor = vec4(clamp(col, 0.0, 1.0), c.a);
    }`
};

/**
 * The same sky as an equirectangular float texture — the form the path tracer samples
 * for image-based lighting (it importance-samples the bright sun from it).
 */
export function skyEquirect(renderer, sunDir, mode, width = 1024) {
  skyEnvironmentSetup(sunDir, mode);
  const cubeRT = new THREE.WebGLCubeRenderTarget(256, { type: THREE.HalfFloatType });
  const cam = new THREE.CubeCamera(0.1, 2000, cubeRT);
  cam.update(renderer, skyScene);
  const h = width / 2;
  const rt = new THREE.WebGLRenderTarget(width, h, { type: THREE.FloatType });
  const mat = new THREE.ShaderMaterial({
    uniforms: { cube: { value: cubeRT.texture } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `uniform samplerCube cube; varying vec2 vUv;
      void main() {
        float phi = (vUv.x - 0.5) * 6.28318530718, theta = (vUv.y - 0.5) * 3.14159265359;
        vec3 dir = vec3(sin(phi) * cos(theta), sin(theta), -cos(phi) * cos(theta));
        gl_FragColor = vec4(textureCube(cube, dir).rgb, 1.0);
      }`,
    depthTest: false, depthWrite: false
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
  const qs = new THREE.Scene(); qs.add(quad);
  const prev = renderer.getRenderTarget(), prevTM = renderer.toneMapping;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.setRenderTarget(rt);
  renderer.render(qs, new THREE.Camera());
  const data = new Float32Array(width * h * 4);
  renderer.readRenderTargetPixels(rt, 0, 0, width, h, data);
  renderer.setRenderTarget(prev);
  renderer.toneMapping = prevTM;
  [cubeRT, rt, mat, quad.geometry].forEach((o) => o.dispose());
  const t = new THREE.DataTexture(data, width, h, THREE.RGBAFormat, THREE.FloatType);
  t.mapping = THREE.EquirectangularReflectionMapping;
  t.colorSpace = THREE.LinearSRGBColorSpace;
  t.magFilter = t.minFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}
