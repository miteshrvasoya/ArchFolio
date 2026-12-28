/* Plan → 3D page: settings dock, file handling, detection preview, rooms, export. */
import { ROOM_TYPES } from './plan/furnish.js';
import { initInterior } from './plan/interior-ui.js';
import * as P from './plan/project.js';

const $ = (id) => document.getElementById(id);
const status = $('status');
const MAX_BYTES = 20 * 1024 * 1024;
const phone = () => window.matchMedia('(max-width: 760px)').matches;

const MODE_HELP = {
  massing: 'Walls only, full height — a quick read of volume and enclosure.',
  cut: 'The plan sliced at 1.2 m, as architects draw it: walls in poché, sills, door swings and furniture.',
  full: 'The complete model: doors, windows, sunshades, furniture, storeys, roof and site.'
};

const cfg = {
  // detection
  width: 12, wallStyle: 'auto', sensitivity: 0.5, cleanup: 0.4, maxOpening: 2, exterior: 'auto',
  // model
  mode: 'full', finish: 'plaster', storeys: 1, wallHeight: 3,
  // elements
  doors: true, windows: true, shades: true, floors: true, roof: false, parapet: true,
  furniture: true, rugs: true, plants: true, lights: true,
  landscape: true, compound: false, people: true, underlay: false,
  labels: true, dimensions: false,
  // view
  lighting: 'day', render: 'realistic', background: 'studio', shadows: true,
  section: false, sectionHeight: 1.2, explode: 0, xray: 1, autoRotate: false,
  // graphics: physically based + ambient occlusion on capable screens; detailed furniture models
  quality: window.matchMedia('(max-width: 760px), (pointer: coarse)').matches ? 'standard' : 'ultra', detail: 'detailed'
};
const REANALYSE = new Set(['width', 'wallStyle', 'sensitivity', 'cleanup', 'maxOpening', 'exterior']);
const LIVE = new Set(['section', 'sectionHeight', 'explode', 'xray', 'autoRotate', 'shadows']);

let viewer = null, busy = false, fileName = '', projectId = null, shared = false;

const say = (msg, error = false) => { status.textContent = msg; status.classList.toggle('is-error', error); };
const webglOk = () => {
  try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); }
  catch { return false; }
};

/* ---------- apply a setting change ---------- */
let raf = 0, pending = 'live';
const rank = { live: 0, configure: 1, reanalyse: 2 };
function change(key, value) {
  if (viewer && viewer.photoSamples !== undefined) closePhoto();
  cfg[key] = value;
  refreshUi();
  touch();
  if (!viewer) return;
  const kind = REANALYSE.has(key) ? 'reanalyse' : LIVE.has(key) ? 'live' : 'configure';
  if (rank[kind] > rank[pending]) pending = kind;
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(() => {
    const k = pending; pending = 'live';
    if (k === 'reanalyse') { report(viewer.reanalyse(cfg)); renderRooms(); interior.planChanged('reanalyse'); }
    else if (k === 'configure') { report(viewer.configure(cfg)); interior.refresh(); }
    else viewer.live(cfg);
  });
}

