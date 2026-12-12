// Vercel Serverless Function: /api/spots?lat=..&lng=..&type=restaurant&radius=1000
// type=random sucht über mehrere Kategorien gleichzeitig.
// Der Google-Schlüssel liegt NUR hier auf dem Server (Umgebungsvariable GOOGLE_API_KEY).

const TYPEN = {
  restaurant: ["restaurant"],
  cafe: ["cafe"],
  bar: ["bar"],
  fast_food_restaurant: ["fast_food_restaurant"],
  ice_cream_shop: ["ice_cream_shop"],
  random: ["restaurant", "cafe", "fast_food_restaurant", "bar", "ice_cream_shop"],
  lernen: ["library", "cafe"],
};

// Mit Bewertungen = "Enterprise"-Stufe -> nur 1.000 freie Anfragen pro Monat.
// Ohne Bewertungen = "Pro"-Stufe -> 5.000 frei. Umschalten in Vercel: MIT_BEWERTUNGEN=false
const MIT_BEWERTUNGEN = process.env.MIT_BEWERTUNGEN !== "false";

// Nur echte Essens-Orte: Die Hauptart des Ortes (z. B. "italian_restaurant", "cafe")
// muss ein Essens-Wort enthalten. So fliegen Wellness, Hotels, Fitness usw. raus.
const ESSEN_WOERTER = new Set([
  "restaurant", "cafe", "coffee", "bar", "pub", "bakery", "sandwich", "cream", "meal",
  "tea", "dessert", "donut", "bagel", "deli", "juice", "candy", "chocolate", "gelato",
  "snack", "brewery", "winery", "food", "diner", "bistro", "brasserie", "grill",
  "buffet", "pizza", "burger", "steak", "sushi", "ramen", "kebab",
]);
function nurEssen(p) {
  if (!p.primaryType) return false;
  return p.primaryType.toLowerCase().split("_").some((w) => ESSEN_WOERTER.has(w));
}

const FIELD_MASK = [
  "places.id",
  "places.displayName",
  "places.formattedAddress",
  "places.location",
  "places.primaryTypeDisplayName",
  "places.googleMapsUri",
  "places.photos",
  "places.primaryType",
  // Bewertungen, Öffnungszeiten, Webseite, Telefon und Preisniveau gehören alle zur "Enterprise"-Stufe
  // (1.000 frei im Monat); die zusätzlichen Felder kosten also nicht mehr als Bewertungen allein.
  ...(MIT_BEWERTUNGEN ? ["places.rating", "places.userRatingCount", "places.regularOpeningHours", "places.websiteUri", "places.nationalPhoneNumber", "places.priceLevel"] : []),
].join(",");

// Schutz 1: Cache (gleiche Gegend + Kategorie = keine neue Google-Anfrage)
const cache = new Map();
const CACHE_MS = 60 * 60 * 1000; // 1 Stunde

// Schutz 2: eigenes Tageslimit (zusätzlich zum Limit in der Google Cloud Console)
const MAX_PRO_TAG = Number(process.env.MAX_REQUESTS_PER_DAY || 30);
let zaehler = { tag: "", n: 0 };

// Für die Kategorie "Lernen" sind auch Bibliotheken erlaubt
function nurLernen(p) {
  const art = (p.primaryType || "").toLowerCase().split("_");
  return art.includes("library") || nurEssen(p);
}

module.exports = async function handler(req, res) {
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);
  const type = String(req.query.type || "random");
  const radius = Math.min(Math.max(Number(req.query.radius) || 1000, 200), 50000);

  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return res.status(400).json({ error: "Ungültiger Standort." });
  }
  if (!TYPEN[type]) {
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
        includedTypes: TYPEN[type],
        maxResultCount: 20,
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
      return res.status(502).json({ error: "Google hat die Anfrage abgelehnt. Prüf API und Abrechnung." });
    }

    const data = await r.json();
    const places = (data.places || []).filter(type === "lernen" ? nurLernen : nurEssen).map((p) => ({
      id: p.id,
      name: p.displayName && p.displayName.text,
      address: p.formattedAddress,
      lat: p.location && p.location.latitude,
      lng: p.location && p.location.longitude,
      kind: p.primaryTypeDisplayName && p.primaryTypeDisplayName.text,
      url: p.googleMapsUri,
      photo: p.photos && p.photos[0] ? p.photos[0].name : null,
      photoBy:
        p.photos && p.photos[0] && p.photos[0].authorAttributions && p.photos[0].authorAttributions[0]
          ? p.photos[0].authorAttributions[0].displayName
          : null,
      type: p.primaryType || null,
      hours: p.regularOpeningHours
        ? {
            openNow: p.regularOpeningHours.openNow,
            week: p.regularOpeningHours.weekdayDescriptions || [],
            periods: p.regularOpeningHours.periods || [],
          }
        : null,
      rating: p.rating || null,
      ratingCount: p.userRatingCount || 0,
      website: p.websiteUri || null,
      phone: p.nationalPhoneNumber || null,
      priceLevel: p.priceLevel || null,
    }));

    cache.set(key, { zeit: Date.now(), places });
    return res.status(200).json({ places, cached: false });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: "Serverfehler." });
  }
};
