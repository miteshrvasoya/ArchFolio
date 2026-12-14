/* ==========================================================================
   Detailed furniture and site models, built procedurally.
   Every model is described in its own frame — footprint centred on the
   origin, x across its width, z through its depth with the FRONT facing +z,
   y up from the floor — as a list of { role, geo } parts. The viewer turns
   each part to world space and merges parts by material, so a whole house of
   furniture costs a handful of draw calls.
   ========================================================================== */
import * as THREE from 'three';
import { RoundedBoxGeometry } from '../../vendor/addons/geometries/RoundedBoxGeometry.js';

const { PI } = Math;

/** A small modelling kit that collects parts. */
function kit() {
  const parts = [];
  const push = (role, geo) => { parts.push({ role, geo }); return geo; };
  const box = (role, x0, x1, y0, y1, z0, z1, r = 0, seg = 2) => {
    const w = x1 - x0, h = y1 - y0, d = z1 - z0;
    if (w < 1e-3 || h < 1e-3 || d < 1e-3) return null;
    const rr = Math.min(r, w / 2 - 1e-3, h / 2 - 1e-3, d / 2 - 1e-3);
    const g = rr > 0.003 ? new RoundedBoxGeometry(w, h, d, seg, rr) : new THREE.BoxGeometry(w, h, d);
    g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    return push(role, g);
  };
  /** box rotated about its own centre (rx about x, ry about y, rz about z) */
  const rbox = (role, cx, cy, cz, w, h, d, r, rx = 0, ry = 0, rz = 0) => {
    const rr = Math.min(r, w / 2 - 1e-3, h / 2 - 1e-3, d / 2 - 1e-3);
    const g = rr > 0.003 ? new RoundedBoxGeometry(w, h, d, 2, rr) : new THREE.BoxGeometry(w, h, d);
    if (rx) g.rotateX(rx); if (rz) g.rotateZ(rz); if (ry) g.rotateY(ry);
    g.translate(cx, cy, cz);
    return push(role, g);
  };
  const cyl = (role, x, z, rBottom, rTop, y0, y1, seg = 16) => {
    const g = new THREE.CylinderGeometry(rTop, rBottom, y1 - y0, seg);
    g.translate(x, (y0 + y1) / 2, z);
    return push(role, g);
  };
  /** cylinder between two points */
  const rod = (role, a, b, r, seg = 8) => {
    const va = new THREE.Vector3(...a), vb = new THREE.Vector3(...b);
    const len = va.distanceTo(vb);
    const g = new THREE.CylinderGeometry(r, r, len, seg);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), vb.clone().sub(va).normalize());
    g.applyQuaternion(q);
    g.translate((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2);
    return push(role, g);
  };
  const lathe = (role, pts, x, y, z, seg = 24, sx = 1, sz = 1) => {
    const g = new THREE.LatheGeometry(pts.map(([r, h]) => new THREE.Vector2(r, h)), seg);
    if (sx !== 1 || sz !== 1) g.scale(sx, 1, sz);
    g.translate(x, y, z);
    return push(role, g);
  };
  const ball = (role, x, y, z, r, sx = 1, sy = 1, sz = 1, seg = 10, rx = 0, ry = 0, rz = 0) => {
    const g = new THREE.SphereGeometry(r, seg, Math.max(6, Math.round(seg * 0.7)));
    g.scale(sx, sy, sz);
    if (rx) g.rotateX(rx); if (rz) g.rotateZ(rz); if (ry) g.rotateY(ry);
    g.translate(x, y, z);
    return push(role, g);
  };
  const torus = (role, x, y, z, R, r, rx = PI / 2) => {
    const g = new THREE.TorusGeometry(R, r, 6, 24);
    g.rotateX(rx); g.translate(x, y, z);
    return push(role, g);
  };
  return { parts, push, box, rbox, cyl, rod, lathe, ball, torus };
}

const seeded = (s) => () => { s = (s * 16807) % 2147483647; return s / 2147483647; };

/* ---------- shared pieces ---------- */
function legs(K, w, d, h, { inset = 0.05, r = 0.022, taper = 0.6, role = 'wood', splay = 0 } = {}) {
  [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([a, b]) => {
    const x = a * (w / 2 - inset), z = b * (d / 2 - inset);
    if (splay) K.rod(role, [x + a * splay, 0, z + b * splay], [x, h, z], r * 0.8, 8);
    else K.cyl(role, x, z, r * taper, r, 0, h, 10);
  });
}
function handleBar(K, x, y, z, len, vertical = false) {
  if (vertical) K.box('metal', x - 0.006, x + 0.006, y - len / 2, y + len / 2, z, z + 0.022, 0.005);
  else K.box('metal', x - len / 2, x + len / 2, y - 0.006, y + 0.006, z, z + 0.022, 0.005);
}
/** row of cabinet fronts across [x0, x1], from y0 to y1, proud of plane z */
function fronts(K, x0, x1, y0, y1, z, { module = 0.6, role = 'cabinet', drawers = -1, handles = 'top', gap = 0.004 } = {}) {
  const n = Math.max(1, Math.round((x1 - x0) / module));
  const m = (x1 - x0) / n;
  for (let k = 0; k < n; k++) {
    const a = x0 + k * m + gap, b = x0 + (k + 1) * m - gap;
    if (k === drawers) {
      const hs = [0.32, 0.33, 0.35];
      let y = y1;
      hs.forEach((f) => {
        const yy = y - (y1 - y0) * f;
        K.box(role, a, b, yy + gap, y - gap, z, z + 0.019, 0.004);
        handleBar(K, (a + b) / 2, y - 0.05, z + 0.019, Math.min(0.3, (b - a) * 0.6));
        y = yy;
      });
    } else {
      K.box(role, a, b, y0 + gap, y1 - gap, z, z + 0.019, 0.004);
      if (handles === 'top') handleBar(K, (a + b) / 2, y1 - 0.05, z + 0.019, Math.min(0.28, (b - a) * 0.55));
      else if (handles === 'bottom') handleBar(K, (a + b) / 2, y0 + 0.05, z + 0.019, Math.min(0.28, (b - a) * 0.55));
      else if (handles === 'side') handleBar(K, k % 2 ? a + 0.04 : b - 0.04, (y0 + y1) / 2, z + 0.019, Math.min(0.5, (y1 - y0) * 0.35), true);
    }
  }
}
function vase(K, x, y, z, s = 1, role = 'ceramic') {
  K.lathe(role, [[0, 0], [0.05 * s, 0], [0.07 * s, 0.06 * s], [0.06 * s, 0.16 * s], [0.03 * s, 0.22 * s], [0.035 * s, 0.25 * s]], x, y, z, 18);
}
function books(K, x0, x1, y, z0, depth, seed = 3, lean = true) {
  const r = seeded(seed * 97 + 11);
  const roles = ['accent', 'cabinet', 'fabric', 'linen', 'dark', 'upholstery'];
  let x = x0;
  while (x < x1 - 0.03) {
    const t = 0.02 + r() * 0.035, h = 0.17 + r() * 0.12;
    if (x + t > x1) break;
    if (r() < 0.12 && lean && x1 - x > 0.25) {          // a leaning book, then a gap
      K.rbox(roles[Math.floor(r() * roles.length)], x + 0.06, y + h / 2 - 0.01, z0 + depth / 2, t, h, depth * (0.75 + r() * 0.2), 0.002, 0, 0, -0.35);
      x += 0.16; continue;
    }
    K.box(roles[Math.floor(r() * roles.length)], x, x + t, y, y + h, z0 + 0.01, z0 + depth * (0.75 + r() * 0.2), 0.002);
    x += t + 0.002;
    if (r() < 0.08) x += 0.12 + r() * 0.1;
  }
}