/* ---------- controls ---------- */
function radioGroup(id, key, cast = String) {
  const group = $(id);
  group.addEventListener('click', (e) => {
    const b = e.target.closest('[role="radio"]');
    if (!b || group.closest('fieldset')?.disabled) return;
    group.querySelectorAll('[role="radio"]').forEach((x) => x.setAttribute('aria-checked', String(x === b)));
    change(key, cast(b.dataset.v));
  });
  group.addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    const items = [...group.querySelectorAll('[role="radio"]')];
    const i = items.indexOf(document.activeElement);
    if (i < 0) return;
    e.preventDefault();
    const next = items[(i + (e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length];
    next.focus(); next.click();
  });
}
radioGroup('wallStyleSeg', 'wallStyle');
radioGroup('exteriorSeg', 'exterior');
radioGroup('modeSeg', 'mode');
radioGroup('finishSeg', 'finish');
radioGroup('storeySeg', 'storeys', Number);
radioGroup('lightingSeg', 'lighting');
radioGroup('renderSeg', 'render');
radioGroup('bgSeg', 'background');
radioGroup('qualitySeg', 'quality');
radioGroup('detailSeg', 'detail');
$('qualitySeg').querySelectorAll('[role="radio"]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === cfg.quality)));

const range = (id, key, scale = 1) => $(id).addEventListener('input', (e) => change(key, Number(e.target.value) * scale));
range('rWidth', 'width');
range('rSens', 'sensitivity', 0.01);
range('rClean', 'cleanup', 0.01);
range('rOpen', 'maxOpening');
range('rHeight', 'wallHeight');
range('rSection', 'sectionHeight');
range('rExplode', 'explode');
range('rXray', 'xray', 0.01);

document.querySelectorAll('#panel-elems input[data-k]').forEach((el) => el.addEventListener('change', () => change(el.dataset.k, el.checked)));
$('cSection').addEventListener('change', (e) => change('section', e.target.checked));
$('cShadows').addEventListener('change', (e) => change('shadows', e.target.checked));
$('cRotate').addEventListener('change', (e) => change('autoRotate', e.target.checked));
$('rSun').addEventListener('input', (e) => viewer && viewer.setSun(e.target.value / 1000));
$('resetOpenings').addEventListener('click', () => viewer && report(viewer.resetOpenings()));

function refreshUi() {
  const full = cfg.mode === 'full', massing = cfg.mode === 'massing';
  $('modeHelp').textContent = MODE_HELP[cfg.mode];
  $('storeyField').hidden = !full;
  $('explodeField').hidden = !full || cfg.storeys < 2;
  $('sunField').hidden = cfg.lighting !== 'day';
  document.querySelectorAll('#panel-elems input[data-k]').forEach((el) => {
    const k = el.dataset.k;
    el.disabled = massing && !['labels', 'dimensions', 'underlay'].includes(k)
      || ((k === 'roof' || k === 'parapet') && !full) || (k === 'parapet' && !cfg.roof)
      || (['rugs'].includes(k) && !cfg.furniture);
  });
  const maxCut = (full ? cfg.storeys : 1) * (cfg.wallHeight + 0.15);
  const rs = $('rSection');
  rs.max = maxCut.toFixed(2);
  rs.disabled = !cfg.section || cfg.mode === 'cut';
  $('cSection').disabled = cfg.mode === 'cut';
  if (cfg.sectionHeight > maxCut) { cfg.sectionHeight = maxCut; rs.value = maxCut; }
  $('oWidth').textContent = `${cfg.width} m`;
  $('oHeight').textContent = `${cfg.wallHeight.toFixed(1)} m`;
  $('oSens').textContent = `${Math.round(cfg.sensitivity * 100)}%`;
  $('oClean').textContent = `${Math.round(cfg.cleanup * 100)}%`;
  $('oOpen').textContent = `${cfg.maxOpening.toFixed(1)} m`;
  $('oSection').textContent = `${Number(cfg.sectionHeight).toFixed(2)} m`;
  $('oExplode').textContent = `${cfg.explode.toFixed(1)} m`;
  $('oXray').textContent = `${Math.round(cfg.xray * 100)}%`;
}

/* ---------- tabs ---------- */
const tabs = [...document.querySelectorAll('[role="tab"]')];
function selectTab(t) {
  tabs.forEach((x) => {
    const on = x === t;
    x.setAttribute('aria-selected', String(on));
    x.tabIndex = on ? 0 : -1;
    $(x.getAttribute('aria-controls')).hidden = !on;
  });
  if (t.id === 'tab-design') interior.opened();
}
tabs.forEach((t, i) => {
  t.addEventListener('click', () => selectTab(t));
  t.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const n = tabs[(i + (e.key === 'ArrowLeft' ? -1 : 1) + tabs.length) % tabs.length];
    n.focus(); selectTab(n);
  });
});

/* ---------- dock ---------- */
const dock = $('dock'), dockToggle = $('dockToggle');
const setDock = (open) => {
  dock.classList.toggle('is-closed', !open);
  dockToggle.setAttribute('aria-expanded', String(open));
  dockToggle.querySelector('span').textContent = open ? 'Hide' : 'Settings';
};
dockToggle.addEventListener('click', () => setDock(dock.classList.contains('is-closed')));
setDock(!phone());

