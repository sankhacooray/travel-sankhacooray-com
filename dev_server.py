#!/usr/bin/env python3
"""Local dev server for travel.sankhacooray.com.

Serves the static site and lets the trip editor save on localhost:

  GET /api/ping      -> {"ok": true, "dev": true}   (the page uses this to unlock editing)
  PUT /api/journeys  -> body {"journeys": [...]}    rewrites journeys.js
  GET /api/db/journeys -> trips built from the private travel database
                          (../travel-sankhacooray-com-db/flights.json). Only the public
                          parts of a flight leave it: airports, flight number, month.
                          Shown on localhost only; a trip reaches journeys.js (and the
                          live site) when it is opened in the editor and saved.

Bound to 127.0.0.1 only. The one writable file is journeys.js.
Usage: python3 dev_server.py [port]   (default 4480)
"""
import datetime
import json
import math
import re
import os
import sys
import tempfile
from zoneinfo import ZoneInfo
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.abspath(__file__))
TARGET = os.path.join(ROOT, "journeys.js")
MAX_BODY = 2 * 1024 * 1024
HEADER = (
    "// Journeys for the trip simulator. Written by the editor (dev_server.py locally,\n"
    "// the gate + bake workflow in production). Edit through the site, not by hand.\n"
)


DB_DIR = os.environ.get("TRAVEL_DB_DIR") or os.path.join(ROOT, "..", "travel-sankhacooray-com-db")
DB_FLIGHTS = os.path.join(DB_DIR, "flights.json")
MIN_PHOTOS = 3        # a photo place needs this many photos to become a stop
PLACES_PER_DAY = 4    # the busiest ones of a day
HOTEL_KM = 0.9        # photos this close to a hotel are the hotel, not a separate place
RIDE_MODE = {"car": "taxi", "taxi": "taxi", "bike": "taxi", "bus": "bus", "train": "train", "ferry": "ferry"}
HOME = (os.environ.get("TRAVEL_HOME") or "SIN").upper()   # a trip ends when a flight lands here


def _airports():
    """IATA -> (lat, lon) from the site's own airport table."""
    out = {}
    try:
        text = open(os.path.join(ROOT, "journeys", "airports.js"), encoding="utf-8").read()
        for row in json.loads(text[text.index('"'):text.rindex('"') + 1]).split("\n"):
            p = row.split("|")
            if len(p) >= 6:
                out[p[0]] = (float(p[4]), float(p[5]))
    except (OSError, ValueError):
        pass
    return out


def _day(f):
    return datetime.date.fromisoformat(f["date"])


def _ordered(flights):
    """By date; within one day follow the chain (the next flight leaves from where the last one landed)."""
    out, at, pool = [], None, sorted(flights, key=lambda f: (f["date"], f.get("departureTime") or "99:99"))
    while pool:
        same = [f for f in pool if f["date"] == pool[0]["date"]]
        pick = next((f for f in same if f["from"]["iata"] == at), same[0])
        pool.remove(pick)
        out.append(pick)
        at = pick["to"]["iata"]
    return out


def _stop(port, coords, leg=None, note=""):
    lat, lon = coords[port["iata"]]
    stop = {"kind": "airport", "code": port["iata"], "name": port.get("name") or port["iata"],
            "sub": port.get("city") or "", "cc": port.get("country") or "", "lat": lat, "lon": lon}
    if note:
        stop["note"] = note
    if leg:
        stop["leg"] = leg
    return stop


def _title(legs):
    """Cities stayed in, skipping same-day and overnight connections."""
    cities = []
    for i, f in enumerate(legs[:-1]):
        gap = (_day(legs[i + 1]) - _day(f)).days
        transit = gap == 0 or (gap == 1 and (f.get("departureTime") or "") >= "17:00" and f.get("distanceKm", 0) > 4000)
        city = f["to"].get("city") or f["to"]["iata"]
        if not transit and f["to"]["iata"] != HOME and city not in cities:
            cities.append(city)
    if not cities:
        last = legs[-1]["to"] if legs[-1]["to"]["iata"] != HOME or len(legs) == 1 else legs[0]["to"]
        return "%s to %s" % (legs[0]["from"].get("city") or legs[0]["from"]["iata"], last.get("city") or last["iata"])
    if len(cities) == 1:
        return "%s to %s" % (legs[0]["from"].get("city") or legs[0]["from"]["iata"], cities[0])
    if len(cities) > 3:
        return "%s, %s and %d more" % (cities[0], cities[1], len(cities) - 2)
    return ", ".join(cities[:-1]) + " and " + cities[-1]


