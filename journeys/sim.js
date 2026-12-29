/* Trip simulator for travel.sankhacooray.com
 *
 * Replays a journey on a MapLibre globe: flights follow the great circle with an
 * in-flight style readout, ground legs follow the stored road route with a
 * top-down vehicle. Lazy-loaded from index.html (window.TravelSim.open()).
 *
 * Data: window.TRAVEL_JOURNEYS (journeys.js)
 *   journey = { id, title, start:"YYYY-MM", stops:[stop] }
 *   stop    = { kind:"airport"|"stay"|"place", name, sub, code?, cc?, lat, lon, note?,
 *               leg?: { mode, no?, path?, km?, min? } }   // leg = how you got here
 *   leg.mode = flight | taxi | train | bus | walk | ferry ; leg.path = encoded polyline (1e5)
 */
(function () {
  "use strict";

  var GATE_URL = (window.GATE_URL || "").trim();
  var isLocal = ["localhost", "127.0.0.1"].indexOf(location.hostname) !== -1;
  var STYLE = {
    light: "https://tiles.openfreemap.org/styles/positron",
    dark: "https://tiles.openfreemap.org/styles/dark"
  };
  var SAT_TILES = "https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg";
  var SAT_ATTR = '<a href="https://s2maps.eu" target="_blank" rel="noopener">Sentinel-2 cloudless</a> by EOX (contains modified Copernicus Sentinel data 2016)';

  // ---------------------------------------------------------------- icons
  function svg(body, vb, fill) {
    return '<svg viewBox="' + (vb || "0 0 24 24") + '" width="18" height="18" aria-hidden="true" ' +
      (fill ? 'fill="currentColor"' : 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"') +
      ">" + body + "</svg>";
  }
  var PLANE_PATH = "M12 2c.7 0 1.2.9 1.2 2.2v4.9l8 4.6v2l-8-2.4v4.4l2.3 1.7V21L12 20l-3.5 1v-1.6l2.3-1.7v-4.4l-8 2.4v-2l8-4.6V4.2C10.8 2.9 11.3 2 12 2z";
  var ICON = {
    back: svg('<path d="M15 18l-6-6 6-6"/>'),
    close: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
    play: svg('<path d="M7 4.5v15l12.5-7.5z"/>', null, true),
    pause: svg('<path d="M6.5 4.5h4v15h-4zM13.5 4.5h4v15h-4z"/>', null, true),
    replay: svg('<path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/>'),
    edit: svg('<path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/>'),
    list: svg('<path d="M8 6h12M8 12h12M8 18h12"/><path d="M4 6h.01M4 12h.01M4 18h.01"/>'),
    info: svg('<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5h.01"/>'),
    target: svg('<circle cx="12" cy="12" r="7"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>'),
    sun: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'),
    moon: svg('<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>'),
    plus: svg('<path d="M12 5v14M5 12h14"/>'),
    trash: svg('<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>'),
    up: svg('<path d="M6 15l6-6 6 6"/>'),
    down: svg('<path d="M6 9l6 6 6-6"/>'),
    search: svg('<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4-4"/>'),
    check: svg('<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
    flight: svg('<path d="' + PLANE_PATH + '"/>', null, true),
    airport: svg('<path d="' + PLANE_PATH + '"/>', null, true),
    stay: svg('<path d="M3 18V7M3 14h18v4M21 14v-2a3 3 0 0 0-3-3h-7v5"/><circle cx="7" cy="11" r="1.6"/>'),
    place: svg('<path d="M12 21s7-6.2 7-11.5A7 7 0 0 0 5 9.500C5 14.800 12 21 12 21z"/><circle cx="12" cy="9.500" r="2.4"/>'),
    taxi: svg('<path d="M5 16v2M19 16v2M3.500 16h17v-4l-2-5h-13l-2 5v4z"/><path d="M9.500 7l.7-2.500h3.600l.7 2.500M7 12.500h.01M17 12.500h.01"/>'),
    train: svg('<rect x="6" y="3" width="12" height="14" rx="3"/><path d="M6 11h12M9.500 14h.01M14.500 14h.01M8 21l2-4M16 21l-2-4"/>'),
    bus: svg('<rect x="4" y="4" width="16" height="13" rx="2.500"/><path d="M4 11h16M8 17v2.500M16 17v2.500M8 14h.01M16 14h.01"/>'),
    walk: svg('<circle cx="13" cy="4.500" r="1.700"/><path d="M9 21l2.500-6-2-2.500 1.500-5 3 2.500 3 1M11 7.500L7.500 9.500 7 13M14 15.500l2 5.500"/>'),
    ferry: svg('<path d="M3 17l2 3h14l2-3-9-3-9 3zM6 15.500V9h12v6.500M10 9V5h4v4"/>')
  };
  var MODES = ["flight", "taxi", "train", "bus", "walk", "ferry"];
  var MODE_LABEL = { flight: "Flight", taxi: "Taxi", train: "Train", bus: "Bus", walk: "Walk", ferry: "Ferry" };
  var KIND_LABEL = { airport: "Airport", stay: "Stay", place: "Place" };
  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  // Top-down vehicles, nose pointing north; rotated by the marker.
  function vehicleSvg(mode) {
    if (mode === "flight") {
      return '<svg class="ts-plane" viewBox="0 0 24 24" width="46" height="46"><path d="' + PLANE_PATH + '" fill="#fff" stroke="#0b1220" stroke-width=".8" stroke-linejoin="round"/></svg>';
    }
    if (mode === "walk") return '<span class="ts-walker"></span>';
    if (mode === "ferry") {
      return '<svg viewBox="0 0 24 44" width="20" height="36"><path d="M12 2c5 6 8 12 8 20v16a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4V22c0-8 3-14 8-20z" fill="#fff" stroke="#0b1220" stroke-width="1.500"/><rect x="8" y="20" width="8" height="12" rx="2" fill="#3a5fd0"/></svg>';
    }
    var long = mode === "bus" || mode === "train";
    var body = mode === "taxi" ? "#f5c518" : mode === "bus" ? "#3a5fd0" : mode === "train" ? "#0b8f68" : "#fff";
    var h = long ? 56 : 40;
    return '<svg viewBox="0 0 24 ' + h + '" width="' + (long ? 20 : 25) + '" height="' + (long ? 47 : 42) + '">' +
      '<rect x="3" y="2" width="18" height="' + (h - 4) + '" rx="' + (long ? 4 : 7) + '" fill="' + body + '" stroke="#0b1220" stroke-width="1.500"/>' +
      '<rect x="5.500" y="' + (long ? 5 : 9) + '" width="13" height="' + (long ? 5 : 8) + '" rx="2" fill="#0b1220" opacity=".78"/>' +
      '<rect x="5.500" y="' + (h - (long ? 9 : 14)) + '" width="13" height="' + (long ? 4 : 6) + '" rx="2" fill="#0b1220" opacity=".6"/>' +
      (mode === "taxi" ? '<rect x="8.500" y="19" width="7" height="4" rx="1" fill="#0b1220"/>' : "") +
      "</svg>";
  }

  // ---------------------------------------------------------------- geo
  var R_KM = 6371.0088, D2R = Math.PI / 180, R2D = 180 / Math.PI;
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function smooth(a, b, x) { var t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }
  function hav(a, b) { // [lon,lat] km
    var p1 = a[1] * D2R, p2 = b[1] * D2R, dl = (b[0] - a[0]) * D2R, dp = p2 - p1;
    var h = Math.sin(dp / 2) * Math.sin(dp / 2) + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) * Math.sin(dl / 2);
    return 2 * R_KM * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  function bearing(a, b) {
    var p1 = a[1] * D2R, p2 = b[1] * D2R, dl = (b[0] - a[0]) * D2R;
    var y = Math.sin(dl) * Math.cos(p2), x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    return (Math.atan2(y, x) * R2D + 360) % 360;
  }
  function greatCircle(a, b, n) {
    var p1 = a[1] * D2R, l1 = a[0] * D2R, p2 = b[1] * D2R, l2 = b[0] * D2R;
    var d = hav(a, b) / R_KM, out = [];
    if (d < 1e-9) return [a.slice(), b.slice()];
    for (var i = 0; i <= n; i++) {
      var f = i / n, A = Math.sin((1 - f) * d) / Math.sin(d), B = Math.sin(f * d) / Math.sin(d);
      var x = A * Math.cos(p1) * Math.cos(l1) + B * Math.cos(p2) * Math.cos(l2);
      var y = A * Math.cos(p1) * Math.sin(l1) + B * Math.cos(p2) * Math.sin(l2);
      var z = A * Math.sin(p1) + B * Math.sin(p2);
      out.push([Math.atan2(y, x) * R2D, Math.atan2(z, Math.sqrt(x * x + y * y)) * R2D]);
    }
    for (var k = 1; k < out.length; k++) { // unwrap across the antimeridian
      while (out[k][0] - out[k - 1][0] > 180) out[k][0] -= 360;
      while (out[k][0] - out[k - 1][0] < -180) out[k][0] += 360;
    }
    return out;
  }
  function decodePolyline(str) {
    var i = 0, lat = 0, lon = 0, out = [];
    while (i < str.length) {
      var res = 0, shift = 0, b;
      do { b = str.charCodeAt(i++) - 63; res |= (b & 31) << shift; shift += 5; } while (b >= 32);
      lat += (res & 1) ? ~(res >> 1) : (res >> 1);
      res = 0; shift = 0;
      do { b = str.charCodeAt(i++) - 63; res |= (b & 31) << shift; shift += 5; } while (b >= 32);
      lon += (res & 1) ? ~(res >> 1) : (res >> 1);
      out.push([lon / 1e5, lat / 1e5]);
    }
    return out;
  }
  function encodePolyline(pts) {
    var out = "", pl = 0, po = 0;
    function enc(v) {
      v = v < 0 ? ~(v << 1) : (v << 1);
      while (v >= 32) { out += String.fromCharCode((32 | (v & 31)) + 63); v >>= 5; }
      out += String.fromCharCode(v + 63);
    }
    pts.forEach(function (p) {
      var la = Math.round(p[1] * 1e5), lo = Math.round(p[0] * 1e5);
      enc(la - pl); enc(lo - po); pl = la; po = lo;
    });
    return out;
  }
  function mkLine(pts) {
    var cum = [0];
    for (var i = 1; i < pts.length; i++) cum.push(cum[i - 1] + hav(pts[i - 1], pts[i]));
    return { pts: pts, cum: cum, total: cum[cum.length - 1] };
  }
  // Uniform resample + running integral, so the camera can follow a moving
  // average of the route (sharp turns and U-turns barely move the view).
  function addSmoothing(line) {
    var n = Math.round(clamp(line.total / 0.03, 40, 4000)), u = [], I = [[0, 0]];
    for (var i = 0; i <= n; i++) u.push(pointAt(line, i / n).pos);
    for (var k = 0; k < n; k++) I.push([I[k][0] + (u[k][0] + u[k + 1][0]) / 2, I[k][1] + (u[k][1] + u[k + 1][1]) / 2]);
    line.u = u; line.I = I; line.n = n;
  }
  function integralAt(line, x) {
    var i = Math.min(line.n - 1, Math.floor(x)), f = x - i, a = line.u[i], b = line.u[i + 1];
    return [line.I[i][0] + f * (a[0] + (a[0] + (b[0] - a[0]) * f)) / 2, line.I[i][1] + f * (a[1] + (a[1] + (b[1] - a[1]) * f)) / 2];
  }
  // Mean position over the stretch [d - w, d + w] km (window shrinks to nothing at the ends).
  function smoothAt(line, d, w) {
    w = Math.min(w, d, line.total - d);
    if (!line.u || w < 0.01) return pointAt(line, d / Math.max(line.total, 1e-9)).pos;
    var x0 = (d - w) / line.total * line.n, x1 = (d + w) / line.total * line.n;
    var A = integralAt(line, x0), B = integralAt(line, x1);
    return [(B[0] - A[0]) / (x1 - x0), (B[1] - A[1]) / (x1 - x0)];
  }
  function pointAt(line, f) {
    var d = clamp(f, 0, 1) * line.total, cum = line.cum, lo = 0, hi = cum.length - 1;
    while (hi - lo > 1) { var mid = (lo + hi) >> 1; if (cum[mid] <= d) lo = mid; else hi = mid; }
    var a = line.pts[lo], b = line.pts[hi] || a, seg = cum[hi] - cum[lo];
    var t = seg > 0 ? (d - cum[lo]) / seg : 0;
    return { pos: [lerp(a[0], b[0], t), lerp(a[1], b[1], t)], brg: seg > 0 ? bearing(a, b) : null, idx: lo };
  }
  function partial(line, f) {
    var p = pointAt(line, f), out = line.pts.slice(0, p.idx + 1);
    out.push(p.pos);
    return out.length > 1 ? out : [p.pos, p.pos];
  }
  function ll(s) { return [s.lon, s.lat]; }
  function legMode(prev, s) {
    if (s.leg && MODES.indexOf(s.leg.mode) !== -1) return s.leg.mode;
    return prev.kind === "airport" && s.kind === "airport" ? "flight" : "taxi";
  }

  // ---------------------------------------------------------------- timeline
  function buildTimeline(j) {
    var segs = [], t = 0, stops = (j && j.stops) || [];
    stops.forEach(function (s, i) {
      if (i > 0) {
        var prev = stops[i - 1], mode = legMode(prev, s), pts;
        if (mode !== "flight" && s.leg && s.leg.path) {
          try { pts = decodePolyline(s.leg.path); } catch (e) { pts = null; }
          if (pts && pts.length > 1) { pts.unshift(ll(prev)); pts.push(ll(s)); } else pts = null;
        }
        if (!pts) pts = greatCircle(ll(prev), ll(s), mode === "flight" ? 160 : 24);
        var line = mkLine(pts), km = line.total;
        if (mode !== "flight") addSmoothing(line);
        var dur = mode === "flight" ? clamp(16 + km / 200, 20, 60) : clamp(10 + km * 0.9, 12, 55);
        segs.push({ type: "move", mode: mode, from: prev, to: s, leg: s.leg || {}, line: line, km: km, dur: dur, t0: t, i: i });
        t += dur;
      }
      var dwell = i === 0 ? 1.6 : (i === stops.length - 1 ? 3 : (s.kind === "airport" ? 5 : 4.2));
      segs.push({ type: "dwell", stop: s, i: i, dur: dwell, t0: t });
      t += dwell;
    });
    segs.forEach(function (sg, k) { sg.k = k; });
    return { segs: segs, total: t };
  }
  var playSeq = 0, warmSeq = 0;
  function easeMove(u) { return 0.5 - 0.5 * Math.cos(Math.PI * clamp(u, 0, 1)); }

  // ---------------------------------------------------------------- state
  var root, mapEl, map, pane, paneBody, hud, card, loaded = false;
  var journeys = [], current = null, tl = null, t = 0, playing = false, speed = 1, follow = true, flying = false;
  var lastTs = 0, raf = 0, vehicle = null, vehicleMode = "", stopMarkers = [], view = "list", editing = false;
  var listeners = {};
  var el = {};

  function h(tag, cls, html) { var e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
  function txt(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; e.textContent = text == null ? "" : text; return e; }
  function iconBtn(icon, label, cls) {
    var b = h("button", "ts-ic" + (cls ? " " + cls : ""), ICON[icon]);
    b.type = "button"; b.title = label; b.setAttribute("aria-label", label);
    return b;
  }
  function theme() {
    var a = document.documentElement.getAttribute("data-theme");
    if (a === "light" || a === "dark") return a;
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  function fmtMonth(ym) { var m = /^(\d{4})-(\d{2})/.exec(ym || ""); return m ? MONTHS[+m[2] - 1] + " " + m[1] : ""; }
  function fmtKm(km) { return km >= 100 ? Math.round(km).toLocaleString("en") + " km" : km >= 10 ? km.toFixed(0) + " km" : km.toFixed(1) + " km"; }
  function fmtDur(min) { min = Math.max(0, Math.round(min)); var hh = Math.floor(min / 60), mm = min % 60; return hh ? hh + " h " + (mm < 10 ? "0" : "") + mm + " m" : mm + " min"; }
  function stopShort(s) { return s.kind === "airport" && s.code ? s.code : s.name; }

  // ---------------------------------------------------------------- store (edit access + saving)
  var Store = {
    local: false, token: null,
    init: function () {
      Store.token = sessionStorage.getItem("travelToken");
      if (!isLocal) return Promise.resolve();
      return fetch("api/ping").then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) { Store.local = !!(j && j.dev); }).catch(function () {});
    },
    canEdit: function () { return Store.local || !!Store.token; },
    // Trips built from the private travel database (localhost only, never written by itself).
    loadDb: function () {
      if (!Store.local) return Promise.resolve([]);
      return fetch("api/db/journeys").then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) { return (j && Array.isArray(j.journeys)) ? j.journeys : []; })
        .catch(function () { return []; });
    },
    gate: function (payload) {
      return fetch(GATE_URL, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(payload) })
        .then(function (r) { return r.json(); });
    },
    // Signed in on the live site: the sheet (through the gate) is the source of truth.
    loadRemote: function () {
      if (Store.local || !Store.token || !GATE_URL) return Promise.resolve(null);
      return Store.gate({ action: "journeys.get", token: Store.token })
        .then(function (res) { return res && res.ok && Array.isArray(res.journeys) && res.journeys.length ? res.journeys : null; })
        .catch(function () { return null; });
    },
    save: function (list) {
      var jobs = [], notes = [];
      // A trip that still carries the db flag has not been saved by hand: keep it out of the file.
      list = list.filter(function (j) { return !j.db; });
      if (Store.local) {
        jobs.push(fetch("api/journeys", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ journeys: list }) })
          .then(function (r) { return r.json(); })
          .then(function (j) { if (!j.ok) throw new Error(j.message || "Local save failed"); notes.push("journeys.js"); }));
      }
      if (Store.token && GATE_URL) {
        jobs.push(Store.gate({ action: "journeys.save", token: Store.token, journeys: list })
          .then(function (j) {
            if (j && j.ok) notes.push("the sheet");
            else if (!Store.local) throw new Error((j && j.message) || "Save failed");
          }, function (e) { if (!Store.local) throw e; }));
      }
      if (!jobs.length) return Promise.reject(new Error("Sign in to save."));
      return Promise.all(jobs).then(function () { return "Saved to " + notes.join(" and "); });
    }
  };

  // ---------------------------------------------------------------- DOM
  function buildDom() {
    root = h("section", "screen screen-sim", "");
    root.id = "screenSim"; root.setAttribute("aria-hidden", "true");
    mapEl = h("div", "ts-map"); root.appendChild(mapEl);

    pane = h("aside", "ts-float ts-pane");
    var head = h("div", "ts-pane-head");
    el.back = iconBtn("back", "Back to the map");
    el.title = txt("div", "ts-pane-title", "Trips");
    el.stops = iconBtn("list", "Show the stops", "ts-stops-btn"); el.stops.hidden = true;
    el.edit = iconBtn("edit", "Edit this trip", "ts-edit-btn"); el.edit.hidden = true;
    head.appendChild(el.back); head.appendChild(el.title); head.appendChild(el.stops); head.appendChild(el.edit);
    paneBody = h("div", "ts-pane-body");
    pane.appendChild(head); pane.appendChild(paneBody);
    root.appendChild(pane);

    var tools = h("div", "ts-tools");
    el.theme = iconBtn("moon", "Switch theme", "ts-float");
    el.credits = iconBtn("info", "Map credits", "ts-float");
    tools.appendChild(el.credits); tools.appendChild(el.theme);
    root.appendChild(tools);
    // Round clock: the local time where the traveller is at this moment of the replay.
    var ticks = "";
    for (var ci = 0; ci < 60; ci++) {
      var big = ci % 5 === 0, ca = ci * 6 * Math.PI / 180, r1 = big ? 37 : 40, r2 = 43;
      ticks += '<line class="' + (big ? "ck-h" : "ck-m") + '" x1="' + (50 + r1 * Math.sin(ca)).toFixed(2) + '" y1="' + (50 - r1 * Math.cos(ca)).toFixed(2) +
        '" x2="' + (50 + r2 * Math.sin(ca)).toFixed(2) + '" y2="' + (50 - r2 * Math.cos(ca)).toFixed(2) + '"/>';
    }
    el.clock = h("div", "ts-float ts-clock",
      '<svg viewBox="0 0 100 100" aria-hidden="true"><circle class="ck-face" cx="50" cy="50" r="47"/>' + ticks +
      '<text class="ck-ampm" x="50" y="71" text-anchor="middle"></text>' +
      '<line class="ck-hour" x1="50" y1="56" x2="50" y2="27"/><line class="ck-min" x1="50" y1="58" x2="50" y2="14"/>' +
      '<circle class="ck-cap" cx="50" cy="50" r="3.2"/></svg>' +
      '<b class="ck-time"></b><span class="ck-date"></span>');
    el.clock.hidden = true; el.clock.setAttribute("role", "img");
    el.ckHour = el.clock.querySelector(".ck-hour"); el.ckMin = el.clock.querySelector(".ck-min");
    el.ckAmpm = el.clock.querySelector(".ck-ampm"); el.ckTime = el.clock.querySelector(".ck-time"); el.ckDate = el.clock.querySelector(".ck-date");
    root.appendChild(el.clock);
    // Map attribution lives behind the (i) button instead of a strip across the map.
    el.creditsBox = h("div", "ts-float ts-credits",
      'Map &copy; <a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> ' +
      '&copy; <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">OpenMapTiles</a>, data from ' +
      '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>. Imagery: ' + SAT_ATTR +
      '. Rendered with <a href="https://maplibre.org" target="_blank" rel="noopener">MapLibre</a>. Flight figures are estimates.');
    root.appendChild(el.creditsBox);
    el.credits.addEventListener("click", function (e) { e.stopPropagation(); el.creditsBox.classList.toggle("is-on"); });
    root.addEventListener("click", function (e) { if (!el.creditsBox.contains(e.target)) el.creditsBox.classList.remove("is-on"); });

    card = h("div", "ts-float ts-card");
    root.appendChild(card);

    hud = h("div", "ts-float ts-hud");
    el.meta = h("div", "ts-meta-now");
    el.metaIc = h("span", "ts-at-ic");
    var metaTx = h("div", "ts-at-tx");
    el.metaTitle = txt("b", "", ""); el.metaSub = txt("span", "", "");
    metaTx.appendChild(el.metaTitle); metaTx.appendChild(el.metaSub);
    el.meta.appendChild(el.metaIc); el.meta.appendChild(metaTx);
    el.play = iconBtn("play", "Play", "ts-play");
    el.scrubWrap = h("div", "ts-scrub");
    el.ticks = h("div", "ts-ticks");
    el.scrub = h("input", "ts-range"); el.scrub.type = "range"; el.scrub.min = 0; el.scrub.max = 1000; el.scrub.value = 0;
    el.scrub.setAttribute("aria-label", "Trip progress");
    el.scrubWrap.appendChild(el.ticks); el.scrubWrap.appendChild(el.scrub);
    el.speed = txt("button", "ts-chip ts-speed", "1×"); el.speed.type = "button"; el.speed.title = "Playback speed";
    el.recentre = iconBtn("target", "Follow the trip again", "ts-recentre"); el.recentre.hidden = true;
    hud.appendChild(el.play); hud.appendChild(el.meta); hud.appendChild(el.scrubWrap); hud.appendChild(el.recentre); hud.appendChild(el.speed);
    root.appendChild(hud);

    document.body.appendChild(root);

    el.back.addEventListener("click", goBack);
    el.edit.addEventListener("click", startEdit);
    el.theme.addEventListener("click", function () { var b = document.getElementById("theme-toggle"); if (b) b.click(); });
    el.stops.addEventListener("click", function () { setStopsOpen(!root.classList.contains("steps-open")); });
    el.play.addEventListener("click", togglePlay);
    el.speed.addEventListener("click", function () { speed = speed === 1 ? 2 : speed === 2 ? 4 : speed === 4 ? 0.5 : 1; el.speed.textContent = (speed === 0.5 ? "\u00bd" : speed) + "×"; });
    el.recentre.addEventListener("click", function () { setFollow(true); render(); });
    el.scrub.addEventListener("input", function () {
      if (!tl) return;
      flying = false; map.stop(); setFollow(true);
      t = (el.scrub.value / 1000) * tl.total; render();
    });
    document.addEventListener("keydown", onKey);
    window.addEventListener("sc-themechange", onTheme);
    syncThemeIcon();
  }
  function setStopsOpen(on) {
    root.classList.toggle("steps-open", on);
    var label = on ? "Hide the stops" : "Show the stops";
    el.stops.title = label; el.stops.setAttribute("aria-label", label); el.stops.setAttribute("aria-expanded", on ? "true" : "false");
  }
  function syncThemeIcon() {
    var dark = theme() === "dark";
    el.theme.innerHTML = dark ? ICON.sun : ICON.moon;
    var label = dark ? "Switch to light theme" : "Switch to dark theme";
    el.theme.title = label; el.theme.setAttribute("aria-label", label);
  }
  function onTheme() { syncThemeIcon(); if (map) map.setStyle(STYLE[theme()]); }
  function onKey(e) {
    if (!root.classList.contains("is-active")) return;
    var tag = (e.target && e.target.tagName) || "";
    if (e.key === "Escape") {
      if (el.creditsBox.classList.contains("is-on")) { el.creditsBox.classList.remove("is-on"); return; }
      if (/INPUT|TEXTAREA/.test(tag)) { e.target.blur(); return; }
      goBack(); return;
    }
    if (/INPUT|TEXTAREA|SELECT/.test(tag) && e.target !== el.scrub) return;
    if (editing || !tl) return;
    if (e.key === " ") { e.preventDefault(); togglePlay(); }
    else if (e.key === "ArrowRight" || e.key === "ArrowLeft") { e.preventDefault(); jumpStop(e.key === "ArrowRight" ? 1 : -1); }
  }

  // ---------------------------------------------------------------- map
  function initMap() {
    map = new maplibregl.Map({
      container: mapEl, style: STYLE[theme()], center: [95, 5], zoom: 2.2, maxPitch: 70,
      attributionControl: false, dragRotate: true
    });

    map.on("style.load", decorate);
    ["dragstart", "zoomstart", "rotatestart", "pitchstart"].forEach(function (ev) {
      map.on(ev, function (e) { if (e.originalEvent && tl && !editing) setFollow(false); });
    });
    map.on("click", function (e) { emit("mapclick", e); });
  }
  function decorate() {
    try { map.setProjection({ type: "globe" }); } catch (e) {}
    try {
      map.setSky({
        "sky-color": "#0b1a33", "horizon-color": "#8fb8ff", "fog-color": "#9fc0ff",
        "sky-horizon-blend": 0.6, "horizon-fog-blend": 0.6, "fog-ground-blend": 0.2,
        "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 1, 5, 1, 8, 0]
      });
    } catch (e) {}
    // Insert above every fill/line of the base style but below its trailing labels.
    var layers = map.getStyle().layers || [], firstSym, lastFlat = -1;
    for (var i = 0; i < layers.length; i++) if (layers[i].type !== "symbol") lastFlat = i;
    if (layers[lastFlat + 1]) firstSym = layers[lastFlat + 1].id;
    var dark = theme() === "dark";

    map.addSource("ts-sat", { type: "raster", tiles: [SAT_TILES], tileSize: 256, maxzoom: 13, attribution: SAT_ATTR });
    map.addLayer({
      id: "ts-sat", type: "raster", source: "ts-sat",
      paint: { "raster-opacity": ["interpolate", ["linear"], ["zoom"], 9.2, 1, 11.6, 0], "raster-fade-duration": 150 }
    }, firstSym);

    var empty = { type: "FeatureCollection", features: [] };
    map.addSource("ts-rest", { type: "geojson", data: empty });
    map.addSource("ts-done", { type: "geojson", data: empty });
    var round = { "line-cap": "round", "line-join": "round" };
    var isFlight = ["==", ["get", "k"], "flight"], isGround = ["!=", ["get", "k"], "flight"];
    function add(id, source, filter, paint, layout) {
      map.addLayer({ id: id, type: "line", source: source, filter: filter, layout: layout || round, paint: paint }, firstSym);
    }
    add("ts-ground-case", "ts-rest", isGround, { "line-color": dark ? "#0b0d12" : "#ffffff", "line-width": ["interpolate", ["linear"], ["zoom"], 8, 4, 14, 10] });
    add("ts-ground", "ts-rest", isGround, { "line-color": dark ? "#aab2c2" : "#1b2230", "line-width": ["interpolate", ["linear"], ["zoom"], 8, 2, 14, 5.5] });
    add("ts-flight", "ts-rest", isFlight, { "line-color": "#ffffff", "line-opacity": 0.75, "line-width": 1.6, "line-dasharray": [2, 2.4] }, { "line-join": "round" });
    add("ts-done-glow", "ts-done", ["all"], { "line-color": "#5ef0c2", "line-opacity": 0.35, "line-width": ["interpolate", ["linear"], ["zoom"], 3, 8, 14, 16], "line-blur": 6 });
    add("ts-done", "ts-done", ["all"], { "line-color": dark ? "#5ef0c2" : "#12b886", "line-width": ["interpolate", ["linear"], ["zoom"], 3, 2.6, 14, 5.5] });
    loaded = true;
    applyReach();
    drawRest(); render();
    emit("style");
  }
  function lineFeature(pts, k, i) { return { type: "Feature", properties: { k: k, i: i || 0 }, geometry: { type: "LineString", coordinates: pts } }; }
  function drawRest() {
    if (!loaded || !map.getSource("ts-rest")) return;
    var feats = [];
    if (tl) tl.segs.forEach(function (s) { if (s.type === "move") feats.push(lineFeature(s.line.pts, s.mode === "flight" ? "flight" : "ground", s.i)); });
    map.getSource("ts-rest").setData({ type: "FeatureCollection", features: feats });
  }
  function drawDone(seg, p) {
    if (!loaded || !map.getSource("ts-done")) return;
    var feats = [];
    if (tl) tl.segs.forEach(function (s) {
      if (s.type !== "move") return;
      var k = s.mode === "flight" ? "flight" : "ground";
      if (s.k < seg.k) feats.push(lineFeature(s.line.pts, k));
      else if (s.k === seg.k && p > 0) feats.push(lineFeature(partial(s.line, p), k));
    });
    map.getSource("ts-done").setData({ type: "FeatureCollection", features: feats });
  }

  // ---------------------------------------------------------------- progressive reveal
  // While replaying, only what has been reached is on the map: during a flight
  // just its two airports and its arc; the ground route and its stops appear
  // once the taxi does. Before play (and in the editor) the whole trip shows.
  var reach = Infinity;
  function applyReach() {
    if (loaded && map.getLayer("ts-flight")) {
      var upTo = ["<=", ["get", "i"], reach === Infinity ? 9999 : reach];
      map.setFilter("ts-flight", ["all", ["==", ["get", "k"], "flight"], upTo]);
      map.setFilter("ts-ground", ["all", ["!=", ["get", "k"], "flight"], upTo]);
      map.setFilter("ts-ground-case", ["all", ["!=", ["get", "k"], "flight"], upTo]);
    }
    stopMarkers.forEach(function (m) { m.getElement().classList.toggle("is-off", m._i > reach); });
  }
  function setReach(r) { if (r !== reach) { reach = r; applyReach(); } }

  // ---------------------------------------------------------------- markers
  function clearMarkers() { stopMarkers.forEach(function (m) { m.remove(); }); stopMarkers = []; }
  function drawMarkers() {
    clearMarkers();
    if (!current) return;
    var seen = {};
    current.stops.forEach(function (s, i) {
      var key = s.lat.toFixed(3) + "," + s.lon.toFixed(3);
      if (seen[key] && !editing) return;
      seen[key] = 1;
      var e = h("div", "ts-stop ts-k-" + s.kind, '<span class="ts-stop-ic">' + (ICON[s.kind] || ICON.place) + "</span>");
      e.appendChild(txt("span", "ts-stop-lb", stopShort(s)));
      var m = new maplibregl.Marker({ element: e, anchor: "left", offset: [-13, 0], draggable: editing }).setLngLat(ll(s)).addTo(map);
      e.addEventListener("click", function (ev) { ev.stopPropagation(); emit("stopclick", i); if (!editing) seekStop(i); });
      if (editing) m.on("dragend", function () { var p = m.getLngLat(); emit("stopdrag", { i: i, lon: +p.lng.toFixed(5), lat: +p.lat.toFixed(5) }); });
      m._i = i;
      stopMarkers.push(m);
    });
    applyReach();
  }
  function setVehicle(mode, pos, brg, lift) {
    if (!vehicle) {
      var e = h("div", "ts-veh", '<div class="ts-veh-in"></div>');
      vehicle = new maplibregl.Marker({ element: e, rotationAlignment: "map", pitchAlignment: "map" }).setLngLat(pos).addTo(map);
    }
    var inner = vehicle.getElement().firstChild;
    if (vehicleMode !== mode) { inner.innerHTML = vehicleSvg(mode); inner.className = "ts-veh-in ts-veh-" + mode; vehicleMode = mode; }
    vehicle.setLngLat(pos);
    if (brg != null) vehicle.setRotation(brg);
    inner.style.setProperty("--lift", lift.toFixed(3));
  }
  var flightTag = null;
  function setFlightTag(text, pos) {
    if (!text) { if (flightTag) { flightTag.remove(); flightTag = null; } return; }
    if (!flightTag) {
      flightTag = new maplibregl.Marker({ element: h("div", "ts-stop-lb ts-flight-no"), anchor: "left", offset: [26, -22] }).setLngLat(pos).addTo(map);
    }
    var e = flightTag.getElement();
    if (e.textContent !== text) e.textContent = text;
    flightTag.setLngLat(pos);
  }
  function hideVehicle() { if (vehicle) { vehicle.remove(); vehicle = null; vehicleMode = ""; } setFlightTag(null); }

  // ---------------------------------------------------------------- camera
  function zAdj() { return clamp(Math.log2(1100 / Math.max(320, mapEl.clientWidth)), 0, 1.4); }
  function camMove(seg, p) {
    var pt = pointAt(seg.line, p), d1 = p * seg.km, d2 = (1 - p) * seg.km;
    var dE = (d1 * d2) / Math.max(d1 + d2, 1e-6), zoom, pitch;
    if (seg.mode === "flight") {
      zoom = clamp(Math.log2(22000 / Math.max(dE, 1)) - zAdj(), 2.1, 9.6);
      pitch = clamp((zoom - 3) * 9, 0, 55);
    } else {
      zoom = clamp(Math.log2(22000 / Math.max(dE, 0.05)) - zAdj() * 0.5, seg.mode === "walk" ? 14.5 : 13.2, seg.mode === "walk" ? 16.2 : 15.2);
      pitch = 40;
      // follow the average of the road within about a quarter of the screen height
      var lat = pt.pos[1] * D2R, viewKm = 40075 * Math.cos(lat) / Math.pow(2, zoom) * (Math.max(320, mapEl.clientHeight) / 512);
      return { center: smoothAt(seg.line, d1, viewKm * 0.25), zoom: zoom, pitch: pitch, bearing: 0 };
    }
    return { center: pt.pos, zoom: zoom, pitch: pitch, bearing: 0 };
  }
  function camAt(seg, u) {
    if (seg.type === "move") return camMove(seg, easeMove(u));
    var prev = tl.segs[seg.k - 1], next = tl.segs[seg.k + 1];
    var a = prev ? camMove(prev, 1) : null, b = next ? camMove(next, 0) : null;
    if (a && b) {
      var e = smooth(0.12, 1, u); e = e * e * (3 - 2 * e);
      return { center: [lerp(a.center[0], b.center[0], e), lerp(a.center[1], b.center[1], e)], zoom: lerp(a.zoom, b.zoom, e), pitch: lerp(a.pitch, b.pitch, e), bearing: 0 };
    }
    return a || b || { center: ll(seg.stop), zoom: 12, pitch: 30, bearing: 0 };
  }
  function setFollow(on) { follow = on; el.recentre.hidden = on; }
  function fitJourney(animate) {
    if (!current || !current.stops.length) return;
    var b = new maplibregl.LngLatBounds();
    if (tl && tl.segs.length > 1) tl.segs.forEach(function (s) { if (s.type === "move") s.line.pts.forEach(function (p) { b.extend(p); }); });
    else current.stops.forEach(function (s) { b.extend(ll(s)); });
    var wide = mapEl.clientWidth > 760;
    map.fitBounds(b, {
      padding: { top: wide ? 80 : 90, bottom: wide ? 110 : 150, left: wide && (editing || root.classList.contains("steps-open")) ? 340 : 60, right: 70 },
      maxZoom: 13, pitch: 0, bearing: 0, duration: animate === false ? 0 : 1400
    });
  }

  // ---------------------------------------------------------------- pre-download the trip's map tiles
  // Walks the camera path and fetches the tiles each view will need into the
  // browser's HTTP cache, so the map is already there when the replay arrives.
  function tileRange(cam, z, out, tpl, max) {
    var n = Math.pow(2, z), W = Math.max(320, mapEl.clientWidth), H = Math.max(320, mapEl.clientHeight);
    var degPx = 360 / (512 * Math.pow(2, cam.zoom)), lat = clamp(cam.center[1], -84, 84);
    var dLon = Math.min(180, W * degPx * 0.75), dLat = Math.min(80, H * degPx * 0.9 * Math.cos(lat * D2R));
    function ty(la) { var r = clamp(la, -85, 85) * D2R; return Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n); }
    var x0 = Math.floor((cam.center[0] - dLon + 180) / 360 * n), x1 = Math.floor((cam.center[0] + dLon + 180) / 360 * n);
    var y0 = clamp(ty(lat + dLat), 0, n - 1), y1 = clamp(ty(lat - dLat), 0, n - 1);
    if (x1 - x0 >= n) { x0 = 0; x1 = n - 1; }
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > max) return;
    for (var x = x0; x <= x1; x++) for (var y = y0; y <= y1; y++) {
      var xx = ((x % n) + n) % n;
      out[tpl.replace("{z}", z).replace("{x}", xx).replace("{y}", y)] = 1;
    }
  }
  function prewarm() {
    if (!tl || !loaded || !tl.segs.length) return;
    var seq = ++warmSeq, urls = {}, vec = null, vecMax = 14;
    try {
      var sources = map.getStyle().sources;
      Object.keys(sources).forEach(function (id) {
        var src = sources[id].type === "vector" ? map.getSource(id) : null;
        if (src && src.tiles && src.tiles[0]) { vec = src.tiles[0]; vecMax = src.maxzoom || 14; }
      });
    } catch (e) {}
    for (var time = 0; time <= tl.total; time += 0.6) {
      var seg = segAt(time), cam = camAt(seg, seg.dur ? clamp((time - seg.t0) / seg.dur, 0, 1) : 0);
      if (cam.zoom < 11.6) tileRange(cam, clamp(Math.floor(cam.zoom + 1), 0, 13), urls, SAT_TILES, 48);
      if (vec) tileRange(cam, clamp(Math.floor(cam.zoom), 0, vecMax), urls, vec, 24);
    }
    var list = Object.keys(urls).slice(0, 900), at = 0;
    function next() {
      if (seq !== warmSeq || at >= list.length) return;
      fetch(list[at++], { mode: "cors", credentials: "omit" }).then(next, next);
    }
    for (var k = 0; k < 6; k++) next();
  }

  // ---------------------------------------------------------------- render one moment
  // ---- clock: stops may carry arr/dep ("YYYY-MM-DDTHH:MM", local) and tz (minutes east of UTC)
  function stamp(local, tz) {
    var m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)/.exec(local || "");
    return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - (tz || 0) * 60000 : null;
  }
  function clockAt(seg, p) {
    var a, b, tz, est;
    if (seg.type === "move") {
      a = stamp(seg.from.dep, seg.from.tz); b = stamp(seg.to.arr, seg.to.tz);
      tz = p < 0.5 ? seg.from.tz : seg.to.tz; est = seg.to.est;
    } else {
      a = stamp(seg.stop.arr, seg.stop.tz); b = stamp(seg.stop.dep, seg.stop.tz);
      if (b == null) b = a;
      if (a == null) a = b;
      tz = seg.stop.tz; est = seg.stop.est;
    }
    if (a == null || b == null) return null;
    return { ms: a + (b - a) * p, tz: tz || 0, est: !!est };
  }
  var DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], MONTHS3 = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var clockKey = "";
  function setClock(c) {
    if (!el.clock) return;
    if (!c) { if (!el.clock.hidden) { el.clock.hidden = true; clockKey = ""; } return; }
    var d = new Date(c.ms + c.tz * 60000), hh = d.getUTCHours(), mm = d.getUTCMinutes() + d.getUTCSeconds() / 60;
    el.ckMin.setAttribute("transform", "rotate(" + (mm * 6).toFixed(1) + " 50 50)");
    el.ckHour.setAttribute("transform", "rotate(" + ((hh % 12) * 30 + mm * 0.5).toFixed(1) + " 50 50)");
    var key = Math.floor(c.ms / 60000) + "|" + c.tz + "|" + c.est;
    if (key === clockKey) return;
    clockKey = key;
    var m2 = ("0" + d.getUTCMinutes()).slice(-2), off = c.tz / 60;
    var gmt = "GMT" + (off >= 0 ? "+" : "\u2212") + (Math.abs(off) % 1 ? Math.floor(Math.abs(off)) + ":" + ("0" + Math.round(Math.abs(off) % 1 * 60)).slice(-2) : Math.abs(off));
    el.ckAmpm.textContent = hh < 12 ? "AM" : "PM";
    el.ckTime.textContent = (c.est ? "~" : "") + ("0" + hh).slice(-2) + ":" + m2;
    el.ckDate.textContent = DAYS[d.getUTCDay()] + " " + d.getUTCDate() + " " + MONTHS3[d.getUTCMonth()] + " \u00b7 " + gmt;
    el.clock.classList.toggle("is-night", hh < 6 || hh >= 19);
    el.clock.setAttribute("aria-label", "Local time " + el.ckTime.textContent + ", " + el.ckDate.textContent + (c.est ? " (estimated)" : ""));
    el.clock.title = c.est ? "Estimated time" : "Local time";
    el.clock.hidden = false;
  }

  function segAt(time) {
    var segs = tl.segs;
    for (var i = segs.length - 1; i >= 0; i--) if (time >= segs[i].t0) return segs[i];
    return segs[0];
  }
  function render() {
    if (!tl || !loaded || editing) return;
    if (!tl.segs.length) return;
    var seg = segAt(t), u = seg.dur > 0 ? clamp((t - seg.t0) / seg.dur, 0, 1) : 1;
    if (seg.type === "move") {
      var p = easeMove(u), pt = pointAt(seg.line, p);
      if (seg.mode !== "flight" && seg.km > 0.1) {
        var dd = 0.03 / seg.km, pa = pointAt(seg.line, p - dd).pos, pb = pointAt(seg.line, p + dd).pos;
        if (hav(pa, pb) > 0.004) pt.brg = bearing(pa, pb);
      }
      var lift = seg.mode === "flight" ? smooth(0, 0.14, p) * (1 - smooth(0.84, 1, p)) : 0;
      setVehicle(seg.mode, pt.pos, pt.brg, lift);
      setFlightTag(seg.mode === "flight" ? seg.leg.no : null, pt.pos);
      setReach(seg.i);
      drawDone(seg, p);
      infoMove(seg, p, lift);
      showCard(null);
    } else {
      var prev = tl.segs[seg.k - 1], next = tl.segs[seg.k + 1];
      var use = (next && (u > 0.55 || !prev)) ? next : prev;
      if (use) {
        var at = use === next ? pointAt(use.line, 0) : pointAt(use.line, 1);
        var b2 = use === next ? bearing(use.line.pts[0], use.line.pts[1]) : at.brg;
        setVehicle(use.mode, ll(seg.stop), b2, 0);
      }
      setFlightTag(null);
      // idle at the start shows the whole trip; otherwise the next leg appears with its vehicle
      setReach(t === 0 && !playing ? Infinity : (next && (u > 0.55 || !prev) ? seg.i + 1 : seg.i));
      drawDone(seg, 0);
      infoDwell(seg);
      showCard(seg.i > 0 || playing || t > 0 ? seg : null, u);
    }
    setClock(clockAt(seg, seg.type === "move" ? easeMove(u) : u));
    if (follow && !flying) map.jumpTo(camAt(seg, u));
    el.scrub.value = Math.round((t / tl.total) * 1000);
    el.scrub.style.setProperty("--p", (t / tl.total * 100).toFixed(2) + "%");
    markActiveStop(seg);
  }

  // ---------------------------------------------------------------- HUD
  var infoKey = "";
  function setMeta(key, icon, kind, title) {
    if (infoKey === key) return;
    infoKey = key;
    el.metaIc.className = "ts-at-ic" + (kind ? " ts-k-" + kind : "");
    el.metaIc.innerHTML = icon;
    el.metaTitle.textContent = title;
  }
  function infoMove(seg, p, lift) {
    setMeta("m" + seg.k, ICON[seg.mode], "", (seg.mode === "flight" && seg.leg.no ? seg.leg.no + " \u00b7 " : "") + stopShort(seg.from) + " \u2192 " + stopShort(seg.to));
    var parts = [fmtKm((1 - p) * seg.km)];
    if (seg.mode === "flight") {
      var block = (seg.km / 840) * 60 + 30;
      var cruiseAlt = seg.km < 700 ? 7600 : seg.km < 2500 ? 10700 : 11600;
      parts.push(fmtDur((1 - p) * block) + " left");
      parts.push((Math.round(cruiseAlt * lift / 100) * 100).toLocaleString("en") + " m");
      parts.push(Math.round(lerp(p > 0 && p < 1 ? 260 : 0, 880, lift) / 10) * 10 + " km/h");
    } else {
      var total = seg.leg.min || (seg.km / (seg.mode === "walk" ? 4.8 : seg.mode === "train" ? 80 : 38)) * 60;
      parts.push(fmtDur((1 - p) * total) + " left");
    }
    el.metaSub.textContent = parts.join(" \u00b7 ");
  }
  function infoDwell(seg) {
    var s = seg.stop, next = tl.segs[seg.k + 1];
    setMeta("d" + seg.k, ICON[s.kind] || ICON.place, s.kind, s.name);
    el.metaSub.textContent = seg.i === 0 ? (next ? MODE_LABEL[next.mode] + " to " + stopShort(next.to) : "") : (s.sub || KIND_LABEL[s.kind] || "");
  }
  var cardKey = null;
  function showCard(seg, u) {
    var show = !!seg && u > 0.04 && u < 0.86;
    if (!show) { card.classList.remove("is-on"); if (!seg) cardKey = null; return; }
    if (cardKey !== seg.k) {
      cardKey = seg.k;
      var s = seg.stop, prev = tl.segs[seg.k - 1];
      var verb = seg.i === 0 ? "Starting from" : s.kind === "airport" ? (prev && prev.mode === "flight" ? "Landed at" : "At the airport") : s.kind === "stay" ? "Checked in" : "Visited";
      card.innerHTML = "";
      var head = h("div", "ts-card-head");
      head.appendChild(h("span", "ts-at-ic ts-k-" + s.kind, ICON[s.kind] || ICON.place));
      var tx = h("div", "ts-at-tx"); tx.appendChild(txt("span", "", verb)); tx.appendChild(txt("b", "", s.name));
      head.appendChild(tx); card.appendChild(head);
      if (s.note) card.appendChild(txt("p", "", s.note));
      void card.offsetWidth;
    }
    card.classList.add("is-on");
  }
  function drawTicks() {
    el.ticks.innerHTML = "";
    if (!tl) return;
    tl.segs.forEach(function (s) {
      if (s.type !== "dwell") return;
      var i = h("i"); i.style.left = (s.t0 / tl.total * 100).toFixed(2) + "%";
      el.ticks.appendChild(i);
    });
  }
  function setPlayIcon() {
    var done = tl && t >= tl.total;
    el.play.innerHTML = playing ? ICON.pause : done ? ICON.replay : ICON.play;
    var label = playing ? "Pause" : done ? "Replay" : "Play";
    el.play.title = label; el.play.setAttribute("aria-label", label);
    root.classList.toggle("is-playing", playing);
  }

  // ---------------------------------------------------------------- playback
  function frame(ts) {
    raf = 0;
    if (!playing) return;
    var dt = lastTs ? Math.min(0.1, (ts - lastTs) / 1000) : 0;
    lastTs = ts;
    if (!flying) {
      t += dt * speed;
      if (t >= tl.total) { t = tl.total; playing = false; }
      render();
      if (!playing) setPlayIcon();
    }
    if (playing) raf = requestAnimationFrame(frame);
  }
  function play() {
    if (!tl || !tl.segs.length || editing) return;
    if (t >= tl.total) t = 0;
    playing = true; lastTs = 0; setFollow(true);
    setPlayIcon();
    var seg = segAt(t), cam = camAt(seg, seg.dur ? (t - seg.t0) / seg.dur : 0);
    flying = true;
    var mine = ++playSeq, deadline = Date.now() + 6000;
    var release = function () { // hold the clock until the first view has its tiles (6 s at most)
      if (mine !== playSeq || !flying) return;
      if (map.isMoving() && Date.now() < deadline - 3400) { setTimeout(release, 120); return; }
      if (!map.areTilesLoaded() && Date.now() < deadline) { setTimeout(release, 120); return; }
      flying = false;
    };
    setTimeout(release, 2100);
    map.flyTo({ center: cam.center, zoom: cam.zoom, pitch: cam.pitch, bearing: 0, duration: 2000, essential: true });
    if (!raf) raf = requestAnimationFrame(frame);
  }
  function pause() { playing = false; flying = false; playSeq++; setPlayIcon(); }
  function togglePlay() { if (playing) pause(); else play(); }
  function seek(time) { if (!tl) return; flying = false; map.stop(); t = clamp(time, 0, tl.total); setFollow(true); render(); setPlayIcon(); }
  function seekStop(i) {
    if (!tl) return;
    for (var k = 0; k < tl.segs.length; k++) {
      var s = tl.segs[k];
      if (s.type === "dwell" && s.i === i) { seek(s.t0 + s.dur * 0.2); return; }
    }
  }
  function jumpStop(dir) {
    if (!tl) return;
    var seg = segAt(t), i = seg.type === "dwell" ? seg.i + dir : (dir > 0 ? seg.i : seg.i - 1);
    seekStop(clamp(i, 0, current.stops.length - 1));
  }

  // ---------------------------------------------------------------- pane: list + itinerary
  function routeSummary(j) {
    var out = [], last = "";
    j.stops.forEach(function (s) { var n = stopShort(s); if (n !== last) out.push(n); last = n; });
    return out;
  }
  function renderList() {
    view = "list"; root.dataset.view = "list";
    el.title.textContent = "Trips";
    el.edit.hidden = true; el.stops.hidden = true;
    paneBody.innerHTML = "";
    var list = h("div", "ts-list");
    if (Store.canEdit()) {
      var nb = h("button", "ts-tile ts-new", '<span class="ts-tile-ic">' + ICON.plus + "</span><b>New trip</b>");
      nb.type = "button"; nb.addEventListener("click", function () { startEdit(null); });
      list.appendChild(nb);
    }
    var sorted = journeys.slice().sort(function (a, b) { return String(b.start || "").localeCompare(String(a.start || "")); });
    sorted.forEach(function (j) {
      var b = h("button", "ts-tile"); b.type = "button";
      b.title = routeSummary(j).join(" \u00b7 ");
      b.appendChild(txt("b", "", j.title || "Untitled trip"));
      if (j.sample) b.appendChild(txt("span", "ts-chip ts-sample", "Sample"));
      if (j.db) { var fl = txt("span", "ts-chip ts-fromdb", "Flight log"); fl.title = "Built from your flights database. Shown on this computer only until you edit and save it."; b.appendChild(fl); }
      b.appendChild(txt("span", "ts-when", fmtMonth(j.start)));
      b.addEventListener("click", function () { select(j, true); });
      list.appendChild(b);
    });
    if (!sorted.length) list.appendChild(txt("p", "ts-empty", Store.canEdit() ? "No trips yet." : "No trips to replay yet."));
    paneBody.appendChild(list);
  }
  function renderItinerary() {
    view = "trip"; root.dataset.view = "trip";
    el.title.textContent = current.title || "Untitled trip";
    el.edit.hidden = !Store.canEdit(); el.stops.hidden = false;
    paneBody.innerHTML = "";
    var ol = h("ol", "ts-steps");
    current.stops.forEach(function (s, i) {
      var li = h("li", "ts-step"); li.dataset.i = i;
      var b = h("button", "ts-step-btn"); b.type = "button";
      b.appendChild(h("span", "ts-at-ic ts-k-" + s.kind, ICON[s.kind] || ICON.place));
      b.appendChild(txt("b", "", s.kind === "airport" && s.code ? s.code + " \u00b7 " + (s.sub || s.name) : s.name));
      if (i > 0) {
        var mode = legMode(current.stops[i - 1], s), seg = null;
        tl.segs.forEach(function (x) { if (x.type === "move" && x.i === i) seg = x; });
        var via = h("span", "ts-via", ICON[mode]);
        via.title = MODE_LABEL[mode] + (s.leg && s.leg.no ? " " + s.leg.no : "") + (seg ? ", " + fmtKm(seg.km) : "");
        b.appendChild(via);
      }
      b.addEventListener("click", function () { seekStop(i); });
      li.appendChild(b); ol.appendChild(li);
    });
    paneBody.appendChild(ol);
  }
  function markActiveStop(seg) {
    if (view !== "trip") return;
    var i = seg.type === "dwell" ? seg.i : -1, n = seg.type === "move" ? seg.i : -1;
    Array.prototype.forEach.call(paneBody.querySelectorAll(".ts-step"), function (li) {
      var k = +li.dataset.i;
      li.classList.toggle("is-on", k === i);
      li.classList.toggle("is-next", k === n);
      li.classList.toggle("is-done", k < (i >= 0 ? i : n));
    });
  }

  function select(j, animate) {
    pause();
    current = j; tl = buildTimeline(j); t = 0; infoKey = ""; cardKey = null;
    reach = Infinity;
    hideVehicle(); drawRest(); drawMarkers(); drawTicks();
    if (loaded) drawDone(tl.segs[0] || { k: -1 }, 0);
    renderItinerary();
    root.classList.add("has-trip");
    setFollow(false); el.recentre.hidden = true;
    if (tl.segs.length) { infoDwell(tl.segs[0]); markActiveStop(tl.segs[0]); }
    el.scrub.value = 0; el.scrub.style.setProperty("--p", "0%");
    setPlayIcon();
    fitJourney(animate);
    if (loaded) setTimeout(prewarm, 400); else map.once("style.load", function () { setTimeout(prewarm, 1200); });
    if (history.replaceState) history.replaceState(null, "", "#replay/" + encodeURIComponent(j.id));
  }
  function deselect() {
    pause(); warmSeq++;
    current = null; tl = null; t = 0;
    setClock(null);
    hideVehicle(); clearMarkers(); drawRest();
    if (loaded && map.getSource("ts-done")) map.getSource("ts-done").setData({ type: "FeatureCollection", features: [] });
    card.classList.remove("is-on");
    root.classList.remove("has-trip");
    renderList();
    map.flyTo({ center: [95, 5], zoom: 2.2 - zAdj(), pitch: 0, bearing: 0, duration: 1200 });
    if (history.replaceState) history.replaceState(null, "", "#replay");
  }
  function goBack() {
    if (editing) { emit("cancel"); return; }
    if (view === "trip") { deselect(); return; }
    close();
  }

  // ---------------------------------------------------------------- editor hand-off
  function loadScript(src) {
    return new Promise(function (res, rej) {
      var s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s);
    });
  }
  function startEdit(journey) {
    if (!Store.canEdit()) return;
    var target = journey === null ? null : current;
    pause();
    var need = window.TravelSimEditor ? Promise.resolve() : Promise.all([loadScript("journeys/airports.js"), loadScript("journeys/editor.js?v=2")]);
    need.then(function () {
      editing = true; root.classList.add("is-editing");
      card.classList.remove("is-on"); hideVehicle();
      el.edit.hidden = true; el.stops.hidden = true;
      window.TravelSimEditor.mount(api, target);
    });
  }
  // Called by the editor when it is done (saved, cancelled or deleted).
  function endEdit(journey) {
    editing = false; root.classList.remove("is-editing");
    if (journey) select(journey, true); else deselect();
  }
  // Live preview of the editor's draft on the map.
  function preview(j, fit) {
    current = j; tl = buildTimeline(j);
    reach = Infinity;
    drawRest(); drawMarkers();
    if (loaded && map.getSource("ts-done")) map.getSource("ts-done").setData({ type: "FeatureCollection", features: [] });
    if (fit) fitJourney(true);
  }
  function on(ev, fn) { listeners[ev] = fn; }
  function emit(ev, arg) { if (listeners[ev]) listeners[ev](arg); }

  // ---------------------------------------------------------------- open / close
  var ready = null;
  function open(id) {
    if (!ready) {
      buildDom();
      journeys = Array.isArray(window.TRAVEL_JOURNEYS) ? window.TRAVEL_JOURNEYS.slice() : [];
      initMap();
      ready = Store.init().then(function () { return Store.loadRemote(); }).then(function (remote) {
        if (remote) journeys = remote;
        return Store.loadDb();
      }).then(function (fromDb) {
        var have = {};
        journeys.forEach(function (j) { have[j.id] = true; });
        fromDb.forEach(function (j) { if (!have[j.id]) journeys.push(j); });
        // Sample trips are placeholders: drop them once real ones exist.
        if (fromDb.length) journeys = journeys.filter(function (j) { return !j.sample; });
        api.journeys = journeys;
      });
    }
    var main = document.getElementById("screenMap");
    main.classList.remove("is-active"); main.setAttribute("aria-hidden", "true");
    root.classList.add("is-active"); root.setAttribute("aria-hidden", "false");
    document.documentElement.classList.add("sim-open");
    setTimeout(function () { map.resize(); }, 60);
    ready.then(function () {
      var j = id ? journeys.filter(function (x) { return x.id === id; })[0] : null;
      var go = function () { if (j) select(j, false); else if (!current) renderList(); };
      if (loaded) go(); else map.once("style.load", function () { setTimeout(go, 0); });
      if (!j && !current) renderList();
    });
  }
  function close() {
    pause();
    root.classList.remove("is-active"); root.setAttribute("aria-hidden", "true");
    var main = document.getElementById("screenMap");
    main.classList.add("is-active"); main.setAttribute("aria-hidden", "false");
    document.documentElement.classList.remove("sim-open");
    if (history.replaceState) history.replaceState(null, "", location.pathname + location.search);
  }

  var api = {
    open: open, close: close, select: select, seek: seek, play: play, pause: pause,
    preview: preview, endEdit: endEdit, on: on, fitJourney: fitJourney,
    store: Store, icons: ICON, MODES: MODES, MODE_LABEL: MODE_LABEL, KIND_LABEL: KIND_LABEL,
    geo: { hav: hav, decodePolyline: decodePolyline, encodePolyline: encodePolyline, legMode: legMode },
    h: h, txt: txt, iconBtn: iconBtn, fmtKm: fmtKm,
    journeys: journeys,
    get map() { return map; },
    get paneBody() { return paneBody; },
    get titleEl() { return el.title; },
    get state() { return { t: t, total: tl ? tl.total : 0, playing: playing, follow: follow, view: view, editing: editing, loaded: loaded }; },
    setJourneys: function (list) { journeys = list; api.journeys = list; }
  };
  window.TravelSim = api;
})();