/* ---------- interior designer ---------- */
const interior = initInterior({
  getViewer: () => viewer,
  getCfg: () => cfg,
  report: (st) => st && report(st),
  say,
  closeDockOnPhone: () => { if (phone()) setDock(false); }
});

/* ---------- toolbar ---------- */
const download = (blob, name) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
};
const base = () => (fileName || 'plan').replace(/\.[a-z0-9]+$/i, '').replace(/[^\w-]+/g, '-').toLowerCase();
$('vtools').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b || !viewer) return;
  if (b.dataset.view) { viewer.view(b.dataset.view); return; }
  if (b.dataset.act === 'photo') { openPhoto(); return; }
  if (b.dataset.act === 'png') download(await viewer.snapshot(), `${base()}-${cfg.mode}.png`);
  if (b.dataset.act === 'glb') {
    b.disabled = true; say('Preparing 3D model…');
    try { download(await viewer.exportGLB(), `${base()}-${cfg.mode}.glb`); say('3D model downloaded (.glb).'); }
    catch (err) { console.error(err); say('The 3D model could not be exported.', true); }
    finally { b.disabled = false; }
  }
  if (b.dataset.act === 'fullscreen') {
    const el = $('tool');
    if (document.fullscreenElement) document.exitFullscreen();
    else if (el.requestFullscreen) el.requestFullscreen().catch(() => {});
  }
});

/* ---------- walkthrough ---------- */
const FLOOR_NAMES = ['Ground', 'First', 'Second', 'Third'];
let walkRoomsKey = '', helpTimer = 0, wasWalking = false;
function walkChanged(st) {
  const box = $('walk');
  box.hidden = !st.active;
  $('stage').classList.toggle('is-walking', st.active);
  document.body.classList.toggle('is-walking', st.active);
  document.querySelectorAll('#vtools [data-view]').forEach((b) => b.setAttribute('aria-pressed', String(st.active && b.dataset.view === 'eye')));
  if (!st.active) { wasWalking = false; return; }
  if (!wasWalking) {
    wasWalking = true;
    showHelp(true);
    clearTimeout(helpTimer);
    helpTimer = setTimeout(() => showHelp(false), 12000);
    requestAnimationFrame(() => viewer && viewer.walk.refreshMap());
  }
  // room list
  const rooms = viewer.walk.rooms();
  const key = rooms.map((r) => `${r.i}:${r.name}`).join('|');
  const sel = $('walkRooms');
  if (key !== walkRoomsKey) {
    walkRoomsKey = key;
    sel.innerHTML = '<option value="">Go to room…</option>' + rooms.map((r) => `<option value="${r.i}">${r.i + 1}. ${r.name} · ${r.area.toFixed(1)} m²</option>`).join('');
  }
  sel.value = st.room && rooms.some((r) => r.i === st.room.i) ? String(st.room.i) : '';
  const floor = st.storeys > 1 ? ` · ${FLOOR_NAMES[st.storey] || `Level ${st.storey}`} floor` : '';
  $('walkRoom').innerHTML = st.room
    ? `${st.room.n}. ${st.room.name}<em>${st.room.area.toFixed(1)} m²${floor}</em>`
    : `Outside the rooms<em>${floor ? floor.slice(3) : 'Walk back in through a door'}</em>`;
  // floors
  const fl = $('walkFloors');
  fl.hidden = st.storeys < 2;
  if (fl.childElementCount !== st.storeys) {
    fl.innerHTML = Array.from({ length: st.storeys }, (_, k) => `<button type="button" data-v="${k}">${k === 0 ? 'G' : `F${k}`}</button>`).join('');
  }
  fl.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.v) === st.storey)));
  $('walkEye').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === st.eye)));
  $('walkLens').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === st.lens)));
}
function showHelp(on) {
  $('walkHelp').hidden = !on;
  $('walkHelpBtn').setAttribute('aria-expanded', String(on));
  if (viewer && viewer.walk.active) requestAnimationFrame(() => viewer.walk.refreshMap());
}
$('walkHelpBtn').addEventListener('click', () => { clearTimeout(helpTimer); showHelp($('walkHelp').hidden); });
$('walkRooms').addEventListener('change', (e) => { if (e.target.value !== '') { viewer.walk.goToRoom(Number(e.target.value)); e.target.blur(); } });
$('walkPrev').addEventListener('click', () => viewer.walk.stepRoom(-1));
$('walkNext').addEventListener('click', () => viewer.walk.stepRoom(1));
$('walkExit').addEventListener('click', () => viewer.walk.exit());
$('walkFloors').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) viewer.walk.setStorey(Number(b.dataset.v)); });
$('walkEye').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) viewer.walk.setEye(b.dataset.v); });
$('walkLens').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) viewer.walk.setLens(b.dataset.v); });
document.querySelectorAll('.walk-pad button').forEach((b) => {
  const on = (e) => { e.preventDefault(); b.setPointerCapture?.(e.pointerId); b.classList.add('is-on'); viewer && viewer.walk.pad(b.dataset.pad, true); };
  const off = () => { b.classList.remove('is-on'); viewer && viewer.walk.pad(b.dataset.pad, false); };
  b.addEventListener('pointerdown', on);
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((t) => b.addEventListener(t, off));
  b.addEventListener('contextmenu', (e) => e.preventDefault());
});
window.addEventListener('resize', () => viewer && viewer.walk.active && viewer.walk.refreshMap());