/* ---------- furniture ---------- */
const B = {};

B.bed = (it) => {
  const K = kit();
  const W = it.bedW || it.w, L = it.bedL || it.d, z0 = -it.d / 2;
  const hb = it.headboard || 'panel', low = hb === 'low';
  const top = low ? 0.24 : 0.36, legH = low ? 0.04 : 0.1;
  if (!low) [[-1, 1], [1, 1], [-1, -1], [1, -1]].forEach(([a, b]) => K.cyl('dark', a * (W / 2 - 0.08), b > 0 ? z0 + L - 0.1 : z0 + 0.18, 0.018, 0.024, 0, legH, 10));
  else K.box('dark', -W / 2 + 0.06, W / 2 - 0.06, 0, legH, z0 + 0.12, z0 + L - 0.08);
  K.box('wood', -W / 2, W / 2, legH, top - 0.1, z0 + 0.06, z0 + L, 0.02);                     // frame
  K.box('linen', -W / 2 + 0.03, W / 2 - 0.03, top - 0.12, top + 0.1, z0 + 0.08, z0 + L - 0.02, 0.05, 3); // mattress
  // duvet folded back over the lower two-thirds, falling over the sides
  K.box('linen', -W / 2 - 0.02, W / 2 + 0.02, top - 0.04, top + 0.15, z0 + L * 0.36, z0 + L + 0.03, 0.05, 3);
  K.box('linen', -W / 2 - 0.015, W / 2 + 0.015, top + 0.1, top + 0.17, z0 + L * 0.34, z0 + L * 0.44, 0.03);
  K.box('fabric', -W / 2 - 0.035, W / 2 + 0.035, top - 0.02, top + 0.18, z0 + L - 0.55, z0 + L - 0.18, 0.04);   // throw
  // pillows, tilted against the headboard, and a cushion in front
  const pw = W > 1.2 ? W / 2 - 0.1 : W - 0.22;
  (W > 1.2 ? [-1, 1] : [0]).forEach((s) => {
    const cx = s * (W / 4 + 0.01);
    K.rbox('linen', cx, top + 0.22, z0 + 0.24, pw, 0.15, 0.38, 0.06, -0.55);
    K.rbox('linen', cx, top + 0.17, z0 + 0.42, pw - 0.06, 0.13, 0.34, 0.055, -0.3);
  });
  K.rbox('accent', 0, top + 0.18, z0 + 0.6, Math.min(0.5, W * 0.35), 0.28, 0.12, 0.05, -0.35);
  if (W > 1.2) K.rbox('fabric', -W * 0.22, top + 0.17, z0 + 0.62, 0.34, 0.26, 0.11, 0.05, -0.35, 0.2);
  // headboard
  if (hb === 'upholstered') {
    const hw = W + 0.16, n = Math.max(4, Math.round(hw / 0.24));
    K.box('wood', -hw / 2, hw / 2, 0, 1.32, z0, z0 + 0.05);
    for (let k = 0; k < n; k++) {
      const a = -hw / 2 + (hw / n) * k;
      K.box('upholstery', a + 0.006, a + hw / n - 0.006, 0.28, 1.3, z0 + 0.04, z0 + 0.12, 0.045, 3);
    }
  } else if (low) {
    K.box('wood', -W / 2 - 0.05, W / 2 + 0.05, 0, 0.78, z0, z0 + 0.05, 0.01);
    K.box('wood', -W / 2 - 0.65, W / 2 + 0.65, 0.04, 0.06, z0, z0 + 0.36);                  // low ledge
  } else {
    K.box('wood', -W / 2 - 0.04, W / 2 + 0.04, 0, 1.08, z0, z0 + 0.06, 0.012);
    const n = Math.max(3, Math.round(W / 0.3));
    for (let k = 1; k < n; k++) K.box('dark', -W / 2 - 0.04 + ((W + 0.08) / n) * k - 0.004, -W / 2 - 0.04 + ((W + 0.08) / n) * k + 0.004, 0.45, 1.06, z0 + 0.06, z0 + 0.062);
  }
  return K.parts;
};

B.sideTable = (it) => {
  const K = kit();
  const w = it.w, d = it.d;
  legs(K, w, d, 0.14, { inset: 0.04, r: 0.016, role: 'dark' });
  K.box('wood', -w / 2, w / 2, 0.14, 0.5, -d / 2, d / 2, 0.012);
  K.box('wood', -w / 2 + 0.015, w / 2 - 0.015, 0.33, 0.48, d / 2, d / 2 + 0.012, 0.006);       // drawer
  K.box('dark', -w / 2 + 0.02, w / 2 - 0.02, 0.322, 0.328, d / 2 - 0.002, d / 2 + 0.004);
  K.cyl('metal', 0, d / 2 + 0.02, 0.012, 0.012, 0.395, 0.415, 10).rotateX(0);
  books(K, -w / 2 + 0.04, -w / 2 + 0.2, 0.5, -d / 2 + 0.08, 0.2, 7, false);
  return K.parts;
};

B.wardrobe = (it) => {
  const K = kit();
  const w = it.w, d = it.d, h = it.h;
  K.box('dark', -w / 2 + 0.02, w / 2 - 0.02, 0, 0.08, -d / 2, d / 2 - 0.05);                 // plinth
  K.box('cabinet', -w / 2, w / 2, 0.08, h, -d / 2, d / 2 - 0.02);                              // carcass
  const n = Math.max(2, Math.round(w / 0.5));
  const m = w / n;
  for (let k = 0; k < n; k++) {
    const a = -w / 2 + k * m + 0.003, b = -w / 2 + (k + 1) * m - 0.003;
    K.box('cabinet', a, b, 0.085, h - 0.005, d / 2 - 0.02, d / 2, 0.004);
    const hx = k % 2 ? a + 0.05 : b - 0.05;
    K.box('metal', hx - 0.007, hx + 0.007, 0.85, 1.35, d / 2, d / 2 + 0.025, 0.005);
  }
  if (h > 2.2) K.box('dark', -w / 2, w / 2, 2.05, 2.056, d / 2, d / 2 + 0.002);                 // loft line
  return K.parts;
};