def _db_list(name, key):
    try:
        with open(os.path.join(DB_DIR, name), encoding="utf-8") as fh:
            return [r for r in json.load(fh).get(key, []) if isinstance(r, dict)]
    except (OSError, ValueError):
        return []


def _km(a, b):
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 6371 * 2 * math.asin(math.sqrt(h))


def _short(day):
    return datetime.date.fromisoformat(day).strftime("%d %b").lstrip("0")


def _ground(port, start, end, stays, places, rides):
    """Stops on the ground between landing at `port` and the next take-off: hotel
    stays (check-in inside the window), then the places photos were taken at.
    `start`/`end` are "YYYY-MM-DDTHH:MM". Rides only decide how a leg was travelled."""
    here = (port["lat"], port["lon"])
    events = []
    # photo places in the window and in this region (not the airport itself)
    seen = []
    for p in places:
        when = "%sT%s" % (p.get("date"), p.get("firstTime") or "12:00")
        at = (p["lat"], p["lon"])
        if start <= when <= end and 1.5 <= _km(here, at) <= 300:
            seen.append((when, p, at))
    hotels = []
    for s in stays:
        if s.get("status") == "cancelled" or s.get("lat") is None or s.get("lon") is None or not s.get("checkIn"):
            continue
        at = (float(s["lat"]), float(s["lon"]))
        last_day = s.get("checkOut") or s["checkIn"]
        if _km(here, at) > 300 or not (start[:10] <= s["checkIn"] <= end[:10]):
            continue
        # When did the stay start? The first photo taken at the hotel, else the evening of the check-in day.
        near = sorted(w for w, p, pat in seen if _km(pat, at) < HOTEL_KM and s["checkIn"] <= p["date"] <= last_day)
        if near:
            when = near[0]
        else:
            day = [("%sT%s" % (p["date"], p.get("lastTime") or p.get("firstTime") or "12:00")) for w, p, pat in seen if p["date"] == s["checkIn"]]
            when = max(day + ["%sT%s" % (s["checkIn"], s.get("checkInTime") or "15:00")])
        when = min(max(when, start), end)
        hotels.append(at)
        nights = s.get("nights") or 0
        note = "%s to %s" % (_short(s["checkIn"]), _short(s["checkOut"])) if s.get("checkOut") else _short(s["checkIn"])
        if nights:
            note += ", %d night%s" % (nights, "" if nights == 1 else "s")
        events.append((when + "~", {"_when": when, "_known": bool(near), "kind": "stay", "name": s.get("property") or "Stay", "sub": s.get("city") or "", "cc": s.get("country") or "",
                                    "lat": round(at[0], 5), "lon": round(at[1], 5), "note": note}))
    by_day = {}
    for when, p, at in seen:
        if (p.get("photos") or 0) >= MIN_PHOTOS and not any(_km(h, at) < HOTEL_KM for h in hotels):
            by_day.setdefault(p["date"], []).append((when, p))
    for day in by_day.values():
        keep = sorted(day, key=lambda x: -x[1]["photos"])[:PLACES_PER_DAY]
        for when, p in keep:
            span = p["firstTime"] if p.get("firstTime") == p.get("lastTime") else "%s to %s" % (p.get("firstTime"), p.get("lastTime"))
            events.append((when, {"_when": when, "_known": True, "_last": "%sT%s" % (p["date"], p.get("lastTime") or p["firstTime"]), "kind": "place", "name": p.get("name") or "Photo spot", "sub": _short(p["date"]), "cc": port.get("cc") or "",
                                  "lat": p["lat"], "lon": p["lon"], "note": "%d photos, %s" % (p["photos"], span)}))
    events.sort(key=lambda e: e[0])
    out, prev, prev_when = [], here, start
    for when, stop in events:
        when = when.rstrip("~")
        at = (stop["lat"], stop["lon"])
        if out and _km(prev, at) < 0.25 and stop["kind"] == out[-1]["kind"] == "place":
            continue                          # same spot again
        out.append(_leg(stop, prev, at, prev_when, when, rides))
        prev, prev_when = at, when
    if out:                                   # back to the airport for the next flight
        back = {"_back": True, "kind": "airport", "code": port["code"], "name": port["name"], "sub": port["sub"], "cc": port["cc"], "lat": port["lat"], "lon": port["lon"]}
        out.append(_leg(back, prev, here, prev_when, end, rides))
    return out


