/* ==========================================================================
   Room types and furniture
   Guesses what each room is, then lays out simple, correctly sized furniture
   against the wall furthest from its doors, keeping door swings clear.
   Everything is built from boxes into per-material batches (few draw calls).
   ========================================================================== */

export const ROOM_TYPES = {
  living: 'Living',
  bedroom: 'Bedroom',
  kitchen: 'Kitchen',
  dining: 'Dining',
  bath: 'Bath / WC',
  study: 'Study',
  store: 'Store / Utility',
  passage: 'Passage',
  balcony: 'Balcony / Verandah',
  empty: 'Empty'
};

/** Best guess of each room's use from its size, shape and openings. */
export function guessRoomTypes(A) {
  const cell = A.cell;
  const info = A.rooms.map((r) => {
    const rw = r.rect.w * cell, rh = r.rect.h * cell;
    return { r, area: r.area, minDim: Math.min(rw, rh), aspect: Math.max(rw, rh) / Math.max(0.1, Math.min(rw, rh)) };
  });
  A.openings.forEach((op) => {
    [op.roomA, op.roomB].forEach((id) => {
      if (!id) return;
      const r = A.rooms[id - 1];
      if (op.type === 'window' && op.exterior) r.exteriorWindows++;
      if (op.type === 'door' || op.type === 'opening') r.doors++;
      if (op.type === 'door' && op.exterior) r.entrance = true;
    });
  });
  const types = new Array(A.rooms.length).fill(null);
  info.forEach((x, i) => {
    if (x.minDim < 1.35 && x.aspect > 2.2) types[i] = 'passage';
    else if (x.area < 2.4) types[i] = 'store';
    else if (x.area < 6) types[i] = 'bath';
  });
  const rest = info.map((x, i) => i).filter((i) => !types[i]).sort((a, b) => info[b].area - info[a].area);
  const entrance = rest.find((i) => A.rooms[i].entrance && info[i].area >= 9);
  const living = entrance ?? rest[0];
  if (living !== undefined) types[living] = 'living';
  const kitchen = rest.filter((i) => types[i] === null && info[i].area <= 14).sort((a, b) => info[a].area - info[b].area)[0];
  if (kitchen !== undefined) types[kitchen] = 'kitchen';
  rest.forEach((i) => { if (!types[i]) types[i] = info[i].area >= 8.5 ? 'bedroom' : 'study'; });
  // a second very large room next to living reads better as dining
  const big = rest.filter((i) => types[i] === 'bedroom' && info[i].area > 24);
  if (big.length && !types.includes('dining')) types[big[0]] = 'dining';
  return types;
}

/** Collects axis-aligned boxes per material role. */
export class Collector {
  constructor() { this.boxes = {}; this.plants = []; this.lamps = []; this.people = []; this.chairs = 0; this.placed = {}; this.sides = {}; this.items = []; this.nextId = 0; }
  /** id: the furniture item the box belongs to (0 = none), so detailed models can stand in for it */
  box(role, x0, x1, y0, y1, z0, z1, id = 0) {
    (this.boxes[role] = this.boxes[role] || []).push([Math.min(x0, x1), Math.max(x0, x1), y0, y1, Math.min(z0, z1), Math.max(z0, z1), id]);
  }
}

/**
 * Lay out one room.
 * rect   room's largest clear rectangle in world metres {x0, z0, x1, z1}
 * doors  world positions {x, z} of doors/openings serving the room
 * opts   { furniture, rugs, plants, lights, height,
 *          d: layout choices from the interior designer (optional),
 *          tag: room index — roles become "role@tag" so each room can take its own colours,
 *          prefer: plan sides preferred for the back wall (e.g. Vastu headboard) }
 */