function tableModel(it, kind) {
  const K = kit();
  const w = it.w, d = it.d, h = it.h;
  const style = it.legs || 'slim';
  if (kind === 'coffeeTable') {
    K.box('wood', -w / 2, w / 2, h - 0.035, h, -d / 2, d / 2, 0.03, 3);
    K.box('wood', -w / 2 + 0.06, w / 2 - 0.06, 0.08, 0.1, -d / 2 + 0.06, d / 2 - 0.06, 0.01);
    legs(K, w, d, h - 0.035, { inset: 0.07, r: 0.022, role: 'dark' });
    books(K, -w / 2 + 0.1, -w / 2 + 0.3, h, -0.1, 0.18, 5, false);
    vase(K, w / 4, h, 0.02, 0.8);
    K.box('accent', w / 4 - 0.15, w / 4 + 0.15, 0.1, 0.13, -d / 2 + 0.1, d / 2 - 0.1, 0.01);    // basket on the shelf
    return K.parts;
  }
  K.box('wood', -w / 2, w / 2, h - 0.04, h, -d / 2, d / 2, 0.012);
  K.box('wood', -w / 2 + 0.06, w / 2 - 0.06, h - 0.12, h - 0.04, -d / 2 + 0.06, d / 2 - 0.06);  // apron
  legs(K, w, d, h - 0.04, { inset: 0.07, r: style === 'chunky' ? 0.035 : 0.022, role: style === 'metal' ? 'metal' : 'wood', taper: style === 'tapered' ? 0.45 : 0.85 });
  if (kind === 'diningTable') {
    vase(K, 0, h, 0, 1.1);
    K.box('linen', -Math.min(0.9, w / 2 - 0.15), Math.min(0.9, w / 2 - 0.15), h, h + 0.004, -0.16, 0.16);    // table runner
  }
  return K.parts;
}
B.table = (it) => tableModel(it, 'table');
B.diningTable = (it) => tableModel(it, 'diningTable');
B.coffeeTable = (it) => tableModel(it, 'coffeeTable');
B.desk = (it) => {
  const K = kit();
  const w = it.w, d = it.d, h = 0.75;
  K.box('wood', -w / 2, w / 2, h - 0.035, h, -d / 2, d / 2, 0.01);
  K.box('cabinet', w / 2 - 0.42, w / 2 - 0.02, 0.05, h - 0.035, -d / 2 + 0.02, d / 2 - 0.03, 0.008);   // drawer pedestal
  [0.2, 0.42, 0.6].forEach((y) => K.box('dark', w / 2 - 0.42, w / 2 - 0.02, y, y + 0.004, d / 2 - 0.03, d / 2 - 0.026));
  K.box('metal', -w / 2 + 0.03, -w / 2 + 0.06, 0, h - 0.035, -d / 2 + 0.04, d / 2 - 0.04);
  K.box('metal', -w / 2 + 0.03, -w / 2 + 0.06, 0.08, 0.11, -d / 2 + 0.04, d / 2 - 0.04);
  return K.parts;
};

B.chair = (it) => {
  const K = kit();
  const s = 0.44, z0 = -s / 2;
  legs(K, s, s, 0.43, { inset: 0.035, r: 0.018, role: it.legRole || 'wood', taper: 0.7 });
  K.box('wood', -s / 2, s / 2, 0.43, 0.46, -s / 2, s / 2, 0.012);
  K.box('fabric', -s / 2 + 0.02, s / 2 - 0.02, 0.46, 0.5, -s / 2 + 0.03, s / 2 - 0.01, 0.018);
  K.rod('wood', [-s / 2 + 0.035, 0.46, z0 + 0.02], [-s / 2 + 0.03, 0.9, z0 - 0.03], 0.016);
  K.rod('wood', [s / 2 - 0.035, 0.46, z0 + 0.02], [s / 2 - 0.03, 0.9, z0 - 0.03], 0.016);
  K.rbox('wood', 0, 0.8, z0 - 0.018, s - 0.04, 0.16, 0.025, 0.01, -0.12);
  K.rbox('wood', 0, 0.62, z0 - 0.002, s - 0.06, 0.04, 0.02, 0.008, -0.12);
  return K.parts;
};
B.officeChair = (it) => {
  const K = kit();
  for (let k = 0; k < 5; k++) {
    const a = (k / 5) * PI * 2;
    K.rod('dark', [0, 0.06, 0], [Math.sin(a) * 0.3, 0.05, Math.cos(a) * 0.3], 0.018);
    K.ball('dark', Math.sin(a) * 0.3, 0.03, Math.cos(a) * 0.3, 0.03);
  }
  K.cyl('steel', 0, 0, 0.025, 0.025, 0.06, 0.42, 12);
  K.box('fabric', -0.24, 0.24, 0.42, 0.5, -0.22, 0.24, 0.04, 3);
  K.rbox('fabric', 0, 0.82, -0.24, 0.44, 0.52, 0.06, 0.04, -0.12);
  K.box('dark', -0.03, 0.03, 0.5, 0.62, -0.25, -0.2);
  [-1, 1].forEach((s) => { K.box('dark', s * 0.25 - 0.02, s * 0.25 + 0.02, 0.5, 0.66, -0.12, -0.08); K.box('dark', s * 0.25 - 0.03, s * 0.25 + 0.03, 0.64, 0.67, -0.14, 0.14, 0.01); });
  return K.parts;
};
B.stool = () => {
  const K = kit();
  K.cyl('steel', 0, 0, 0.18, 0.18, 0, 0.015, 20);
  K.cyl('steel', 0, 0, 0.022, 0.022, 0.015, 0.62, 10);
  K.torus('steel', 0, 0.25, 0, 0.15, 0.008);
  K.cyl('wood', 0, 0, 0.18, 0.18, 0.62, 0.665, 20);
  K.cyl('fabric', 0, 0, 0.17, 0.165, 0.665, 0.69, 20);
  return K.parts;
};

