/* ==========================================================================
   Interior design engine (rule-based, runs in the browser)
   Turns each room's type, size, shape and openings — plus the household's
   preferences and free-text feedback — into a complete design: style,
   palette, finishes, a furniture layout sized to the room, lighting, notes
   and a cost estimate. Nothing leaves the device.
   ========================================================================== */
import { furnishRoom, Collector, ROOM_TYPES } from './furnish.js';

/* ---------- colour helpers ---------- */
export const hexToRgb = (h) => { const n = parseInt(h.slice(1), 16); return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]; };
export const rgbToHex = ([r, g, b]) => `#${[r, g, b].map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
export const mix = (a, b, t) => rgbToHex(hexToRgb(a).map((v, i) => v + (hexToRgb(b)[i] - v) * t));
const lum = (h) => { const [r, g, b] = hexToRgb(h); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const sat = (h) => { const c = hexToRgb(h); const mx = Math.max(...c), mn = Math.min(...c); return mx === 0 ? 0 : (mx - mn) / mx; };
const dist = (a, b) => { const x = hexToRgb(a), y = hexToRgb(b); return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]); };
/** Approximate colour of a light at a colour temperature (K). */
export function kelvinRgb(k) {
  const t = k / 100;
  const r = t <= 66 ? 255 : 329.7 * Math.pow(t - 60, -0.1332);
  const g = t <= 66 ? 99.47 * Math.log(t) - 161.12 : 288.12 * Math.pow(t - 60, -0.0755);
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.52 * Math.log(t - 10) - 305.04;
  return [r, g, b].map((v) => Math.min(255, Math.max(0, v)) / 255);
}
const seeded = (s) => () => { s = (s * 16807 + 11) % 2147483647; return s / 2147483647; };

/* ---------- styles ---------- */
// Each palette: wall, accent (accent wall / statement), wood, fabric (main upholstery),
// cushion (accent textiles), linen, rug, cabinet, counter, metal, art.
export const STYLES = {
  minimal: {
    label: 'Modern Minimal', blurb: 'Quiet, uncluttered rooms: flat planes, hidden storage, a restrained palette of warm greys.',
    palettes: [
      { name: 'Warm grey', wall: '#F1EFEA', accent: '#5A605B', wood: '#B59572', fabric: '#A9ADA7', cushion: '#D8CDBB', linen: '#F8F6F2', rug: '#DCD7CD', cabinet: '#EEECE7', counter: '#D6D3CC', metal: '#2E2E2E', art: '#C4B49B' },
      { name: 'Charcoal & oak', wall: '#EEEDEA', accent: '#353B40', wood: '#A88560', fabric: '#6E7479', cushion: '#C7A27C', linen: '#F6F5F2', rug: '#CFCBC3', cabinet: '#3C4246', counter: '#E4E1DB', metal: '#1F1F1F', art: '#B79D7C' },
      { name: 'Greige', wall: '#F3F0EA', accent: '#8C8170', wood: '#C3A27E', fabric: '#BDB4A6', cushion: '#E3D8C6', linen: '#FAF8F4', rug: '#E2DBCF', cabinet: '#F2EFEA', counter: '#CFC9BF', metal: '#3A3A38', art: '#A8967C' }
    ],
    traits: { sofa: 'straight', headboard: 'panel', accentFinish: 'paint', decor: 1, plants: 1, kelvin: 3500, legs: 'slim' },
    floors: { living: 'vitrified', bedroom: 'wood', dining: 'vitrified', kitchen: 'vitrified', study: 'wood' },
    tones: ['neutral', 'cool']
  },
  scandi: {
    label: 'Scandinavian', blurb: 'Light woods, white walls and soft blue-green accents; cosy textiles and plenty of daylight.',
    palettes: [
      { name: 'Birch & sage', wall: '#F6F5F1', accent: '#8FA294', wood: '#D8BF9A', fabric: '#C9CCC5', cushion: '#9DB0A3', linen: '#FBFAF7', rug: '#E9E4DA', cabinet: '#F4F2EE', counter: '#E6E1D8', metal: '#3B3B3B', art: '#9DB0A3' },
      { name: 'Fjord blue', wall: '#F4F5F3', accent: '#7D97AB', wood: '#D3B793', fabric: '#B9C0C4', cushion: '#7D97AB', linen: '#FAFAF8', rug: '#E4E6E3', cabinet: '#F3F3F0', counter: '#DEDBD4', metal: '#333', art: '#C69C7E' },
      { name: 'Oat & blush', wall: '#F7F3EE', accent: '#D2AFA3', wood: '#DCC4A1', fabric: '#D8D0C4', cushion: '#D2AFA3', linen: '#FCFAF7', rug: '#EDE5DA', cabinet: '#F6F2EC', counter: '#E2DCD2', metal: '#444', art: '#A9B4A2' }
    ],
    traits: { sofa: 'straight', headboard: 'upholstered', accentFinish: 'paint', decor: 1, plants: 2, kelvin: 3000, legs: 'slim' },
    floors: { living: 'wood', bedroom: 'wood', dining: 'wood', kitchen: 'vitrified', study: 'wood' },
    tones: ['cool', 'neutral']
  },
  japandi: {
    label: 'Japandi', blurb: 'Japanese calm meets Nordic warmth: low furniture, natural textures, wood slat feature walls.',
    palettes: [
      { name: 'Oak & clay', wall: '#EDE6DA', accent: '#A27B55', wood: '#A27B55', fabric: '#CBBFAE', cushion: '#8A7A66', linen: '#F5F0E8', rug: '#D9CFBF', cabinet: '#E8E0D3', counter: '#CFC5B5', metal: '#2F2B27', art: '#5B5246' },
      { name: 'Smoked oak', wall: '#E9E3D9', accent: '#4E3B2C', wood: '#5E4634', fabric: '#BDB2A1', cushion: '#6F6455', linen: '#F3EEE6', rug: '#CFC5B4', cabinet: '#4E3B2C', counter: '#DCD4C6', metal: '#1F1C19', art: '#A58E70' },
      { name: 'Rice paper', wall: '#F2EDE4', accent: '#B8A385', wood: '#B8956E', fabric: '#D7CEC0', cushion: '#9C8B74', linen: '#F8F5EF', rug: '#E3DACB', cabinet: '#EEE8DE', counter: '#D3CABA', metal: '#3A342E', art: '#7A6E5D' }
    ],
    traits: { sofa: 'low', headboard: 'low', accentFinish: 'slats', decor: 1, plants: 1, kelvin: 2700, legs: 'block' },
    floors: { living: 'wood', bedroom: 'wood', dining: 'wood', kitchen: 'vitrified', study: 'wood' },
    tones: ['warm', 'neutral']
  },
  indian: {
    label: 'Indian Contemporary', blurb: 'Teak, brass and handloom textiles in terracotta, indigo or mustard over calm stone floors.',
    palettes: [
      { name: 'Terracotta & teak', wall: '#F2E8DA', accent: '#B5603A', wood: '#7A4E2D', fabric: '#C9A27A', cushion: '#B5603A', linen: '#F7F0E4', rug: '#C98A5E', cabinet: '#EADFCD', counter: '#D9CDB8', metal: '#B08D57', art: '#2F4A6D' },
      { name: 'Indigo & brass', wall: '#EFEAE0', accent: '#2F4A6D', wood: '#6B4429', fabric: '#D3C3A6', cushion: '#2F4A6D', linen: '#F6F1E7', rug: '#5B6F8C', cabinet: '#E7DFD0', counter: '#2F2E2C', metal: '#B8954A', art: '#B5603A' },
      { name: 'Mustard & sandstone', wall: '#F3EBDD', accent: '#C9962F', wood: '#7C5435', fabric: '#E0CDA9', cushion: '#C9962F', linen: '#F8F2E6', rug: '#B97A4A', cabinet: '#ECE2D0', counter: '#CDBB9C', metal: '#A9874E', art: '#6E3A2E' }
    ],
    traits: { sofa: 'straight', headboard: 'panel', accentFinish: 'wainscot', decor: 2, plants: 2, kelvin: 2700, legs: 'block', pooja: true },
    floors: { living: 'marble', bedroom: 'wood', dining: 'marble', kitchen: 'kota', study: 'wood' },
    tones: ['warm', 'bold']
  },
  industrial: {
    label: 'Industrial', blurb: 'Raw concrete, black steel and worn leather; durable surfaces that age well.',
    palettes: [
      { name: 'Concrete & leather', wall: '#D9D6D0', accent: '#A0563A', wood: '#6B4A33', fabric: '#8B5A3C', cushion: '#C49A6C', linen: '#EEEBE6', rug: '#8E8A84', cabinet: '#3A3D3F', counter: '#BDBAB4', metal: '#1E1E1E', art: '#C49A6C' },
      { name: 'Graphite', wall: '#DCDAD6', accent: '#3A3D40', wood: '#7A5A3E', fabric: '#5E6266', cushion: '#B7843F', linen: '#ECEAE6', rug: '#9A9690', cabinet: '#2C2F31', counter: '#CFCCC6', metal: '#151515', art: '#B7843F' },
      { name: 'Warehouse', wall: '#E2DED7', accent: '#8C4B33', wood: '#5C4030', fabric: '#6E5A48', cushion: '#9AA08E', linen: '#F0EDE8', rug: '#A39C92', cabinet: '#4A4E50', counter: '#B8B4AD', metal: '#202020', art: '#9AA08E' }
    ],
    traits: { sofa: 'straight', headboard: 'panel', accentFinish: 'paint', decor: 1, plants: 1, kelvin: 3000, legs: 'slim' },
    floors: { living: 'cement', bedroom: 'wood', dining: 'cement', kitchen: 'cement', study: 'cement' },
    tones: ['neutral', 'cool']
  },
  midcentury: {
    label: 'Mid-century Modern', blurb: 'Walnut, tapered legs and confident colour — teal, mustard and burnt orange.',
    palettes: [
      { name: 'Teal & walnut', wall: '#F1EADF', accent: '#2F6F6B', wood: '#6E4A2F', fabric: '#B9773E', cushion: '#2F6F6B', linen: '#F7F2EA', rug: '#C9B48F', cabinet: '#E9E1D3', counter: '#E8E3DA', metal: '#C19A5B', art: '#D1A23C' },
      { name: 'Mustard', wall: '#F3EEE4', accent: '#D1A23C', wood: '#734D31', fabric: '#4F6B66', cushion: '#D1A23C', linen: '#F8F4EC', rug: '#B5A07A', cabinet: '#2F6F6B', counter: '#ECE7DE', metal: '#B8935A', art: '#C8642F' },
      { name: 'Burnt orange', wall: '#F2ECE2', accent: '#C8642F', wood: '#6A4730', fabric: '#8C8F6A', cushion: '#C8642F', linen: '#F7F3EB', rug: '#CDB892', cabinet: '#E8DFD0', counter: '#E2DCD1', metal: '#BD965C', art: '#2F6F6B' }
    ],
    traits: { sofa: 'straight', headboard: 'panel', accentFinish: 'paint', decor: 2, plants: 2, kelvin: 3000, legs: 'tapered' },
    floors: { living: 'herringbone', bedroom: 'wood', dining: 'herringbone', kitchen: 'terrazzo', study: 'wood' },
    tones: ['warm', 'bold']
  },
  boho: {
    label: 'Boho', blurb: 'Layered, relaxed and plant-filled: rattan, low seating, earthy terracotta and sage.',
    palettes: [
      { name: 'Earth & rattan', wall: '#F3E9DC', accent: '#C26A47', wood: '#B88A56', fabric: '#D9B48F', cushion: '#C26A47', linen: '#F8F1E6', rug: '#C9925F', cabinet: '#EFE4D3', counter: '#D9CBB4', metal: '#8E6B43', art: '#8A9A6B' },
      { name: 'Sage & sand', wall: '#F2EADF', accent: '#8A9A6B', wood: '#C09462', fabric: '#E2CDB0', cushion: '#8A9A6B', linen: '#F8F2E8', rug: '#B99B73', cabinet: '#ECE3D5', counter: '#D6C8B2', metal: '#7D6545', art: '#C26A47' },
      { name: 'Desert rose', wall: '#F4E8DE', accent: '#C98C7A', wood: '#B98C5E', fabric: '#E5CDB8', cushion: '#C98C7A', linen: '#FAF2EA', rug: '#C7957A', cabinet: '#EFE3D6', counter: '#D8C8B6', metal: '#8B6A49', art: '#6F7D5C' }
    ],
    traits: { sofa: 'low', headboard: 'low', accentFinish: 'paint', decor: 3, plants: 3, kelvin: 2700, legs: 'block' },
    floors: { living: 'terrazzo', bedroom: 'wood', dining: 'terrazzo', kitchen: 'terrazzo', study: 'wood' },
    tones: ['warm', 'bold']
  },
  classic: {
    label: 'Luxe Classic', blurb: 'Panelled walls, marble, velvet and gold accents in deep, elegant colours.',
    palettes: [
      { name: 'Emerald', wall: '#EFE9E1', accent: '#2F4A3A', wood: '#5A3B28', fabric: '#2F4A3A', cushion: '#B8954A', linen: '#F7F3EC', rug: '#8C7A62', cabinet: '#F0EBE3', counter: '#F1EEE8', metal: '#B8954A', art: '#7D5A50' },
      { name: 'Navy', wall: '#EEEAE4', accent: '#2B3A55', wood: '#5C3D2A', fabric: '#2B3A55', cushion: '#C2A15E', linen: '#F7F4EE', rug: '#7F7A72', cabinet: '#ECE7DF', counter: '#F2EFEA', metal: '#C2A15E', art: '#8C5A4A' },
      { name: 'Mocha', wall: '#F0EAE2', accent: '#6B4C3B', wood: '#4E3424', fabric: '#7D5A50', cushion: '#C9A96E', linen: '#F8F4EE', rug: '#9A8670', cabinet: '#EEE8DF', counter: '#F3F0EB', metal: '#C9A96E', art: '#2F4A3A' }
    ],
    traits: { sofa: 'straight', headboard: 'upholstered', accentFinish: 'wainscot', decor: 2, plants: 1, kelvin: 2700, legs: 'tapered' },
    floors: { living: 'marble', bedroom: 'herringbone', dining: 'marble', kitchen: 'marble', study: 'herringbone' },
    tones: ['warm', 'neutral']
  }
};

export const FLOORS = {
  vitrified: { label: 'Vitrified tiles, 600 × 600', tex: 'stoneN', tint: '#E7E3DB', price: [55, 95, 170] },
  marble: { label: 'Marble', budgetLabel: ['Indian marble', 'Indian marble', 'Italian marble'], tex: 'marbleN', tint: '#F1EEE8', price: [110, 220, 520] },
  wood: { label: 'Wood', budgetLabel: ['Laminate wood', 'Engineered wood', 'Solid oak'], tex: 'woodN', tint: '#C9A47C', price: [70, 150, 380] },
  herringbone: { label: 'Herringbone oak', budgetLabel: ['Herringbone laminate', 'Herringbone engineered oak', 'Herringbone solid oak'], tex: 'herringN', tint: '#BF925F', price: [95, 190, 450] },
  terrazzo: { label: 'Terrazzo', tex: 'terrazzoN', tint: '#ECE6DC', price: [90, 170, 300] },
  cement: { label: 'Polished concrete (IPS)', tex: 'cementN', tint: '#C2BFB8', price: [60, 110, 200] },
  kota: { label: 'Kota stone', tex: 'stoneN', tint: '#A9AB98', price: [45, 80, 140] },
  antiskid: { label: 'Anti-skid ceramic tiles, 300 × 300', tex: 'tileN', tint: '#E3E0DA', price: [45, 80, 150] }
};

const BUDGETS = { economy: 0, mid: 1, premium: 2 };
export const BUDGET_LABEL = { economy: 'Economy', mid: 'Mid-range', premium: 'Premium' };
const BUDGET_MULT = [0.62, 1, 1.9];
const LUX = { living: [150, 300], bedroom: [100, 200], kitchen: [300, 500], dining: [150, 250], bath: [200, 300], study: [400, 500], store: [100, 150], passage: [100, 150], balcony: [50, 100] };
export const HOUSEHOLD = { kids: 'Kids', pets: 'Pets', elderly: 'Elderly', wfh: 'Work from home', guests: 'Entertains often' };

/* ---------- prices (INR, mid-range) ---------- */
const PRICE = {
  bedK: 48000, bedQ: 38000, bedD: 30000, bedS: 16000, sideTable: 6500, wardrobeM: 24000, desk: 14000, chair: 8000,
  sofaL: 90000, sofa3: 58000, sofa2: 40000, sofaLow: 46000, armchair: 19000, coffee: 12000, tv: 26000, shelf: 18000,
  pooja: 28000, diningTable: [0, 0, 26000, 0, 34000, 0, 48000, 0, 68000], diningChair: 6500, sideboard: 30000,
  kitchenM: 30000, wallUnitM: 12000, island: 62000, tall: 38000, vanity: 22000, shower: 20000, wc: 14000,
  rug: 14000, plant: 2500, art: 6500, reading: 16000, storage: 16000,
  lightM2: 650, paintM2: 48, slatsM2: 3800, wainscotM2: 2600
};

/* ---------- feedback understanding (keywords, not an AI) ---------- */
const COLOURS = {
  navy: '#2C3E5A', blue: '#3E5C76', teal: '#2F6F6B', turquoise: '#3E8C88', sage: '#8A9A7B', olive: '#6B7045', green: '#5F7A5A', emerald: '#2F4A3A',
  terracotta: '#B5603A', rust: '#A4502F', orange: '#C8642F', mustard: '#C9962F', yellow: '#D7B04A', pink: '#D9A7A0', blush: '#D8B2A7',
  red: '#9A3E36', maroon: '#7A2E2E', purple: '#6D4C63', plum: '#6D4C63', lavender: '#A99BB8', grey: '#8A8D8F', gray: '#8A8D8F',
  charcoal: '#3A3D40', black: '#2A2A2A', white: '#F4F2EE', cream: '#EFE6D6', beige: '#D8C7A8', brown: '#6B4A33', walnut: '#6E4A2F', gold: '#B8954A'
};
const ROOM_WORDS = [
  ['bedroom', /\b(bed ?rooms?|master|guest room|kids?'? ?room|nursery)\b/], ['living', /\b(living|lounge|hall|drawing room|family room)\b/],
  ['kitchen', /\b(kitchen|pantry)\b/], ['dining', /\b(dining)\b/], ['bath', /\b(bath ?rooms?|toilets?|washrooms?|wc|powder room)\b/],
  ['study', /\b(study|office|library)\b/], ['balcony', /\b(balcon(y|ies)|verandah?|terrace|deck)\b/]
];
const STYLE_WORDS = [
  ['scandi', /\b(scandi(navian)?|nordic|hygge)\b/], ['japandi', /\b(japandi|japanese|zen|wabi)\b/], ['industrial', /\b(industrial|loft|warehouse)\b/],
  ['boho', /\b(boho|bohemian|eclectic)\b/], ['midcentury', /\b(mid[- ]?century|retro|vintage)\b/], ['classic', /\b(classic(al)?|luxur(y|ious)|luxe|elegant|opulent|royal)\b/],
  ['indian', /\b(indian|traditional|ethnic|desi)\b/], ['minimal', /\b(minimal(ist)?|clean lines?|simple)\b/]
];
const RULES = [
  [/\b(storage|cupboards?|wardrobes?|organi[sz]ed|clutter)\b/, 'storage', 'More storage'],
  [/\b(spacious|open|airy|more space|roomy|less furniture)\b/, 'space', 'Keep it open'],
  [/\b(no|without|avoid) (rugs?|carpets?)\b/, 'noRug', 'No rugs'],
  [/\b(no|without|avoid|fewer) plants?\b/, 'noPlants', 'No plants'],
  [/\b(plants?|greenery|indoor garden|biophilic)\b/, 'plants', 'More plants'],
  [/\b(no|without) (tv|television)\b/, 'noTv', 'No TV'],
  [/\b(tv|television|home theat(er|re)|media wall)\b/, 'tv', 'TV / media wall'],
  [/\b(work from home|wfh|home office|desk|work ?station|study table)\b/, 'wfh', 'Work desk'],
  [/\b(kids?|child(ren)?|baby|toddler|son|daughter)\b/, 'kids', 'Kid-friendly'],
  [/\b(pets?|dogs?|cats?|puppy)\b/, 'pets', 'Pet-friendly'],
  [/\b(elderly|parents|senior|grand(ma|pa|parents)|wheelchair|aged)\b/, 'elderly', 'Senior-friendly'],
  [/\b(guests?|entertain(ing)?|parties|party|hosting)\b/, 'guests', 'Entertaining'],
  [/\bking\b/, 'bedK', 'King bed'], [/\bqueen\b/, 'bedQ', 'Queen bed'], [/\b(single|twin) beds?\b/, 'bedS', 'Single bed'],
  [/\b(l[- ]?shaped|sectional|corner sofa)\b/, 'sofaL', 'L-shaped sofa'],
  [/\b(bookshel(f|ves)|books|reading)\b/, 'books', 'Bookshelves'],
  [/\b(pooja|puja|mandir|temple)\b/, 'pooja', 'Pooja unit'],
  [/\bvaa?stu\b/, 'vastu', 'Vastu-aware'],
  [/\b(island)\b/, 'island', 'Kitchen island'],
  [/\b(wood(en)? floors?|hardwood|parquet)\b/, 'fWood', 'Wood floor'], [/\bmarble\b/, 'fMarble', 'Marble floor'], [/\bterrazzo\b/, 'fTerrazzo', 'Terrazzo floor'],
  [/\b(concrete|cement) floors?\b/, 'fCement', 'Concrete floor'], [/\btiles?\b/, 'fTile', 'Tiled floor'], [/\bkota\b/, 'fKota', 'Kota stone'],
  [/\b(light|bright|airy|white)\b(?! (wood|blue|green|grey|gray))/, 'light', 'Light & bright'],
  [/\b(dark|moody|dramatic|cosy|cozy|warm lighting)\b/, 'moody', 'Moody & cosy'],
  [/\b(budget|cheap|affordable|low cost|economical)\b/, 'economy', 'Economy budget'],
  [/\b(premium|high[- ]end|expensive|no budget)\b/, 'premium', 'Premium budget'],
  [/\b(art|paintings?|gallery|frames?)\b/, 'art', 'Art on walls'],
  [/\b(slats?|panell?ing|fluted)\b/, 'slats', 'Wood slat wall'],
  [/\b(wallpaper|feature wall|accent wall|statement wall)\b/, 'feature', 'Feature wall']
];

/** Split free text into sentences and read intents from each; a sentence that names a room applies only there. */
export function parseFeedback(text) {
  const intents = [], unread = [];
  const seats = (s) => { const m = s.match(/\b(\d{1,2})[- ]?(seater|seats?|people|persons|chairs)\b/) || s.match(/\bfor (\d{1,2})\b/); return m ? Number(m[1]) : 0; };
  String(text || '').toLowerCase().split(/[.\n;!?]+|,\s*(?=(?:and |but )?(?:in|for|the|my|a)\b)/).map((s) => s.trim()).filter(Boolean).forEach((s) => {
    const room = (ROOM_WORDS.find(([, re]) => re.test(s)) || [null])[0];
    const found = [];
    STYLE_WORDS.forEach(([id, re]) => { if (re.test(s)) found.push({ key: 'style', value: id, label: STYLES[id].label }); });
    const neg = /\b(no|not|avoid|without|hate|dislike)\b/;
    Object.entries(COLOURS).forEach(([w, hex]) => {
      const re = new RegExp(`\\b${w}\\b`);
      if (!re.test(s)) return;
      const before = s.slice(0, s.search(re));
      if (neg.test(before.split(/\b(and|but|,)\b/).pop() || '')) found.push({ key: 'avoid', value: hex, label: `Avoid ${w}` });
      else found.push({ key: 'colour', value: hex, label: `${w[0].toUpperCase()}${w.slice(1)} accents` });
    });
    RULES.forEach(([re, key, label]) => {
      if (!re.test(s)) return;
      if (key === 'plants' && found.some((f) => f.key === 'noPlants')) return;
      if (key === 'tv' && found.some((f) => f.key === 'noTv')) return;
      if (key === 'light' && found.some((f) => f.key === 'colour' && f.label.startsWith('White'))) return;
      found.push({ key, label });
    });
    const n = seats(s);
    if (n >= 2 && n <= 12 && /\b(dining|table|seat|eat)/.test(s)) found.push({ key: 'seats', value: n, label: `Dining for ${n}` });
    if (!found.length) { unread.push(s); return; }
    found.forEach((f) => intents.push({ ...f, room }));
  });
  return { intents, unread };
}

/* ---------- photo reading (colour and light, not object recognition) ---------- */
export function analysePhoto(img) {
  const S = 96;
  const c = document.createElement('canvas');
  const k = S / Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height);
  c.width = Math.max(1, Math.round((img.naturalWidth || img.width) * k));
  c.height = Math.max(1, Math.round((img.naturalHeight || img.height) * k));
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0, c.width, c.height);
  const d = g.getImageData(0, 0, c.width, c.height).data;
  const px = [];
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 200) px.push([d[i] / 255, d[i + 1] / 255, d[i + 2] / 255]);
  if (!px.length) return null;
  // k-means, k = 6, seeded from luminance quantiles
  const K = 6;
  const sorted = px.slice().sort((a, b) => (a[0] + a[1] + a[2]) - (b[0] + b[1] + b[2]));
  let cent = Array.from({ length: K }, (_, i) => sorted[Math.floor(((i + 0.5) / K) * sorted.length)].slice());
  const lab = new Int32Array(px.length);
  for (let it = 0; it < 10; it++) {
    const sum = cent.map(() => [0, 0, 0, 0]);
    px.forEach((p, i) => {
      let best = 0, bd = 9;
      cent.forEach((q, j) => { const dd = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2; if (dd < bd) { bd = dd; best = j; } });
      lab[i] = best; const s = sum[best]; s[0] += p[0]; s[1] += p[1]; s[2] += p[2]; s[3]++;
    });
    cent = sum.map((s, j) => (s[3] ? [s[0] / s[3], s[1] / s[3], s[2] / s[3]] : cent[j]));
  }
  const counts = new Array(K).fill(0);
  lab.forEach((l) => counts[l]++);
  const palette = cent.map((q, j) => ({ hex: rgbToHex(q), share: counts[j] / px.length })).filter((p) => p.share > 0.02).sort((a, b) => b.share - a.share);
  let L = 0, warm = 0, S2 = 0;
  px.forEach(([r, gg, b]) => { L += 0.2126 * r + 0.7152 * gg + 0.0722 * b; warm += r - b; const mx = Math.max(r, gg, b), mn = Math.min(r, gg, b); S2 += mx ? (mx - mn) / mx : 0; });
  L /= px.length; warm /= px.length; S2 /= px.length;
  const light = L > 0.62 ? 'bright' : L > 0.4 ? 'medium' : 'dim';
  const mood = S2 > 0.38 ? 'bold' : warm > 0.06 ? 'warm' : warm < -0.02 ? 'cool' : 'neutral';
  const statement = palette.slice().sort((a, b) => sat(b.hex) * Math.sqrt(b.share) - sat(a.hex) * Math.sqrt(a.share))[0];
  return {
    palette, brightness: L, warmth: warm, saturation: S2, light, mood,
    statement: statement && sat(statement.hex) > 0.25 ? statement.hex : null,
    summary: `${light === 'bright' ? 'A bright, well-lit room' : light === 'medium' ? 'A room with moderate light' : 'A dim room'} with ${mood === 'bold' ? 'strong, saturated colours' : `${mood} tones`}.`
  };
}

/* ---------- style choice ---------- */
function scoreStyles(ctx) {
  const { prefs, carpet, rooms, photo } = ctx;
  const s = Object.fromEntries(Object.keys(STYLES).map((k) => [k, 1]));
  const add = (keys, v) => keys.forEach((k) => { s[k] += v; });
  Object.entries(STYLES).forEach(([k, st]) => { if (st.tones.includes(prefs.mood)) s[k] += 1.6; });
  if (carpet < 70) add(['scandi', 'japandi', 'minimal'], 1);
  if (carpet > 130) add(['classic', 'indian'], 1);
  if (rooms > 7) add(['indian', 'classic'], 0.4);
  const h = prefs.household;
  if (h.has('kids')) add(['scandi', 'minimal'], 0.8);
  if (h.has('pets')) add(['industrial', 'minimal'], 0.7);
  if (h.has('elderly')) add(['classic', 'japandi', 'indian'], 0.6);
  if (h.has('guests')) add(['midcentury', 'indian', 'classic'], 0.6);
  if (prefs.budget === 'premium') add(['classic', 'japandi'], 0.7);
  if (prefs.budget === 'economy') add(['scandi', 'minimal', 'industrial'], 0.7);
  if (prefs.vastu) add(['indian'], 0.6);
  if (photo) {
    Object.entries(STYLES).forEach(([k, st]) => {
      const close = Math.min(...st.palettes.flatMap((p) => photo.palette.slice(0, 3).map((q) => dist(q.hex, p.wall) + dist(q.hex, p.wood) * 0.5)));
      s[k] += Math.max(0, 1.2 - close * 2);
    });
  }
  return Object.entries(s).sort((a, b) => b[1] - a[1]);
}

/* ---------- orientation (Vastu notes) ---------- */
const SIDES = ['N', 'E', 'S', 'W'];
const NORTH_IDX = { up: 0, right: 1, down: 2, left: 3 };
export const compassOf = (planSide, north) => SIDES[(SIDES.indexOf(planSide) - NORTH_IDX[north] + 4) % 4];
const planSideOf = (compass, north) => SIDES[(SIDES.indexOf(compass) + NORTH_IDX[north]) % 4];
const COMPASS_NAME = { N: 'north', E: 'east', S: 'south', W: 'west', NE: 'north-east', NW: 'north-west', SE: 'south-east', SW: 'south-west', C: 'centre' };
function zoneOf(r, A, north) {
  const bx = (A.bbox.x0 + A.bbox.x1) / 2, by = (A.bbox.y0 + A.bbox.y1) / 2;
  const dx = (r.lx - bx) / Math.max(1, (A.bbox.x1 - A.bbox.x0) / 2), dy = (r.ly - by) / Math.max(1, (A.bbox.y1 - A.bbox.y0) / 2);
  const plan = (Math.abs(dy) > 0.3 ? (dy < 0 ? 'N' : 'S') : '') + (Math.abs(dx) > 0.3 ? (dx > 0 ? 'E' : 'W') : '');
  if (!plan) return 'C';
  return plan.split('').map((p) => compassOf(p, north)).sort((a, b) => 'NSEW'.indexOf(a) - 'NSEW'.indexOf(b)).join('');
}

/* ---------- the designer ---------- */
const BED = { K: { w: 1.8, label: 'King bed (1.8 × 1.95 m)', price: 'bedK' }, Q: { w: 1.5, label: 'Queen bed (1.5 × 1.95 m)', price: 'bedQ' }, D: { w: 1.35, label: 'Double bed (1.35 × 1.9 m)', price: 'bedD' }, S: { w: 0.95, label: 'Single bed (0.95 × 1.9 m)', price: 'bedS' } };
const fmtM = (v) => `${v.toFixed(1)} m`;

function intentsFor(all, type) {
  const set = new Map();
  all.forEach((f) => { if (!f.room || f.room === type) set.set(f.key, f); });
  return set;
}

/**
 * Design every room of the plan.
 * input: { analysis, roomTypes, prefs, intents, seed, locked: Map(i -> previous room design), roomStyles: Map(i -> style id) }
 */
export function designHome(input) {
  const { analysis: A, roomTypes, seed = 0 } = input;
  const prefs = { budget: 'mid', mood: 'neutral', style: 'auto', vastu: false, north: 'up', household: new Set(), ...input.prefs };
  const intents = input.intents || [];
  const global = intentsFor(intents.filter((f) => !f.room), null);
  if (global.has('economy')) prefs.budget = 'economy';
  if (global.has('premium')) prefs.budget = 'premium';
  if (global.has('vastu')) prefs.vastu = true;
  ['kids', 'pets', 'elderly', 'guests', 'wfh'].forEach((k) => { if (intents.some((f) => f.key === k)) prefs.household.add(k); });
  const carpet = A.rooms.reduce((s, r) => s + r.area, 0);
  const ranking = scoreStyles({ prefs, carpet, rooms: A.rooms.length, photo: input.photo });
  const rnd = seeded(1000 + seed * 7919);
  let style = prefs.style !== 'auto' ? prefs.style : null;
  const styleIntent = intents.find((f) => f.key === 'style' && !f.room);
  if (styleIntent) style = styleIntent.value;
  if (!style) style = ranking[Math.min(ranking.length - 1, seed % 3 === 0 ? 0 : Math.floor(rnd() * 3))][0];
  const paletteIdx = (seed + Math.floor(rnd() * 3)) % 3;

  // the smallest bedroom becomes the kids' room; the largest is the main bedroom
  const beds = A.rooms.map((r, i) => ({ r, i })).filter(({ i }) => roomTypes[i] === 'bedroom').sort((a, b) => b.r.area - a.r.area);
  const roles = {};
  if (beds.length) roles[beds[0].i] = 'main';
  if (prefs.household.has('kids') && beds.length > 1) roles[beds[beds.length - 1].i] = 'kids';
  if (prefs.household.has('elderly') && beds.length > 2) roles[beds[1].i] = 'parents';
  const wfhRoom = prefs.household.has('wfh') && !roomTypes.includes('study') ? (beds[1] || beds[0] || {}).i : -1;

  const rooms = A.rooms.map((r, i) => {
    const prev = input.locked && input.locked.get(i);
    if (prev) return prev;
    const type = roomTypes[i];
    const st = (input.roomStyles && input.roomStyles.get(i)) || (intents.find((f) => f.key === 'style' && f.room === type) || {}).value || style;
    return designRoom({
      i, r, type, A, style: st, paletteIdx: (paletteIdx + (st === style ? 0 : 1)) % 3, prefs,
      local: intentsFor(intents, type), role: roles[i] || null, wfh: i === wfhRoom, seed, zone: zoneOf(r, A, prefs.north)
    });
  });

  const total = rooms.reduce((s, d) => [s[0] + (d ? d.cost.low : 0), s[1] + (d ? d.cost.high : 0)], [0, 0]);
  return {
    style, styleLabel: STYLES[style].label, blurb: STYLES[style].blurb, palette: STYLES[style].palettes[paletteIdx], paletteName: STYLES[style].palettes[paletteIdx].name,
    alternatives: ranking.slice(0, 4).map(([k]) => k).filter((k) => k !== style).slice(0, 3),
    prefs: { ...prefs, household: [...prefs.household] }, rooms, total, carpet, seed
  };
}

/** Design one room. Also used on its own for a room photo (A = null). */
export function designRoom(o) {
  const { type, style, prefs, local, role } = o;
  if (type === 'empty') return null;
  const S = STYLES[style];
  const tier = BUDGETS[prefs.budget] ?? 1;
  const rnd = seeded(31 + (o.i || 0) * 131 + (o.seed || 0) * 977);
  const cell = o.A ? o.A.cell : 1;
  const w = o.dims ? o.dims[0] : o.r.rect.w * cell, d = o.dims ? o.dims[1] : o.r.rect.h * cell;
  const area = o.dims ? w * d : o.r.area;
  const minD = Math.min(w, d), maxD = Math.max(w, d);
  const H = prefs.height || 3;
  const has = (k) => local.has(k);
  const notes = [], items = [], checks = [];
  const item = (key, label, price, qty = 1) => items.push({ key, label, price: Math.round((PRICE[price] ?? price) * qty * BUDGET_MULT[tier]) });

  /* palette */
  const base = S.palettes[o.paletteIdx ?? 0];
  const p = { ...base };
  if (prefs.mood === 'warm') { p.wall = mix(p.wall, '#F3E4CF', 0.35); }
  if (prefs.mood === 'cool') { p.wall = mix(p.wall, '#E5ECEF', 0.4); }
  if (prefs.mood === 'bold') { p.accent = mix(p.accent, p.cushion, 0.15); }
  const colour = local.get('colour');
  if (colour) { p.accent = colour.value; p.cushion = colour.value; p.rug = mix(p.rug, colour.value, 0.3); p.art = mix(colour.value, '#FFFFFF', 0.2); }
  const avoid = [...local.values()].filter((f) => f.key === 'avoid').map((f) => f.value);
  if (avoid.length) {
    ['accent', 'cushion', 'fabric', 'art', 'rug'].forEach((k) => {
      if (avoid.some((a) => dist(a, p[k]) < 0.35)) p[k] = mix(p.wall, '#7D7A72', k === 'accent' ? 0.55 : 0.3);
    });
  }
  if (o.photoPalette) {   // keep the photo's colours: walls from the lightest large patch, accent from the statement colour
    const big = o.photoPalette.filter((c) => c.share > 0.06);
    const wall = big.slice().sort((a, b) => lum(b.hex) - lum(a.hex))[0];
    if (wall && lum(wall.hex) > 0.55) p.wall = mix(wall.hex, '#FFFFFF', 0.25);
    if (o.photoStatement) { p.accent = o.photoStatement; p.cushion = o.photoStatement; }
  }
  if (has('light')) { p.wall = mix(p.wall, '#FFFFFF', 0.45); p.rug = mix(p.rug, '#FFFFFF', 0.3); }
  const moody = has('moody');
  if (moody) p.accent = mix(p.accent, '#1E1E1E', 0.25);
  if (type === 'bedroom' && role !== 'kids') p.accent = moody ? p.accent : mix(p.accent, p.wall, 0.25);
  if (role === 'kids' && !colour) { p.accent = ['#7FA7C9', '#E3B65A', '#8FB98B', '#E39C86'][Math.floor(rnd() * 4)]; p.cushion = p.accent; }
  if (type === 'bath') { p.wall = mix(p.wall, '#FFFFFF', 0.3); }
  if (type === 'kitchen' && (S.traits.legs === 'tapered' || prefs.mood === 'bold')) p.cabinet = mix(p.accent, p.cabinet, 0.25);

  /* finishes */
  let floor = (type === 'bath' ? 'antiskid' : type === 'balcony' ? 'terrazzo' : type === 'store' || type === 'passage' ? null : S.floors[type]) || S.floors.living;
  if (prefs.household.has('pets') && ['wood', 'herringbone'].includes(floor) && type !== 'bedroom') { floor = 'vitrified'; notes.push('Pets: scratch-resistant vitrified tiles instead of wood here.'); }
  if (prefs.household.has('elderly') && floor === 'marble') { floor = 'vitrified'; notes.push('Seniors: matte, non-slip tiles instead of polished marble.'); }
  if (tier === 0 && floor === 'marble') floor = 'vitrified';
  if (type !== 'bath') {
    if (has('fWood')) floor = 'wood'; else if (has('fMarble')) floor = 'marble'; else if (has('fTerrazzo')) floor = 'terrazzo';
    else if (has('fCement')) floor = 'cement'; else if (has('fKota')) floor = 'kota'; else if (has('fTile')) floor = 'vitrified';
  }
  const F = FLOORS[floor];
  const floorLabel = F.budgetLabel ? F.budgetLabel[tier] : F.label;
  const floorTint = floor === 'wood' || floor === 'herringbone' ? mix(F.tint, p.wood, 0.5) : F.tint;
  let accentFinish = S.traits.accentFinish;
  if (has('slats')) accentFinish = 'slats';
  if (tier === 0 && accentFinish !== 'paint') accentFinish = 'paint';
  const wantsAccent = ['living', 'bedroom', 'dining'].includes(type) || (type === 'study' && prefs.mood === 'bold') || has('feature') || (type === 'kitchen' && moody);
  const accentWall = wantsAccent && type !== 'bath';
  const kelvin = moody ? 2700 : type === 'kitchen' || type === 'study' ? Math.max(S.traits.kelvin, 3500) : type === 'bath' ? 3500 : S.traits.kelvin;

  /* layout and furniture, sized to the room */
  const L = { rug: !has('noRug') && !prefs.household.has('elderly') && type !== 'bath' && type !== 'kitchen', plants: has('noPlants') ? 0 : Math.min(3, S.traits.plants + (has('plants') ? 1 : 0)), art: S.traits.decor + (has('art') ? 1 : 0), legs: S.traits.legs };
  if (prefs.household.has('elderly') && L.rug) L.rug = false;
  if (!L.rug && prefs.household.has('elderly')) notes.push('No loose rugs, to avoid tripping.');
  const storage = has('storage');
  const space = has('space');
  switch (type) {
    case 'bedroom': {
      let bed = minD >= 3.6 && area >= 13 ? 'K' : minD >= 3.0 ? 'Q' : minD >= 2.5 ? 'D' : 'S';
      if (role === 'kids') bed = minD >= 2.6 && !has('bedS') ? 'D' : 'S';
      if (has('bedK') && minD >= 3.2) bed = 'K'; else if (has('bedQ') && minD >= 2.8) bed = 'Q'; else if (has('bedS')) bed = 'S';
      if ((has('bedK') && bed !== 'K') || (has('bedQ') && bed !== 'Q' && bed !== 'K')) checks.push(`The room is ${fmtM(minD)} wide, too narrow for the bed you asked for with walking space around it — using a ${BED[bed].label.split(' (')[0].toLowerCase()}.`);
      L.bedW = BED[bed].w; L.headboard = S.traits.headboard;
      item('bed', BED[bed].label, BED[bed].price);
      const side = (minD - BED[bed].w) / 2;
      notes.push(`${BED[bed].label.split(' (')[0]}: leaves about ${fmtM(Math.max(0, side))} of walking space on each side in a ${fmtM(minD)}-wide room.`);
      L.sideTables = BED[bed].w > 1.2; item('sideTables', 'Bedside tables', 'sideTable', L.sideTables ? 2 : 1);
      const wl = Math.min(maxD - 0.6, storage ? 2.7 : 2.1);
      L.wardrobe = maxD - 2.05 >= 1.2 || storage; L.wardrobeLen = wl;
      if (L.wardrobe) item('wardrobe', `Wardrobe, ${wl.toFixed(1)} m${storage ? ' full height' : ''}`, 'wardrobeM', wl);
      L.desk = o.wfh || role === 'kids' || has('wfh');
      if (L.desk) { item('desk', role === 'kids' ? 'Study desk and chair' : 'Work desk and ergonomic chair', 'desk'); item('chair', '— chair', 'chair'); }
      if (role === 'parents') notes.push('Parents’ room: a firm, higher bed (55 cm seat height), grab-friendly side tables and night lights on the way to the bath.');
      if (role === 'kids') notes.push('Kids’ room: rounded corners, washable fabrics and a desk for homework; colours can be changed easily as they grow.');
      if (prefs.vastu && o.A) {
        notes.push('Vastu: headboard placed on the south or west wall where the room allows; sleep with the head to the south.');
      }
      break;
    }
    case 'living': {
      L.sofa = has('sofaL') && area >= 14 ? 'L' : S.traits.sofa === 'low' ? 'low' : area >= 18 && minD >= 3.4 && !space ? 'L' : area < 11 ? '2' : '3';
      const sofaLabel = { L: 'L-shaped sofa (2.4 + 1.6 m)', 3: '3-seater sofa (2.2 m)', 2: '2-seater sofa (1.6 m)', low: 'Low-slung sofa with floor cushions' }[L.sofa];
      item('sofa', sofaLabel, { L: 'sofaL', 3: 'sofa3', 2: 'sofa2', low: 'sofaLow' }[L.sofa]);
      L.armchairs = !space && minD >= 3.3; if (L.armchairs) item('armchairs', 'Pair of accent armchairs', 'armchair', 2);
      item('coffeeTable', S.traits.legs === 'tapered' ? 'Oval coffee table' : 'Coffee table', 'coffee');
      L.tv = !has('noTv'); if (L.tv) item('tv', has('tv') ? 'Media wall with TV unit' : 'TV unit', 'tv', has('tv') ? 1.5 : 1);
      L.shelf = has('books') || storage || S.traits.decor >= 2; if (L.shelf) item('shelf', 'Open bookshelf', 'shelf');
      L.pooja = has('pooja') || (S.traits.pooja && prefs.vastu); if (L.pooja) item('pooja', `Pooja unit${prefs.vastu ? ' (north-east corner)' : ''}`, 'pooja');
      L.diningSeats = local.get('seats')?.value || (prefs.household.has('guests') ? 6 : 4);
      if (prefs.household.has('guests')) notes.push('Entertaining: seating for 6–7 around the coffee table and a clear path to the dining area.');
      if (prefs.household.has('kids')) notes.push('Kids: performance fabric on the sofa and a rounded coffee table.');
      notes.push(`Sofa faces the ${L.tv ? 'TV wall' : 'room'}, about 2.5–3 m away — a comfortable viewing distance for a 55″ screen.`);
      break;
    }
    case 'dining': {
      const fit = area < 7 ? 4 : area < 11 ? 6 : 8;
      L.seats = Math.min(fit, local.get('seats')?.value || (prefs.household.has('guests') ? fit : Math.min(6, fit)));
      if ((local.get('seats')?.value || 0) > fit) checks.push(`A table for ${local.get('seats').value} needs about ${(local.get('seats').value * 0.6 + 1.6).toFixed(1)} m of length plus chair space; this room fits ${fit}.`);
      item('dining', `Dining table for ${L.seats}`, PRICE.diningTable[L.seats] || 48000); item('chairs', `${L.seats} dining chairs`, 'diningChair', L.seats);
      L.sideboard = maxD >= 3.4; if (L.sideboard) item('sideboard', 'Sideboard / crockery unit', 'sideboard');
      notes.push('Leave 0.9 m behind each chair so people can get up and walk past.');
      break;
    }
    case 'kitchen': {
      L.layout = minD < 2.1 ? 'galley' : minD < 2.5 ? 'parallel' : area >= 12 && minD >= 3.3 ? 'island' : storage && minD >= 2.6 ? 'u' : 'l';
      if (has('island') && minD >= 3.0) L.layout = 'island';
      else if (has('island')) checks.push(`An island needs a room at least 3 m wide (1 m aisles on both sides); this kitchen is ${fmtM(minD)}.`);
      const run = { galley: maxD, parallel: maxD * 2, l: maxD + minD - 0.6, u: maxD + (minD - 0.6) * 2, island: maxD + minD - 0.6 }[L.layout];
      const label = { galley: 'Galley (single-wall) kitchen', parallel: 'Parallel kitchen', l: 'L-shaped kitchen', u: 'U-shaped kitchen', island: 'L-shaped kitchen with island' }[L.layout];
      item('kitchen', `${label}, about ${run.toFixed(1)} m of counter`, 'kitchenM', run * 0.85);
      item('wallUnits', 'Wall cabinets', 'wallUnitM', run * 0.6);
      if (L.layout === 'island') item('island', 'Island with breakfast seating', 'island');
      L.tall = storage || maxD >= 3; if (L.tall) item('tall', 'Tall pantry / fridge unit', 'tall');
      notes.push(`${label}: chosen for a ${fmtM(w)} × ${fmtM(d)} room${L.layout === 'galley' ? ' — a single run keeps a 1 m aisle' : L.layout === 'parallel' ? ' — two runs facing each other with a 1–1.2 m aisle' : ''}. Keep the sink, hob and fridge within a few steps of each other (the work triangle).`);
      if (prefs.vastu) notes.push('Vastu: cook facing east; the hob ideally sits in the south-east part of the kitchen.');
      break;
    }
    case 'bath': {
      L.glass = tier >= 1;
      item('wc', 'Wall-hung WC', 'wc'); item('vanity', minD >= 1.6 ? 'Vanity with basin, 0.8 m' : 'Compact basin, 0.5 m', 'vanity');
      if (maxD >= 1.9) item('shower', L.glass ? 'Shower with glass partition' : 'Shower area with curtain', 'shower', L.glass ? 1.4 : 0.6);
      notes.push('Wet and dry zones separated; anti-skid floor tiles and a 1:60 slope to the drain.');
      if (prefs.household.has('elderly')) notes.push('Grab bars beside the WC and in the shower; a foldable shower seat.');
      break;
    }
    case 'study': {
      item('desk', 'Desk (1.3 m) and ergonomic chair', 'desk'); item('chair', '— chair', 'chair');
      L.shelf = true; item('shelf', 'Bookshelf, full height', 'shelf');
      L.reading = area >= 9; if (L.reading) item('reading', 'Reading chair', 'reading');
      notes.push('Desk faces the wall at right angles to the window, so daylight falls from the side without screen glare.');
      break;
    }
    case 'balcony': L.plants = Math.max(L.plants, 2); item('seating', 'Bistro table and two chairs', 'reading'); break;
    case 'store': item('storage', 'Adjustable shelving', 'storage'); break;
    default: break;
  }
  if (L.rug && !['bath', 'kitchen', 'store', 'passage'].includes(type)) item('rug', type === 'living' ? 'Large rug (2.4 × 1.7 m)' : 'Rug', 'rug', type === 'living' ? 1.3 : 1);
  if (L.plants && !['bath', 'store', 'passage'].includes(type)) item('plants', `${L.plants} indoor plant${L.plants > 1 ? 's' : ''}`, 'plant', L.plants);
  if (L.art && ['living', 'bedroom', 'dining', 'study'].includes(type)) item('art', L.art > 1 ? 'Gallery wall art' : 'Wall art', 'art', L.art);

  /* lighting */
  const lux = LUX[type] || [100, 200];
  const downlights = Math.max(1, Math.round(area / 3.2));
  const lighting = [
    `${type === 'living' || type === 'bedroom' ? 'Cove light plus ' : ''}${downlights} downlight${downlights > 1 ? 's' : ''} — ${lux[0]}–${lux[1]} lux`,
    { bedroom: 'Bedside reading lights', living: 'Floor lamp beside the sofa', kitchen: 'Under-cabinet strip over the counter', dining: 'Pendant over the table at 75 cm above it', bath: 'Mirror light', study: 'Adjustable desk lamp', balcony: 'Warm wall lights' }[type],
    accentWall ? (accentFinish === 'slats' ? 'Wall-washer along the slatted wall' : 'Picture lights over the art') : null
  ].filter(Boolean);

  /* cost */
  const wallArea = 2 * (w + d) * H * 0.85;
  let cost = items.reduce((s, it) => s + it.price, 0);
  cost += area * F.price[tier];
  cost += wallArea * PRICE.paintM2 * BUDGET_MULT[tier];
  if (accentWall && accentFinish !== 'paint') cost += Math.min(w, d) * H * (accentFinish === 'slats' ? PRICE.slatsM2 : PRICE.wainscotM2 * 0.4) * BUDGET_MULT[tier];
  cost += area * PRICE.lightM2 * BUDGET_MULT[tier];

  /* zone notes */
  if (prefs.vastu && o.zone) {
    const ideal = { kitchen: ['SE', 'NW'], bedroom: role === 'main' ? ['SW'] : ['S', 'W', 'NW'], living: ['N', 'E', 'NE'], bath: ['NW', 'W', 'S'], dining: ['W', 'E'], study: ['NE', 'E', 'N', 'W'] }[type];
    if (ideal && o.zone !== 'C') {
      const ok = ideal.some((z) => o.zone.includes(z) || z.includes(o.zone));
      notes.push(`Vastu: this ${ROOM_TYPES[type].toLowerCase()} is in the ${COMPASS_NAME[o.zone] || o.zone} of the house${ok ? ' — a preferred zone.' : `; Vastu prefers the ${ideal.map((z) => COMPASS_NAME[z]).join(' or ')}. Balance it with ${type === 'kitchen' ? 'the hob on the south-east side and light colours' : type === 'bedroom' ? 'the headboard on the south wall and earthy colours' : 'light colours and good daylight'}.`}`);
    }
  }

  return {
    i: o.i, type, name: ROOM_TYPES[type] || 'Room', role, area, w, d, style, styleLabel: S.label,
    palette: p, paletteName: base.name,
    floor: { key: floor, label: floorLabel, tex: F.tex, tint: floorTint },
    walls: { base: p.wall, accent: accentWall ? (accentFinish === 'slats' ? p.wood : p.accent) : null, finish: accentWall ? accentFinish : 'paint', skirting: mix(p.wood, '#3A332C', 0.3) },
    kelvin, lighting, layout: L, items, notes, checks,
    cost: { low: Math.round((cost * 0.85) / 1000) * 1000, high: Math.round((cost * 1.18) / 1000) * 1000 },
    prefer: prefs.vastu && type === 'bedroom' ? ['S', 'W'].map((c) => planSideOf(c, prefs.north)) : null
  };
}

/* ---------- top-down sketch of a room's furniture ---------- */
const ROLE_ORDER = ['rug', 'counter', 'cabinet', 'wood', 'upholstery', 'fabric', 'linen', 'accent', 'dark', 'metal', 'ceramic', 'steel', 'screen', 'glass', 'mirror', 'art', 'lamp'];
export function roleColour(role, p) {
  const base = role.split('@')[0];
  return { wood: p.wood, fabric: p.fabric, upholstery: p.fabric, accent: p.cushion, linen: p.linen, rug: p.rug, cabinet: p.cabinet, counter: p.counter, dark: p.metal, metal: p.metal, art: p.art,
    ceramic: '#F7F7F4', steel: '#B9BDB6', screen: '#2B2F2C', glass: '#BFD8D6', mirror: '#A9C3C0', lamp: '#FFF1D6' }[base] || '#C8C2B6';
}
/**
 * SVG plan of a room: walls, door gaps and the furniture boxes (from furnish.js).
 * room: { w, d, boxes: [[role, x0, x1, y0, y1, z0, z1]], plants: [{x,z,s}], doors: [{x,z}] } in room-local metres.
 */
export function sketchSvg(room, palette, { size = 240 } = {}) {
  const pad = 0.25, W = room.w + pad * 2, D = room.d + pad * 2;
  const k = size / Math.max(W, D);
  const sx = (x) => ((x + pad) * k).toFixed(1), sz = (z) => ((z + pad) * k).toFixed(1);
  const parts = [`<rect x="${sx(0)}" y="${sz(0)}" width="${(room.w * k).toFixed(1)}" height="${(room.d * k).toFixed(1)}" fill="${palette.floor || '#EFEBE3'}" stroke="#333B2F" stroke-width="3"/>`];
  (room.doors || []).forEach((dd) => parts.push(`<circle cx="${sx(dd.x)}" cy="${sz(dd.z)}" r="${(0.42 * k).toFixed(1)}" fill="${palette.floor || '#EFEBE3'}" stroke="#6E3511" stroke-dasharray="3 3"/>`));
  const boxes = room.boxes.slice().sort((a, b) => (ROLE_ORDER.indexOf(a[0].split('@')[0]) - ROLE_ORDER.indexOf(b[0].split('@')[0])) || a[4] - b[4]);
  boxes.forEach(([role, x0, x1, , y1, z0, z1]) => {
    if (role.startsWith('lamp') || role.startsWith('art') || role.startsWith('mirror')) return;
    if (y1 < 0.02 && !role.startsWith('rug')) return;
    parts.push(`<rect x="${sx(x0)}" y="${sz(z0)}" width="${Math.max(1, (x1 - x0) * k).toFixed(1)}" height="${Math.max(1, (z1 - z0) * k).toFixed(1)}" fill="${roleColour(role, palette)}" stroke="rgba(42,47,40,.35)" stroke-width="0.6"/>`);
  });
  (room.plants || []).forEach((pl) => parts.push(`<circle cx="${sx(pl.x)}" cy="${sz(pl.z)}" r="${(0.24 * pl.s * k).toFixed(1)}" fill="#6A795D" stroke="#fff" stroke-width="1"/>`));
  parts.push(`<text x="${sx(room.w / 2)}" y="${(D * k - 3).toFixed(1)}" text-anchor="middle" font-size="10" font-family="JetBrains Mono, monospace" fill="#596052">${room.w.toFixed(1)} × ${room.d.toFixed(1)} m</text>`);
  return `<svg viewBox="0 0 ${(W * k).toFixed(0)} ${(D * k).toFixed(0)}" width="100%" role="img" aria-label="Furniture layout, ${room.w.toFixed(1)} by ${room.d.toFixed(1)} metres" xmlns="http://www.w3.org/2000/svg">${parts.join('')}</svg>`;
}

/** Lay out a stand-alone room (used for photo redesigns): one door in the middle of the near wall. */
export function layoutStandalone(design, w, d, height = 3) {
  const out = new Collector();
  const doors = [{ x: w * 0.75, z: d }];
  furnishRoom(design.type, { x0: 0, x1: w, z0: 0, z1: d }, doors, { furniture: true, rugs: true, plants: true, lights: false, height, d: design.layout, tag: 0 }, out);
  const boxes = [];
  Object.entries(out.boxes).forEach(([role, list]) => list.forEach((b) => boxes.push([role, ...b])));
  return { w, d, boxes, plants: out.plants, doors, placed: [...(out.placed[0] || [])] };
}

export const formatINR = (v) => `₹${Math.round(v).toLocaleString('en-IN')}`;
export const formatINRShort = (v) => (v >= 1e7 ? `₹${(v / 1e7).toFixed(2)} Cr` : v >= 1e5 ? `₹${(v / 1e5).toFixed(1)} L` : formatINR(v));

/** Redesign one room from a photo: its colours and light steer the style and (optionally) the palette. */
export function designPhotoRoom({ photo, type, w, d, style = 'auto', keep = true, prefs = {}, brief = '', seed = 0 }) {
  const P = { budget: 'mid', mood: photo ? photo.mood : 'neutral', style: 'auto', vastu: false, north: 'up', household: new Set(), height: 3, ...prefs };
  if (!(P.household instanceof Set)) P.household = new Set(P.household || []);
  const parsed = parseFeedback(brief);
  const ranking = scoreStyles({ prefs: P, carpet: w * d * 6, rooms: 1, photo });
  const st = style !== 'auto' ? style : (parsed.intents.find((f) => f.key === 'style') || {}).value || ranking[seed % 3][0];
  const design = designRoom({
    i: 0, type, style: st, paletteIdx: seed % 3, prefs: P, local: intentsFor(parsed.intents.map((f) => ({ ...f, room: null })), type),
    role: null, dims: [w, d], seed, photoPalette: keep && photo ? photo.palette : null, photoStatement: keep && photo ? photo.statement : null
  });
  if (!design) return null;
  design.parsed = parsed;
  design.layoutPlan = layoutStandalone(design, w, d, P.height);
  return design;
}
