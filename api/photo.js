// Vercel Serverless Function: /api/photo?name=places/XYZ/photos/ABC
// Holt EIN Bild von Google und reicht es weiter. Der Schlüssel bleibt auf dem Server.

const NAME_OK = /^places\/[A-Za-z0-9_-]+\/photos\/[A-Za-z0-9_-]+$/;

// Eigenes Tageslimit nur für Bilder (jedes Bild = ein Google-Abruf)
const MAX_FOTOS_TAG = Number(process.env.MAX_PHOTOS_PER_DAY || 30);
let zaehler = { tag: "", n: 0 };

module.exports = async function handler(req, res) {
  const name = String(req.query.name || "");
  if (!NAME_OK.test(name)) return res.status(400).send("Ungültiges Foto.");
  if (!process.env.GOOGLE_API_KEY) return res.status(500).send("GOOGLE_API_KEY fehlt.");

  const heute = new Date().toISOString().slice(0, 10);
  if (zaehler.tag !== heute) zaehler = { tag: heute, n: 0 };
  if (zaehler.n >= MAX_FOTOS_TAG) return res.status(429).send("Foto-Tageslimit erreicht.");
  zaehler.n++;

  try {
    // Schritt 1: Google gibt die Bild-Adresse zurück
    const meta = await fetch(
      `https://places.googleapis.com/v1/${name}/media?maxWidthPx=500&skipHttpRedirect=true`,
      { headers: { "X-Goog-Api-Key": process.env.GOOGLE_API_KEY } }
    );
    if (!meta.ok) {
      console.error("Foto Fehler", meta.status, await meta.text());
      return res.status(502).send("Foto nicht verfügbar.");
    }
    const { photoUri } = await meta.json();

    // Schritt 2: Bild holen und weitergeben
    const img = await fetch(photoUri);
    if (!img.ok) return res.status(502).send("Foto nicht verfügbar.");
    const buf = Buffer.from(await img.arrayBuffer());

    res.setHeader("Content-Type", img.headers.get("content-type") || "image/jpeg");
    // Vercel merkt sich das Bild 1 Tag -> gleiche Bilder kosten nicht nochmal
    res.setHeader("Cache-Control", "public, s-maxage=86400, max-age=86400");
    return res.status(200).send(buf);
  } catch (e) {
    console.error(e);
    return res.status(500).send("Serverfehler.");
  }
};
