# .PLN architects — portfolio and practice dashboard

- **Portfolio** — the original static site (HTML/CSS/JS, Three.js) in `public/`, served at `/`.
- **Plan to 3D** — `public/plan-to-3d.html`, an in-browser floor-plan-to-3D tool.
- **Practice dashboard** — `/dashboard`, a private Next.js app for clients, projects, agreements and
  payments, with shareable agreements at `/agreement/[token]`. See **[docs/dashboard.md](docs/dashboard.md)**.

## Run locally

```bash
npm install
cp .env.example .env.local     # set NEXT_PUBLIC_DASHBOARD_PASSCODE
npm run dev                    # portfolio: http://localhost:3000  ·  dashboard: /dashboard
npm run check                  # lint + type-check + unit tests + production build
```

## Deploy

Deploy as a Next.js app (Vercel or Netlify, no extra configuration). Set the environment variable
`NEXT_PUBLIC_DASHBOARD_PASSCODE`. (The site is no longer a plain static folder: the public agreement
route accepts any share token.)

## Editing the portfolio

- `public/js/projects.js` — project list, photo captions and contact details.
- `public/assets/img/` — photographs.
- `public/index.html`, `public/css/style.css` — page copy and styling.
- `public/js/scene.js` — the 3D study model on the home page.
- Plan to 3D: `public/plan-to-3d.html`, `public/js/plan-tool.js`, `public/css/tool.css`, and the engine in
  `public/js/plan/` (`analyse.js`, `linework.js`, `furnish.js`, `viewer.js`, `walk.js` for the eye-level walkthrough, `sample.js`).
- Interior designer (the **Interior** tab of Plan to 3D): `public/js/plan/interior.js` is the design engine —
  styles and palettes (`STYLES`), floor finishes (`FLOORS`), prices (`PRICE`, in INR at mid-range), the wish
  parser (`parseFeedback` keyword rules) and room sizing rules (`designRoom`). `interior-ui.js` is the tab.
  It is rule-based and runs entirely in the browser; room photos are read for colour and light only.
- Detailed 3D models: `public/js/plan/models.js` builds every furniture piece (beds, sofas, wardrobes,
  kitchen runs with sink and hob, WC, vanity, …), plants, lamps, curtains and the site (trees, hedges, car,
  gate, bollards, people) procedurally from three.js primitives — no downloaded assets. `furnish.js` records
  each placed piece as an item (kind, position, size, rotation); `viewer.js` swaps its blocks for the model
  and merges parts per material. **View → Graphics: High** adds physically based materials, a studio
  environment light and ambient occlusion (three.js `GTAOPass`, vendored in `public/vendor/addons/`); it
  turns ambient occlusion off by itself on devices that cannot keep up. **Furniture & site: Simple blocks**
  brings back the plain massing.
- **Graphics: Ultra** (default on desktop) uses `public/js/plan/realism.js`: physically based materials per
  surface family (fabric sheen, lacquer and stone clearcoat, brushed metal, glass with transmission), relief
  (normal/roughness) maps generated procedurally or derived from the floor/wall textures, daylight from a
  physical sky (`Sky` addon) baked to an environment map, 4K sun shadows, bloom and a light grade. In the
  walkthrough every outside window also casts soft daylight into the room (area lights).
- **Render** (view toolbar) makes a photo-real, path-traced image of the current view — outside or inside a
  room — with `three-gpu-pathtracer` 0.0.23 and `three-mesh-bvh` 0.8.3 (MIT, vendored in `public/vendor/`,
  mapped in the page's import map). It refines over a minute or two; **Save image** downloads it at any time.
- **Projects** (`public/js/plan/project.js`): everything about a plan — the image, every setting, room types,
  doors/windows switched by hand and the interior brief — is one object. It is kept automatically in this
  browser's recent list (IndexedDB, last 12, shown on the start screen), saved and opened as a `.archfolio`
  file, or packed into a **Share link**: the project deflated into the link's `#fragment`, so it never reaches a
  server. Plans too large for a link (about 120 KB packed) are sent as the file instead.

## Dashboard code

`app/dashboard/**`, `app/agreement/[token]`, `components/**`, `lib/{schemas,repositories,storage,sharing,logic,format,hooks}`,
sample data in `data/seed/` (fake data only — never commit real client data; `data/real/` is git-ignored).