def _leg(stop, a, b, t0, t1, rides):
    """How this stop was reached: a ride receipt in the time window, else on foot when close, else by road."""
    km = _km(a, b)
    ride = next((r for r in rides if t0 <= "%sT%s" % (r.get("date"), r.get("time") or "00:00") <= t1 and r.get("mode") in RIDE_MODE), None)
    if ride and km > 0.4:
        rides.remove(ride)                    # one receipt backs one leg
        stop["_ride"] = ("%sT%s" % (ride["date"], ride.get("time") or "00:00"), ride.get("durationMin") or 0)
        stop["leg"] = {"mode": RIDE_MODE[ride["mode"]], "km": round(ride.get("distanceKm") or km, 1), "proof": ["receipt"]}
    else:
        stop["leg"] = {"mode": "walk" if km < 1.5 else "taxi", "km": round(km, 1), "guess": True}
    return stop


TZ_AIRPORT = {"SIN": "Asia/Singapore", "CMB": "Asia/Colombo", "AKL": "Pacific/Auckland", "CHC": "Pacific/Auckland", "ZQN": "Pacific/Auckland",
              "WLG": "Pacific/Auckland", "SYD": "Australia/Sydney", "MEL": "Australia/Melbourne", "TRV": "Asia/Kolkata", "CGK": "Asia/Jakarta",
              "HAN": "Asia/Ho_Chi_Minh", "SGN": "Asia/Ho_Chi_Minh", "CXR": "Asia/Ho_Chi_Minh"}
TZ_COUNTRY = {"SG": "Asia/Singapore", "LK": "Asia/Colombo", "NZ": "Pacific/Auckland", "AU": "Australia/Sydney", "IN": "Asia/Kolkata",
              "ID": "Asia/Jakarta", "VN": "Asia/Ho_Chi_Minh", "MY": "Asia/Kuala_Lumpur", "TH": "Asia/Bangkok", "JP": "Asia/Tokyo",
              "GB": "Europe/London", "NO": "Europe/Oslo", "AE": "Asia/Dubai", "QA": "Asia/Qatar", "HK": "Asia/Hong_Kong"}
UTC = datetime.timezone.utc


def _zone(port):
    """Time zone of an airport record ({iata|code, country|cc, lon})."""
    name = TZ_AIRPORT.get(port.get("iata") or port.get("code") or "") or TZ_COUNTRY.get(port.get("country") or port.get("cc") or "")
    if name:
        try:
            return ZoneInfo(name)
        except Exception:                      # no tz database on this machine
            pass
    return datetime.timezone(datetime.timedelta(hours=round((port.get("lon") or 0) / 15)))


def _utc(local, zone):
    return datetime.datetime.fromisoformat(local).replace(tzinfo=zone).astimezone(UTC)