B.sofa = (it) => {
  const K = kit();
  const w = it.w, d = it.d, style = it.style || '3';
  const low = style === 'low';
  const seatY = low ? 0.3 : 0.44, baseTop = low ? 0.2 : 0.3, legH = low ? 0.04 : 0.1;
  const z0 = -d / 2, z1 = d / 2;
  const arm = low ? 0 : 0.2;
  if (!low) legs(K, w - 0.1, d - 0.1, legH, { inset: 0.02, r: 0.02, role: 'dark', taper: 0.6 });
  else K.box('dark', -w / 2 + 0.05, w / 2 - 0.05, 0, legH, z0 + 0.05, z1 - 0.05);
  K.box('upholstery', -w / 2 + arm, w / 2 - arm, legH, baseTop, z0, z1, 0.03);                 // base
  K.box('upholstery', -w / 2 + arm, w / 2 - arm, legH, (low ? 0.62 : 0.74), z0, z0 + 0.18, 0.04, 3); // back frame
  if (arm) [-1, 1].forEach((s) => K.box('upholstery', s > 0 ? w / 2 - arm : -w / 2, s > 0 ? w / 2 : -w / 2 + arm, legH, 0.64, z0, z1, 0.07, 3));
  const n = w - 2 * arm > 1.7 ? 3 : 2, cw = (w - 2 * arm) / n;
  for (let k = 0; k < n; k++) {
    const a = -w / 2 + arm + k * cw;
    K.box('fabric', a + 0.006, a + cw - 0.006, baseTop, seatY, z0 + 0.2, z1 + 0.01, 0.06, 3);                  // seat cushion
    K.rbox('fabric', a + cw / 2, seatY + (low ? 0.17 : 0.2), z0 + 0.25, cw - 0.03, low ? 0.36 : 0.44, 0.2, 0.08, -0.16);  // back cushion
  }
  // throw pillows near the arms
  K.rbox('accent', -w / 2 + arm + 0.24, seatY + 0.17, z0 + 0.42, 0.42, 0.4, 0.13, 0.06, -0.25, 0.25);
  K.rbox('accent', w / 2 - arm - 0.24, seatY + 0.17, z0 + 0.42, 0.42, 0.4, 0.13, 0.06, -0.25, -0.25);
  if (w > 2) K.rbox('linen', w / 2 - arm - 0.56, seatY + 0.15, z0 + 0.45, 0.36, 0.34, 0.12, 0.05, -0.3, -0.1);
  if (it.chaise) {                                                                                // chaise on the left
    const cx0 = -w / 2, cx1 = -w / 2 + 0.9, cz1 = z1 + 0.83;
    K.box('upholstery', cx0 + arm, cx1, legH, baseTop, z1 - 0.05, cz1, 0.03);
    K.box('fabric', cx0 + arm + 0.006, cx1 - 0.006, baseTop, seatY, z1 - 0.02, cz1 + 0.01, 0.06, 3);
    if (arm) K.box('upholstery', cx0, cx0 + arm, legH, 0.64, z1 - 0.05, cz1, 0.07, 3);
    K.box('dark', cx1 - 0.08, cx1 - 0.04, 0, legH, cz1 - 0.1, cz1 - 0.06);
  }
  if (low) [0.2, w - 0.65].forEach((o) => K.box('accent', -w / 2 + o, -w / 2 + o + 0.45, 0, 0.14, z1 + 0.1, z1 + 0.55, 0.06, 3)); // floor cushions
  return K.parts;
};

B.armchair = (it) => {
  const K = kit();
  const w = Math.min(it.w, 0.8), d = Math.min(it.d, 0.8);
  legs(K, w, d, 0.16, { inset: 0.06, r: 0.02, role: 'wood', taper: 0.5, splay: 0.03 });
  K.box('upholstery', -w / 2 + 0.03, w / 2 - 0.03, 0.16, 0.3, -d / 2, d / 2, 0.04);
  K.box('fabric', -w / 2 + 0.1, w / 2 - 0.1, 0.3, 0.44, -d / 2 + 0.14, d / 2 + 0.01, 0.06, 3);
  K.rbox('upholstery', 0, 0.62, -d / 2 + 0.08, w - 0.06, 0.66, 0.14, 0.06, -0.14);
  [-1, 1].forEach((s) => K.box('upholstery', s > 0 ? w / 2 - 0.1 : -w / 2 + 0.03, s > 0 ? w / 2 - 0.03 : -w / 2 + 0.1, 0.16, 0.6, -d / 2 + 0.02, d / 2 - 0.02, 0.04, 3));
  K.rbox('accent', 0.0, 0.6, -d / 2 + 0.24, 0.36, 0.32, 0.12, 0.05, -0.3);
  return K.parts;
};

function screen(K, x, y, z, w, h) {
  K.box('dark', x - w / 2, x + w / 2, y, y + h, z, z + 0.035, 0.008);
  K.box('screen', x - w / 2 + 0.012, x + w / 2 - 0.012, y + 0.012, y + h - 0.012, z + 0.035, z + 0.037);
}
B.tvUnit = (it) => {
  const K = kit();
  const w = it.w, d = it.d, z0 = -d / 2;
  K.box('dark', -w / 2 + 0.05, w / 2 - 0.05, 0, 0.06, z0 + 0.02, d / 2 - 0.05);
  K.box('wood', -w / 2, w / 2, 0.06, 0.45, z0, d / 2 - 0.02, 0.01);
  fronts(K, -w / 2 + 0.01, w / 2 - 0.01, 0.07, 0.44, d / 2 - 0.02, { module: 0.45, role: 'wood', handles: 'none' });
  for (let k = 1; k < Math.round(w / 0.45); k++) {
    const x = -w / 2 + (w / Math.round(w / 0.45)) * k;
    K.box('dark', x - 0.06, x + 0.06, 0.4, 0.405, d / 2, d / 2 + 0.003);
  }
  const sw = Math.min(1.45, w * 0.78);
  screen(K, 0, 0.78, z0 + 0.01, sw, sw * 0.565);
  K.box('dark', -0.45, 0.45, 0.45, 0.52, z0 + 0.12, z0 + 0.22, 0.02);                          // soundbar
  vase(K, w / 2 - 0.18, 0.45, 0, 1.2);
  books(K, -w / 2 + 0.08, -w / 2 + 0.28, 0.45, z0 + 0.1, 0.2, 9, false);
  return K.parts;
};
B.tvConsole = (it) => {
  const K = kit();
  const w = it.w, d = it.d;
  legs(K, w, d, 0.12, { inset: 0.05, r: 0.018, role: 'dark' });
  K.box('cabinet', -w / 2, w / 2, 0.12, 0.5, -d / 2, d / 2, 0.012);
  fronts(K, -w / 2 + 0.01, w / 2 - 0.01, 0.13, 0.49, d / 2, { module: 0.5, role: 'cabinet', handles: 'none' });
  K.box('dark', -0.15, 0.15, 0.5, 0.515, -0.08, 0.08, 0.01);
  K.box('dark', -0.03, 0.03, 0.515, 0.6, -0.02, 0.02);
  screen(K, 0, 0.58, -0.02, 1.1, 0.62);
  return K.parts;
};

