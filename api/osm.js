// Vercel Serverless Function: /api/osm?lat=..&lng=..&radius=3000
// Holt WLAN- und Steckdosen-Angaben aus OpenStreetMap (Overpass API). Kostenlos, kein Schlüssel.
// Die Daten sind lückenhaft: fehlt eine Angabe, heißt das NICHT, dass es kein WLAN gibt.

// Öffentliche Overpass-Server (der zweite springt ein, falls der erste blockiert oder überlastet ist)
const SERVER = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
];

const cache = new Map();
const CACHE_MS = 24 * 60 * 60 * 1000; // 24 Stunden: schont den öffentlichen Overpass-Server

// Eigenes Tageslimit pro Serverinstanz (zusätzlich zum Cache)
const MAX_PRO_TAG = Number(process.env.MAX_OSM_PER_DAY || 200);
let zaehler = { tag: "", n: 0 };

module.exports = async function handler(req, res) {
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);
  const radius = Math.min(Math.max(Number(req.query.radius) || 3000, 200), 10000);

  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return res.status(400).json({ error: "Ungültiger Standort." });
  }

  // Standort grob runden (~1 km) und den Suchradius dafür etwas vergrößern -> Cache trifft oft
  const rLat = Number(lat.toFixed(2));
  const rLng = Number(lng.toFixed(2));
  const R = Math.min(Math.round((radius + 1500) / 500) * 500, 6000);
  const key = `${rLat}|${rLng}|${R}`;

  const hit = cache.get(key);
  if (hit && Date.now() - hit.zeit < CACHE_MS) {
    return res.status(200).json({ places: hit.places, cached: true });
  }

  const heute = new Date().toISOString().slice(0, 10);
  if (zaehler.tag !== heute) zaehler = { tag: heute, n: 0 };
  if (zaehler.n >= MAX_PRO_TAG) {
    return res.status(429).json({ error: "OSM-Tageslimit erreicht." });
  }
  zaehler.n++;

  // Nur einfache, schnelle Filter (genaue Art + Name). Welche Orte WLAN/Steckdosen haben,
  // sortieren wir danach selbst aus. Teure Regex-Suchen über alle Schlüssel vermeiden wir.
  const arten = ["cafe", "library", "coworking_space", "restaurant", "fast_food", "bar", "pub"];
  const around = `(around:${R},${rLat},${rLng})`;
  const query = `[out:json][timeout:15];(
    ${arten.map((a) => `nwr${around}["amenity"="${a}"]["name"];`).join("\n    ")}
  );out tags center 1500;`;

  try {
    // Erst der Haupt-Server, bei Fehler ein zweiter. Gründe landen in "detail" zur Fehlersuche.
    let data = null;
    const gruende = [];
    for (const url of SERVER) {
      try {
        const r = await fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            "User-Agent": "Spotfinder-Schulprojekt/1.0",
          },
          body: "data=" + encodeURIComponent(query),
          signal: AbortSignal.timeout(7000),
        });
        if (!r.ok) { gruende.push(new URL(url).hostname + ": Status " + r.status); continue; }
        data = await r.json();
        break;
      } catch (e) {
        gruende.push(new URL(url).hostname + ": " + (e && e.name === "TimeoutError" ? "zu langsam" : "keine Verbindung"));
      }
    }
    if (!data) {
      console.error("Overpass Fehler", gruende.join("; "));
      return res.status(502).json({ error: "OpenStreetMap gerade nicht erreichbar.", detail: gruende.join("; ") });
    }

    const places = (data.elements || [])
      .map((el) => {
        const t = el.tags || {};
        const la = el.lat != null ? el.lat : el.center && el.center.lat;
        const lo = el.lon != null ? el.lon : el.center && el.center.lon;
        if (la == null || lo == null || !t.name) return null;

        let wifi = null;
        if (t.internet_access) {
          wifi = ["wlan", "wifi", "yes"].includes(t.internet_access) ? true : t.internet_access === "no" ? false : null;
        }
        let outlets = null;
        if (t.power_supply === "yes") outlets = true;
        else if (t.power_supply === "no") outlets = false;
        if (Object.keys(t).some((k) => k.startsWith("socket:") && t[k] !== "no")) outlets = true;

        // Weitere Namen (Marke, offizieller Name ...) und Adresse helfen beim Zuordnen zum Google-Ort
        const alt = [t.alt_name, t.official_name, t.brand, t.short_name, t["name:de"]]
          .filter(Boolean).flatMap((x) => String(x).split(";")).map((x) => x.trim()).filter((x) => x && x !== t.name);

        return {
          name: t.name,
          amenity: t.amenity || null,
          street: t["addr:street"] || null,
          housenumber: t["addr:housenumber"] || null,
          postcode: t["addr:postcode"] || null,
          ...(alt.length ? { alt } : {}),
          lat: la,
          lng: lo,
          wifi,
          wifiKostenlos: t["internet_access:fee"] === "no" ? true : null,
          outlets,
        };
      })
      .filter((p) => p && (p.wifi !== null || p.outlets !== null));

    cache.set(key, { zeit: Date.now(), places });
    return res.status(200).json({ places, cached: false });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: "Serverfehler." });
  }
};
