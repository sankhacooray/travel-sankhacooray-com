# travel-sankhacooray-com

Interactive travel map for [travel.sankhacooray.com](https://travel.sankhacooray.com) —
a colourable world map of the countries I've visited, shaded by how often
(deeper shade = more visits). Hover a country (or tap on mobile) to see the
name and visit count. A profile-circle button (top-right) signs me in to a
private **visa pack** served entirely by the Apps Script gate.

Single-file static site (plain HTML/CSS/JS, no build step), hosted on GitHub
Pages — same convention as the other `*-sankhacooray-com` sites.

## How it fits together

```
travel.sankhacooray.com (this repo)        travel-sankhacooray-com-gate (Apps Script)
  index.html  — map + login modal   ──POST──►  doPost action=login → signed token
  data.js     — baked visit counts             doPost page=visa+token → visa page
  config.js   — GATE_URL                        doGet ?action=mapdata → public JSON
        ▲                                              ▲ reads
        │ commit                                       │
  .github/workflows/bake.yml ◄── repository_dispatch ──┘ (Google Sheet onChange)
     fetch mapdata → write data.js → commit → Pages redeploys
```

- **Public, non-sensitive data** (country + visit count) is baked into
  [data.js](data.js) and committed. Trip details and documents never enter this
  repo — they're served only by the gate after login.

## Structure

| File | Purpose |
|------|---------|
| [index.html](index.html) | Map (jsVectorMap) + login modal, all CSS inline |
| [config.js](config.js) | `window.GATE_URL` — the Apps Script `/exec` URL (fill in after deploying the gate) |
| [data.js](data.js) | `window.TRAVEL_DATA` — baked visit counts (seed; auto-overwritten by the workflow) |
| [vendor/](vendor/) | Vendored jsVectorMap v1.6.0 (js + css + world map) |
| [.github/workflows/bake.yml](.github/workflows/bake.yml) | Rebakes `data.js` from the Sheet on `repository_dispatch` / manual run |
| [journeys.js](journeys.js) | `window.TRAVEL_JOURNEYS` — trips for the simulator (written by the editor / the bake) |
| [journeys/sim.js](journeys/sim.js), [sim.css](journeys/sim.css) | Trip simulator: globe flight replay + road-following ground legs |
| [journeys/editor.js](journeys/editor.js), [airports.js](journeys/airports.js) | Trip editor (after sign-in) and its IATA airport table |
| [dev_server.py](dev_server.py) | Local server: static files + saving `journeys.js` from the editor |
| `vendor/maplibre-gl.*` | Vendored MapLibre GL JS 5.24.2 (loaded only when the simulator opens) |
| `manifest.webmanifest`, `sw.js`, `icon*.png`, `og-image.png` | PWA + social-share assets |

## Local dev

```bash
python3 dev_server.py        # http://localhost:4480
```

`dev_server.py` serves the site on 127.0.0.1 and adds one write endpoint
(`PUT /api/journeys` → `journeys.js`), which is what unlocks the trip editor on
localhost without signing in. A plain `python3 -m http.server` still works for
viewing.

The map renders from baked `data.js`. On `localhost`, if `data.js` is absent it
falls back to fetching `GATE_URL?action=mapdata` live.

## Trip simulator ("Replay a trip")

The app-bar button opens a MapLibre globe (`#replay`, or `#replay/<trip id>` for
one trip). A trip is an ordered list of stops; each stop after the first says
how you got there:

```js
{ id, title, start: "YYYY-MM", stops: [
  { kind: "airport", code: "SIN", name, sub, lat, lon },
  { kind: "airport", code: "CMB", name, sub, lat, lon, leg: { mode: "flight", no: "UL309" } },
  { kind: "stay", name, sub, lat, lon, note, leg: { mode: "taxi", path: "<encoded polyline>", km, min } }
] }
```

- **Flights** follow the great circle on the globe over satellite imagery, with
  an in-flight readout (distance and time left, altitude, speed — estimates from
  the distance, not flight data).
- **Ground legs** (`taxi`, `bus`, `walk`) follow the road route stored in
  `leg.path`; `train` and `ferry` draw a straight line. The street map takes over
  from the imagery as the camera comes down.
- **Editing**: the pencil shows when signed in (avatar button) or on localhost
  with `dev_server.py`. Search adds airports (by IATA code or city) and places;
  clicking the map pins a place; pins can be dragged. Routes are fetched once in
  the editor and saved with the trip, so visitors never call a routing service.
- **Saving**: on localhost it rewrites `journeys.js`; signed in, it also posts to
  the gate (`journeys.save`), which stores the trips in the sheet's **Journeys**
  tab and fires the rebake that commits `journeys.js`. Once that tab exists the
  sheet is the source of truth and the bake overwrites `journeys.js`.
- Everything in `journeys.js` is **public** (names, coordinates, notes). Don't
  pin a home address.

Services used, all free and keyless: [OpenFreeMap](https://openfreemap.org)
vector tiles, [Sentinel-2 cloudless](https://s2maps.eu) imagery by EOX (2016,
CC BY 4.0), and in the editor only: [Photon](https://photon.komoot.io) search
and the public [OSRM](https://project-osrm.org) routers. Airports are from
[OurAirports](https://ourairports.com/data/) (public domain).

## Setup checklist (one-time)

1. **Deploy the gate** ([travel-sankhacooray-com-gate](../travel-sankhacooray-com-gate)) and copy its `/exec` URL.
2. Put that URL in [config.js](config.js) → `window.GATE_URL`, commit.
3. Repo **Settings → Pages**: deploy from `main`.
4. Repo **Settings → Secrets and variables → Actions → Variables**: add
   `GATE_URL` = the same `/exec` URL (used by `bake.yml`).
5. Cloudflare (`sankhacooray.com` zone): add a `travel` CNAME pointing at GitHub Pages.
6. In the gate, run `installTrigger()` once so sheet edits auto-rebake.

## Rebuilding the map data

- **Automatic**: edit the Google Sheet → Apps Script `onChange` trigger fires a
  GitHub `repository_dispatch` (`bake-travel`) → workflow rewrites `data.js`.
- **Manual**: Actions → *Bake travel data* → *Run workflow*.

## Credits

Map rendering by [jsVectorMap](https://github.com/themustafaomar/jsvectormap) and
[MapLibre GL JS](https://maplibre.org) (both vendored).