B.bookshelf = (it) => {
  const K = kit();
  const w = it.w, d = it.d, h = it.h, z0 = -d / 2;
  K.box('wood', -w / 2, -w / 2 + 0.025, 0, h, z0, d / 2);
  K.box('wood', w / 2 - 0.025, w / 2, 0, h, z0, d / 2);
  K.box('wood', -w / 2, w / 2, h - 0.025, h, z0, d / 2);
  K.box('cabinet', -w / 2, w / 2, 0, 0.42, z0, d / 2);
  K.box('cabinet', -w / 2 + 0.03, w / 2 - 0.03, 0.42, h - 0.03, z0, z0 + 0.012);
  fronts(K, -w / 2 + 0.03, w / 2 - 0.03, 0.03, 0.41, d / 2, { module: 0.45, role: 'cabinet', handles: 'top' });
  let s = 0;
  for (let y = 0.42; y < h - 0.3; y += 0.38) {
    K.box('wood', -w / 2 + 0.02, w / 2 - 0.02, y, y + 0.022, z0, d / 2);
    const r = seeded(Math.round(y * 100) + Math.round(w * 13));
    if (r() < 0.75) books(K, -w / 2 + 0.04, w / 2 - (r() < 0.5 ? 0.25 : 0.06), y + 0.022, z0 + 0.02, Math.min(0.24, d - 0.05), ++s * 13 + Math.round(w * 7));
    else { vase(K, -w / 4, y + 0.022, 0, 0.9); K.box('accent', w / 6, w / 6 + 0.16, y + 0.022, y + 0.1, z0 + 0.05, z0 + 0.2, 0.01); }
  }
  return K.parts;
};

B.pooja = (it) => {
  const K = kit();
  const w = it.w, d = it.d, z0 = -d / 2;
  K.box('wood', -w / 2, w / 2, 0, 0.9, z0, d / 2, 0.01);
  fronts(K, -w / 2 + 0.01, w / 2 - 0.01, 0.06, 0.88, d / 2, { module: w / 2, role: 'wood', handles: 'side' });
  K.box('wood', -w / 2, w / 2, 0.9, 0.93, z0, d / 2 + 0.02, 0.008);
  K.box('accent', -w / 2 + 0.04, w / 2 - 0.04, 0.93, 1.62, z0, z0 + 0.02);                     // back panel
  [-1, 1].forEach((s) => K.cyl('wood', s * (w / 2 - 0.05), d / 2 - 0.05, 0.025, 0.025, 0.93, 1.62, 12));
  K.box('wood', -w / 2 - 0.03, w / 2 + 0.03, 1.62, 1.7, z0, d / 2 + 0.03, 0.01);
  for (let k = 0; k < 5; k++) K.box('wood', -w / 2 + k * (w / 5) + 0.01, -w / 2 + (k + 1) * (w / 5) - 0.01, 1.7, 1.75 + (k === 2 ? 0.06 : 0), z0, d / 2, 0.01);
  K.box('metal', -0.12, 0.12, 0.93, 0.96, z0 + 0.08, z0 + 0.25, 0.01);
  K.lathe('metal', [[0, 0], [0.05, 0], [0.04, 0.06], [0.02, 0.1], [0.04, 0.13], [0, 0.14]], 0, 0.96, z0 + 0.16, 14);
  K.lathe('metal', [[0, 0], [0.045, 0], [0.05, 0.02], [0, 0.025]], -w / 4, 0.93, d / 2 - 0.08, 14);    // diya
  K.ball('lamp', -w / 4, 0.97, d / 2 - 0.08, 0.012, 1, 2);
  [-1, 1].forEach((s) => K.lathe('metal', [[0, 0], [0.035, 0], [0.04, 0.04], [0.02, 0.09], [0, 0.1]], s * 0.06, 1.45, z0 + 0.1, 12));   // bells
  return K.parts;
};

B.sideboard = (it) => {
  const K = kit();
  const w = it.w, d = it.d;
  legs(K, w, d, 0.15, { inset: 0.06, r: 0.02, role: 'wood', taper: 0.5 });
  K.box('wood', -w / 2, w / 2, 0.15, 0.82, -d / 2, d / 2 - 0.02, 0.01);
  fronts(K, -w / 2 + 0.01, w / 2 - 0.01, 0.16, 0.81, d / 2 - 0.02, { module: 0.4, role: 'cabinet', handles: 'side' });
  K.box('wood', -w / 2 - 0.01, w / 2 + 0.01, 0.82, 0.85, -d / 2, d / 2 + 0.005, 0.008);
  vase(K, -w / 3, 0.85, 0, 1.3);
  vase(K, -w / 3 + 0.18, 0.85, 0.05, 0.8, 'accent');
  K.lathe('ceramic', [[0, 0], [0.16, 0], [0.18, 0.05], [0, 0.05]], w / 4, 0.85, 0, 24);   // bowl
  return K.parts;
};

