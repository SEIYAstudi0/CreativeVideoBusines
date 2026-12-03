export default async function handler(req, res) {
  const apiKey = process.env.GEMINI_API_KEY;

  // 1. Endpoint GET untuk mengecek status koneksi & keberadaan GEMINI_API_KEY di Vercel
  if (req.method === "GET") {
    if (!apiKey) {
      return res.status(500).json({
        ok: false,
        configured: false,
        message: "GEMINI_API_KEY belum diatur di Vercel Environment Variables."
      });
    }

    // Opsional: jika dipanggil dengan ?ping=1, lakukan tes ringan ke Gemini API
    if (req.query?.ping === "1") {
      try {
        const testRes = await fetch(
          "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-goog-api-key": apiKey
            },
            body: JSON.stringify({
              contents: [{ parts: [{ text: "Balas hanya dengan kata: OK" }] }],
              generationConfig: { maxOutputTokens: 10 }
            })
          }
        );

        const testData = await testRes.json();
        if (!testRes.ok) {
          return res.status(testRes.status).json({
            ok: false,
            configured: true,
            message: testData?.error?.message || "API Key ditolak oleh Gemini API."
          });
        }

        return res.status(200).json({
          ok: true,
          configured: true,
          model: "gemini-2.5-flash",
          message: "Koneksi ke Gemini API berhasil diverifikasi."
        });
      } catch (err) {
        return res.status(502).json({
          ok: false,
          configured: true,
          message: `Gagal menghubungi Gemini API: ${err.message}`
        });
      }
    }

    return res.status(200).json({
      ok: true,
      configured: true,
      model: "gemini-2.5-flash",
      message: "Endpoint /api/gemini aktif dan GEMINI_API_KEY terdeteksi."
    });
  }

  // 2. Endpoint POST untuk memproses instruksi AI Agen
  if (req.method !== "POST") {
    return res.status(405).json({ error: { message: "Method not allowed. Use GET or POST." } });
  }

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
