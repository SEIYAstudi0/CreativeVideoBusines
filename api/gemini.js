export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: { message: "Method not allowed. Use POST." } });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({
      error: { message: "GEMINI_API_KEY belum diatur di Vercel Environment Variables." }
    });
  }

  try {
    const { contents, systemInstruction } = req.body || {};
    if (!Array.isArray(contents) || contents.length === 0) {
      return res.status(400).json({
        error: { message: "Field 'contents' wajib diisi." }
      });
    }

    const payload = {
      contents,
      ...(systemInstruction ? { systemInstruction } : {})
    };

    const response = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey
        },
        body: JSON.stringify(payload)
      }
    );

    const data = await response.json();

    if (!response.ok) {
      return res.status(response.status).json({
        error: {
          message: data?.error?.message || "Gagal mendapatkan respons dari Gemini API."
        }
      });
    }

    return res.status(200).json(data);
  } catch (err) {
    return res.status(500).json({
      error: { message: err?.message || "Terjadi kesalahan pada server /api/gemini." }
    });
  }
}