/* ---------- reporting ---------- */
const m2 = (v) => `${Math.round(v).toLocaleString('en-IN')} m²`;
function report(st) {
  touch();
  if (!st) { say('No walls found. Raise “Line sensitivity”, lower “Ignore small details”, or try “As two lines”.', true); return; }
  drawDetection();
  describeDetection();
  $('kpis').hidden = false;
  $('kSize').textContent = `${st.width.toFixed(1)} × ${st.depth.toFixed(1)} m`;
  $('kBuilt').textContent = m2(st.builtUp);
  $('kCarpet').textContent = m2(st.carpet);
  $('kRooms').textContent = st.rooms;
  $('kDoors').textContent = st.doors;
  $('kWindows').textContent = st.windows;
  if (st.coverage > 0.5) say('Most of the image reads as wall — lower “Line sensitivity”, or use a cleaner line drawing.', true);
  else if (st.walls > 2500) say('This looks like a photo or a very busy drawing. A clean line plan gives a much better model.', true);
  else if (!st.rooms) say('Walls found but no closed rooms — check the building width, or raise “Widest opening”.', true);
  else say(fileName);
}

const COLORS = { wall: [110, 53, 17, 230], door: [224, 154, 58, 255], window: [47, 128, 145, 255], opening: [106, 121, 93, 255] };
function drawDetection() {
  const A = viewer.analysis, src = viewer.source;
  if (!A) return;
  const c = $('detectCanvas');
  const w = 640, h = Math.round((w * A.gh) / A.gw);
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, w, h);
  g.globalAlpha = 0.45; g.drawImage(src, 0, 0, w, h); g.globalAlpha = 1;
  const ov = new ImageData(A.gw, A.gh);
  const types = A.openings.map((op) => viewer.typeOf(op));
  for (let i = 0; i < A.gw * A.gh; i++) {
    let col = null;
    if (A.wall[i]) col = COLORS.wall;
    else if (A.openIdx[i]) col = COLORS[types[A.openIdx[i] - 1]] || COLORS.wall;
    else if (A.roomOf[i]) col = A.roomOf[i] % 2 ? [106, 121, 93, 46] : [106, 121, 93, 82];
    if (col) ov.data.set(col, i * 4);
  }
  const tmp = document.createElement('canvas');
  tmp.width = A.gw; tmp.height = A.gh;
  tmp.getContext('2d').putImageData(ov, 0, 0);
  g.imageSmoothingEnabled = false;
  g.drawImage(tmp, 0, 0, w, h);
  $('detectFig').hidden = false;
}

/* what the reader recognised and set aside as non-wall drafting */
function describeDetection() {
  const A = viewer.analysis;
  if (!A) return;
  $('detectHelp').textContent = cfg.wallStyle === 'auto'
    ? `Detected: walls drawn ${A.style === 'outlined' ? 'as two lines' : 'filled'}.` : '';
  const lw = A.linework || {};
  const parts = [];
  if (lw.marks) parts.push('dashed & dotted lines, text and symbols');
  if (lw.stairs) parts.push(`${lw.stairs} staircase${lw.stairs > 1 ? 's' : ''}`);
  if (lw.furniture) parts.push('furniture');
  if (lw.swings || lw.curves) parts.push('door leaves & swings');
  const el = $('cleanSummary');
  el.hidden = !parts.length;
  el.textContent = parts.length ? `Set aside as non-wall drafting: ${parts.join(', ')}.` : '';
}

