// Vercel Serverless Function: /api/osm?lat=..&lng=..&radius=3000
// Holt WLAN- und Steckdosen-Angaben aus OpenStreetMap (Overpass API). Kostenlos, kein Schlüssel.
// Die Daten sind lückenhaft: fehlt eine Angabe, heißt das NICHT, dass es kein WLAN gibt.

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
  const R = Math.min(Math.round((radius + 1500) / 500) * 500, 12000);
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

  const art = "^(cafe|library|restaurant|fast_food|bar|pub|coworking_space)$";
  const around = `(around:${R},${rLat},${rLng})`;
  const query = `[out:json][timeout:20];(
    nwr${around}["amenity"~"${art}"]["internet_access"];
    nwr${around}["amenity"~"${art}"]["power_supply"];
    nwr${around}["amenity"~"${art}"]["~"^"socket:"~"."];
    nwr${around}["amenity"="library"]["name"];
  );out center tags 400;`;

  try {
    const r = await fetch("https://overpass-api.de/api/interpreter", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": "Spotfinder-Schulprojekt/1.0",
      },
      body: "data=" + encodeURIComponent(query),
    });
    if (!r.ok) {
      console.error("Overpass Fehler", r.status);
      return res.status(502).json({ error: "OpenStreetMap gerade nicht erreichbar." });
    }
    const data = await r.json();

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

        return {
          name: t.name,
          lat: la,
          lng: lo,
          wifi,
          wifiKostenlos: t["internet_access:fee"] === "no" ? true : null,
          outlets,
        };
      })
      .filter(Boolean);

    cache.set(key, { zeit: Date.now(), places });
    return res.status(200).json({ places, cached: false });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: "Serverfehler." });
  }
};