const SHARED = new Set(['steel', 'ceramic', 'screen', 'mirror', 'glass', 'lamp']);
const SIDE_ROT = { N: 0, S: Math.PI, W: Math.PI / 2, E: -Math.PI / 2 };
const H_PI = Math.PI / 2;
export function furnishRoom(type, rect, doors, opts, out) {
  const inset = 0.04;
  const R = { x0: rect.x0 + inset, x1: rect.x1 - inset, z0: rect.z0 + inset, z1: rect.z1 - inset };
  const RW = R.x1 - R.x0, RD = R.z1 - R.z0;
  if (RW < 0.5 || RD < 0.5) return;

  // back wall: the side furthest from the nearest door (prefer longer walls on ties)
  const sides = [
    { s: 'N', line: (p) => p.z - R.z0, len: RW },
    { s: 'S', line: (p) => R.z1 - p.z, len: RW },
    { s: 'W', line: (p) => p.x - R.x0, len: RD },
    { s: 'E', line: (p) => R.x1 - p.x, len: RD }
  ];
  sides.forEach((sd) => {
    const gap = doors.length ? Math.min(...doors.map(sd.line)) : 5;
    sd.score = gap + sd.len * 0.15
      + (opts.prefer && opts.prefer.includes(sd.s) && sd.len > 2.2 && gap > 1.2 ? 3 : 0);
  });
  sides.sort((a, b) => b.score - a.score);
  const side = sides[0].s;
  const dz = opts.d || {};
  const tag = opts.tag;
  const placed = new Set();
  const mark = (k) => placed.add(k);
  if (tag !== undefined) { out.placed[tag] = placed; out.sides[tag] = side; }

  // local frame: u along the back wall, v away from it into the room
  const W = side === 'N' || side === 'S' ? RW : RD;
  const D = side === 'N' || side === 'S' ? RD : RW;
  const toW = (u, v) => {
    switch (side) {
      case 'N': return [R.x0 + u, R.z0 + v];
      case 'S': return [R.x1 - u, R.z1 - v];
      case 'W': return [R.x0 + v, R.z1 - u];
      default: return [R.x1 - v, R.z0 + u];
    }
  };
  /**
   * Start a furniture item: its footprint in the local frame, height, and which way its front faces
   * (0 → +v, into the room; π → -v; -π/2 → -u; π/2 → +u). Boxes drawn until done() belong to it.
   */
  let cur = 0;
  const item = (kind, u0, u1, v0, v1, h, face = 0, extra = {}) => {
    const [x, z] = toW((u0 + u1) / 2, (v0 + v1) / 2);
    const across = Math.abs(Math.sin(face)) > 0.5;
    cur = ++out.nextId;
    out.items.push({ id: cur, kind, x, z, w: across ? v1 - v0 : u1 - u0, d: across ? u1 - u0 : v1 - v0, h, rot: SIDE_ROT[side] + face, tag, roomH: opts.height, ...extra });
    return cur;
  };
  const done = () => { cur = 0; };
  const B = (role, u0, u1, v0, v1, y0, y1) => {
    const [ax, az] = toW(u0, v0), [bx, bz] = toW(u1, v1);
    out.box(tag === undefined || SHARED.has(role) ? role : `${role}@${tag}`, ax, bx, y0, y1, az, bz, cur);
    if (role === 'rug') mark('rug');
  };
  const local = doors.map((p) => {
    switch (side) {
      case 'N': return { u: p.x - R.x0, v: p.z - R.z0 };
      case 'S': return { u: R.x1 - p.x, v: R.z1 - p.z };
      case 'W': return { u: R.z1 - p.z, v: p.x - R.x0 };
      default: return { u: p.z - R.z0, v: R.x1 - p.x };
    }
  });
  const clear = 0.95;   // keep door swings free
  const free = (u0, u1, v0, v1, c = clear) => local.every((d) => {
    const du = Math.max(u0 - d.u, 0, d.u - u1), dv = Math.max(v0 - d.v, 0, d.v - v1);
    return Math.hypot(du, dv) > c;
  }) && u0 >= -1e-3 && v0 >= -1e-3 && u1 <= W + 1e-3 && v1 <= D + 1e-3;
  /** first u-centre (tried from the middle outwards) where a footprint fits */
  const place = (w, v0, v1, prefer = W / 2) => {
    const tries = [prefer];
    for (let k = 0.25; k < W; k += 0.25) tries.push(prefer + k, prefer - k);
    for (const c of tries) if (free(c - w / 2, c + w / 2, v0, v1)) return c;
    return null;
  };
  const corner = (s, v0, v1) => {
    for (const u of [W - s / 2 - 0.05, s / 2 + 0.05]) if (free(u - s / 2, u + s / 2, v0, v1)) return u;
    return null;
  };
  const plantsWanted = dz.plants ?? (opts.plants ? 9 : 0);
  let plantsPut = 0;
  const plant = (u, v, big = false) => {
    if (plantsPut >= plantsWanted) return;
    const [x, z] = toW(u, v);
    out.plants.push({ x, z, s: big ? 1.15 : 0.8 });
    plantsPut++; mark('plants');
  };
  const rugsOn = opts.rugs && dz.rug !== false;
  const art = (u, w, y0, y1) => {           // framed art hung on the back wall
    const n = dz.art >= 3 ? 3 : dz.art >= 2 ? 2 : 1;
    if (!dz.art) return;
    const gap = 0.08, fw = (w - gap * (n - 1)) / n;
    for (let k = 0; k < n; k++) {
      const a = u - w / 2 + k * (fw + gap);
      const h = n === 3 && k !== 1 ? (y1 - y0) * 0.72 : y1 - y0;
      B('dark', a, a + fw, -0.035, -0.01, y0 + (y1 - y0 - h) / 2, y0 + (y1 - y0 + h) / 2);
      B('art', a + 0.03, a + fw - 0.03, -0.04, -0.03, y0 + (y1 - y0 - h) / 2 + 0.03, y0 + (y1 - y0 + h) / 2 - 0.03);
    }
    mark('art');
  };
  /** a unit along one of the side walls (u = 0 or u = W), searched from the far end */
  const sideUnit = (depth, len) => {
    for (const atEnd of [true, false]) {
      for (let v1 = D; v1 - len >= 0.3; v1 -= 0.1) {
        const v0 = v1 - len;
        const u0 = atEnd ? W - depth : 0, u1 = atEnd ? W : depth;
        if (free(u0, u1, v0, v1)) return { u0, u1, v0, v1, atEnd };
      }
    }
    return null;
  };
  const chair = (u, v, face) => {     // face: +1 → looks towards +v, -1 → towards -v
    const s = 0.44;
    item('chair', u - s / 2, u + s / 2, v - s / 2, v + s / 2, 0.9, face > 0 ? 0 : Math.PI, { legs: dz.legs });
    B('wood', u - s / 2, u + s / 2, v - s / 2, v + s / 2, 0.42, 0.46);
    const bv = face > 0 ? v - s / 2 : v + s / 2 - 0.05;
    B('wood', u - s / 2, u + s / 2, bv, bv + 0.05, 0.46, 0.9);
    [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([a, b]) => {
      const lu = u + a * (s / 2 - 0.03), lv = v + b * (s / 2 - 0.03);
      B('dark', lu - 0.02, lu + 0.02, lv - 0.02, lv + 0.02, 0, 0.42);
    });
    done();
  };
  const table = (u, v, w, d, h = 0.75, kind = h < 0.5 ? 'coffeeTable' : 'table') => {
    item(kind, u - w / 2, u + w / 2, v - d / 2, v + d / 2, h, 0, { legs: dz.legs });
    B('wood', u - w / 2, u + w / 2, v - d / 2, v + d / 2, h - 0.04, h);
    [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([a, b]) => {
      const lu = u + a * (w / 2 - 0.06), lv = v + b * (d / 2 - 0.06);
      B('dark', lu - 0.03, lu + 0.03, lv - 0.03, lv + 0.03, 0, h - 0.04);
    });
    done();
  };
  const dining = (u, v, maxW, maxD, total) => {
    let seats = maxW >= 2.6 ? 3 : maxW >= 1.9 ? 2 : 1;
    if (total) seats = Math.max(1, Math.min(Math.ceil(total / 2), maxW >= 3.0 ? 4 : maxW >= 2.6 ? 3 : maxW >= 1.9 ? 2 : 1));
    const tw = seats === 4 ? 2.4 : seats === 3 ? 1.8 : seats === 2 ? 1.2 : 0.8, td = Math.min(0.9, maxD - 1.1);
    if (td < 0.6) return;
    table(u, v, tw, td, 0.75, 'diningTable');
    for (let k = 0; k < seats; k++) {
      const cu = u - tw / 2 + (tw / seats) * (k + 0.5);
      chair(cu, v - td / 2 - 0.3, 1);
      chair(cu, v + td / 2 + 0.3, -1);
    }
    if (rugsOn) B('rug', u - tw / 2 - 0.5, u + tw / 2 + 0.5, v - td / 2 - 0.7, v + td / 2 + 0.7, 0, 0.012);
    mark('dining'); mark('chairs');
  };

  if (opts.furniture) {
    switch (type) {
      case 'bedroom': {
        let bedW = dz.bedW ?? (W >= 3 ? 1.8 : W >= 2.3 ? 1.35 : 0.95);
        if (bedW > W - 0.7) bedW = W >= 2.3 ? 1.35 : 0.95;
        const bedL = Math.min(2.05, D - 0.7);
        if (bedL < 1.6) break;
        const c = place(bedW + 0.9, 0, bedL) ?? place(bedW, 0, bedL);
        if (c === null) break;
        if (rugsOn) B('rug', c - bedW / 2 - 0.45, c + bedW / 2 + 0.45, bedL * 0.45, Math.min(D - 0.1, bedL + 0.65), 0, 0.012);
        const low = dz.headboard === 'low', top = low ? 0.22 : 0.32;
        const hbw = dz.headboard === 'upholstered' ? 0.08 : 0.04;
        item('bed', c - bedW / 2 - hbw, c + bedW / 2 + hbw, 0, bedL, 1.1, 0, { bedW, bedL, headboard: dz.headboard || 'panel' });
        B('wood', c - bedW / 2, c + bedW / 2, 0, bedL, low ? 0.03 : 0.05, top);                // base
        B('linen', c - bedW / 2 + 0.03, c + bedW / 2 - 0.03, 0.06, bedL - 0.03, top, top + 0.2); // mattress
        B('fabric', c - bedW / 2 + 0.01, c + bedW / 2 - 0.01, bedL * 0.42, bedL - 0.01, top + 0.2, top + 0.24); // throw
        let headTop = 1.05;
        if (dz.headboard === 'upholstered') {
          headTop = 1.3;
          B('upholstery', c - bedW / 2 - 0.08, c + bedW / 2 + 0.08, 0, 0.1, 0.25, 1.3);
          for (let k = 1; k < Math.round(bedW / 0.3); k++) {
            const du = c - bedW / 2 - 0.08 + ((bedW + 0.16) / Math.round(bedW / 0.3)) * k;
            B('dark', du - 0.004, du + 0.004, 0.1, 0.102, 0.3, 1.25);
          }
        } else if (low) {
          headTop = 0.75;
          B('wood', c - bedW / 2 - 0.02, c + bedW / 2 + 0.02, 0, 0.06, 0, 0.75);
        } else B('wood', c - bedW / 2 - 0.02, c + bedW / 2 + 0.02, 0, 0.07, 0, 1.05);        // headboard
        mark('bed');
        const pw = bedW > 1.2 ? bedW / 2 - 0.12 : bedW - 0.24;
        (bedW > 1.2 ? [-1, 1] : [0]).forEach((s) => {
          const pc = c + s * (bedW / 4);
          B('linen', pc - pw / 2, pc + pw / 2, 0.1, 0.48, 0.52, 0.66);
        });
        done();
        art(c, Math.min(bedW, 1.4), headTop + 0.2, Math.min(headTop + 0.85, opts.height - 0.4));
        [-1, 1].forEach((s) => {                                                               // side tables
          const u = c + s * (bedW / 2 + 0.28);
          if (free(u - 0.22, u + 0.22, 0, 0.42)) {
            item('sideTable', u - 0.22, u + 0.22, 0, 0.42, 0.5, 0);
            B('wood', u - 0.22, u + 0.22, 0, 0.42, 0, 0.5);
            done();
            mark('sideTables');
            if (opts.lights) out.lamps.push({ table: true, at: toW(u, 0.2), y: 0.5 });
          }
        });
        const wl = Math.min(dz.wardrobeLen ?? 2.2, W - 0.6);                                   // wardrobe
        const wardH = Math.min(dz.wardrobeLen > 2.3 ? opts.height - 0.05 : 2.1, opts.height - 0.05);
        let footUsed = false;
        if (dz.wardrobe !== false && wl >= 1) {
          const wc = D - bedL >= 1.35 ? place(wl, D - 0.62, D, W - wl / 2) : null;
          if (wc !== null) {
            footUsed = true;
            item('wardrobe', wc - wl / 2, wc + wl / 2, D - 0.6, D, wardH, Math.PI);
            B('cabinet', wc - wl / 2, wc + wl / 2, D - 0.6, D, 0, wardH);
            for (let k = 1; k < Math.round(wl / 0.5); k++) {
              const du = wc - wl / 2 + (wl / Math.round(wl / 0.5)) * k;
              B('dark', du - 0.006, du + 0.006, D - 0.605, D - 0.6, 0.1, wardH - 0.1);
            }
            done();
            mark('wardrobe');
          } else if (dz.wardrobe) {
            const su = sideUnit(0.6, Math.min(wl, D - 0.8));
            if (su) {
              item('wardrobe', su.u0, su.u1, su.v0, su.v1, wardH, su.atEnd ? -H_PI : H_PI);
              B('cabinet', su.u0, su.u1, su.v0, su.v1, 0, wardH);
              const face = su.atEnd ? su.u0 - 0.005 : su.u1;
              for (let k = 1; k < Math.round((su.v1 - su.v0) / 0.5); k++) {
                const dv = su.v0 + ((su.v1 - su.v0) / Math.round((su.v1 - su.v0) / 0.5)) * k;
                B('dark', face, face + 0.005, dv - 0.006, dv + 0.006, 0.1, wardH - 0.1);
              }
              done();
              mark('wardrobe');
            }
          }
        }
        if (dz.desk) {                                                                         // desk (work / homework)
          const dcu = !footUsed && D - bedL >= 1.3 ? place(1.2, D - 0.6, D, W - 0.7) : null;
          if (dcu !== null) {
            table(dcu, D - 0.3, 1.2, 0.6, 0.75, 'desk'); chair(dcu, D - 0.95, 1); mark('desk'); mark('chair');
          } else {
            const su = sideUnit(0.6, 1.2);
            if (su) {
              const um = (su.u0 + su.u1) / 2, vm = (su.v0 + su.v1) / 2;
              item('desk', su.u0, su.u1, su.v0, su.v1, 0.75, su.atEnd ? -H_PI : H_PI);
              B('wood', su.u0, su.u1, su.v0, su.v1, 0.71, 0.75);
              B('dark', su.u0 + 0.05, su.u0 + 0.09, su.v0 + 0.05, su.v0 + 0.09, 0, 0.71); B('dark', su.u1 - 0.09, su.u1 - 0.05, su.v1 - 0.09, su.v1 - 0.05, 0, 0.71);
              B('dark', su.u0 + 0.05, su.u0 + 0.09, su.v1 - 0.09, su.v1 - 0.05, 0, 0.71); B('dark', su.u1 - 0.09, su.u1 - 0.05, su.v0 + 0.05, su.v0 + 0.09, 0, 0.71);
              done();
              const cu = su.atEnd ? su.u0 - 0.35 : su.u1 + 0.35;
              item('officeChair', cu - 0.3, cu + 0.3, vm - 0.3, vm + 0.3, 0.95, su.atEnd ? H_PI : -H_PI);
              B('wood', cu - 0.22, cu + 0.22, vm - 0.22, vm + 0.22, 0.42, 0.46);
              B('dark', cu - 0.03, cu + 0.03, vm - 0.03, vm + 0.03, 0, 0.42);
              done();
              void um; mark('desk'); mark('chair');
            }
          }
        }
        { const u = corner(0.5, D - 0.5, D - 0.05); if (u !== null && (D - bedL < 1.35 || dz.plants)) plant(u, D - 0.3); }
        break;
      }
      case 'living': {
        const kind = dz.sofa || '3';
        const sw = Math.min(kind === '2' ? 1.6 : kind === 'L' ? 2.4 : 2.2, W - 1.0);
        if (sw < 1.3 || D < 2.4) break;
        const c = place(sw, 0, 0.92);
        if (c === null) break;
        if (rugsOn) B('rug', c - sw / 2 - (kind === 'L' ? 0.2 : 0), c + sw / 2, 0.75, Math.min(D - 0.6, 2.5), 0, 0.012);
        const sl = kind === 'low' ? 0.3 : 0.44, bk = kind === 'low' ? 0.66 : 0.84;
        const chaise = kind === 'L' && free(c - sw / 2, c - sw / 2 + 0.9, 0.92, 1.75);
        item('sofa', c - sw / 2, c + sw / 2, 0, 0.92, 0.84, 0, { style: kind, chaise });
        B('fabric', c - sw / 2, c + sw / 2, 0, 0.92, kind === 'low' ? 0.06 : 0.12, sl);         // seat
        B('fabric', c - sw / 2, c + sw / 2, 0, 0.22, sl, bk);                                   // back
        if (kind !== 'low') {
          B('fabric', c - sw / 2, c - sw / 2 + 0.18, 0, 0.92, sl, 0.62);                        // arms
          B('fabric', c + sw / 2 - 0.18, c + sw / 2, 0, 0.92, sl, 0.62);
        }
        if (chaise) {                                                                            // chaise
          B('fabric', c - sw / 2, c - sw / 2 + 0.9, 0.92, 1.75, 0.12, sl);
          B('fabric', c - sw / 2, c - sw / 2 + 0.18, 0.92, 1.75, sl, 0.62);
        }
        if (kind === 'low') [0.15, sw - 0.6].forEach((o) => B('accent', c - sw / 2 + o, c - sw / 2 + o + 0.45, 1.0, 1.45, 0, 0.14)); // floor cushions
        mark('sofa');
        const n = sw > 2 ? 3 : 2;
        for (let k = 0; k < n; k++) {
          const cu = c - sw / 2 + 0.2 + ((sw - 0.4) / n) * (k + 0.5);
          B('accent', cu - (sw - 0.5) / n / 2, cu + (sw - 0.5) / n / 2, 0.22, 0.85, 0.44, 0.54);
        }
        B('dark', c - sw / 2 + 0.05, c + sw / 2 - 0.05, 0.05, 0.85, 0, 0.12);
        done();
        art(c, Math.min(sw * 0.75, 1.8), 1.2, Math.min(1.9, opts.height - 0.5));
        if (D >= 2.6) { table(c + (kind === 'L' ? 0.25 : 0), 1.45, Math.min(1.1, sw * 0.5), 0.55, 0.4); mark('coffeeTable'); } // coffee table
        [-1, 1].forEach((s) => {                                                                 // armchairs
          const u = c + s * (sw / 2 + 0.55);
          if (dz.armchairs === false || (kind === 'L' && s < 0)) return;
          if (D >= 2.9 && free(u - 0.4, u + 0.4, 1.0, 1.8)) {
            mark('armchairs');
            item('armchair', u - 0.38, u + 0.38, 1.02, 1.78, 0.8, s < 0 ? H_PI : -H_PI);
            B('fabric', u - 0.38, u + 0.38, 1.02, 1.78, 0.12, 0.42);
            const bu = s < 0 ? u - 0.38 : u + 0.2;
            B('fabric', bu, bu + 0.18, 1.02, 1.78, 0.42, 0.8);
            B('dark', u - 0.33, u + 0.33, 1.07, 1.73, 0, 0.12);
            done();
          }
        });
        if (D >= 3.0 && dz.tv !== false) {                                                       // media wall
          const tc = D <= 5.2 ? place(1.8, D - 0.45, D, c) : null;
          if (tc !== null) {
            item('tvUnit', tc - 0.9, tc + 0.9, D - 0.45, D, 1.5, Math.PI);
            B('wood', tc - 0.9, tc + 0.9, D - 0.45, D, 0, 0.45);
            B('screen', tc - 0.65, tc + 0.65, D - 0.08, D - 0.03, 0.75, 1.5);
            done();
            mark('tv');
          } else if (D > 5.2 && W >= 2.6) {                                                      // long room: a low media console marks the lounge
            const pw = Math.min(1.6, W - 1.4), v0 = 3.3;
            if (free(c - pw / 2, c + pw / 2, v0, v0 + 0.42)) {
              item('tvConsole', c - pw / 2, c + pw / 2, v0, v0 + 0.42, 1.2, Math.PI);
              B('cabinet', c - pw / 2, c + pw / 2, v0, v0 + 0.42, 0.06, 0.5);
              B('dark', c - 0.15, c + 0.15, v0 + 0.16, v0 + 0.26, 0.5, 0.56);
              B('screen', c - 0.55, c + 0.55, v0 + 0.18, v0 + 0.24, 0.56, 1.18);
              done();
              mark('tv');
            }
          }
        }
        if (D >= 6 && W >= 2.8) {
          const v = 2.9 + (D - 2.9) / 2;
          if (free(c - 1.4, c + 1.4, v - 1.1, v + 1.1)) dining(c, v, Math.min(W, 3.2), D - 2.9, dz.diningSeats);
        }
        if (dz.shelf) {                                                                          // bookshelf on a side wall
          const su = sideUnit(0.35, Math.min(1.6, D - 1.4));
          if (su) {
            item('bookshelf', su.u0, su.u1, su.v0, su.v1, Math.min(2.0, opts.height - 0.3), su.atEnd ? -H_PI : H_PI);
            B('wood', su.u0, su.u1, su.v0, su.v1, 0, Math.min(2.0, opts.height - 0.3));
            for (let k = 0; k < 4; k++) {
              const y = 0.42 + k * 0.4;
              for (let b = su.v0 + 0.06; b < su.v1 - 0.2; b += 0.3) {
                const face = su.atEnd ? su.u0 - 0.002 : su.u1 - 0.3;
                B(k % 2 ? 'accent' : 'cabinet', face + 0.03, face + 0.27, b, b + 0.18 + ((b * 7) % 0.08), y, y + 0.28);
              }
            }
            done();
            mark('shelf');
          }
        }
        if (dz.pooja) {                                                                          // pooja unit in a corner
          const su = sideUnit(0.5, 0.7);
          if (su) {
            item('pooja', su.u0, su.u1, su.v0, su.v1, 1.75, su.atEnd ? -H_PI : H_PI);
            B('wood', su.u0, su.u1, su.v0, su.v1, 0, 0.9);
            B('wood', su.u0, su.u1, su.v0, su.v1, 1.55, 1.65);
            B('wood', su.u0, su.u1, su.v0, su.v0 + 0.05, 0.9, 1.55); B('wood', su.u0, su.u1, su.v1 - 0.05, su.v1, 0.9, 1.55);
            B('metal', su.u0 + 0.1, su.u1 - 0.1, su.v0 + 0.2, su.v1 - 0.2, 0.9, 0.95);
            B('lamp', (su.u0 + su.u1) / 2 - 0.03, (su.u0 + su.u1) / 2 + 0.03, su.v0 + 0.32, su.v0 + 0.38, 0.95, 1.02);
            done();
            mark('pooja');
          }
        }
        {
          const u = corner(0.6, 0.05, 0.6); if (u !== null) plant(u, 0.32, true);
          const u2 = corner(0.5, D - 0.55, D - 0.05); if (u2 !== null) plant(u2, D - 0.3);
        }
        break;
      }
      case 'dining': {
        if (W >= 2.2 && D >= 2.2) dining(W / 2, D / 2, W, D, dz.seats);
        if (D >= 3.4 && dz.sideboard !== false) {
          const c = place(1.6, 0, 0.45);
          if (c !== null) { item('sideboard', c - 0.8, c + 0.8, 0, 0.45, 0.85, 0); B('wood', c - 0.8, c + 0.8, 0, 0.45, 0, 0.85); done(); mark('sideboard'); art(c, 1.2, 1.25, Math.min(1.9, opts.height - 0.5)); } // sideboard
        }
        { const u = corner(0.5, 0.05, 0.55); if (u !== null) plant(u, 0.3); }
        break;
      }
      case 'kitchen': {
        // counter runs along the back wall, broken where doors need clearance
        const runs = [];
        let s = null;
        for (let u = 0; u <= W + 1e-6; u += 0.05) {
          const ok = u < W && free(u, Math.min(W, u + 0.05), 0, 0.62);
          if (ok && s === null) s = u;
          if (!ok && s !== null) { if (u - s >= 0.6) runs.push([s, u]); s = null; }
        }
        if (runs.length) mark('kitchen');
        if (runs.length && opts.height >= 2.4) mark('wallUnits');
        const lastRun = runs.length ? runs[runs.length - 1] : null;
        const hasFridge = lastRun && lastRun[1] - lastRun[0] >= 1.3;
        runs.forEach(([a, b], k) => {
          const bb = k === runs.length - 1 && hasFridge ? b - 0.7 : b, mid = (a + bb) / 2;
          const withSink = k === 0 && b - a >= 1.6;
          item('counter', a, bb, 0, 0.62, 0.9, 0, { upper: opts.height >= 2.4,
            sink: withSink ? a + (b - a) * 0.3 - mid : null, hob: withSink && bb - (a + (b - a) * 0.7) > 0.32 ? a + (b - a) * 0.7 - mid : null });
          B('cabinet', a, b, 0, 0.6, 0.1, 0.86);
          B('dark', a, b, 0.05, 0.55, 0, 0.1);
          B('counter', a, b, 0, 0.62, 0.86, 0.9);
          if (opts.height >= 2.4) B('cabinet', a, b, 0, 0.35, 1.5, Math.min(2.2, opts.height - 0.1));
          if (k === 0 && b - a >= 1.6) {
            const m = a + (b - a) * 0.3, h = a + (b - a) * 0.7;
            B('steel', m - 0.3, m + 0.3, 0.1, 0.5, 0.9, 0.905);                                  // sink
            B('dark', h - 0.3, h + 0.3, 0.08, 0.52, 0.9, 0.91);                                  // hob
          }
          done();
        });
        const fridge = runs.length ? runs[runs.length - 1] : null;
        if (fridge && fridge[1] - fridge[0] >= 1.3) {
          if (dz.tall) { item('tallUnit', fridge[1] - 0.7, fridge[1], 0, 0.62, Math.min(2.2, opts.height - 0.1), 0); B('cabinet', fridge[1] - 0.7, fridge[1], 0, 0.62, 0, Math.min(2.2, opts.height - 0.1)); B('steel', fridge[1] - 0.68, fridge[1] - 0.02, 0.6, 0.62, 0.1, 1.85); done(); mark('tall'); }
          else { item('fridge', fridge[1] - 0.7, fridge[1], 0, 0.68, 1.85, 0); B('steel', fridge[1] - 0.7, fridge[1], 0, 0.68, 0, 1.85); done(); }
        }
        const lay = dz.layout || 'l';
        const leg = (u0, u1) => {                                                                // return leg along a side wall
          const len = Math.min(D - 1.3, lay === 'u' ? 1.8 : 2.2);
          if (len >= 0.8 && free(u0, u1, 0.62, 0.62 + len)) {
            item('counter', u0, u1, 0.62, 0.62 + len, 0.9, u0 === 0 ? H_PI : -H_PI, { upper: opts.height >= 2.4, sink: null, hob: null });
            B('cabinet', u0 + 0.01, u1 - 0.01, 0.62, 0.62 + len, 0.1, 0.86);
            B('counter', u0, u1, 0.62, 0.62 + len, 0.86, 0.9);
            if (opts.height >= 2.4) B('cabinet', u0 === 0 ? 0 : u1 - 0.35, u0 === 0 ? 0.35 : u1, 0.62, 0.62 + len, 1.5, Math.min(2.2, opts.height - 0.1));
            done();
            return true;
          }
          return false;
        };
        if ((lay === 'l' || lay === 'island' || lay === 'u') && D >= 2.6) leg(0, 0.62);
        if (lay === 'u' && D >= 2.6) leg(W - 0.62, W);
        if (lay === 'parallel' && D >= 2.0) {                                                    // second run facing the first
          let a = null;
          for (let u = 0; u <= W + 1e-6; u += 0.05) {
            const ok = u < W && free(u, Math.min(W, u + 0.05), D - 0.6, D);
            if (ok && a === null) a = u;
            if ((!ok || u >= W - 0.05) && a !== null) {
              const b = ok ? W : u;
              if (b - a >= 0.6) { item('counter', a, b, D - 0.62, D, 0.9, Math.PI, { upper: false, sink: null, hob: null }); B('cabinet', a, b, D - 0.6, D, 0.1, 0.86); B('counter', a, b, D - 0.62, D, 0.86, 0.9); B('dark', a, b, D - 0.55, D - 0.05, 0, 0.1); done(); }
              a = null;
            }
          }
        }
        if (lay === 'island' && D >= 3.4 && W >= 2.8) {                                          // island with stools
          const il = Math.min(1.8, W - 2.0), iv = 0.62 + 1.05;
          const ic = place(il, iv, iv + 0.9, W / 2 + 0.3);
          if (ic !== null) {
            item('island', ic - il / 2 - 0.02, ic + il / 2 + 0.02, iv, iv + 0.95, 0.9, 0);
            B('cabinet', ic - il / 2, ic + il / 2, iv, iv + 0.75, 0.1, 0.86);
            B('counter', ic - il / 2 - 0.02, ic + il / 2 + 0.02, iv, iv + 0.95, 0.86, 0.9);
            done();
            for (let k = 0; k < Math.max(2, Math.floor(il / 0.6)); k++) {
              const su = ic - il / 2 + 0.3 + k * 0.6;
              item('stool', su - 0.18, su + 0.18, iv + 0.99, iv + 1.35, 0.7, Math.PI);
              B('dark', su - 0.02, su + 0.02, iv + 1.15, iv + 1.19, 0, 0.62);
              B('wood', su - 0.18, su + 0.18, iv + 0.99, iv + 1.35, 0.62, 0.66);
              done();
            }
            mark('island');
          }
        }
        if (lay === 'l' && D >= 3.2 && W >= 2.4) {
          const c = place(1.0, D - 1.4, D - 0.6, W - 0.8);
          if (c !== null) { table(c, D - 1.0, 0.8, 0.7); chair(c, D - 0.5, -1); }
        }
        break;
      }
      case 'bath': {
        const wcU = corner(0.45, 0, 0.72);
        if (wcU !== null) {
          mark('wc');
          item('wc', wcU - 0.19, wcU + 0.19, 0, 0.7, 0.8, 0);
          B('ceramic', wcU - 0.19, wcU + 0.19, 0, 0.18, 0, 0.8);                                  // cistern
          B('ceramic', wcU - 0.18, wcU + 0.18, 0.18, 0.68, 0, 0.4);                               // bowl
          B('ceramic', wcU - 0.19, wcU + 0.19, 0.17, 0.7, 0.4, 0.43);
          done();
        }
        const far = wcU !== null && wcU > W / 2;
        const glassH = Math.min(2.0, opts.height - 0.1);
        if (W >= 1.25 && D >= 1.4) {                                                             // wet zone at the back, away from the door
          const sw = Math.min(0.9, W - 0.48), su = far ? 0 : W - sw;
          if (free(su, su + sw, 0, 0.9, 0.72)) {           // a shower tray only needs the leaf to clear it
            B('ceramic', su, su + sw, 0, 0.9, 0, 0.05);
            if (dz.glass !== false) {
              B('glass', su, su + sw, 0.9, 0.92, 0.05, glassH);
              const eu = far ? su + sw : su - 0.02;
              if (eu > 0.02 && eu < W - 0.04) B('glass', eu, eu + 0.02, 0, 0.6, 0.05, glassH);
            }
            B('steel', su + sw / 2 - 0.03, su + sw / 2 + 0.03, 0, 0.06, 1.9, 2.0);
            mark('shower');
          }
        }
        for (const bu of far ? [0.4, W - 0.4, W / 2] : [W - 0.4, 0.4, W / 2]) {                  // vanity, away from the WC
          if (W >= 1.4 && free(bu - 0.32, bu + 0.32, 0, 0.48)) {
            item('vanity', bu - 0.32, bu + 0.32, 0, 0.48, 0.9, 0);
            B('wood', bu - 0.32, bu + 0.32, 0, 0.48, 0.35, 0.8);
            B('ceramic', bu - 0.24, bu + 0.24, 0.04, 0.42, 0.8, 0.88);
            B('mirror', bu - 0.3, bu + 0.3, 0, 0.02, 1.1, 1.8);
            done();
            mark('vanity');
            break;
          }
        }
        if (!placed.has('vanity')) {                                                             // compact basin on a side wall
          const su = sideUnit(0.4, 0.5);
          if (su) {
            const face = su.atEnd ? su.u1 - 0.02 : su.u0;
            item('basin', su.u0, su.u1, su.v0, su.v1, 0.86, su.atEnd ? -H_PI : H_PI);
            B('ceramic', su.u0, su.u1, su.v0, su.v1, 0.78, 0.86);
            B('mirror', face, face + 0.02, su.v0, su.v1, 1.1, 1.75);
            done();
            mark('vanity');
          }
        }
        if (D >= 1.5 && !placed.has('shower')) {                                                                          // shower across the far wall
          for (const su of far ? [W - 0.95, 0] : [0, W - 0.95]) {
            if (su < 0 || !free(su, su + 0.9, D - 0.9, D)) continue;
            B('ceramic', su, su + 0.9, D - 0.9, D, 0, 0.05);
            if (dz.glass !== false) B('glass', su, su + 0.9, D - 0.92, D - 0.9, 0.05, glassH);
            B('steel', su + 0.42, su + 0.48, D - 0.06, D, 1.9, 2.0);
            mark('shower');
            break;
          }
        }
        if (!placed.has('shower') && W >= 1.8) {                                                 // or at one end
          const su = sideUnit(0.9, Math.min(0.9, D - 0.3));
          if (su) {
            B('ceramic', su.u0, su.u1, su.v0, su.v1, 0, 0.05);
            const edge = su.atEnd ? su.u0 - 0.02 : su.u1;
            if (dz.glass !== false) B('glass', edge, edge + 0.02, su.v0, su.v1, 0.05, glassH);
            const wallU = su.atEnd ? W - 0.06 : 0;
            B('steel', wallU, wallU + 0.06, (su.v0 + su.v1) / 2 - 0.03, (su.v0 + su.v1) / 2 + 0.03, 1.9, 2.0);
            mark('shower');
          }
        }
        break;
      }
      case 'study': {
        const c = place(1.3, 0, 0.62);
        if (c !== null) {
          table(c, 0.3, 1.3, 0.6, 0.75, 'desk');
          item('monitor', c - 0.4, c + 0.4, 0.06, 0.5, 0.5, 0, { y: 0.75 });
          B('screen', c - 0.28, c + 0.28, 0.12, 0.15, 0.85, 1.2);
          done();
          item('officeChair', c - 0.3, c + 0.3, 0.65, 1.25, 0.95, Math.PI);
          B('wood', c - 0.22, c + 0.22, 0.73, 1.17, 0.42, 0.46); B('dark', c - 0.03, c + 0.03, 0.92, 0.98, 0, 0.42);
          done();
          mark('desk'); mark('chair');
          art(c, 1.0, 1.3, Math.min(1.85, opts.height - 0.5));
        }
        const bl = Math.min(1.8, D - 1.2);
        if (dz.shelf !== false && bl >= 0.9 && free(W - 0.36, W, D - bl - 0.1, D - 0.1)) {
          item('bookshelf', W - 0.36, W, D - bl - 0.1, D - 0.1, Math.min(2.0, opts.height - 0.2), -H_PI);
          B('wood', W - 0.36, W, D - bl - 0.1, D - 0.1, 0, Math.min(2.0, opts.height - 0.2));
          for (let k = 0; k < 4; k++) B(k % 2 ? 'accent' : 'cabinet', W - 0.33, W - 0.05, D - bl, D - bl + bl * 0.7, 0.4 + k * 0.4, 0.66 + k * 0.4);
          done();
          mark('shelf');
        }
        if (dz.reading && free(0.05, 0.85, D - 0.85, D - 0.05)) {
          item('armchair', 0.1, 0.8, D - 0.8, D - 0.1, 0.85, Math.PI);
          B('fabric', 0.1, 0.8, D - 0.8, D - 0.1, 0.12, 0.42); B('fabric', 0.1, 0.8, D - 0.28, D - 0.1, 0.42, 0.85); B('dark', 0.15, 0.75, D - 0.75, D - 0.15, 0, 0.12);
          done();
          mark('reading');
        }
        { const u = corner(0.5, D - 0.55, D - 0.05); if (u !== null) plant(u, D - 0.3); }
        break;
      }
      case 'store': {
        const runW = W - 0.1;
        if (runW >= 0.6 && free(0.05, W - 0.05, 0, 0.45)) {
          mark('storage');
          item('shelving', 0.05, W - 0.05, 0, 0.45, 1.75, 0);
          for (let k = 0; k < 4; k++) B('wood', 0.05, W - 0.05, 0, 0.45, 0.05 + k * 0.55, 0.08 + k * 0.55);
          B('wood', 0.05, 0.08, 0, 0.45, 0, 1.75);
          B('wood', W - 0.08, W - 0.05, 0, 0.45, 0, 1.75);
          for (let k = 0; k < Math.floor(runW / 0.45); k++) {
            const u = 0.15 + k * 0.45;
            B('accent', u, u + 0.3, 0.05, 0.38, 0.08 + (k % 3) * 0.55, 0.32 + (k % 3) * 0.55);
          }
          done();
        }
        break;
      }
      case 'balcony': {
        if (W >= 1.6 && D >= 1.2) {
          const c = place(1.4, 0.1, 1.0);
          if (c !== null) { table(c, 0.55, 0.5, 0.5, 0.6); chair(c - 0.55, 0.55, 1); chair(c + 0.55, 0.55, 1); mark('seating'); }
        }
        {
          [0.3, W - 0.3].forEach((u) => { if (free(u - 0.25, u + 0.25, D - 0.5, D)) plant(u, D - 0.28); });
        }
        break;
      }
      default: break;
    }
  } else if (opts.plants && (type === 'living' || type === 'balcony')) {
    const u = corner(0.6, 0.05, 0.6); if (u !== null) plant(u, 0.32, true);
  }

  if (opts.lights && type !== 'empty') {
    const [x, z] = toW(W / 2, D / 2);
    out.lamps.push({ at: [x, z], y: opts.height - 0.55, area: RW * RD });
  }
}