function renderRooms() {
  const list = $('roomList');
  list.innerHTML = '';
  if (!viewer || !viewer.analysis) return;
  const types = viewer.roomTypes;
  viewer.analysis.rooms.forEach((r, i) => {
    const li = document.createElement('li');
    const opts = Object.entries(ROOM_TYPES).map(([k, v]) => `<option value="${k}"${k === types[i] ? ' selected' : ''}>${v}</option>`).join('');
    li.innerHTML = `<b>${i + 1}</b><select aria-label="Room ${i + 1} type">${opts}</select><em>${r.area.toFixed(1)} m²</em>`;
    li.querySelector('select').addEventListener('change', (e) => { report(viewer.setRoomType(i, e.target.value)); interior.planChanged('type'); });
    list.appendChild(li);
  });
}

/* ---------- loading ---------- */
async function show(source, name, project = null) {
  if (busy) return;
  busy = true;
  try {
    if (!webglOk()) throw new Error('nogl');
    say('Reading plan…');
    const [{ createPlanViewer }, sample] = await Promise.all([import('./plan/viewer.js'), source === 'sample' ? import('./plan/sample.js') : null]);
    if (source === 'sample') { source = sample.samplePlan(); cfg.width = 12; $('rWidth').value = 12; }
    viewer = viewer || createPlanViewer($('canvas'), {
      labelsEl: $('pins'),
      onPick: (type, st) => { report(st); say(`Opening changed to: ${type === 'opening' ? 'open passage' : type}`); },
      mapCanvas: $('walkMap'),
      onWalk: walkChanged
    });
    if (new URLSearchParams(location.search).has('debug')) window.planViewer = viewer;
    fileName = name;
    projectId = project ? project.id : P.newId();
    if (!project) shared = false;
    $('pName').value = name.replace(/\.[a-z0-9]+$/i, '');
    if (project) applyCfg(project.cfg);
    refreshUi();
    let st = viewer.load(source, cfg);
    if (st && project) st = viewer.restorePlan(project.plan) || st;
    document.querySelectorAll('.dock fieldset').forEach((f) => { f.disabled = false; });
    $('rSun').disabled = false;
    document.body.classList.add('is-live');
    $('vtools').hidden = false;
    refreshUi();
    report(st);
    renderRooms();
    interior.planChanged('load');
    if (project && project.interior) interior.setState(project.interior);
    touch();
  } catch (err) {
    console.error(err);
    say(err.message === 'nogl' ? 'This browser cannot display 3D graphics (WebGL is unavailable).' : 'Sorry — a 3D model could not be made from that file.', true);
  } finally { busy = false; }
}

async function handleFile(file) {
  if (!file) return;
  if (!file.type.startsWith('image/')) { say('Please choose an image (PNG, JPG, WebP or SVG). Export PDFs and CAD drawings as an image first.', true); return; }
  if (file.size > MAX_BYTES) { say('That image is larger than 20 MB — please export a smaller one.', true); return; }
  const url = URL.createObjectURL(file);
  const img = new Image();
  try {
    img.src = url;
    await img.decode();
    if (!img.naturalWidth) throw new Error('empty');
    await show(img, file.name.length > 34 ? `${file.name.slice(0, 31)}…` : file.name);
  } catch { say('That image could not be read. Try exporting it again as PNG or JPG.', true); }
  finally { URL.revokeObjectURL(url); }
}

$('pFile').addEventListener('change', (e) => { handleFile(e.target.files[0]); e.target.value = ''; });
$('pSample').addEventListener('click', () => show('sample', 'Sample plan'));
$('pSample2').addEventListener('click', () => show('sample', 'Sample plan'));

