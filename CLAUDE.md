# travel.sankhacooray.com

Static site on GitHub Pages from `main` (deploy = `git push`); see README.md. Bump `VERSION` in `sw.js` whenever a cached asset changes.

## Lighthouse
<!-- lighthouse-optimized: 2026-10-31 -->
- Baseline mobile: performance 100 · accessibility 95 · best-practices 100 · SEO 100.
- Fixed: LCP avatar now a 96px WebP (4 KB vs 133 KB JPG) with width/height + `fetchpriority=high`; nus-isb thumb served as WebP with srcset; timeline year buttons min-height 24px (tap targets); removed hover translateY on the avatar.
- Left: vendored jsVectorMap CSS (2 KB render-blocking) and its non-passive listeners (vendor code); cache TTLs (GitHub Pages can't set headers); shared scripts/gtag handled centrally.

## Trip simulator
- Run locally with `python3 dev_server.py` (port 4480); it also unlocks the trip editor on localhost. The service worker is not registered on localhost.
- MapLibre, `journeys.js` and `journeys/*` load only when "Replay a trip" is opened, so the landing page stays light. Bump `SIM_V` in `index.html` when `journeys/sim.js` or `sim.css` changes.
- On localhost the trip list also shows trips built from the private flights db (`../travel-sankhacooray-com-db/flights.json`) through `GET /api/db/journeys` in `dev_server.py`; they carry `db: true` and a "Flight log" chip. They are never written to `journeys.js` on their own: a db trip becomes public only when it is opened in the editor and saved. Home airport for grouping is `TRAVEL_HOME` (default SIN). Between flights it adds hotel stays (`stays.json`), photo places (`places.json`, at least 3 photos, 4 per day) and uses ride receipts (`ground.json`) to decide how a leg was travelled; these legs have no road path until the trip is saved in the editor.
- Test hooks: `TravelSim.seek(seconds)`, `TravelSim.state`, deep link `#replay/<id>`.
