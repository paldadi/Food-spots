// Vercel Serverless Function: /api/spots?lat=..&lng=..&type=restaurant&radius=1000
// Der Google-Schlüssel liegt NUR hier auf dem Server (Umgebungsvariable GOOGLE_API_KEY).

const ERLAUBTE_TYPEN = [
  "restaurant",
  "cafe",
  "bar",
  "fast_food_restaurant",
  "ice_cream_shop",
  "park",
];

// Nur Felder der "Pro"-Stufe -> 5.000 freie Anfragen pro Monat.
// (Bewertungen/Öffnungszeiten würden in die teurere "Enterprise"-Stufe mit nur 1.000 frei fallen.)
const FIELD_MASK = [
  "places.id",
  "places.displayName",
  "places.formattedAddress",
  "places.location",
  "places.primaryTypeDisplayName",
  "places.googleMapsUri",
].join(",");

// Schutz 1: Cache (gleiche Gegend + Kategorie = keine neue Google-Anfrage)
const cache = new Map();
const CACHE_MS = 60 * 60 * 1000; // 1 Stunde

// Schutz 2: eigenes Tageslimit (zusätzlich zum Limit in der Google Cloud Console)
const MAX_PRO_TAG = Number(process.env.MAX_REQUESTS_PER_DAY || 30);
let zaehler = { tag: "", n: 0 };

module.exports = async function handler(req, res) {
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);
  const type = String(req.query.type || "restaurant");
  const radius = Math.min(Math.max(Number(req.query.radius) || 1000, 200), 5000);

  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return res.status(400).json({ error: "Ungültiger Standort." });
  }
  if (!ERLAUBTE_TYPEN.includes(type)) {
    return res.status(400).json({ error: "Ungültige Kategorie." });
  }
  if (!process.env.GOOGLE_API_KEY) {
    return res.status(500).json({ error: "GOOGLE_API_KEY fehlt in Vercel." });
  }

  // Standort auf ~1 km runden, damit der Cache oft trifft
  const rLat = lat.toFixed(2);
  const rLng = lng.toFixed(2);
  const key = `${rLat}|${rLng}|${type}|${radius}`;

  const hit = cache.get(key);
  if (hit && Date.now() - hit.zeit < CACHE_MS) {
    res.setHeader("Cache-Control", "public, s-maxage=3600");
    return res.status(200).json({ places: hit.places, cached: true });
  }

  const heute = new Date().toISOString().slice(0, 10);
  if (zaehler.tag !== heute) zaehler = { tag: heute, n: 0 };
  if (zaehler.n >= MAX_PRO_TAG) {
    return res.status(429).json({ error: "Tageslimit erreicht. Morgen wieder!" });
  }
  zaehler.n++;

  try {
    const r = await fetch("https://places.googleapis.com/v1/places:searchNearby", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": process.env.GOOGLE_API_KEY,
        "X-Goog-FieldMask": FIELD_MASK,
      },
      body: JSON.stringify({
        includedTypes: [type],
        maxResultCount: 12,
        rankPreference: "POPULARITY",
        languageCode: "de",
        locationRestriction: {
          circle: { center: { latitude: Number(rLat), longitude: Number(rLng) }, radius },
        },
      }),
    });

    if (!r.ok) {
      const t = await r.text();
      console.error("Google Fehler", r.status, t);
      return res.status(502).json({ error: "Google hat die Anfrage abgelehnt." });
    }

    const data = await r.json();
    const places = (data.places || []).map((p) => ({
      id: p.id,
      name: p.displayName && p.displayName.text,
      address: p.formattedAddress,
      lat: p.location && p.location.latitude,
      lng: p.location && p.location.longitude,
      kind: p.primaryTypeDisplayName && p.primaryTypeDisplayName.text,
      url: p.googleMapsUri,
    }));

    cache.set(key, { zeit: Date.now(), places });
    res.setHeader("Cache-Control", "public, s-maxage=3600");
    return res.status(200).json({ places, cached: false });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: "Serverfehler." });
  }
};