/* kitchen */
B.counter = (it) => {
  const K = kit();
  const w = it.w, d = it.d, z0 = -d / 2;
  const H = it.roomH || 3;
  K.box('dark', -w / 2, w / 2, 0, 0.1, z0, d / 2 - 0.07);                                       // plinth
  K.box('cabinet', -w / 2, w / 2, 0.1, 0.86, z0, d / 2 - 0.04);
  const drawers = w >= 1.2 ? Math.min(Math.round(w / 0.6) - 1, 1) : -1;
  fronts(K, -w / 2, w / 2, 0.1, 0.86, d / 2 - 0.04, { module: 0.6, role: 'cabinet', drawers, handles: 'top' });
  K.box('counter', -w / 2, w / 2, 0.86, 0.9, z0, d / 2 + 0.02, 0.006);
  K.box('counter', -w / 2, w / 2, 0.9, 1.45, z0, z0 + 0.012);                                  // backsplash
  const hobX = it.hob ?? null, sinkX = it.sink ?? null;
  if (sinkX !== null) {
    K.box('steel', sinkX - 0.4, sinkX + 0.4, 0.9, 0.903, z0 + 0.08, z0 + 0.53, 0.004);
    K.box('dark', sinkX - 0.36, sinkX - 0.02, 0.9015, 0.904, z0 + 0.12, z0 + 0.49);
    K.box('dark', sinkX + 0.02, sinkX + 0.3, 0.9015, 0.904, z0 + 0.12, z0 + 0.49);
    K.cyl('steel', sinkX, z0 + 0.05, 0.025, 0.02, 0.9, 1.2, 12);
    K.rod('steel', [sinkX, 1.19, z0 + 0.05], [sinkX, 1.22, z0 + 0.22], 0.012);
    K.rod('steel', [sinkX, 1.22, z0 + 0.22], [sinkX, 1.12, z0 + 0.28], 0.012);
  }
  if (hobX !== null) {
    K.box('screen', hobX - 0.3, hobX + 0.3, 0.9, 0.906, z0 + 0.06, z0 + 0.56, 0.004);
    [[-0.14, 0.17], [0.14, 0.17], [-0.14, 0.42], [0.14, 0.42]].forEach(([a, b], k) => {
      K.cyl('steel', hobX + a, z0 + b, k % 3 ? 0.06 : 0.08, k % 3 ? 0.06 : 0.08, 0.906, 0.915, 18);
      K.cyl('dark', hobX + a, z0 + b, 0.035, 0.035, 0.915, 0.93, 12);
    });
    if (it.upper) {
      K.lathe('steel', [[0.42, 0], [0.42, 0.08], [0.14, 0.34], [0.14, 0.35]], hobX, 1.55, z0 + 0.25, 4, 0.75, 0.62).rotateY(0);
      K.box('steel', hobX - 0.13, hobX + 0.13, 1.9, Math.min(H - 0.02, 2.6), z0, z0 + 0.25);
    }
  }
  if (it.upper) {
    const top = Math.min(2.2, H - 0.1);
    const segs = hobX !== null ? [[-w / 2, hobX - 0.45], [hobX + 0.45, w / 2]] : [[-w / 2, w / 2]];
    segs.forEach(([a, b]) => {
      if (b - a < 0.3) return;
      K.box('cabinet', a, b, 1.5, top, z0, z0 + 0.33);
      fronts(K, a, b, 1.5, top, z0 + 0.33, { module: 0.5, role: 'cabinet', handles: 'bottom' });
      K.box('lamp', a + 0.03, b - 0.03, 1.49, 1.5, z0 + 0.25, z0 + 0.29);                       // under-cabinet light
    });
  }
  // a few things on the counter
  const free = (x) => (sinkX === null || Math.abs(x - sinkX) > 0.5) && (hobX === null || Math.abs(x - hobX) > 0.45);
  const spots = [-w / 2 + 0.25, w / 2 - 0.3, 0];
  spots.filter(free).slice(0, 2).forEach((x, k) => {
    if (k === 0) { K.box('wood', x - 0.2, x + 0.2, 0.9, 0.92, z0 + 0.15, z0 + 0.45, 0.008); K.lathe('ceramic', [[0, 0], [0.1, 0], [0.12, 0.08], [0, 0.08]], x, 0.92, z0 + 0.3, 18); }
    else { [0, 0.09, 0.18].forEach((o) => K.cyl('ceramic', x - 0.09 + o, z0 + 0.12, 0.04, 0.04, 0.9, 1.04 + o * 0.3, 12)); }
  });
  return K.parts;
};
B.fridge = (it) => {
  const K = kit();
  const w = it.w, d = it.d, h = it.h;
  K.box('steel', -w / 2, w / 2, 0.02, h, -d / 2, d / 2 - 0.03, 0.03, 3);
  K.box('steel', -w / 2 + 0.005, -0.003, 0.03, h - 0.01, d / 2 - 0.04, d / 2, 0.02);
  K.box('steel', 0.003, w / 2 - 0.005, 0.03, h - 0.01, d / 2 - 0.04, d / 2, 0.02);
  [-1, 1].forEach((s) => K.box('dark', s * 0.03 - 0.008, s * 0.03 + 0.008, 0.8, 1.4, d / 2, d / 2 + 0.03, 0.006));
  K.box('screen', -0.2, -0.08, 1.3, 1.45, d / 2, d / 2 + 0.004);                               // dispenser
  return K.parts;
};
B.tallUnit = (it) => {
  const K = kit();
  const w = it.w, d = it.d, h = it.h;
  K.box('cabinet', -w / 2, w / 2, 0, h, -d / 2, d / 2 - 0.02);
  fronts(K, -w / 2, w / 2, 0.1, h, d / 2 - 0.02, { module: w, role: 'cabinet', handles: 'side' });
  return K.parts;
};
B.island = (it) => {
  const K = kit();
  const w = it.w, d = it.d, z0 = -d / 2;
  K.box('dark', -w / 2 + 0.04, w / 2 - 0.04, 0, 0.1, z0 + 0.06, z0 + 0.72);
  K.box('cabinet', -w / 2 + 0.02, w / 2 - 0.02, 0.1, 0.86, z0, z0 + 0.75);
  fronts(K, -w / 2 + 0.02, w / 2 - 0.02, 0.1, 0.86, z0 - 0.019, { module: 0.6, role: 'cabinet', drawers: 0, handles: 'top' });
  K.box('counter', -w / 2, w / 2, 0.86, 0.9, z0 - 0.02, d / 2, 0.01);
  K.lathe('ceramic', [[0, 0], [0.14, 0], [0.17, 0.07], [0, 0.07]], -w / 4, 0.9, z0 + 0.4, 24);
  [[0.05, 'accent'], [0.09, 'leafGreen'], [-0.04, 'accent']].forEach(([o, r]) => K.ball(r, -w / 4 + o, 0.98, z0 + 0.4 + o, 0.045));
  return K.parts;
};