def _flight_times(legs, coords):
    """Departure and arrival (UTC) of every flight. A missing departure time is taken from the
    boarding time in the notes, else fitted around the neighbouring flights, else midday."""
    H = datetime.timedelta(hours=1)
    dur = [H * ((f.get("distanceKm") or 0) / 820.0 + 0.45) for f in legs]
    dep, known = [], []
    for f in legs:
        zone = _zone(dict(f["from"], lon=coords[f["from"]["iata"]][1]))
        t = f.get("departureTime") or ""
        ok = bool(re.match(r"^\d\d:\d\d$", t))
        if not ok:
            m = re.search(r"boarding (\d\d:\d\d)", f.get("notes") or "")
            if m:
                dep.append(_utc("%sT%s" % (f["date"], m.group(1)), zone) + H * 0.6)
                known.append(False)
                continue
        dep.append(_utc("%sT%s" % (f["date"], t), zone) if ok else None)
        known.append(ok)
    for n, f in enumerate(legs):                # fit the ones still missing
        if dep[n] is None:
            zone = _zone(dict(f["from"], lon=coords[f["from"]["iata"]][1]))
            day0, day1 = _utc(f["date"] + "T00:00", zone), _utc(f["date"] + "T23:59", zone)
            nxt = dep[n + 1] if n + 1 < len(legs) else None
            prv = dep[n - 1] + dur[n - 1] if n and dep[n - 1] else None
            if nxt and day0 <= nxt - 2 * H - dur[n] <= day1:
                dep[n] = nxt - 2 * H - dur[n]
            elif prv and day0 <= prv + 2 * H <= day1:
                dep[n] = prv + 2 * H
            else:
                dep[n] = _utc(f["date"] + "T12:00", zone)
    return dep, [d + x for d, x in zip(dep, dur)], known