const main = $('tool');
['dragenter', 'dragover'].forEach((t) => main.addEventListener(t, (e) => { e.preventDefault(); main.classList.add('is-over'); }));
['dragleave', 'drop'].forEach((t) => main.addEventListener(t, (e) => {
  e.preventDefault();
  if (t === 'drop' || !main.contains(e.relatedTarget)) main.classList.remove('is-over');
}));
main.addEventListener('drop', (e) => { const f = e.dataTransfer.files[0]; if (f && /\.(archfolio|json)$/i.test(f.name)) openProjectFile(f); else handleFile(f); });

refreshUi();

/* ---------- projects: save, open, recent, share ---------- */
const SEGS = { wallStyleSeg: 'wallStyle', exteriorSeg: 'exterior', modeSeg: 'mode', finishSeg: 'finish', storeySeg: 'storeys',
  lightingSeg: 'lighting', renderSeg: 'render', bgSeg: 'background', detailSeg: 'detail' };
const RANGES = { rWidth: ['width', 1], rSens: ['sensitivity', 0.01], rClean: ['cleanup', 0.01], rOpen: ['maxOpening', 1],
  rHeight: ['wallHeight', 1], rSection: ['sectionHeight', 1], rExplode: ['explode', 1], rXray: ['xray', 0.01] };
