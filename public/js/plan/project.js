/* Projects for the Plan → 3D page: one plain object holds the plan image and every choice made on it,
   so it can be saved as a file, kept in this browser's recent list, or packed into a share link.
   Nothing here talks to a server. */

export const FORMAT = 'archfolio-plan';
export const VERSION = 1;
export const EXT = '.archfolio';
const MAX_LINK = 120_000;           // characters; longer links break in mail and chat apps

export const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`);

/** the plan image (canvas, image or bitmap) as a PNG data URL */
export function imageData(src) {
  if (typeof src === 'string') return src;
  const w = src.naturalWidth || src.width, h = src.naturalHeight || src.height;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  c.getContext('2d').drawImage(src, 0, 0);
  return c.toDataURL('image/png');
}

/** a data URL back into a decoded image */
export async function loadImage(url) {
  const img = new Image();
  img.src = url;
  await img.decode();
  if (!img.naturalWidth) throw new Error('empty image');
  return img;
}

/** check a parsed object is a project this page can open; returns it cleaned, or throws */
export function validate(p) {
  if (!p || typeof p !== 'object' || p.format !== FORMAT) throw new Error('not a project');
  if (Number(p.version) > VERSION) throw new Error('newer version');
  if (typeof p.image !== 'string' || !/^data:image\/(png|jpeg|webp|gif|svg\+xml)[;,]/.test(p.image)) throw new Error('no image');
  return {
    format: FORMAT, version: VERSION,
    id: typeof p.id === 'string' && p.id.length < 80 ? p.id : newId(),
    name: String(p.name || 'Untitled plan').slice(0, 80),
    savedAt: p.savedAt || new Date().toISOString(),
    image: p.image,
    cfg: p.cfg && typeof p.cfg === 'object' ? p.cfg : {},
    plan: {
      roomTypes: Array.isArray(p.plan?.roomTypes) ? p.plan.roomTypes.map(String) : null,
      overrides: Array.isArray(p.plan?.overrides) ? p.plan.overrides.filter((o) => Array.isArray(o) && o.length === 2).map(([k, v]) => [String(k), String(v)]) : []
    },
    interior: p.interior && typeof p.interior === 'object' ? p.interior : null
  };
}

/* ---------- files ---------- */
export const toBlob = (p) => new Blob([JSON.stringify(p)], { type: 'application/json' });
export async function fromFile(file) {
  if (file.size > 40 * 1024 * 1024) throw new Error('too large');
  return validate(JSON.parse(await file.text()));
}
export const fileName = (p) => `${(p.name || 'plan').replace(/\.[a-z0-9]+$/i, '').replace(/[^\w-]+/g, '-').toLowerCase() || 'plan'}${EXT}`;

/* ---------- share links: the project deflated into the address's #fragment (never sent to a server) ---------- */
const b64url = (bytes) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const unb64url = (s) => {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};
const pipe = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());

/** a link that opens this project; null when the plan is too big for a link */
export async function shareLink(p, base = location.href) {
  if (typeof CompressionStream === 'undefined') return null;
  const lean = { ...p, image: await shrinkForLink(p.image) };
  const packed = b64url(await pipe(new TextEncoder().encode(JSON.stringify(lean)), new CompressionStream('deflate-raw')));
  if (packed.length > MAX_LINK) return null;
  const u = new URL(base);
  u.hash = `p=${packed}`;
  u.search = '';
  return u.toString();
}

/** reads a project out of a share link's fragment, or null if there is none */
export async function fromHash(hash = location.hash) {
  const m = /^#p=([\w-]+)$/.exec(hash);
  if (!m || typeof DecompressionStream === 'undefined') return null;
  const bytes = await pipe(unb64url(m[1]), new DecompressionStream('deflate-raw'));
  return validate(JSON.parse(new TextDecoder().decode(bytes)));
}

/* A plan drawing is mostly flat colour: an 8-level-per-channel PNG keeps every line the detector needs
   and is several times smaller than a photo-quality one. */
async function shrinkForLink(url) {
  const img = await loadImage(url);
  const c = document.createElement('canvas');
  c.width = img.naturalWidth; c.height = img.naturalHeight;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0);
  const d = g.getImageData(0, 0, c.width, c.height), a = d.data;
  for (let i = 0; i < a.length; i += 4) { a[i] = (a[i] >> 5) * 36.43 | 0; a[i + 1] = (a[i + 1] >> 5) * 36.43 | 0; a[i + 2] = (a[i + 2] >> 5) * 36.43 | 0; }
  g.putImageData(d, 0, 0);
  const small = c.toDataURL('image/png');
  return small.length < url.length ? small : url;
}

/* ---------- recent projects in this browser (IndexedDB: room for the plan images) ---------- */
const DB = 'archfolio-plan', STORE = 'projects', KEEP = 12;
let dbp = null;
function db() {
  if (!('indexedDB' in window)) return Promise.reject(new Error('no storage'));
  dbp = dbp || new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id' });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
const tx = async (mode, fn) => {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(STORE, mode);
    const out = fn(t.objectStore(STORE));
    t.oncomplete = () => res(out && 'result' in out ? out.result : undefined);
    t.onerror = () => rej(t.error);
  });
};

export async function saveRecent(p, thumb) {
  await tx('readwrite', (s) => s.put({ ...p, thumb: thumb || null, savedAt: new Date().toISOString() }));
  const all = await listRecent();
  if (all.length > KEEP) await tx('readwrite', (s) => all.slice(KEEP).forEach((x) => s.delete(x.id)));
}
/** newest first; without the plan images, for listing */
export async function listRecent() {
  const all = (await tx('readonly', (s) => s.getAll())) || [];
  return all.sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt)))
    .map(({ id, name, savedAt, thumb }) => ({ id, name, savedAt, thumb }));
}
export async function getRecent(id) { const p = await tx('readonly', (s) => s.get(id)); return p ? validate(p) : null; }
export const deleteRecent = (id) => tx('readwrite', (s) => s.delete(id));

/** a small JPEG of the current view for the recent list */
export function thumbnail(canvas, w = 240) {
  try {
    const c = document.createElement('canvas');
    c.width = w; c.height = Math.round(w * canvas.height / canvas.width) || Math.round(w * 0.66);
    c.getContext('2d').drawImage(canvas, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.7);
  } catch { return null; }
}
