// api/gemini.js — Vercel Serverless Function untuk SEIYA Studio
export default async function handler(req, res) {
    // Izinkan preflight CORS jika dibutuhkan
    if (req.method === 'OPTIONS') {
        return res.status(200).end();
    }

    if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed. Gunakan POST.' });
    }

    const apiKey = process.env.GEMINI_API_KEY;
    const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';

    if (!apiKey) {
        return res.status(500).json({
            connected: false,
            error: 'GEMINI_API_KEY belum diatur di Environment Variables Vercel.'
        });
    }

    // 1. Pengecekan status koneksi otomatis dari header & modal dashboard
    if (req.body?.healthCheck) {
        return res.status(200).json({
            connected: true,
            model
        });
    }

    try {
        const {
            systemInstruction,
            userMessage,
            agentName,
            agentRole,
            referenceImage
        } = req.body || {};

        if (!userMessage && !referenceImage) {
            return res.status(400).json({
                error: 'Pesan perintah atau gambar acuan tidak boleh kosong.'
            });
        }

        // 2. Susun array parts multimodal (Gambar Acuan + Teks Perintah)
        const parts = [];

        if (referenceImage && referenceImage.data && referenceImage.mimeType) {
            // Bersihkan prefix data URL jika masih terbawa
            const cleanBase64 = referenceImage.data.includes(',')
                ? referenceImage.data.split(',')[1]
                : referenceImage.data;

            parts.push({
                inlineData: {
                    mimeType: referenceImage.mimeType,
                    data: cleanBase64
                }
            });
        }

        const promptText = userMessage
            ? userMessage
            : `Analisis gambar acuan "${referenceImage?.name || 'referensi'}" ini sebagai bahan referensi desain dan generate image sesuai jabatan saya.`;

        parts.push({ text: promptText });

        // 3. Susun payload resmi Google Gemini REST API
        const payload = {
            contents: [
                {
                    role: 'user',
                    parts
                }
            ],
            generationConfig: {
                temperature: 0.7,
                maxOutputTokens: 2048
            }
        };

        if (systemInstruction) {
            payload.systemInstruction = {
                parts: [{ text: systemInstruction }]
            };
        }

        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

        const geminiResponse = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });

        const data = await geminiResponse.json();

        if (!geminiResponse.ok) {
            const apiErrMsg =
                data?.error?.message ||
                `Gemini API mengembalikan status HTTP ${geminiResponse.status}`;
            return res.status(geminiResponse.status).json({
                error: apiErrMsg
            });
        }

        const reply =
            data?.candidates?.[0]?.content?.parts
                ?.map((part) => part.text)
                .filter(Boolean)
                .join('\n') || 'Tugas telah diproses, namun tidak ada teks keluaran.';

        return res.status(200).json({
            reply,
            model,
            agentName: agentName || null,
            agentRole: agentRole || null,
            hasReferenceImage: Boolean(referenceImage)
        });
    } catch (err) {
        return res.status(500).json({
            error: err?.message || 'Terjadi kesalahan internal pada server /api/gemini.'
        });
    }
}
