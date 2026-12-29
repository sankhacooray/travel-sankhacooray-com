/* Trip editor for the simulator (lazy-loaded by journeys/sim.js after sign-in,
 * or on localhost when dev_server.py is running).
 *
 * Works on a draft copy: Back discards it, Save writes every trip through
 * TravelSim.store (journeys.js locally, the gate's sheet when signed in).
 * Airports come from journeys/airports.js; places from the Photon geocoder;
 * road routes from the public OSRM servers, stored with the trip so viewers
 * never call a routing service.
 */
(function () {
  "use strict";

  var S, draft, original, sel = -1, pending = 0, armedDelete = 0, searchTimer = 0, searchSeq = 0;
  var airports = null, results = [], els = {};
  var STAY_TYPES = /^(hotel|hostel|guest_house|motel|apartment|resort|chalet|alpine_hut|camp_site)$/;
  var ROUTERS = {
    taxi: "https://router.project-osrm.org/route/v1/driving/",
    bus: "https://router.project-osrm.org/route/v1/driving/",
    walk: "https://routing.openstreetmap.de/routed-foot/route/v1/foot/"
  };

  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function newId() { return "t-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5); }
  function thisMonth() { var d = new Date(); return d.getFullYear() + "-" + ("0" + (d.getMonth() + 1)).slice(-2); }
  function legKey(i) {
    var a = draft.stops[i - 1], b = draft.stops[i];
    return b.leg.mode + "|" + a.lon + "," + a.lat + "|" + b.lon + "," + b.lat;
  }
  function defaultMode(a, b) { return a.kind === "airport" && b.kind === "airport" ? "flight" : "taxi"; }

  // ---------------------------------------------------------------- airports
  function loadAirports() {
    if (airports) return airports;
    airports = String(window.TRAVEL_AIRPORTS || "").split("\n").map(function (row) {
      var p = row.split("|");
      return { code: p[0], name: p[1], city: p[2], cc: p[3], lat: +p[4], lon: +p[5], big: p[6] === "1", hay: (p[1] + " " + p[2]).toLowerCase() };
    });
    return airports;
  }
  function searchAirports(q) {
    var up = q.toUpperCase(), low = q.toLowerCase(), exact = [], starts = [], has = [];
    loadAirports().forEach(function (a) {
      if (a.code === up) exact.push(a);
      else if (low.length >= 3 && a.city.toLowerCase().indexOf(low) === 0) starts.push(a);
      else if (low.length >= 4 && a.hay.indexOf(low) !== -1) has.push(a);
    });
    var bigFirst = function (x, y) { return (y.big - x.big) || x.city.localeCompare(y.city); };
    return exact.concat(starts.sort(bigFirst), has.sort(bigFirst)).slice(0, 4).map(function (a) {
      return { kind: "airport", code: a.code, name: a.name, sub: a.city, cc: a.cc, lat: a.lat, lon: a.lon };
    });
  }
  function fromPhoton(f) {
    var p = f.properties || {}, c = f.geometry.coordinates;
    var name = p.name || [p.housenumber, p.street].filter(Boolean).join(" ") || p.city || "Pinned place";
    var sub = [p.city || p.county || p.state, p.country].filter(function (x) { return x && x !== name; }).join(", ");
    return {
      kind: p.osm_value === "aerodrome" ? "airport" : STAY_TYPES.test(p.osm_value || "") ? "stay" : "place",
      name: name, sub: sub, cc: (p.countrycode || "").toUpperCase(), lat: +c[1].toFixed(5), lon: +c[0].toFixed(5)
    };
  }
  function searchPlaces(q) {
    var last = draft.stops[draft.stops.length - 1];
    var url = "https://photon.komoot.io/api/?limit=5&lang=en&q=" + encodeURIComponent(q) + (last ? "&lat=" + last.lat + "&lon=" + last.lon : "");
    return fetch(url).then(function (r) { return r.json(); })
      .then(function (j) { return (j.features || []).map(fromPhoton); })
      .catch(function () { return []; });
  }
  function onSearch() {
    var q = els.search.value.trim(), seq = ++searchSeq;
    clearTimeout(searchTimer);
    if (q.length < 2) { results = []; renderResults(); return; }
    results = searchAirports(q); renderResults();
    if (q.length < 3) return;
    searchTimer = setTimeout(function () {
      searchPlaces(q).then(function (places) {
        if (seq !== searchSeq) return;
        results = searchAirports(q).concat(places.filter(function (p) { return p.kind !== "airport"; }));
        renderResults();
      });
    }, 350);
  }
  function onMapClick(e) {
    var lat = +e.lngLat.lat.toFixed(5), lon = +(((e.lngLat.lng + 540) % 360) - 180).toFixed(5), seq = ++searchSeq;
    var pin = { kind: "place", name: "Pinned place", sub: lat.toFixed(4) + ", " + lon.toFixed(4), lat: lat, lon: lon };
    results = [pin]; renderResults();
    fetch("https://photon.komoot.io/reverse?lang=en&lon=" + lon + "&lat=" + lat).then(function (r) { return r.json(); }).then(function (j) {
      if (seq !== searchSeq || !j.features || !j.features.length) return;
      var hit = fromPhoton(j.features[0]);
      hit.lat = lat; hit.lon = lon;
      results = [hit]; renderResults();
    }).catch(function () {});
  }

  // ---------------------------------------------------------------- routing
  function thin(pts) {
    if (pts.length <= 1200) return pts;
    var n = Math.ceil(pts.length / 1200), out = [];
    for (var i = 0; i < pts.length; i += n) out.push(pts[i]);
    out.push(pts[pts.length - 1]);
    return out;
  }
  function reroute() {
    draft.stops.forEach(function (s, i) {
      if (i === 0) { delete s.leg; return; }
      var prev = draft.stops[i - 1];
      if (!s.leg || S.MODES.indexOf(s.leg.mode) === -1) s.leg = { mode: defaultMode(prev, s) };
      var leg = s.leg, key = legKey(i), base = ROUTERS[leg.mode];
      if (leg._k === key) return;
      delete leg.path; delete leg.km; delete leg.min;
      leg._k = key;
      if (!base || S.geo.hav([prev.lon, prev.lat], [s.lon, s.lat]) > 1500) return;
      pending++; status("Finding the route…");
      fetch(base + prev.lon + "," + prev.lat + ";" + s.lon + "," + s.lat + "?overview=full&geometries=polyline")
        .then(function (r) { return r.json(); })
        .then(function (j) {
          var r = j && j.routes && j.routes[0];
          if (!r || s.leg !== leg || leg._k !== key || draft.stops[i] !== s) return;
          leg.path = S.geo.encodePolyline(thin(S.geo.decodePolyline(r.geometry)));
          leg.km = +(r.distance / 1000).toFixed(1);
          leg.min = Math.round(r.duration / 60);
        })
        .catch(function () {})
        .then(function () {
          pending--;
          if (!pending) status("");
          if (draft) { S.preview(draft, false); markSelected(); updateLegNotes(); }
        });
    });
  }
  function legNote(i) {
    var s = draft.stops[i], a = draft.stops[i - 1];
    var km = s.leg && s.leg.km ? s.leg.km : S.geo.hav([a.lon, a.lat], [s.lon, s.lat]);
    return S.fmtKm(km);
  }
  function updateLegNotes() {
    Array.prototype.forEach.call(S.paneBody.querySelectorAll(".te-legrow"), function (row) {
      var small = row.querySelector("small"); if (small) small.textContent = legNote(+row.dataset.i);
    });
  }

  // ---------------------------------------------------------------- mutations
  function changed(fit) { reroute(); render(); S.preview(draft, fit); markSelected(); }
  function addStop(r) {
    draft.stops.push(clone(r));
    sel = draft.stops.length - 1;
    results = []; els.search.value = ""; searchSeq++;
    changed(true);
  }
  function move(i, d) {
    var j = i + d; if (j < 0 || j >= draft.stops.length) return;
    var tmp = draft.stops[i]; draft.stops[i] = draft.stops[j]; draft.stops[j] = tmp;
    draft.stops.forEach(function (s, k) {
      if (k > 0 && s.leg && s.leg.mode === "flight" && !(draft.stops[k - 1].kind === "airport" && s.kind === "airport")) s.leg = { mode: "taxi" };
    });
    sel = j; changed(false);
  }
  function remove(i) { draft.stops.splice(i, 1); sel = Math.min(sel, draft.stops.length - 1); changed(false); }
  function onDrag(d) {
    var s = draft.stops[d.i]; if (!s) return;
    s.lat = d.lat; s.lon = d.lon; sel = d.i;
    changed(false);
  }
  function markSelected() {
    Array.prototype.forEach.call(document.querySelectorAll(".ts-stop"), function (e) { e.classList.remove("is-sel"); });
    var all = document.querySelectorAll(".ts-stop");
    if (sel >= 0 && all[sel]) all[sel].classList.add("is-sel");
  }
  function status(text, kind) {
    if (!els.status) return;
    els.status.textContent = text || "";
    els.status.className = "te-status" + (kind ? " " + kind : "");
  }

  // ---------------------------------------------------------------- render
  function field(label, input) {
    var f = S.h("div", "te-field"), l = S.txt("label", "", label);
    var id = "te-" + label.toLowerCase().replace(/\W+/g, "-") + "-" + Math.random().toString(36).slice(2, 6);
    l.htmlFor = id; input.id = id;
    f.appendChild(l); f.appendChild(input);
    return f;
  }
  function textInput(value, placeholder, onInput) {
    var i = document.createElement("input");
    i.type = "text"; i.value = value || ""; i.placeholder = placeholder || ""; i.autocomplete = "off"; i.spellcheck = false;
    i.addEventListener("input", function () { onInput(i.value); });
    return i;
  }
  function segmented(options, value, labels, icons, onPick) {
    var w = S.h("div", "te-seg");
    options.forEach(function (o) {
      var b = S.h("button", o === value ? "is-on" : "", icons ? S.icons[o] : "");
      b.type = "button"; b.title = labels[o]; b.appendChild(S.txt("span", "", labels[o]));
      b.addEventListener("click", function () { if (o !== value) onPick(o); });
      w.appendChild(b);
    });
    return w;
  }
  function render() {
    var body = S.paneBody, keepScroll = body.scrollTop;
    body.innerHTML = "";
    var root = S.h("div", "te");

    var row = S.h("div", "te-row");
    var title = field("Trip name", textInput(draft.title, "Singapore to Colombo", function (v) { draft.title = v; }));
    title.style.flex = "1 1 auto";
    var month = field("Month", textInput(draft.start, "YYYY-MM", function (v) { draft.start = v.trim(); }));
    month.style.flex = "0 0 92px"; month.lastChild.maxLength = 7; month.lastChild.inputMode = "numeric";
    row.appendChild(title); row.appendChild(month);
    root.appendChild(row);

    var stops = S.h("div", "te-stops");
    draft.stops.forEach(function (s, i) {
      if (i > 0) {
        var lr = S.h("div", "te-legrow"); lr.dataset.i = i;
        lr.appendChild(segmented(S.MODES, s.leg.mode, S.MODE_LABEL, true, function (m) { s.leg = { mode: m, no: s.leg.no }; if (!s.leg.no) delete s.leg.no; changed(false); }));
        lr.appendChild(S.txt("small", "", legNote(i)));
        stops.appendChild(lr);
      }
      var card = S.h("div", "te-stop" + (i === sel ? " is-sel" : ""));
      var head = S.h("div", "te-stop-head");
      head.appendChild(S.h("span", "ts-at-ic ts-k-" + s.kind, S.icons[s.kind] || S.icons.place));
      var tx = S.h("div", "ts-at-tx"); tx.appendChild(S.txt("b", "", (s.code ? s.code + " · " : "") + s.name)); tx.appendChild(S.txt("span", "", s.sub || S.KIND_LABEL[s.kind]));
      head.appendChild(tx);
      var up = S.iconBtn("up", "Move up"), dn = S.iconBtn("down", "Move down"), rm = S.iconBtn("close", "Remove this stop", "te-danger");
      up.disabled = i === 0; dn.disabled = i === draft.stops.length - 1;
      up.addEventListener("click", function (e) { e.stopPropagation(); move(i, -1); });
      dn.addEventListener("click", function (e) { e.stopPropagation(); move(i, 1); });
      rm.addEventListener("click", function (e) { e.stopPropagation(); remove(i); });
      head.appendChild(up); head.appendChild(dn); head.appendChild(rm);
      head.addEventListener("click", function () {
        sel = sel === i ? -1 : i; render(); markSelected();
        if (sel === i) S.map.easeTo({ center: [s.lon, s.lat], zoom: Math.max(S.map.getZoom(), 9), duration: 700 });
      });
      card.appendChild(head);
      if (i === sel) {
        var b = S.h("div", "te-stop-body");
        var nameI = textInput(s.name, "Name", function (v) { s.name = v; });
        nameI.addEventListener("change", function () { S.preview(draft, false); markSelected(); });
        b.appendChild(nameI);
        b.appendChild(segmented(["airport", "stay", "place"], s.kind, S.KIND_LABEL, true, function (k) { s.kind = k; if (k !== "airport") delete s.code; changed(false); }));
        if (i > 0 && s.leg.mode === "flight") b.appendChild(textInput(s.leg.no, "Flight number", function (v) { if (v.trim()) s.leg.no = v.trim().toUpperCase(); else delete s.leg.no; }));
        var note = document.createElement("textarea");
        note.value = s.note || ""; note.placeholder = "A note to show on arrival"; note.maxLength = 280;
        note.addEventListener("input", function () { if (note.value.trim()) s.note = note.value; else delete s.note; });
        b.appendChild(note);
        card.appendChild(b);
      }
      stops.appendChild(card);
    });
    root.appendChild(stops);

    var sw = S.h("div", "te-search", S.icons.search);
    els.search = document.createElement("input");
    els.search.type = "search"; els.search.placeholder = "Add an airport, hotel or place"; els.search.autocomplete = "off";
    els.search.setAttribute("aria-label", "Add an airport, hotel or place");
    els.search.addEventListener("input", onSearch);
    sw.appendChild(els.search);
    root.appendChild(sw);
    els.results = S.h("div", "te-results");
    root.appendChild(els.results);
    els.hint = S.txt("p", "te-hint", draft.stops.length ? "Or click the map to pin a place. Drag a pin to move it." : "Start with the departure airport, e.g. SIN.");
    root.appendChild(els.hint);

    var foot = S.h("div", "te-foot");
    els.save = S.txt("button", "te-save", "Save trip"); els.save.type = "button";
    els.save.addEventListener("click", save);
    els.status = S.txt("span", "te-status", pending ? "Finding the route…" : "");
    foot.appendChild(els.save); foot.appendChild(els.status);
    if (original) {
      var del = S.iconBtn("trash", "Delete this trip", "te-danger");
      del.addEventListener("click", removeTrip);
      foot.appendChild(del);
    }
    root.appendChild(foot);
    body.appendChild(root);
    body.scrollTop = keepScroll;
    renderResults();
  }
  function renderResults() {
    if (!els.results) return;
    els.results.innerHTML = "";
    results.forEach(function (r) {
      var b = S.h("button", ""); b.type = "button";
      b.appendChild(S.h("span", "ts-at-ic ts-k-" + r.kind, S.icons[r.kind] || S.icons.place));
      var tx = S.h("div", "ts-at-tx"); tx.appendChild(S.txt("b", "", (r.code ? r.code + " · " : "") + r.name)); tx.appendChild(S.txt("span", "", r.sub || ""));
      b.appendChild(tx);
      b.addEventListener("click", function () { addStop(r); });
      els.results.appendChild(b);
    });
    if (els.hint) els.hint.hidden = results.length > 0;
  }

  // ---------------------------------------------------------------- save / cancel / delete
  function cleanCopy() {
    var out = JSON.parse(JSON.stringify(draft, function (k, v) { return k === "_k" || k === "sample" || k === "db" ? undefined : v; }));
    out.title = (out.title || "").trim() || "Untitled trip";
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(out.start || "")) delete out.start;
    return out;
  }
  function whenRouted() {
    return new Promise(function (res) { (function wait() { if (!pending) res(); else setTimeout(wait, 150); })(); });
  }
  function commit(list, done) {
    els.save.disabled = true; status("Saving…");
    S.store.save(list).then(function (msg) {
      S.setJourneys(list);
      finish(done);
      return msg;
    }).catch(function (err) {
      els.save.disabled = false;
      status((err && err.message) || "Could not save. Try again.", "err");
    });
  }
  function save() {
    if (draft.stops.length < 2) { status("Add at least two stops.", "err"); return; }
    if (draft.start && !/^\d{4}-(0[1-9]|1[0-2])$/.test(draft.start)) { status("Month looks like 2026-08.", "err"); return; }
    els.save.disabled = true;
    whenRouted().then(function () {
      var saved = cleanCopy(), list = S.journeys.slice(), at = -1;
      list.forEach(function (j, i) { if (j.id === saved.id) at = i; });
      if (at >= 0) list[at] = saved; else list.push(saved);
      commit(list, saved);
    });
  }
  function removeTrip() {
    if (Date.now() - armedDelete > 4000) { armedDelete = Date.now(); status("Click the bin again to delete this trip.", "err"); return; }
    commit(S.journeys.filter(function (j) { return j.id !== draft.id; }), null);
  }
  function finish(journey) {
    draft = null; els = {}; results = []; sel = -1; armedDelete = 0;
    S.on("cancel", null); S.on("mapclick", null); S.on("stopdrag", null); S.on("stopclick", null);
    S.endEdit(journey);
  }
  function cancel() { finish(original); }

  function mount(api, journey) {
    S = api; original = journey || null; sel = -1; pending = 0; results = []; armedDelete = 0;
    draft = journey ? clone(journey) : { id: newId(), title: "", start: thisMonth(), stops: [] };
    draft.stops.forEach(function (s, i) {
      if (i === 0) return;
      if (!s.leg) s.leg = { mode: defaultMode(draft.stops[i - 1], s) };
      s.leg._k = legKey(i); // stored routes are taken as current
    });
    S.titleEl.textContent = journey ? "Edit trip" : "New trip";
    S.on("cancel", cancel); S.on("mapclick", onMapClick); S.on("stopdrag", onDrag);
    S.on("stopclick", function (i) { sel = i; render(); markSelected(); });
    render();
    S.preview(draft, draft.stops.length > 0);
  }

  window.TravelSimEditor = { mount: mount };
})();