/* bath */
B.wc = (it) => {
  const K = kit();
  const z0 = -it.d / 2;
  K.box('ceramic', -0.19, 0.19, 0.2, 0.8, z0, z0 + 0.17, 0.04, 3);                             // cistern
  K.box('steel', -0.05, 0.05, 0.8, 0.805, z0 + 0.05, z0 + 0.12, 0.004);
  K.lathe('ceramic', [[0.08, 0], [0.13, 0.02], [0.17, 0.2], [0.19, 0.38], [0.15, 0.39], [0.1, 0.3], [0, 0.29]], 0, 0, z0 + 0.43, 28, 1, 1.32);
  K.lathe('ceramic', [[0.15, 0], [0.19, 0], [0.19, 0.025], [0.15, 0.025]], 0, 0.39, z0 + 0.43, 28, 1, 1.32);      // seat
  K.box('ceramic', -0.17, 0.17, 0.4, 0.43, z0 + 0.17, z0 + 0.2, 0.01);
  return K.parts;
};
B.vanity = (it) => {
  const K = kit();
  const w = it.w, d = it.d, z0 = -d / 2;
  K.box('wood', -w / 2, w / 2, 0.38, 0.8, z0, d / 2 - 0.02, 0.01);
  fronts(K, -w / 2, w / 2, 0.38, 0.8, d / 2 - 0.02, { module: w / 2, role: 'wood', handles: 'top' });
  K.box('counter', -w / 2, w / 2, 0.8, 0.83, z0, d / 2, 0.006);
  K.lathe('ceramic', [[0, 0], [0.12, 0], [0.18, 0.05], [0.2, 0.13], [0.185, 0.135], [0.165, 0.06], [0, 0.03]], 0, 0.83, 0.02, 28, 1, 0.8);
  K.cyl('steel', 0, z0 + 0.06, 0.02, 0.018, 0.83, 1.05, 12);
  K.rod('steel', [0, 1.04, z0 + 0.06], [0, 1.03, z0 + 0.2], 0.01);
  K.box('mirror', -Math.min(0.32, w / 2), Math.min(0.32, w / 2), 1.12, 1.82, z0, z0 + 0.015, 0.03);
  K.box('lamp', -Math.min(0.3, w / 2 - 0.02), Math.min(0.3, w / 2 - 0.02), 1.86, 1.89, z0, z0 + 0.04, 0.01);
  K.box('linen', w / 2 + 0.02, w / 2 + 0.05, 0.7, 1.1, z0 + 0.02, z0 + 0.3, 0.008);         // towel on a rail
  return K.parts;
};
B.basin = (it) => {
  const K = kit();
  const w = it.w, d = it.d, z0 = -d / 2;
  K.box('ceramic', -w / 2, w / 2, 0.68, 0.84, z0, d / 2, 0.05, 3);
  K.box('dark', -w / 2 + 0.06, w / 2 - 0.06, 0.835, 0.842, z0 + 0.1, d / 2 - 0.06, 0.02);
  K.cyl('steel', 0, z0 + 0.05, 0.016, 0.014, 0.84, 1.0, 10);
  K.box('mirror', -w / 2 + 0.02, w / 2 - 0.02, 1.1, 1.72, z0, z0 + 0.015, 0.03);
  return K.parts;
};
B.monitor = () => {
  const K = kit();
  K.box('dark', -0.1, 0.1, 0, 0.012, -0.08, 0.06, 0.006);
  K.box('dark', -0.02, 0.02, 0.012, 0.2, -0.07, -0.04);
  screen(K, 0, 0.1, -0.05, 0.6, 0.36);
  K.box('dark', -0.22, 0.22, 0, 0.018, 0.14, 0.28, 0.006);                                     // keyboard
  K.box('dark', 0.3, 0.36, 0, 0.02, 0.18, 0.27, 0.01);
  return K.parts;
};
B.shelving = (it) => {
  const K = kit();
  const w = it.w, d = it.d, h = it.h;
  [-1, 1].forEach((s) => [-1, 1].forEach((t) => K.box('metal', s * w / 2 - (s > 0 ? 0.03 : 0), s * w / 2 + (s < 0 ? 0.03 : 0), 0, h, t * d / 2 - (t > 0 ? 0.03 : 0), t * d / 2 + (t < 0 ? 0.03 : 0))));
  const r = seeded(Math.round(w * 100));
  for (let k = 0; k < 4; k++) {
    const y = 0.05 + k * 0.55;
    K.box('wood', -w / 2, w / 2, y, y + 0.025, -d / 2, d / 2);
    for (let x = -w / 2 + 0.06; x < w / 2 - 0.3; x += 0.32 + r() * 0.1) {
      const bh = 0.15 + r() * 0.2;
      K.box(r() < 0.5 ? 'accent' : 'cabinet', x, x + 0.26, y + 0.025, y + 0.025 + bh, -d / 2 + 0.04, d / 2 - 0.04, 0.008);
    }
  }
  return K.parts;
};

export function itemParts(it) {
  const f = B[it.kind];
  return f ? f(it) : null;
}
export const hasModel = (kind) => !!B[kind];

/* ---------- accessories ---------- */
export function plantParts(p, seed = 1) {
  const K = kit();
  const s = p.s || 1, r = seeded(seed * 131 + 7);
  const big = s > 1;
  const potH = 0.34 * s, potR = 0.15 * s;
  K.lathe('pot', [[0, 0], [potR * 0.75, 0], [potR, potH * 0.85], [potR * 1.05, potH], [potR * 0.95, potH], [0, potH * 0.92]], 0, 0, 0, 20);
  if (big) {                                                                     // fiddle-leaf style: stem and broad leaves
    K.rod('trunk', [0, potH, 0], [0.03, potH + 1.1 * s, 0.02], 0.018);
    for (let k = 0; k < 16; k++) {
      const a = k * 2.4 + r(), y = potH + 0.35 * s + (k / 16) * 0.85 * s;
      const out = 0.12 + r() * 0.1;
      K.ball(k % 3 ? 'leafGreen' : 'leafLight', Math.sin(a) * out, y, Math.cos(a) * out, 0.11 * s, 0.75, 1.05, 0.18, 8, 0.4 * Math.cos(a), a, -0.4 * Math.sin(a));
    }
  } else {                                                                       // a bushy plant: arching blades
    for (let k = 0; k < 14; k++) {
      const a = k * 2.4 + r() * 0.5, tilt = 0.25 + r() * 0.6, len = (0.28 + r() * 0.22) * s;
      const g = new THREE.SphereGeometry(1, 6, 6);
      g.scale(0.035 * s, len / 2, 0.012);
      g.translate(0, len / 2, 0);
      g.rotateX(tilt); g.rotateY(a);
      g.translate(0, potH * 0.95, 0);
      K.push(k % 4 ? 'leafGreen' : 'leafLight', g);
    }
  }
  return K.parts;
}
export function tableLampParts() {
  const K = kit();
  K.lathe('ceramic', [[0, 0], [0.07, 0], [0.09, 0.08], [0.07, 0.2], [0.02, 0.24], [0.012, 0.26]], 0, 0, 0, 20);
  K.cyl('metal', 0, 0, 0.006, 0.006, 0.25, 0.34, 6);
  K.lathe('lampShade', [[0.15, 0], [0.105, 0.2], [0.1, 0.2], [0.145, 0]], 0, 0.28, 0, 24);
  return K.parts;
}
export function pendantParts(drop = 0.6, style = 0) {
  const K = kit();
  K.cyl('dark', 0, 0, 0.06, 0.06, -0.012, 0, 14);
  K.cyl('dark', 0, 0, 0.004, 0.004, -drop, -0.01, 4);
  if (style % 2) K.lathe('metal', [[0.005, 0], [0.04, -0.03], [0.2, -0.2], [0.21, -0.22]], 0, -drop, 0, 28);
  else K.lathe('lampShade', [[0.03, 0], [0.16, -0.05], [0.18, -0.24], [0.176, -0.24], [0.155, -0.05], [0.025, 0]], 0, -drop + 0.02, 0, 24);
  K.ball('lamp', 0, -drop - 0.09, 0, 0.045);
  return K.parts;
}
/** pleated curtain panel, w wide (x), h tall, from y = 0, hanging in the plane z = 0 */
export function curtainParts(w, h) {
  const K = kit();
  const n = Math.max(3, Math.round(w / 0.07));
  const step = w / n;
  for (let k = 0; k < n; k++) K.cyl('curtain', -w / 2 + step * (k + 0.5), (k % 2) * 0.02, step * 0.62, step * 0.55, 0.02, h, 8);
  return K.parts;
}

