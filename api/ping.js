// Wird einmal täglich von Vercel aufgerufen (siehe vercel.json).
// Eine kleine Datenbank-Abfrage hält das kostenlose Supabase-Projekt aktiv,
// denn Gratis-Projekte werden nach einer Woche ohne Nutzung pausiert.
module.exports = async function handler(req, res) {
  if (process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_KEY) {
    try {
      const key = process.env.SUPABASE_SERVICE_KEY;
      await fetch(`${process.env.SUPABASE_URL}/rest/v1/learning_research?select=place_id&limit=1`, {
        headers: { apikey: key, Authorization: `Bearer ${key}` },
      });
    } catch (e) {
      console.error("Ping Fehler", e);
    }
  }
  res.status(200).json({ ok: true });
};