const KEEP_LOCAL = new Set(['quality', 'autoRotate']);   // the device decides these, not the file
/** copies saved settings into cfg (only known keys of the same type) and updates every control */
function applyCfg(saved) {
  Object.entries(saved || {}).forEach(([k, v]) => { if (k in cfg && !KEEP_LOCAL.has(k) && typeof v === typeof cfg[k]) cfg[k] = v; });
  Object.entries(SEGS).forEach(([id, k]) => $(id).querySelectorAll('[role="radio"]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === String(cfg[k])))));
  Object.entries(RANGES).forEach(([id, [k, sc]]) => { $(id).value = cfg[k] / sc; });
  document.querySelectorAll('#panel-elems input[data-k]').forEach((el) => { el.checked = !!cfg[el.dataset.k]; });
  $('cSection').checked = cfg.section; $('cShadows').checked = cfg.shadows;
}

function currentProject() {
  if (!viewer || !viewer.source) return null;
  const { quality, autoRotate, ...saved } = cfg;
  return { format: P.FORMAT, version: P.VERSION, id: projectId, name: ($('pName').value.trim() || fileName || 'Untitled plan').slice(0, 80),
    savedAt: new Date().toISOString(), image: P.imageData(viewer.source), cfg: saved,
    plan: viewer.planState(), interior: interior.getState() };
}

let saveTimer = 0, lastImage = { src: null, url: '' };
function touch() {
  if (!viewer || !viewer.source || shared) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(keepRecent, 2500);
}
async function keepRecent() {
  try {
    if (lastImage.src !== viewer.source) lastImage = { src: viewer.source, url: P.imageData(viewer.source) };
    const p = currentProject();
    p.image = lastImage.url;
    let thumb = null;
    try { const b = await viewer.snapshot(); const bm = await createImageBitmap(b); thumb = P.thumbnail(bm); bm.close(); } catch { /* no thumbnail */ }
    await P.saveRecent(p, thumb);
    $('pSaved').textContent = `Kept on this device at ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}. Save a file to move it to another computer or keep a copy.`;
  } catch (err) { console.warn('recent projects unavailable', err); }
}

async function openProject(p) {
  if (viewer && viewer.photoSamples !== undefined) closePhoto();
  const img = await P.loadImage(p.image);
  await show(img, p.name, p);
}
async function openProjectFile(file) {
  if (!file) return;
  try { shared = false; await openProject(await P.fromFile(file)); }
  catch (err) {
    console.error(err);
    say(err.message === 'newer version' ? 'That project was saved by a newer version of this tool — reload the page and try again.' : 'That file is not an ArchFolio project (.archfolio).', true);
  }
}
$('pProj').addEventListener('change', (e) => { openProjectFile(e.target.files[0]); e.target.value = ''; });
$('pName').addEventListener('input', () => { if (viewer && viewer.source) { fileName = $('pName').value.trim() || fileName; touch(); } });
$('pSave').addEventListener('click', () => {
  const p = currentProject();
  if (!p) return;
  download(P.toBlob(p), P.fileName(p));
  say('Project saved as a file. Open it here later with “Open project”.');
});
$('pShare').addEventListener('click', async () => {
  const p = currentProject();
  if (!p) return;
  const b = $('pShare');
  b.disabled = true;
  try {
    const link = await P.shareLink(p);
    if (!link) {
      say('This plan is too large for a link — send the project file instead (Save project file).', true);
      if (navigator.canShare && navigator.canShare({ files: [new File([P.toBlob(p)], P.fileName(p))] })) {
        await navigator.share({ files: [new File([P.toBlob(p)], P.fileName(p), { type: 'application/json' })], title: p.name }).catch(() => {});
      }
      return;
    }
    if (navigator.share && matchMedia('(pointer: coarse)').matches) await navigator.share({ url: link, title: p.name }).catch(() => {});
    else { await navigator.clipboard.writeText(link); say('Share link copied. Anyone with it sees this model; the plan travels inside the link, not through a server.'); }
  } catch (err) { console.error(err); say('The link could not be made. Save a project file instead.', true); }
  finally { b.disabled = false; }
});

/* recent list on the start screen */
async function renderRecent() {
  let list = [];
  try { list = await P.listRecent(); } catch { /* private mode or no storage */ }
  const box = $('recent'), ul = $('recentList');
  box.hidden = !list.length;
  ul.innerHTML = '';
  const fmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  list.forEach((r) => {
    const li = document.createElement('li');
    const open = document.createElement('button');
    open.type = 'button';
    open.innerHTML = `${r.thumb ? `<img alt="" src="${r.thumb}">` : '<span class="ph"></span>'}<b></b><small></small>`;
    open.querySelector('b').textContent = r.name;
    open.querySelector('small').textContent = fmt.format(new Date(r.savedAt));
    open.addEventListener('click', async () => {
      try { const p = await P.getRecent(r.id); if (p) { shared = false; await openProject(p); } }
      catch (err) { console.error(err); say('That project could not be opened.', true); }
    });
    const del = document.createElement('button');
    del.type = 'button'; del.className = 'del'; del.textContent = '×';
    del.setAttribute('aria-label', `Remove ${r.name} from this device`);
    del.addEventListener('click', async () => { await P.deleteRecent(r.id); renderRecent(); });
    li.append(open, del);
    ul.appendChild(li);
  });
}
renderRecent();

/* a share link opens its project; changes stay on this device and are not kept in the recent list until saved */
(async () => {
  try {
    const p = await P.fromHash();
    if (!p) return;
    shared = true;
    await openProject(p);
    say(`Shared project: ${p.name}. Changes stay on this device — save a project file to keep them.`);
    history.replaceState(null, '', location.pathname + location.search);
  } catch (err) { console.error(err); say('That share link is damaged or incomplete — ask for it again, or for the project file.', true); }
})();

/* ---------- photo render (path traced) ---------- */
let photoOpen = false;
async function openPhoto() {
  if (!viewer || photoOpen) return;
  photoOpen = true;
  $('photoRun').hidden = false;
  $('photoRunText').textContent = 'Preparing the scene — building the light-transport structure…';
  $('photoRunBar').style.width = '0%';
  try {
    const ok = await viewer.startPhoto({
      samples: 600,
      onProgress: (n, max) => {
        $('photoRunBar').style.width = `${Math.round((n / max) * 100)}%`;
        $('photoRunText').textContent = n >= max ? `Finished · ${n} samples per pixel` : `Tracing light · ${n} / ${max} samples — the image sharpens as it runs; save at any time`;
      }
    });
    if (!ok) closePhoto();
    else say('Photo render running. Light is traced bounce by bounce, so the image clears up over a minute or two.');
  } catch (err) {
    console.error(err);
    closePhoto();
    say('Photo render is not supported on this device (it needs WebGL 2 with float textures).', true);
  }
}
function closePhoto() {
  if (!photoOpen) return;
  photoOpen = false;
  $('photoRun').hidden = true;
  viewer.stopPhoto();
}
$('photoRunStop').addEventListener('click', closePhoto);
$('photoRunSave').addEventListener('click', async () => {
  download(await viewer.photoBlob(), `${base()}-render-${viewer.photoSamples}spp.png`);
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && photoOpen) closePhoto(); });
