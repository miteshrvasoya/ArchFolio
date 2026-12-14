/* ==========================================================================
   Walkthrough — first-person view inside the model.
   You walk at eye height on the floor; walls, windows and furniture block you
   and doors and open passages let you through. Zoom is replaced by stepping
   forward and back, so the camera never ends up inside a wall.
   ========================================================================== */
import * as THREE from 'three';
import { ROOM_TYPES } from './furnish.js';

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));

export const EYE = { standing: 1.6, seated: 1.15 };
export const LENS = { normal: 62, wide: 80 };
const RADIUS = 0.28;          // body radius: keeps the eye clear of walls, still fits a 0.75 m door
const STEP = 0.06;            // collision sub-step, thinner than any wall
const WALK = 1.4, RUN = 3.0;  // m/s
const LOOK = 0.0042;          // rad per pixel dragged
const FREE = 0, WALL = 1, THING = 2;

/**
 * ctx (from the viewer):
 *   analysis(), cfg(), typeOf(op), roomTypes(), furniture() -> Collector | null,
 *   storeys(), storeyBase(k) -> y of the floor of storey k,
 *   onToggle(active), onChange(state)
 */
export function createWalk({ camera, canvas, controls, ctx, mapCanvas }) {
  const s = { active: false, x: 0, z: 0, yaw: 0, pitch: -0.06, storey: 0, eye: 'standing', lens: 'normal', y: 0 };
  const grids = new Map();
  const keys = new Set();
  const pad = new Set();
  const vel = { f: 0, r: 0, t: 0 };
  let push = 0, glide = null, tween = null, saved = null, lastKey = '';
  let mapBase = null, mapView = null;

  /* ---------- occupancy grid per storey ---------- */
  function grid(k) {
    if (grids.has(k)) return grids.get(k);
    const A = ctx.analysis(), cfg = ctx.cfg(), { gw, gh, cell, cx, cy } = A;
    const g = new Uint8Array(gw * gh);
    for (let i = 0; i < g.length; i++) g[i] = A.wall[i] ? WALL : FREE;
    const fill = (x0, y0, x1, y1, v) => {
      for (let y = Math.max(0, y0); y < Math.min(gh, y1); y++) for (let x = Math.max(0, x0); x < Math.min(gw, x1); x++) g[y * gw + x] = v;
    };
    A.openings.forEach((op) => {
      let t = ctx.typeOf(op);
      if (k > 0 && op.exterior && t === 'door') t = 'window';
      if (cfg.mode === 'massing') t = 'opening';          // massing draws every opening as a full-height gap
      fill(op.x, op.y, op.x + op.w, op.y + op.h, t === 'window' || t === 'wall' ? WALL : FREE);
    });
    // furniture you would walk around (not rugs, wall cabinets or ceiling lights)
    const furn = ctx.furniture();
    if (furn && cfg.mode !== 'massing') {
      const G = (v, c0) => v / cell + c0;
      Object.entries(furn.boxes).forEach(([role, list]) => {
        if (['rug', 'lamp', 'mirror', 'art'].includes(role.split('@')[0])) return;
        list.forEach(([x0, x1, y0, y1, z0, z1]) => {
          if (y0 > 1.0 || y1 < 0.25) return;
          fill(Math.floor(G(x0, cx)), Math.floor(G(z0, cy)), Math.ceil(G(x1, cx)), Math.ceil(G(z1, cy)), THING);
        });
      });
      furn.plants.forEach((p) => {
        const r = 0.17 * p.s;
        fill(Math.floor(G(p.x - r, cx)), Math.floor(G(p.z - r, cy)), Math.ceil(G(p.x + r, cx)), Math.ceil(G(p.z + r, cy)), THING);
      });
    }
    grids.set(k, g);
    return g;
  }

  function bounds() {
    const A = ctx.analysis(), c = A.cell, m = 4;
    return { x0: (A.bbox.x0 - A.cx) * c - m, x1: (A.bbox.x1 - A.cx) * c + m, z0: (A.bbox.y0 - A.cy) * c - m, z1: (A.bbox.y1 - A.cy) * c + m };
  }

  /** Is a body of RADIUS at (x, z) clear of walls and furniture? */
  function free(x, z, k = s.storey, r = RADIUS) {
    const A = ctx.analysis(), { gw, gh, cell: c, cx, cy } = A, b = bounds();
    if (x < b.x0 || x > b.x1 || z < b.z0 || z > b.z1) return false;
    const g = grid(k);
    const gx0 = Math.floor((x - r) / c + cx), gx1 = Math.floor((x + r) / c + cx);
    const gy0 = Math.floor((z - r) / c + cy), gy1 = Math.floor((z + r) / c + cy);
    for (let gy = Math.max(0, gy0); gy <= Math.min(gh - 1, gy1); gy++) {
      for (let gx = Math.max(0, gx0); gx <= Math.min(gw - 1, gx1); gx++) {
        if (!g[gy * gw + gx]) continue;
        const wx = (gx - cx) * c, wz = (gy - cy) * c;
        const dx = clamp(x, wx, wx + c) - x, dz = clamp(z, wz, wz + c) - z;
        if (dx * dx + dz * dz < r * r) return false;
      }
    }
    return true;
  }

  /** Move with collision, sliding along walls. Returns the distance actually moved. */
  function move(dx, dz) {
    const len = Math.hypot(dx, dz);
    if (len < 1e-6) return 0;
    // stuck (e.g. furniture was switched on around you): let the move through
    if (!free(s.x, s.z)) { s.x += dx; s.z += dz; return len; }
    const n = Math.ceil(len / STEP), sx = dx / n, sz = dz / n;
    let moved = 0;
    for (let i = 0; i < n; i++) {
      if (free(s.x + sx, s.z + sz)) { s.x += sx; s.z += sz; moved += Math.hypot(sx, sz); }
      else if (Math.abs(sx) > 1e-6 && free(s.x + sx, s.z)) { s.x += sx; moved += Math.abs(sx); }
      else if (Math.abs(sz) > 1e-6 && free(s.x, s.z + sz)) { s.z += sz; moved += Math.abs(sz); }
      else break;
    }
    return moved;
  }

  /** Nearest clear spot to (x, z), searching outwards in rings. */
  function nearestFree(x, z, k = s.storey) {
    if (free(x, z, k)) return [x, z];
    for (let rr = 0.1; rr < 5; rr += 0.1) {
      const n = Math.max(8, Math.round(rr * 24));
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2, px = x + Math.cos(a) * rr, pz = z + Math.sin(a) * rr;
        if (free(px, pz, k)) return [px, pz];
      }
    }
    return [x, z];
  }

  /* ---------- rooms ---------- */
  function rooms() {
    const A = ctx.analysis(), types = ctx.roomTypes();
    return A.rooms.map((r, i) => ({ i, id: r.id, area: r.area, type: types[i], name: ROOM_TYPES[types[i]] || 'Room' }))
      .filter((r) => r.area >= 1.2);
  }
  function roomAt(x, z) {
    const A = ctx.analysis();
    const gx = Math.floor(x / A.cell + A.cx), gy = Math.floor(z / A.cell + A.cy);
    if (gx < 0 || gy < 0 || gx >= A.gw || gy >= A.gh) return -1;
    const id = A.roomOf[gy * A.gw + gx];
    return id ? id - 1 : -1;
  }
  /**
   * Where a photographer would stand: in the corner of the room farthest from
   * its doors, looking diagonally across to the opposite corner, so two walls,
   * the floor and the doors are all in view.
   */
  function roomPose(i, k = s.storey) {
    const A = ctx.analysis(), r = A.rooms[i], c = A.cell;
    const W = (gx) => (gx - A.cx) * c, D = (gy) => (gy - A.cy) * c;
    const { x, y, w, h } = r.rect;
    const x0 = W(x), x1 = W(x + w), z0 = D(y), z1 = D(y + h);
    const mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
    const doors = A.openings.filter((op) => (op.roomA === r.id || op.roomB === r.id) && ['door', 'opening'].includes(ctx.typeOf(op)))
      .map((op) => [W(op.x + op.w / 2), D(op.y + op.h / 2)]);
    // a small room (bath, store) reads best from its doorway, looking in from
    // the room next to it — preferably the larger neighbour
    if (r.area < 5) {
      const area = (id) => (id ? A.rooms[id - 1].area : 0);
      const ways = A.openings.filter((op) => (op.roomA === r.id || op.roomB === r.id) && ['door', 'opening'].includes(ctx.typeOf(op)))
        .map((op) => ({ x: W(op.x + op.w / 2), z: D(op.y + op.h / 2), dir: op.dir, other: op.roomA === r.id ? op.roomB : op.roomA }))
        .filter((d) => d.other)
        .sort((a, b) => area(b.other) - area(a.other));
      for (const d of ways) {
        // step back square to the wall, so the view goes straight through the doorway
        const dx = d.dir === 'v' ? Math.sign(mx - d.x) || 1 : 0, dz = d.dir === 'v' ? 0 : Math.sign(mz - d.z) || 1, L = 1;
        // on the threshold the open leaf is beside the camera, not in front of it
        for (const back of [0.12, 0.25, 0.9, 0.7, 0.5, 0.35]) {
          const px = d.x - (dx / L) * back, pz = d.z - (dz / L) * back;
          const at = roomAt(px, pz);
          if (free(px, pz, k) && (at === d.other - 1 || (back < 0.3 && at === -1))) return { x: px, z: pz, yaw: Math.atan2(dx, dz) };
        }
      }
    }
    // candidate spots on a 0.2 m lattice: clear of walls and furniture, as far
    // back from the middle as the room allows, and away from door leaves
    const half = Math.hypot(x1 - x0, z1 - z0) / 2 || 1;
    // the furnished part of the room: stand back from it and look at it, the way you see a room as you walk in
    const furn = ctx.furniture();
    let fx = 0, fz = 0, fw = 0;
    if (furn && furn.items) furn.items.forEach((it) => {
      if (it.x <= x0 || it.x >= x1 || it.z <= z0 || it.z >= z1) return;
      const wgt = it.w * it.d * (it.kind === 'chair' || it.kind === 'stool' ? 0.3 : 1);
      fx += it.x * wgt; fz += it.z * wgt; fw += wgt;
    });
    const focus = fw > 0.5 ? [fx / fw, fz / fw] : null;
    let best = null;
    for (let pz = z0 + 0.3; pz <= z1 - 0.3; pz += 0.2) {
      for (let px = x0 + 0.3; px <= x1 - 0.3; px += 0.2) {
        if (!free(px, pz, k, RADIUS + 0.1)) continue;
        const back = Math.hypot(px - mx, pz - mz) / half;
        const doorGap = doors.length ? Math.min(...doors.map(([ex, ez]) => Math.hypot(ex - px, ez - pz))) : 2;
        const score = focus ? (Math.hypot(px - focus[0], pz - focus[1]) / half) * 2 + Math.min(doorGap, 1.2) * 0.6 + back * 0.4
          : back * 2 + Math.min(doorGap, 2.2) * 0.9;
        if (!best || score > best.score) best = { score, x: px, z: pz };
      }
    }
    if (!best) { const [fx, fz] = nearestFree(mx, mz, k); best = { x: fx, z: fz }; }
    const [tx, tz] = focus ? [focus[0] * 0.75 + mx * 0.25, focus[1] * 0.75 + mz * 0.25] : [mx * 2 - best.x, mz * 2 - best.z];   // the furniture, or the opposite corner
    const yaw = Math.hypot(tx - best.x, tz - best.z) > 0.2 ? Math.atan2(tx - best.x, tz - best.z) : s.yaw;
    return { x: best.x, z: best.z, yaw };
  }
  function startRoom() {
    const list = rooms();
    if (!list.length) return -1;
    const pref = ['living', 'dining', 'kitchen'];
    for (const t of pref) {
      const r = list.filter((q) => q.type === t).sort((a, b) => b.area - a.area)[0];
      if (r) return r.i;
    }
    return list.slice().sort((a, b) => b.area - a.area)[0].i;
  }

  /* ---------- camera ---------- */
  function eyeY() {
    const H = ctx.cfg().wallHeight;
    return ctx.storeyBase(s.storey) + Math.min(EYE[s.eye], H - 0.25);
  }
  const look = new THREE.Vector3();
  function applyCamera() {
    camera.position.set(s.x, s.y, s.z);
    const cp = Math.cos(s.pitch);
    look.set(s.x + Math.sin(s.yaw) * cp, s.y + Math.sin(s.pitch), s.z + Math.cos(s.yaw) * cp);
    camera.lookAt(look);
  }
  function setLens() {
    camera.fov = LENS[s.lens];
    camera.near = 0.04;
    camera.updateProjectionMatrix();
  }

  function flyTo(pose, ms = 700) {
    glide = null; push = 0;
    tween = { fx: s.x, fz: s.z, fy: s.y, fyaw: s.yaw, fpitch: s.pitch, tx: pose.x, tz: pose.z, tyaw: s.yaw + wrapAngle(pose.yaw - s.yaw), t: 0, d: ms / 1000 };
  }

  /* ---------- state reporting ---------- */
  function state() {
    const ri = roomAt(s.x, s.z);
    const list = ctx.roomTypes();
    const A = ctx.analysis();
    return {
      active: s.active, pose: { x: s.x, z: s.z, yaw: s.yaw, clear: s.active ? free(s.x, s.z) : true }, storey: s.storey, storeys: ctx.storeys(), eye: s.eye, lens: s.lens,
      room: ri >= 0 ? { i: ri, name: ROOM_TYPES[list[ri]] || 'Room', area: A.rooms[ri].area, n: ri + 1 } : null
    };
  }
  function emit(force) {
    const st = state();
    const key = `${st.active}|${st.storey}|${st.storeys}|${st.eye}|${st.lens}|${st.room ? st.room.i + st.room.name : '-'}`;
    if (force || key !== lastKey) { lastKey = key; ctx.onChange(st); }
  }

  /* ---------- mini plan ---------- */
  function buildMap() {
    if (!mapCanvas) return;
    const A = ctx.analysis(), { gw, gh } = A;
    const pad0 = 6;
    const x0 = Math.max(0, A.bbox.x0 - pad0), y0 = Math.max(0, A.bbox.y0 - pad0);
    const x1 = Math.min(gw, A.bbox.x1 + pad0), y1 = Math.min(gh, A.bbox.y1 + pad0);
    const w = x1 - x0, h = y1 - y0;
    const img = document.createElement('canvas');
    img.width = w; img.height = h;
    const g = img.getContext('2d');
    const data = g.createImageData(w, h);
    const occ = grid(s.storey);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y0 + y) * gw + (x0 + x), o = (y * w + x) * 4;
      let col = null;
      if (A.wall[i] || occ[i] === WALL) col = [51, 59, 47, 255];
      else if (occ[i] === THING) col = [201, 190, 170, 255];
      else if (A.roomOf[i]) col = [247, 244, 236, 255];
      if (col) { data.data[o] = col[0]; data.data[o + 1] = col[1]; data.data[o + 2] = col[2]; data.data[o + 3] = col[3]; }
    }
    g.putImageData(data, 0, 0);
    mapBase = img;
    const box = mapCanvas.getBoundingClientRect();
    const maxW = Math.max(120, box.width || 180), maxH = 170;
    const sc = Math.min(maxW / w, maxH / h);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    mapCanvas.width = Math.round(w * sc * dpr);
    mapCanvas.height = Math.round(h * sc * dpr);
    mapCanvas.style.height = `${Math.round(h * sc)}px`;
    mapView = { x0, y0, w, h, k: sc * dpr, dpr };
  }
  function drawMap() {
    if (!mapCanvas || !mapBase || !mapView) return;
    const g = mapCanvas.getContext('2d'), A = ctx.analysis(), { x0, y0, k } = mapView;
    g.clearRect(0, 0, mapCanvas.width, mapCanvas.height);
    g.imageSmoothingEnabled = false;
    g.drawImage(mapBase, 0, 0, mapCanvas.width, mapCanvas.height);
    const px = (s.x / A.cell + A.cx - x0) * k, pz = (s.z / A.cell + A.cy - y0) * k;
    const half = (camera.fov * camera.aspect * Math.PI) / 360;
    const reach = (4 / A.cell) * k;
    const ang = Math.atan2(Math.cos(s.yaw), Math.sin(s.yaw)); // canvas angle of the view direction
    g.fillStyle = 'rgba(110, 53, 17, 0.22)';
    g.beginPath(); g.moveTo(px, pz); g.arc(px, pz, reach, ang - Math.min(half, 1.3), ang + Math.min(half, 1.3)); g.closePath(); g.fill();
    g.fillStyle = '#6E3511'; g.strokeStyle = '#fff'; g.lineWidth = 1.5 * mapView.dpr;
    g.beginPath(); g.arc(px, pz, 4.5 * mapView.dpr, 0, Math.PI * 2); g.fill(); g.stroke();
  }
  function mapToWorld(e) {
    const A = ctx.analysis(), r = mapCanvas.getBoundingClientRect(), { x0, y0, w, h } = mapView;
    const gx = x0 + ((e.clientX - r.left) / r.width) * w, gy = y0 + ((e.clientY - r.top) / r.height) * h;
    return [(gx - A.cx) * A.cell, (gy - A.cy) * A.cell];
  }
  mapCanvas && mapCanvas.addEventListener('click', (e) => {
    if (!s.active || !mapView) return;
    const [x, z] = mapToWorld(e);
    const [fx, fz] = nearestFree(x, z);
    const yaw = Math.hypot(fx - s.x, fz - s.z) > 0.3 ? Math.atan2(fx - s.x, fz - s.z) : s.yaw;
    flyTo({ x: fx, z: fz, yaw });
  });

  /* ---------- input ---------- */
  const pointers = new Map();
  let pinch = 0;
  canvas.addEventListener('pointerdown', (e) => {
    if (!s.active) return;
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) { const [a, b] = [...pointers.values()]; pinch = Math.hypot(a.x - b.x, a.y - b.y); }
    tween = null; glide = null;
    canvas.classList.add('is-looking');
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!s.active || !pointers.has(e.pointerId)) return;
    const p = pointers.get(e.pointerId);
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    if (pointers.size === 1) {
      const k = e.pointerType === 'touch' ? LOOK * 1.3 : LOOK;
      s.yaw -= dx * k;
      s.pitch = clamp(s.pitch - dy * k, -1.25, 1.25);
    } else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      push = clamp(push + (d - pinch) * 0.012, -3, 3);
      pinch = d;
    }
  });
  const up = (e) => {
    pointers.delete(e.pointerId);
    if (!pointers.size) canvas.classList.remove('is-looking');
  };
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('wheel', (e) => {
    if (!s.active) return;
    e.preventDefault();
    const d = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
    push = clamp(push - d * 0.0035, -3, 3);
    tween = null; glide = null;
  }, { passive: false });
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), floorPlane = new THREE.Plane(), hit = new THREE.Vector3();
  canvas.addEventListener('dblclick', (e) => {
    if (!s.active) return;
    const r = canvas.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    floorPlane.set(new THREE.Vector3(0, 1, 0), -ctx.storeyBase(s.storey));
    if (!ray.ray.intersectPlane(floorPlane, hit)) return;
    const dist = Math.hypot(hit.x - s.x, hit.z - s.z);
    if (dist > 25) return;
    glide = { x: hit.x, z: hit.z };
  });

  const KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight', 'PageUp', 'PageDown']);
  const typing = (t) => t && (t.closest('input, select, textarea, [contenteditable], .dock, [role="radiogroup"], [role="tablist"]'));
  window.addEventListener('keydown', (e) => {
    if (!s.active || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.code === 'Escape') { if (!document.fullscreenElement) { e.preventDefault(); api.exit(); } return; }
    if (typing(e.target) || !KEYS.has(e.code)) return;
    e.preventDefault();
    if (e.code === 'PageUp' || e.code === 'PageDown') { if (!e.repeat) api.setStorey(s.storey + (e.code === 'PageUp' ? 1 : -1)); return; }
    keys.add(e.code);
    tween = null; glide = null;
  });
  window.addEventListener('keyup', (e) => keys.delete(e.code));
  window.addEventListener('blur', () => { keys.clear(); pad.clear(); });

  /* ---------- per frame ---------- */
  function update(dt) {
    if (!s.active) return;
    const targetY = eyeY();
    if (tween) {
      tween.t = Math.min(1, tween.t + dt / tween.d);
      const k = 1 - Math.pow(1 - tween.t, 3);
      s.x = lerp(tween.fx, tween.tx, k); s.z = lerp(tween.fz, tween.tz, k);
      s.yaw = lerp(tween.fyaw, tween.tyaw, k);
      s.pitch = lerp(tween.fpitch, -0.06, k);
      if (tween.t >= 1) tween = null;
    } else {
      const has = (...c) => c.some((x) => keys.has(x) || pad.has(x));
      const f = (has('KeyW', 'ArrowUp', 'fwd') ? 1 : 0) - (has('KeyS', 'ArrowDown', 'back') ? 1 : 0);
      const r = (has('KeyD', 'KeyE', 'right') ? 1 : 0) - (has('KeyA', 'KeyQ', 'left') ? 1 : 0);
      const t = (has('ArrowLeft', 'turnL') ? 1 : 0) - (has('ArrowRight', 'turnR') ? 1 : 0);
      const speed = keys.has('ShiftLeft') || keys.has('ShiftRight') ? RUN : WALK;
      const ease = Math.min(1, dt * 9);
      vel.f += (f * speed - vel.f) * ease;
      vel.r += (r * speed * 0.85 - vel.r) * ease;
      vel.t += (t * 1.9 - vel.t) * ease;
      s.yaw += vel.t * dt;
      const fx = Math.sin(s.yaw), fz = Math.cos(s.yaw), rx = -fz, rz = fx;
      let dx = (fx * vel.f + rx * vel.r) * dt, dz = (fz * vel.f + rz * vel.r) * dt;
      if (Math.abs(push) > 0.002) {
        const take = push * Math.min(1, dt * 7);
        push -= take;
        dx += fx * take; dz += fz * take;
      }
      if (glide) {
        const gx = glide.x - s.x, gz = glide.z - s.z, d = Math.hypot(gx, gz);
        if (d < 0.12) glide = null;
        else {
          const want = Math.atan2(gx, gz);
          s.yaw += wrapAngle(want - s.yaw) * Math.min(1, dt * 5);
          const st = Math.min(d, 2.2 * dt);
          dx += (gx / d) * st; dz += (gz / d) * st;
        }
      }
      const asked = Math.hypot(dx, dz);
      const got = move(dx, dz);
      if (asked > 1e-4 && got < asked * 0.2) { push = 0; if (glide) glide = null; }
    }
    s.y += (targetY - s.y) * Math.min(1, dt * 8);
    applyCamera();
    drawMap();
    emit();
  }

  /* ---------- API ---------- */
  const api = {
    get active() { return s.active; },
    get storey() { return s.storey; },
    rooms,
    update,
    enter(storey = 0) {
      if (!ctx.analysis()) return;
      if (!s.active) saved = { pos: camera.position.clone(), target: controls.target.clone(), fov: camera.fov, near: camera.near };
      s.active = true;
      controls.enabled = false;
      s.storey = clamp(storey, 0, ctx.storeys() - 1);
      grids.clear();
      const i = startRoom();
      const p = i >= 0 ? roomPose(i) : (() => { const [x, z] = nearestFree(0, 0); return { x, z, yaw: Math.PI }; })();
      Object.assign(s, { x: p.x, z: p.z, yaw: p.yaw, pitch: -0.06 });
      s.y = eyeY();
      vel.f = vel.r = vel.t = 0; push = 0; glide = null; tween = null;
      setLens();
      applyCamera();
      ctx.onToggle(true);
      buildMap();
      emit(true);
    },
    exit() {
      if (!s.active) return;
      s.active = false;
      keys.clear(); pad.clear(); pointers.clear();
      canvas.classList.remove('is-looking');
      controls.enabled = true;
      if (saved) {
        camera.fov = saved.fov; camera.near = saved.near; camera.updateProjectionMatrix();
        camera.position.copy(saved.pos); controls.target.copy(saved.target);
      }
      controls.update();
      ctx.onToggle(false);
      emit(true);
    },
    /** The model was rebuilt (elements, storeys or openings changed). */
    invalidate() {
      grids.clear();
      if (!s.active) return;
      s.storey = clamp(s.storey, 0, ctx.storeys() - 1);
      const [x, z] = nearestFree(s.x, s.z);
      s.x = x; s.z = z;
      buildMap();
      emit(true);
    },
    goToRoom(i) {
      if (!s.active) return;
      flyTo(roomPose(i));
    },
    stepRoom(dir) {
      const list = rooms();
      if (!list.length) return;
      const cur = roomAt(s.x, s.z);
      const at = list.findIndex((r) => r.i === cur);
      const next = list[((at < 0 ? (dir > 0 ? -1 : 0) : at) + dir + list.length) % list.length];
      api.goToRoom(next.i);
    },
    setStorey(k) {
      if (!s.active) return;
      const n = clamp(k, 0, ctx.storeys() - 1);
      if (n === s.storey) return;
      s.storey = n;
      const [x, z] = nearestFree(s.x, s.z);
      s.x = x; s.z = z;
      buildMap();
      emit(true);
    },
    setEye(name) { if (EYE[name]) { s.eye = name; emit(true); } },
    setLens(name) { if (LENS[name]) { s.lens = name; if (s.active) setLens(); emit(true); } },
    pad(dir, on) { if (on) { pad.add(dir); tween = null; glide = null; } else pad.delete(dir); },
    refreshMap() { if (s.active) buildMap(); },
    state
  };
  return api;
}