def _clock(stops, legs, coords):
    """Give every stop an arrival and a departure in its own local time ("arr", "dep", "tz" minutes).
    Known: flight times on the pass, photo times, ride pickups. The rest is fitted between them."""
    H, M = datetime.timedelta(hours=1), datetime.timedelta(minutes=1)
    dep, arr, known = _flight_times(legs, coords)
    zones, n, zone = [], -1, _zone(stops[0])
    arrs, deps, est = [None] * len(stops), [None] * len(stops), [True] * len(stops)
    flight_of = {}
    for i, s in enumerate(stops):
        if s.get("leg", {}).get("mode") == "flight":
            n += 1
            zone = _zone(s)
            flight_of[i] = n
            arrs[i], est[i] = arr[n], not known[n]
        elif i == 0:
            arrs[i], deps[i], est[i] = dep[0] - 2 * H, dep[0], not known[0]
        elif s.get("_back"):
            arrs[i] = dep[n + 1] - 1.5 * H
        else:
            arrs[i], est[i] = _utc(s["_when"], zone), not s.get("_known")
        zones.append(zone)
    for i in range(len(stops) - 1):
        nxt = stops[i + 1]
        if i + 1 in flight_of:
            deps[i] = dep[flight_of[i + 1]]
            continue
        last = _utc(stops[i]["_last"], zones[i]) if stops[i].get("_last") else arrs[i]
        km = nxt.get("leg", {}).get("km") or 0
        ride = nxt.get("_ride")
        if ride:
            deps[i] = max(_utc(ride[0], zones[i]), arrs[i])
            done = deps[i] + M * (ride[1] or km * 2.4 + 3)
            arrs[i + 1] = min(arrs[i + 1], done) if arrs[i + 1] > done and not nxt.get("_back") else max(arrs[i + 1], done) if arrs[i + 1] < done else arrs[i + 1]
        else:
            travel = M * (km * 12 if nxt.get("leg", {}).get("mode") == "walk" else km * 2.4 + 3)
            deps[i] = max(last, arrs[i + 1] - travel)
    for i in range(len(stops)):                 # never run backwards
        if i:
            arrs[i] = max(arrs[i], deps[i - 1] + M)
        if deps[i] is not None:
            deps[i] = max(deps[i], arrs[i])
    for i, s in enumerate(stops):
        local = arrs[i].astimezone(zones[i])
        s["arr"] = local.strftime("%Y-%m-%dT%H:%M")
        s["tz"] = int(local.utcoffset().total_seconds() // 60)
        if deps[i] is not None:
            s["dep"] = deps[i].astimezone(zones[i]).strftime("%Y-%m-%dT%H:%M")
        if est[i]:
            s["est"] = True
        for k in [k for k in s if k.startswith("_")]:
            del s[k]


def db_journeys():
    """Group the flights of the travel database into trips. Nothing personal is copied."""
    with open(DB_FLIGHTS, encoding="utf-8") as fh:
        flights = [f for f in json.load(fh).get("flights", []) if f.get("date") and f.get("from", {}).get("iata") and f.get("to", {}).get("iata")]
    coords = _airports()
    trips, cur = [], []
    for f in _ordered(flights):
        if f["from"]["iata"] not in coords or f["to"]["iata"] not in coords:
            continue
        # a new trip: nothing open, the chain is broken, or a long silence
        if cur and (cur[-1]["to"]["iata"] != f["from"]["iata"] or (_day(f) - _day(cur[-1])).days > 60):
            trips.append(cur)
            cur = []
        cur.append(f)
        if f["to"]["iata"] == HOME:
            trips.append(cur)
            cur = []
    if cur:
        trips.append(cur)
    stays, places, rides = _db_list("stays.json", "stays"), _db_list("places.json", "places"), _db_list("ground.json", "rides")
    out = []
    for legs in trips:
        stops = [_stop(legs[0]["from"], coords)]
        pool = list(rides)
        for n, f in enumerate(legs):
            when = _day(f).strftime("%d %b %Y").lstrip("0")
            proof = [v for v in ("boardingPass", "ticket") if v in (f.get("validation") or ["boardingPass"])]
            stops.append(_stop(f["to"], coords, {"mode": "flight", "no": "%s%s" % (f.get("carrier", ""), f.get("flightNumber", "")),
                                                 "km": f.get("distanceKm") or 0, "proof": proof},
                               "Flew %s" % when))
            if n + 1 < len(legs):
                nxt = legs[n + 1]
                stops.extend(_ground(stops[-1], "%sT%s" % (f["date"], f.get("departureTime") or "00:00"),
                                     "%sT%s" % (nxt["date"], nxt.get("departureTime") or "23:59"), stays, places, pool))
        _clock(stops, legs, coords)
        out.append({"id": "db-%s-%s" % (legs[0]["date"], legs[0]["to"]["iata"].lower()), "title": _title(legs),
                    "start": legs[0]["date"][:7], "db": True, "stops": stops})
    return out


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _json(self, code, obj):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.split("?")[0] == "/api/ping":
            return self._json(200, {"ok": True, "dev": True})
        if self.path.split("?")[0] == "/api/db/journeys":
            try:
                return self._json(200, {"ok": True, "journeys": db_journeys()})
            except (OSError, ValueError, KeyError) as err:
                return self._json(200, {"ok": False, "journeys": [], "message": "Travel database not readable: %s" % err})
        return super().do_GET()

    def do_PUT(self):
        if self.path.split("?")[0] != "/api/journeys":
            return self._json(404, {"ok": False, "message": "Not found."})
        # Same-origin only: a page on another site must not be able to write here.
        origin = self.headers.get("Origin")
        host = self.headers.get("Host", "")
        if origin and origin not in ("http://" + host, "https://" + host):
            return self._json(403, {"ok": False, "message": "Cross-origin write refused."})
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        if length <= 0 or length > MAX_BODY:
            return self._json(413, {"ok": False, "message": "Body missing or too large."})
        try:
            data = json.loads(self.rfile.read(length).decode("utf-8"))
            journeys = data["journeys"]
            if not isinstance(journeys, list) or not all(
                isinstance(j, dict) and isinstance(j.get("stops"), list) for j in journeys
            ):
                raise ValueError("journeys must be a list of trips with stops")
        except (ValueError, KeyError, TypeError) as err:
            return self._json(400, {"ok": False, "message": "Bad payload: %s" % err})
        text = HEADER + "window.TRAVEL_JOURNEYS = " + json.dumps(journeys, ensure_ascii=False, separators=(",", ":")) + ";\n"
        fd, tmp = tempfile.mkstemp(dir=ROOT, prefix=".journeys-", suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(text)
            os.replace(tmp, TARGET)
        except OSError as err:
            if os.path.exists(tmp):
                os.unlink(tmp)
            return self._json(500, {"ok": False, "message": str(err)})
        return self._json(200, {"ok": True, "count": len(journeys)})

    def log_message(self, fmt, *args):
        if "/api/" in (self.path or ""):
            super().log_message(fmt, *args)


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 4480
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    print("Serving HTTP on http://localhost:%d (trip editor saves enabled)" % port, flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
