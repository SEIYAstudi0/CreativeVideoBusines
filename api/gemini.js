let cachedModel = null;
let cachedAt = 0;
const CACHE_TTL_MS = 1000 * 60 * 60; // Cache 1 jam di instance serverless

// Urutan prioritas model yang dicari otomatis jika tersedia di akun/API key ini
const PREFERRED_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.5-flash",
  "gemini-3.0-flash-lite",
  "gemini-3.0-flash",
  "gemini-2.5-flash-lite",
  "gemini-2.5-flash",
  "gemini-2.0-flash-lite",
  "gemini-2.0-flash",
  "gemini-1.5-flash"
];

function normalizeModelName(name = "") {
  return name.replace(/^models\//, "").trim();
}

async function detectAvailableModel(apiKey, forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && cachedModel && now - cachedAt < CACHE_TTL_MS) {
    return cachedModel;
  }

  // Jika user menaruh GEMINI_MODEL di env, pakai dulu sebagai prioritas pertama
  const envModel = process.env.GEMINI_MODEL ? normalizeModelName(process.env.GEMINI_MODEL) : null;
  const candidateOrder = envModel
    ? [envModel, ...PREFERRED_MODELS.filter((m) => m !== envModel)]
    : PREFERRED_MODELS;

  const listRes = await fetch("https://generativelanguage.googleapis.com/v1beta/models", {
    method: "GET",
    headers: {
      "x-goog-api-key": apiKey
    }
  });

  if (!listRes.ok) {
    const errData = await listRes.json().catch(() => ({}));
    throw new Error(errData?.error?.message || "Gagal mengambil daftar model dari Gemini API.");
  }

  const listData = await listRes.json();
  const availableModels = (listData?.models || [])
    .filter((m) =>
      Array.isArray(m.supportedGenerationMethods)
        ? m.supportedGenerationMethods.includes("generateContent")
        : true
    )
    .map((m) => normalizeModelName(m.name));

  if (availableModels.length === 0) {
    throw new Error("Tidak ada model Gemini yang mendukung generateContent untuk API key ini.");
  }

  // Pilih model sesuai urutan prioritas yang benar-benar ada di daftar akun
  for (const preferred of candidateOrder) {
    if (availableModels.includes(preferred)) {
      cachedModel = preferred;
      cachedAt = now;
      return preferred;
    }
  }

  // Jika tidak ada yang cocok di daftar prioritas, ambil model flash pertama yang tersedia
  const fallbackFlash = availableModels.find((m) => m.includes("flash")) || availableModels[0];
  cachedModel = fallbackFlash;
  cachedAt = now;
  return fallbackFlash;
}

async function callGeminiWithAutoFallback(apiKey, bodyPayload, forceRefresh = false) {
  let activeModel = await detectAvailableModel(apiKey, forceRefresh);

  const sendToModel = async (modelName) => {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey
      },
      body: JSON.stringify(bodyPayload)
    });
    const data = await res.json().catch(() => ({}));
    return { res, data };
  };

  let { res, data } = await sendToModel(activeModel);

  // Jika model terpilih gagal karena tidak tersedia / deprecated / tidak didukung, deteksi ulang sekali
  const errMessage = data?.error?.message || "";
  const shouldRedetect =
    !res.ok &&
    (res.status === 404 ||
      /no longer available|not found|not supported|deprecated/i.test(errMessage));

  if (shouldRedetect) {
    cachedModel = null;
    activeModel = await detectAvailableModel(apiKey, true);
    ({ res, data } = await sendToModel(activeModel));
  }

  return { res, data, model: activeModel };
}

export default async function handler(req, res) {
  const apiKey = process.env.GEMINI_API_KEY;

  // 1. Health check & auto-detect model (GET /api/gemini atau GET /api/gemini?ping=1)
  if (req.method === "GET") {
    if (!apiKey) {
      return res.status(500).json({
        ok: false,
        configured: false,
        message: "GEMINI_API_KEY belum diatur di Vercel Environment Variables."
      });
    }

    try {
      const detectedModel = await detectAvailableModel(apiKey, req.query?.refresh === "1");

      if (req.query?.ping === "1") {
        const { res: testRes, data: testData, model: usedModel } = await callGeminiWithAutoFallback(
          apiKey,
          {
            contents: [{ parts: [{ text: "Balas hanya dengan kata: OK" }] }],
            generationConfig: { maxOutputTokens: 10 }
          },
          false
        );

        if (!testRes.ok) {
          return res.status(testRes.status).json({
            ok: false,
            configured: true,
            model: usedModel,
            message: testData?.error?.message || "API Key ditolak oleh Gemini API."
          });
        }

        return res.status(200).json({
          ok: true,
          configured: true,
          model: usedModel,
          message: `Koneksi ke Gemini API berhasil (model otomatis: ${usedModel}).`
        });
      }

      return res.status(200).json({
        ok: true,
        configured: true,
        model: detectedModel,
        message: `Endpoint /api/gemini aktif • Model otomatis terdeteksi: ${detectedModel}.`
      });
    } catch (err) {
      return res.status(502).json({
        ok: false,
        configured: true,
        message: err?.message || "Gagal mendeteksi model Gemini secara otomatis."
      });
    }
  }

  // 2. Eksekusi chat / instruksi AI Agen (POST /api/gemini)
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

    const { res: apiRes, data } = await callGeminiWithAutoFallback(apiKey, payload, false);

    if (!apiRes.ok) {
      return res.status(apiRes.status).json({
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
