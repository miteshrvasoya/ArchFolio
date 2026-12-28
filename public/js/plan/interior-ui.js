/* Interior tab of the Plan → 3D page: preferences, the free-text brief, room cards,
   downloads and the photo redesign board. The design itself comes from interior.js. */
import {
  STYLES, BUDGET_LABEL, HOUSEHOLD, parseFeedback, analysePhoto, designHome, designPhotoRoom,
  sketchSvg, layoutStandalone, formatINR, formatINRShort
} from './interior.js';
import { ROOM_TYPES } from './furnish.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const KEY = 'archfolio.interior.v1';
const ROLE_LABEL = { main: 'Main bedroom', kids: 'Kids’ room', parents: 'Parents’ room' };
const SWATCHES = [['wall', 'Walls'], ['accent', 'Accent'], ['wood', 'Wood'], ['fabric', 'Fabric'], ['cushion', 'Cushions'], ['rug', 'Rug'], ['cabinet', 'Cabinets'], ['metal', 'Metal']];

export function initInterior({ getViewer, getCfg, report, say, closeDockOnPhone }) {
  /* ---------- state ---------- */
  const prefs = { budget: 'mid', mood: 'neutral', style: 'auto', vastu: false, north: 'up', household: [] };
  let brief = '';
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (saved && typeof saved === 'object') { Object.assign(prefs, saved.prefs || {}); brief = String(saved.brief || ''); }
  } catch { /* storage may be unavailable */ }
  if (!STYLES[prefs.style] && prefs.style !== 'auto') prefs.style = 'auto';
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ prefs, brief })); } catch { /* ignore */ } };

  let seed = 0, design = null, apply = true;
  const locked = new Map(), roomStyles = new Map();

  /* ---------- controls ---------- */
  const stylesEl = $('iStyles');
  const styleBtn = (id, label, colours) => `<button type="button" role="radio" data-v="${id}" aria-checked="${prefs.style === id}">
    <i aria-hidden="true">${colours.map((c) => `<b style="background:${c}"></b>`).join('')}</i>${esc(label)}</button>`;
  stylesEl.innerHTML = styleBtn('auto', 'Let the designer pick', ['#EFEBE3', '#C9A47C', '#6A795D', '#6E3511'])
    + Object.entries(STYLES).map(([id, s]) => { const p = s.palettes[0]; return styleBtn(id, s.label, [p.wall, p.wood, p.fabric, p.accent]); }).join('');

  const seg = (id, key) => {
    const g = $(id);
    g.querySelectorAll('[role="radio"]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === String(prefs[key]))));
    g.addEventListener('click', (e) => {
      const b = e.target.closest('[role="radio"]');
      if (!b || g.closest('fieldset')?.disabled) return;
      g.querySelectorAll('[role="radio"]').forEach((x) => x.setAttribute('aria-checked', String(x === b)));
      prefs[key] = b.dataset.v; save(); soon();
    });
    g.addEventListener('keydown', (e) => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
      const items = [...g.querySelectorAll('[role="radio"]')];
      const i = items.indexOf(document.activeElement);
      if (i < 0) return;
      e.preventDefault();
      const n = items[(i + (e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length];
      n.focus(); n.click();
    });
  };
  seg('iStyles', 'style'); seg('iBudget', 'budget'); seg('iMood', 'mood');

  const house = $('iHouse');
  house.innerHTML = Object.entries(HOUSEHOLD).map(([k, v]) => `<button type="button" data-v="${k}" aria-pressed="${prefs.household.includes(k)}">${esc(v)}</button>`).join('');
  house.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const on = b.getAttribute('aria-pressed') !== 'true';
    b.setAttribute('aria-pressed', String(on));
    prefs.household = on ? [...new Set([...prefs.household, b.dataset.v])] : prefs.household.filter((k) => k !== b.dataset.v);
    save(); soon();
  });
  $('iVastu').checked = prefs.vastu;
  $('iNorth').value = prefs.north;
  $('iNorthField').hidden = !prefs.vastu;
  $('iVastu').addEventListener('change', (e) => { prefs.vastu = e.target.checked; $('iNorthField').hidden = !prefs.vastu; save(); soon(); });
  $('iNorth').addEventListener('change', (e) => { prefs.north = e.target.value; save(); soon(); });

  const briefEl = $('iBrief');
  briefEl.value = brief;
  let briefTimer = 0;
  briefEl.addEventListener('input', () => {
    brief = briefEl.value; save(); showParsed();
    clearTimeout(briefTimer);
    if (design) briefTimer = setTimeout(generate, 900);
  });
  function showParsed() {
    const { intents, unread } = parseFeedback(brief);
    $('iParsed').innerHTML = intents.map((f) => `<span>${esc(f.label)}${f.room ? ` <em>· ${esc((ROOM_TYPES[f.room] || f.room).toLowerCase())}</em>` : ''}</span>`).join('');
    const u = $('iUnread');
    u.hidden = !unread.length;
    u.textContent = unread.length ? `Not understood, so not used: “${unread.join('”, “')}”. Try simple phrases like “more storage”, “no TV”, “warm colours”.` : '';
  }
  showParsed();

  $('iApply').addEventListener('change', (e) => {
    apply = e.target.checked;
    const v = getViewer();
    if (v && v.analysis) report(v.setInterior(apply ? design : null));
    render();
  });
  $('iGenerate').addEventListener('click', () => { generate(); });
  $('iVary').addEventListener('click', () => { seed++; generate(); });

  let soonTimer = 0;
  function soon() { clearTimeout(soonTimer); if (design) soonTimer = setTimeout(generate, 250); }

  /* ---------- design ---------- */
  function generate() {
    const v = getViewer();
    if (!v || !v.analysis) { say('Load a plan first.', true); return; }
    const { intents } = parseFeedback(brief);
    design = designHome({
      analysis: v.analysis, roomTypes: v.roomTypes, intents, seed, locked, roomStyles,
      prefs: { ...prefs, household: new Set(prefs.household), height: getCfg().wallHeight }
    });
    design.brief = brief;
    const asked = intents.find((f) => f.key === 'style' && !f.room);
    const note = $('iStyleNote');
    note.hidden = !(asked && prefs.style !== 'auto' && prefs.style !== asked.value);
    note.textContent = note.hidden ? '' : `Your wishes ask for ${STYLES[asked.value].label}, so that is used instead of the style picked above.`;
    design.intents = intents;
    if (apply) report(v.setInterior(design));
    $('iVary').disabled = false;
    $('iGenerate').textContent = 'Update design';
    render();
    say(`Interior: ${design.styleLabel}, ${design.paletteName.toLowerCase()} palette — ${design.rooms.filter(Boolean).length} rooms designed.`);
  }

  const swatch = (hex, label) => `<span><i style="background:${hex}" title="${esc(label)} ${hex}"></i>${esc(label)}</span>`;
  function render() {
    const box = $('iResult');
    box.hidden = !design;
    if (!design) return;
    const v = getViewer();
    $('iStyleName').textContent = `${design.styleLabel} · ${design.paletteName}`;
    $('iBlurb').textContent = design.blurb;
    $('iPalette').innerHTML = SWATCHES.map(([k, l]) => swatch(design.palette[k], l)).join('');
    $('iTotal').textContent = `${formatINRShort(design.total[0])} – ${formatINRShort(design.total[1])}`;
    $('iAlt').innerHTML = design.alternatives.length
      ? `Also suits this home: ${design.alternatives.map((k) => `<button type="button" class="linkish" data-style="${k}">${esc(STYLES[k].label)}</button>`).join(', ')}.`
      : '';
    const live = (apply && v && v.interiorRooms()) || [];
    const list = $('iRooms');
    const openNow = new Set([...list.querySelectorAll('details[open]')].map((d) => d.dataset.i));
    list.innerHTML = '';
    design.rooms.forEach((r, i) => {
      if (!r) return;
      const li = document.createElement('li');
      li.className = `iroom${locked.has(i) ? ' is-locked' : ''}`;
      const ir = live[i];
      const placed = ir ? new Set(ir.placed) : null;
      const plan = ir ? ir.sketch : layoutStandalone(r, r.w, r.d, getCfg().wallHeight);
      const styleOpts = `<option value="">Style: same as home</option>` + Object.entries(STYLES).map(([k, s]) => `<option value="${k}"${roomStyles.get(i) === k ? ' selected' : ''}>${esc(s.label)}</option>`).join('');
      const items = r.items.map((it) => {
        const miss = placed && !placed.has(it.key) && it.label[0] !== '—';
        return `<li class="${miss ? 'not-placed' : ''}">${esc(it.label)}${miss ? '<small>Not shown in 3D — no free wall space for it</small>' : ''}<span>${it.label[0] === '—' ? '' : formatINR(it.price)}</span></li>`;
      }).join('');
      const accent = r.walls.accent ? `${r.walls.finish === 'paint' ? 'Accent paint' : r.walls.finish === 'slats' ? 'Wooden slats' : 'Wainscot panelling'} on the ${ir && ir.side ? { N: 'top', S: 'bottom', W: 'left', E: 'right' }[ir.side] + ' (plan) ' : 'feature '}wall` : 'No accent wall';
      li.innerHTML = `
        <header><b>${i + 1}</b><strong>${esc(r.name)}<small>${r.area.toFixed(1)} m² · ${r.w.toFixed(1)} × ${r.d.toFixed(1)} m${r.role ? ` · ${esc(ROLE_LABEL[r.role] || '')}` : ''}</small></strong><em>${formatINRShort(r.cost.low)}–${formatINRShort(r.cost.high)}</em></header>
        <div class="sw-row" aria-hidden="true">${[r.walls.base, r.walls.accent || r.walls.base, r.floor.tint, r.palette.wood, r.palette.fabric, r.palette.cushion].map((c) => `<i style="background:${c}"></i>`).join('')}</div>
        <p class="meta">${esc(r.styleLabel)} · ${esc(r.paletteName)} · ${esc(r.floor.label)} floor · ${esc(accent)}</p>
        <div class="acts">
          <select aria-label="Style for room ${i + 1}">${styleOpts}</select>
          <button type="button" data-act="lock" aria-pressed="${locked.has(i)}" title="Keep this room as it is when you try other variations">${locked.has(i) ? 'Locked' : 'Lock'}</button>
          <button type="button" data-act="walk" title="Walk into this room in 3D">Walk in</button>
        </div>
        <details data-i="${i}"${openNow.has(String(i)) ? ' open' : ''}>
          <summary>Layout, furniture &amp; notes</summary>
          <div class="sketch">${sketchSvg(plan, { ...r.palette, floor: r.floor.tint })}</div>
          <h4>Furniture &amp; fittings</h4><ul class="items">${items}</ul>
          <h4>Finishes</h4><ul class="plain">
            <li>Floor: ${esc(r.floor.label)}</li>
            <li>Walls: ${esc(r.walls.base)}${r.walls.accent ? `, ${esc(accent.toLowerCase())} in ${esc(r.walls.accent)}` : ''}; skirting ${esc(r.walls.skirting)}</li>
          </ul>
          <h4>Lighting · ${r.kelvin} K</h4><ul class="plain">${r.lighting.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>
          ${r.notes.length ? `<h4>Why this layout</h4><ul class="plain">${r.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
          ${r.checks.length ? `<h4>Heads-up</h4><ul class="checks">${r.checks.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
        </details>`;
      li.querySelector('select').addEventListener('change', (e) => {
        if (e.target.value) roomStyles.set(i, e.target.value); else roomStyles.delete(i);
        locked.delete(i); generate();
      });
      li.querySelector('[data-act="lock"]').addEventListener('click', () => {
        if (locked.has(i)) locked.delete(i); else locked.set(i, design.rooms[i]);
        render();
      });
      li.querySelector('[data-act="walk"]').addEventListener('click', () => {
        const vw = getViewer();
        if (!vw) return;
        if (!apply) { apply = true; $('iApply').checked = true; report(vw.setInterior(design)); }
        if (!vw.walk.active) vw.walk.enter();
        setTimeout(() => vw.walk.goToRoom(i), 60);
        closeDockOnPhone();
      });
      list.appendChild(li);
    });
  }
  $('iAlt').addEventListener('click', (e) => {
    const b = e.target.closest('[data-style]');
    if (!b) return;
    prefs.style = b.dataset.style; save();
    stylesEl.querySelectorAll('[role="radio"]').forEach((x) => x.setAttribute('aria-checked', String(x.dataset.v === prefs.style)));
    generate();
  });

  /* ---------- downloads ---------- */
  const download = (blob, name) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  $('iJson').addEventListener('click', () => {
    if (!design) return;
    const v = getViewer();
    const live = (apply && v && v.interiorRooms()) || [];
    const out = { ...design, rooms: design.rooms.map((r, i) => r && { ...r, placedIn3D: live[i] ? live[i].placed : undefined }) };
    download(new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' }), 'interior-design.json');
  });
  $('iDownload').addEventListener('click', () => {
    if (!design) return;
    const v = getViewer();
    const live = (apply && v && v.interiorRooms()) || [];
    const rooms = design.rooms.map((r, i) => {
      if (!r) return '';
      const plan = live[i] ? live[i].sketch : layoutStandalone(r, r.w, r.d, getCfg().wallHeight);
      return `<section class="room">
        <h2>${i + 1}. ${esc(r.name)} <small>${r.area.toFixed(1)} m² · ${r.w.toFixed(1)} × ${r.d.toFixed(1)} m</small></h2>
        <div class="cols"><div>${sketchSvg(plan, { ...r.palette, floor: r.floor.tint }, { size: 300 })}
          <p class="sw">${[['Walls', r.walls.base], ['Accent', r.walls.accent], ['Floor', r.floor.tint], ['Wood', r.palette.wood], ['Fabric', r.palette.fabric], ['Cushions', r.palette.cushion]].filter(([, c]) => c).map(([l, c]) => `<span><i style="background:${c}"></i>${l}<br>${c}</span>`).join('')}</p></div>
        <div><p><b>${esc(r.styleLabel)}</b> · ${esc(r.paletteName)} · ${esc(r.floor.label)} floor · lighting ${r.kelvin} K</p>
          <table>${r.items.filter((it) => it.label[0] !== '—').map((it) => `<tr><td>${esc(it.label)}</td><td>${formatINR(it.price)}</td></tr>`).join('')}
          <tr class="t"><td>Room estimate (incl. floor, paint, lighting)</td><td>${formatINR(r.cost.low)} – ${formatINR(r.cost.high)}</td></tr></table>
          <ul>${[...r.lighting, ...r.notes].map((n) => `<li>${esc(n)}</li>`).join('')}${r.checks.map((n) => `<li class="c">${esc(n)}</li>`).join('')}</ul></div></div>
      </section>`;
    }).join('');
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Interior design brief</title><style>
body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;color:#333B2F;max-width:960px;margin:2rem auto;padding:0 1rem;line-height:1.45;background:#fff}
h1{font-weight:500;margin:0 0 .2rem}h2{font-weight:600;font-size:1.1rem;border-top:1px solid #ccd3c6;padding-top:1rem}h2 small{font-weight:400;color:#7C8675}
.sw{display:flex;flex-wrap:wrap;gap:.5rem;font-size:.7rem;color:#7C8675}.sw i{display:block;width:44px;height:28px;border:1px solid #0002}
.cols{display:grid;grid-template-columns:300px 1fr;gap:1.2rem}table{width:100%;border-collapse:collapse;font-size:.85rem}td{padding:.25rem 0;border-bottom:1px solid #eee}td:last-child{text-align:right;white-space:nowrap}
tr.t td{font-weight:600;border-top:2px solid #333B2F}li{font-size:.85rem}li.c{color:#6E3511}.room{break-inside:avoid}.total{font-size:1.2rem;color:#6E3511}
@media(max-width:700px){.cols{grid-template-columns:1fr}}@media print{body{margin:0}}
</style></head><body>
<h1>Interior design brief</h1>
<p><b>${esc(design.styleLabel)}</b> · ${esc(design.paletteName)} palette · ${esc(BUDGET_LABEL[design.prefs.budget])} budget${design.prefs.household.length ? ` · ${design.prefs.household.map((h) => esc(HOUSEHOLD[h])).join(', ')}` : ''}${design.prefs.vastu ? ' · Vastu' : ''}</p>
<p>${esc(design.blurb)}</p>
${design.brief ? `<p><b>Your wishes:</b> “${esc(design.brief)}”</p>` : ''}
<p class="sw">${SWATCHES.map(([k, l]) => `<span><i style="background:${design.palette[k]}"></i>${l}<br>${design.palette[k]}</span>`).join('')}</p>
<p class="total">Estimated total: ${formatINR(design.total[0])} – ${formatINR(design.total[1])}</p>
<p style="font-size:.8rem;color:#7C8675">Furniture, finishes and lighting at indicative Indian market prices; excludes civil, electrical and plumbing work. Produced by a rule-based design tool for planning and discussion — check sizes on site before ordering.</p>
${rooms}
</body></html>`;
    download(new Blob([html], { type: 'text/html' }), 'interior-design-brief.html');
  });

  /* ---------- photo redesign ---------- */
  const dlg = $('photoDlg');
  let photo = null, board = null, photoSeed = 0;
  $('photoType').innerHTML = Object.entries(ROOM_TYPES).filter(([k]) => !['empty', 'passage'].includes(k)).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');
  $('photoType').value = 'living';
  $('photoStyle').innerHTML = `<option value="auto">Suggest from the photo</option>` + Object.entries(STYLES).map(([k, s]) => `<option value="${k}">${esc(s.label)}</option>`).join('');
  $('iPhoto').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/') || file.size > 20 * 1024 * 1024) { say('Please choose a photo (JPG, PNG or WebP) under 20 MB.', true); return; }
    const url = URL.createObjectURL(file);
    const img = $('photoImg');
    try {
      img.src = url;
      await img.decode();
      photo = analysePhoto(img);
      if (!photo) throw new Error('empty');
      $('photoSummary').textContent = `${photo.summary} Colours found:`;
      $('photoPalette').innerHTML = photo.palette.map((c) => swatch(c.hex, `${Math.round(c.share * 100)}%`)).join('');
      $('photoBoard').hidden = true;
      board = null; photoSeed = 0;
      if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
    } catch { say('That photo could not be read. Try a JPG or PNG.', true); }
  });
  $('photoGo').addEventListener('click', () => {
    if (!photo) return;
    const w = Math.min(15, Math.max(1.2, Number($('photoW').value) || 3.6));
    const d = Math.min(15, Math.max(1.2, Number($('photoD').value) || 4.2));
    board = designPhotoRoom({
      photo, type: $('photoType').value, w, d, style: $('photoStyle').value, keep: $('photoKeep').checked,
      prefs: { budget: prefs.budget, household: prefs.household, height: getCfg().wallHeight }, brief: $('photoBrief').value, seed: photoSeed
    });
    photoSeed++;
    renderBoard();
  });
  function renderBoard() {
    const el = $('photoBoard');
    el.hidden = !board;
    if (!board) return;
    const r = board;
    const v = getViewer();
    const targets = design ? design.rooms.map((x, i) => x && `<option value="${i}">${i + 1}. ${esc(x.name)} (${x.area.toFixed(1)} m²)</option>`).filter(Boolean).join('') : '';
    el.innerHTML = `
      <div><div class="sketch">${sketchSvg(r.layoutPlan, { ...r.palette, floor: r.floor.tint }, { size: 360 })}</div>
        <div class="palette">${[['Walls', r.walls.base], ['Accent', r.walls.accent], ['Floor', r.floor.tint], ['Wood', r.palette.wood], ['Fabric', r.palette.fabric], ['Cushions', r.palette.cushion]].filter(([, c]) => c).map(([l, c]) => swatch(c, l)).join('')}</div></div>
      <div class="iroom">
        <p class="istyle">${esc(r.styleLabel)} · ${esc(r.paletteName)}${$('photoKeep').checked ? ' (your photo’s colours)' : ''}</p>
        <p class="meta">${esc(r.name)}, ${r.w.toFixed(1)} × ${r.d.toFixed(1)} m · ${esc(r.floor.label)} floor · ${r.kelvin} K lighting</p>
        <h4>Furniture &amp; fittings</h4><ul class="items">${r.items.filter((it) => it.label[0] !== '—').map((it) => `<li>${esc(it.label)}<span>${formatINR(it.price)}</span></li>`).join('')}</ul>
        <p class="itotal"><span>Estimate</span> <b>${formatINRShort(r.cost.low)} – ${formatINRShort(r.cost.high)}</b></p>
        <h4>Notes</h4><ul class="plain">${[...r.lighting, ...r.notes].map((n) => `<li>${esc(n)}</li>`).join('')}</ul>
        ${r.checks.length ? `<ul class="checks">${r.checks.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
        ${r.parsed.unread.length ? `<p class="help small">Not understood: “${esc(r.parsed.unread.join('”, “'))}”</p>` : ''}
      </div>
      <div class="apply">
        <button type="button" class="btn small" id="photoAgain">Another option</button>
        ${targets ? `<label>Use these colours in <select id="photoTarget">${targets}</select></label><button type="button" class="btn primary small" id="photoApply">Apply to the 3D model</button>`
    : v && v.analysis ? '<span class="help small">Design the home first to apply these colours to one of its rooms.</span>' : ''}
      </div>`;
    $('photoAgain').addEventListener('click', () => $('photoGo').click());
    const ap = $('photoApply');
    if (ap) ap.addEventListener('click', () => {
      const i = Number($('photoTarget').value);
      const cur = design.rooms[i];
      locked.set(i, { ...cur, palette: { ...cur.palette, ...r.palette }, walls: { ...r.walls, accent: cur.walls.accent ? r.walls.accent || r.palette.accent : null, finish: cur.walls.finish },
        paletteName: 'From your photo', styleLabel: r.styleLabel, style: r.style, kelvin: r.kelvin });
      dlg.close();
      generate();
      say(`Room ${i + 1} now uses the colours from your photo (locked — unlock it on its card to change it again).`);
    });
  }

  /** puts every control back in step with prefs and brief (after a project is opened) */
  function syncControls() {
    [['iStyles', 'style'], ['iBudget', 'budget'], ['iMood', 'mood']].forEach(([id, key]) =>
      $(id).querySelectorAll('[role="radio"]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === String(prefs[key])))));
    house.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(prefs.household.includes(b.dataset.v))));
    $('iVastu').checked = prefs.vastu;
    $('iNorth').value = prefs.north;
    $('iNorthField').hidden = !prefs.vastu;
    briefEl.value = brief;
    $('iApply').checked = apply;
    showParsed();
  }

  /* ---------- hooks for the page ---------- */
  return {
    /** everything needed to make the same design again */
    getState() {
      return { prefs: { ...prefs, household: [...prefs.household] }, brief, seed, apply, designed: !!design,
        roomStyles: [...roomStyles], locked: [...locked] };
    },
    /** restores a saved state; designs the home again if it had been designed */
    setState(s) {
      if (!s || typeof s !== 'object') return;
      const p = s.prefs || {};
      ['budget', 'mood', 'style', 'north'].forEach((k) => { if (typeof p[k] === 'string') prefs[k] = p[k]; });
      if (!STYLES[prefs.style] && prefs.style !== 'auto') prefs.style = 'auto';
      prefs.vastu = !!p.vastu;
      prefs.household = Array.isArray(p.household) ? p.household.filter((k) => HOUSEHOLD[k]) : [];
      brief = String(s.brief || '');
      seed = Number(s.seed) || 0;
      apply = s.apply !== false;
      roomStyles.clear(); (Array.isArray(s.roomStyles) ? s.roomStyles : []).forEach(([k, v]) => roomStyles.set(Number(k), v));
      locked.clear(); (Array.isArray(s.locked) ? s.locked : []).forEach(([k, v]) => locked.set(Number(k), v));
      save();
      syncControls();
      if (s.designed) generate();
    },
    /** the plan or its room types changed */
    planChanged(reason) {
      if (reason !== 'type') { locked.clear(); roomStyles.clear(); }
      if (reason === 'type' && design) { generate(); return; }
      if (reason !== 'type') { design = null; render(); $('iVary').disabled = true; $('iGenerate').textContent = 'Design my home'; }
      if (!$('panel-design').hidden) generate();
    },
    /** the Interior tab was opened */
    opened() { if (!design) { const v = getViewer(); if (v && v.analysis) generate(); } },
    refresh() { if (design) render(); }
  };
}
