module.exports = (req, res) => {
  res.status(200).json({
    umgebung: process.env.VERCEL_ENV,
    schluesselDa: !!process.env.GOOGLE_API_KEY,
    aehnlicheNamen: Object.keys(process.env).filter(
      (k) => k.toUpperCase().includes("GOOGLE") || k.toUpperCase().includes("API")
    ),
  });
};