/* ---------- site ---------- */
export function treeParts(t, seed) {
  const K = kit();
  const r = seeded(seed * 53 + 5), s = t.s;
  const H = (2.4 + r() * 1.0) * s;
  K.cyl('trunk', 0, 0, 0.16 * s, 0.09 * s, 0, H, 8);
  for (let k = 0; k < 3; k++) {                                                   // branches
    const a = k * 2.1 + r();
    K.rod('trunk', [0, H * (0.55 + k * 0.1), 0], [Math.sin(a) * 0.7 * s, H + 0.2 * s, Math.cos(a) * 0.7 * s], 0.05 * s, 6);
  }
  const blobs = 6 + Math.floor(r() * 3);
  for (let k = 0; k < blobs; k++) {
    const a = r() * PI * 2, rr = (0.3 + r() * 0.6) * s;
    const g = new THREE.IcosahedronGeometry((0.65 + r() * 0.35) * s, 1);
    g.scale(1, 0.85, 1);
    g.translate(Math.sin(a) * rr, H + (0.2 + r() * 0.8) * s, Math.cos(a) * rr);
    K.push(['leafLight', 'leafGreen', 'leafDark'][k % 3], g);
  }
  return K.parts;
}
export function shrubParts(w, seed) {
  const K = kit();
  const r = seeded(seed * 17 + 3);
  const n = Math.max(1, Math.round(w / 0.55));
  for (let k = 0; k < n; k++) {
    const x = -w / 2 + (w / n) * (k + 0.5);
    const g = new THREE.IcosahedronGeometry(0.3 + r() * 0.12, 1);
    g.scale(1.1, 0.8, 1);
    g.translate(x + (r() - 0.5) * 0.1, 0.24, (r() - 0.5) * 0.12);
    K.push(k % 2 ? 'leafGreen' : 'leafDark', g);
    if (r() < 0.35) K.ball('flower', x + 0.1, 0.48, 0.12, 0.05, 1, 0.7, 1, 6);
  }
  return K.parts;
}
/** a generic car, 4.4 m long along x, front at +x */
export function carParts(colourRole = 'carPaint') {
  const K = kit();
  const L = 4.4, W = 1.78;
  K.box(colourRole, -L / 2, L / 2, 0.3, 0.78, -W / 2, W / 2, 0.16, 3);                           // body
  K.box(colourRole, -L / 2 + 0.9, L / 2 - 1.3, 0.7, 1.32, -W / 2 + 0.1, W / 2 - 0.1, 0.18, 3);   // cabin
  K.box('carGlass', -L / 2 + 0.95, L / 2 - 1.35, 0.8, 1.28, -W / 2 + 0.085, W / 2 - 0.085, 0.16, 3);
  K.box(colourRole, -0.12, 0.12, 0.78, 1.3, -W / 2 + 0.09, W / 2 - 0.09);                       // B-pillar
  [[-1.4, -1], [-1.4, 1], [1.35, -1], [1.35, 1]].forEach(([x, s]) => {
    const g = new THREE.CylinderGeometry(0.33, 0.33, 0.22, 20); g.rotateX(PI / 2); g.translate(x, 0.33, s * (W / 2 - 0.1));
    K.push('tyre', g);
    const h = new THREE.CylinderGeometry(0.2, 0.2, 0.23, 12); h.rotateX(PI / 2); h.translate(x, 0.33, s * (W / 2 - 0.1));
    K.push('steel', h);
  });
  [-1, 1].forEach((s) => {
    K.box('lamp', L / 2 - 0.03, L / 2 + 0.005, 0.62, 0.7, s * 0.55 - 0.18, s * 0.55 + 0.18, 0.02);
    K.box('tailLight', -L / 2 - 0.005, -L / 2 + 0.03, 0.62, 0.72, s * 0.6 - 0.16, s * 0.6 + 0.16, 0.02);
    K.box('dark', 0.35, 0.5, 0.95, 1.02, s * (W / 2 + 0.02) - 0.03, s * (W / 2 + 0.02) + 0.03, 0.01);   // mirrors
  });
  K.box('dark', L / 2 - 0.05, L / 2 + 0.01, 0.36, 0.52, -0.6, 0.6, 0.02);
  return K.parts;
}
/** a stylised standing figure, facing +z */
export function personParts(h = 1.72, seed = 1) {
  const K = kit();
  const r = seeded(seed * 7 + 1), k = h / 1.72;
  const top = ['personTop0', 'personTop1', 'personTop2'][seed % 3];
  [-1, 1].forEach((s) => {
    K.rod('personLeg', [s * 0.09 * k, 0.05, (r() - 0.5) * 0.08], [s * 0.1 * k, 0.86 * k, 0], 0.06 * k, 8);
    K.box('dark', s * 0.09 * k - 0.05, s * 0.09 * k + 0.05, 0, 0.06, -0.06, 0.12, 0.025);
    K.rod(top, [s * 0.21 * k, 1.38 * k, 0], [s * 0.26 * k, 0.86 * k, 0.04], 0.045 * k, 8);
  });
  K.box(top, -0.2 * k, 0.2 * k, 0.84 * k, 1.44 * k, -0.11 * k, 0.11 * k, 0.09 * k, 3);
  K.cyl('skin', 0, 0, 0.05 * k, 0.05 * k, 1.42 * k, 1.5 * k, 8);
  K.ball('skin', 0, 1.6 * k, 0.01, 0.11 * k, 0.9, 1.1, 1, 12);
  K.ball('hair', 0, 1.64 * k, -0.015, 0.112 * k, 0.94, 0.95, 0.98, 12);
  return K.parts;
}
export function bollardParts() {
  const K = kit();
  K.cyl('dark', 0, 0, 0.07, 0.07, 0, 0.55, 12);
  K.cyl('lamp', 0, 0, 0.065, 0.065, 0.55, 0.62, 12);
  K.cyl('dark', 0, 0, 0.08, 0.08, 0.62, 0.66, 12);
  return K.parts;
}
export function gateParts(w, h) {
  const K = kit();
  K.box('gate', -w / 2, w / 2, 0.08, 0.13, -0.03, 0.03);
  K.box('gate', -w / 2, w / 2, h - 0.05, h, -0.03, 0.03);
  K.box('gate', -0.02, 0.02, 0.08, h, -0.03, 0.03);
  for (let x = -w / 2 + 0.06; x < w / 2 - 0.03; x += 0.11) K.box('gate', x - 0.012, x + 0.012, 0.13, h - 0.05, -0.012, 0.012);
  return K.parts;
}
