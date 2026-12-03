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

const CREATIVE_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    analysis: {
      type: "STRING",
      description:
        "Analisis singkat gaya visual, warna, komposisi, struktur, dan nuansa dari referensi yang diberikan."
    },
    conceptOrStoryboard: {
      type: "STRING",
      description:
        "Konsep desain lengkap, salinan/copywriting, atau storyboard adegan demi adegan sesuai divisi."
    },
    shouldGenerateVisual: {
      type: "BOOLEAN",
      description:
        "Bernilai true jika perintah meminta pembuatan visual, desain, poster, gambar, atau video."
    },
    visualType: {
      type: "STRING",
      enum: ["image", "video", "none"],
      description: "Jenis aset visual yang perlu dibuat."
    },
    visualPrompt: {
      type: "STRING",
      description:
        "Prompt bahasa Inggris yang sangat detail untuk menghasilkan gambar/video serupa dengan referensi."
    }
  },
  required: [
    "analysis",
    "conceptOrStoryboard",
    "shouldGenerateVisual",
    "visualType",
    "visualPrompt"
  ]
};

function normalizeModelName(name = "") {
  return String(name).replace(/^models\//, "").trim();
}

function sanitizeContents(contents) {
  return contents.map((item) => ({
    role: item.role || "user",
    parts: (item.parts || [])
      .map((part) => {
        if (typeof part?.text === "string") {
          return { text: part.text };
        }
        if (part?.inlineData?.data && part?.inlineData?.mimeType) {
          return {
            inlineData: {
              mimeType: String(part.inlineData.mimeType),
              data: String(part.inlineData.data)
            }
          };
        }
        return null;
      })
      .filter(Boolean)
  }));
}

async function detectAvailableModel(apiKey, forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && cachedModel && now - cachedAt < CACHE_TTL_MS) {
    return cachedModel;
  }

  const envModel = process.env.GEMINI_MODEL
    ? normalizeModelName(process.env.GEMINI_MODEL)
    : null;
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
    throw new Error(
      errData?.error?.message || "Gagal mengambil daftar model dari Gemini API."
    );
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
    throw new Error(
      "Tidak ada model Gemini yang mendukung generateContent untuk API key ini."
    );
  }

  for (const preferred of candidateOrder) {
    if (availableModels.includes(preferred)) {
      cachedModel = preferred;
      cachedAt = now;
      return preferred;
    }
  }

  const fallbackFlash =
    availableModels.find((m) => m.includes("flash")) || availableModels[0];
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

async function generateImageFromPrompt(apiKey, prompt) {
  const imageModel = normalizeModelName(
    process.env.GEMINI_IMAGE_MODEL || "imagen-3.0-generate-002"
  );
  const imgEndpoint = `https://generativelanguage.googleapis.com/v1beta/models/${imageModel}:predict`;

  const res = await fetch(imgEndpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey
    },
    body: JSON.stringify({
      instances: [{ prompt }],
      parameters: {
        sampleCount: 1,
        aspectRatio: "16:9"
      }
    })
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    return {
      ok: false,
      error:
        err?.error?.message ||
        `Generator gambar (${imageModel}) belum aktif pada API key ini.`
    };
  }

  const data = await res.json();
  const base64Img = data?.predictions?.[0]?.bytesBase64Encoded;
  if (!base64Img) {
    return { ok: false, error: "Tidak ada data gambar yang dikembalikan." };
  }

  return {
    ok: true,
    mimeType: "image/png",
    dataUrl: `data:image/png;base64,${base64Img}`
  };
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
      const detectedModel = await detectAvailableModel(
        apiKey,
        req.query?.refresh === "1"
      );

      if (req.query?.ping === "1") {
        const {
          res: testRes,
          data: testData,
          model: usedModel
        } = await callGeminiWithAutoFallback(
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

  // 2. Eksekusi perintah + referensi + generate visual (POST /api/gemini)
  if (req.method !== "POST") {
    return res
      .status(405)
      .json({ error: { message: "Method not allowed. Use GET or POST." } });
  }

  if (!apiKey) {
    return res.status(500).json({
      error: { message: "GEMINI_API_KEY belum diatur di Vercel Environment Variables." }
    });
  }

  try {
    const { contents, systemInstruction, generateAsset = true } = req.body || {};
    if (!Array.isArray(contents) || contents.length === 0) {
      return res.status(400).json({
        error: { message: "Field 'contents' wajib diisi." }
      });
    }

    const cleanedContents = sanitizeContents(contents);
    const hasParts = cleanedContents.some(
      (item) => Array.isArray(item.parts) && item.parts.length > 0
    );
    if (!hasParts) {
      return res.status(400).json({
        error: { message: "Konten perintah atau file referensi tidak boleh kosong." }
      });
    }

    const payload = {
      contents: cleanedContents,
      systemInstruction: systemInstruction || {
        parts: [
          {
            text: "Kamu adalah AI Creative & Production Director. Analisis setiap gambar atau file referensi yang diunggah user, buat konsep desain atau storyboard yang matang, dan susun visualPrompt berbahasa Inggris yang presisi untuk membuat hasil visual yang serupa."
          }
        ]
      },
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: CREATIVE_RESPONSE_SCHEMA
      }
    };

    const { res: apiRes, data, model } = await callGeminiWithAutoFallback(
      apiKey,
      payload,
      false
    );

    if (!apiRes.ok) {
      return res.status(apiRes.status).json({
        error: {
          message: data?.error?.message || "Gagal mendapatkan respons dari Gemini API."
        }
      });
    }

    const rawJsonText =
      data?.candidates?.[0]?.content?.parts
        ?.map((p) => p.text || "")
        .join("") || "{}";

    let parsedPlan;
    try {
      parsedPlan = JSON.parse(rawJsonText);
    } catch {
      parsedPlan = {
        analysis: "",
        conceptOrStoryboard: rawJsonText,
        shouldGenerateVisual: false,
        visualType: "none",
        visualPrompt: ""
      };
    }

    let generatedAsset = null;
    if (generateAsset && parsedPlan.shouldGenerateVisual && parsedPlan.visualPrompt) {
      if (parsedPlan.visualType === "image") {
        generatedAsset = await generateImageFromPrompt(apiKey, parsedPlan.visualPrompt);
      } else if (parsedPlan
