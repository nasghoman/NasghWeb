// api/nasgh-ai.js

async function readJsonBody(req) {
  if (req.body && typeof req.body === "object") {
    return req.body;
  }
  if (typeof req.body === "string" && req.body.trim()) {
    return JSON.parse(req.body);
  }
  const raw = await new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
    });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
  return raw ? JSON.parse(raw) : {};
}

async function fetchWithTimeout(url, options, timeoutMs = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }

  if (req.method !== "POST") {
    return res.status(405).send("Only POST allowed");
  }

  try {
    let body = {};
    try {
      body = await readJsonBody(req);
    } catch {
      return res.status(400).send("Invalid JSON body");
    }

    const soil = body.soil;
    const language = body.language || "ar";
    const plantName = body.plantName || null;
    const stage = body.stage || null;
    const targets = body.targets || null;
    const statusSummary = body.statusSummary || null;
    const weather = body.weather || null;
    const pipelineMeta = body.pipelineMeta || null;
    const enforceCrossEffects = body.enforceCrossEffects !== false;
    const requireAlternatives = body.requireAlternatives !== false;

    if (!soil || typeof soil !== "object") {
      return res.status(400).send("Missing soil readings");
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return res.status(500).send("Missing GEMINI_API_KEY env var");
    }

    const comparison = statusSummary
      ? buildComparisonFromSummary(statusSummary)
      : buildComparison(soil, targets);

    const weatherSection =
      weather && typeof weather.airTemp !== "undefined"
        ? `الطقس: حرارة ${weather.airTemp}°م، رطوبة ${weather.airHumidity}%، رياح ${weather.windSpeed} كم/س، أمطار ${weather.rainProbability}%.`
        : "";

    const pipelineSection = pipelineMeta
      ? `العينات النظيفة: ${pipelineMeta.cleanCount ?? "—"}/${pipelineMeta.rawCount ?? "—"} (محذوف: ${pipelineMeta.removedCount ?? 0}).`
      : "";

    const crossEffectRules = enforceCrossEffects
      ? `راعِ تأثير الأسمدة على EC وpH وتداخل العناصر. ${
          requireAlternatives
            ? 'إذا كان منتج غير مناسب اكتب: "غير مناسب: <السبب> — البديل: <البديل>".'
            : ""
        }`
      : "";

    const promptText = `
قراءات نَسغ: ${JSON.stringify(soil)}
${plantName ? `النبات: ${plantName} | ` : ""}${stage ? `المرحلة: ${stage}` : ""}
${weatherSection} ${pipelineSection}
المقارنة: ${comparison}
مرجعية عُمان: pH غالباً قلوي (7.5-8.5)، N منخفض، P منخفض/متوسط، Ca مرتفع، EC متغير.
${crossEffectRules}

أخرج صفوف <tr> فقط (3 أعمدة: المشكلة الحالية | الحل المقترح | الكمية المناسبة).
ممنوع استخدام الفدان أو الهكتار، وممنوع أي نص خارج <tr> أو markdown.
`;

    const payload = {
      contents: [{ parts: [{ text: promptText }] }],
    };

    // النماذج العاملة فقط حسب لوحة الاستخدام (الأسرع أولاً)
    const CANDIDATES = [
      { api: "v1beta", model: "gemini-3.1-flash-lite" },
      { api: "v1beta", model: "gemini-3.5-flash-lite" },
      { api: "v1beta", model: "gemini-3.6-flash" },
      { api: "v1beta", model: "gemini-3.8-flash" },
    ];

    const errors = [];

    for (const cfg of CANDIDATES) {
      try {
        const url = `https://generativelanguage.googleapis.com/${cfg.api}/models/${cfg.model}:generateContent?key=${encodeURIComponent(apiKey)}`;
        const response = await fetchWithTimeout(
          url,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          },
          12000
        );

        const json = await response.json().catch(() => ({}));

        if (!response.ok) {
          errors.push({
            model: cfg.model,
            status: response.status,
            message: json?.error?.message || response.statusText,
          });
          // إذا كان الخطأ حصة مستنفدة أو مفتاح غير صالح، لا داعي لإضاعة وقت على بقية النماذج
          if (response.status === 401 || response.status === 403 || response.status === 429) {
            break;
          }
          continue;
        }

        let text = json?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (text) {
          text = text.trim().replace(/```html/gi, "").replace(/```/g, "").trim();
          return res.status(200).send(text);
        }

        errors.push({ model: cfg.model, message: "Empty response" });
      } catch (err) {
        errors.push({
          model: cfg.model,
          message: err?.name === "AbortError" ? "Timeout (12s)" : err.message,
        });
      }
    }

    return res.status(502).send("Gemini failed: " + JSON.stringify(errors));
  } catch (err) {
    return res.status(500).send("Server error: " + (err?.message || String(err)));
  }
}

function buildComparison(soil, targets) {
  if (!targets) return "قارن مباشرة حسب النبات والمرحلة.";
  const params = [
    { key: "temp", label: "الحرارة", field: "temp", unit: "°م" },
    { key: "moisture", label: "الرطوبة", field: "moisture", unit: "%" },
    { key: "ec", label: "EC", field: "ec", unit: "µS/cm" },
    { key: "ph", label: "pH", field: "ph", unit: "" },
    { key: "n", label: "N", field: "n", unit: "mg/kg" },
    { key: "p", label: "P", field: "p", unit: "mg/kg" },
    { key: "k", label: "K", field: "k", unit: "mg/kg" },
  ];
  const lines = [];
  for (const p of params) {
    const t = targets[p.key];
    const value = soil[p.field];
    if (!t || value === undefined || value === null) continue;
    const vNum = Number(value);
    const min = Number(t.min);
    const max = Number(t.max);
    if (Number.isNaN(vNum) || Number.isNaN(min) || Number.isNaN(max) || max <= min) continue;
    const status = vNum < min ? "نقص" : vNum > max ? "زيادة" : "مناسب";
    lines.push(`${p.label}:${vNum}${p.unit}(${min}-${max}:${status})`);
  }
  return lines.length ? lines.join("، ") : "قارن مباشرة حسب النبات والمرحلة.";
}

function buildComparisonFromSummary(statusSummary) {
  if (!statusSummary || typeof statusSummary !== "object") {
    return "قارن مباشرة حسب النبات والمرحلة.";
  }
  const lines = [];
  for (const key of Object.keys(statusSummary)) {
    const info = statusSummary[key];
    if (!info) continue;
    lines.push(`${info.label || key}:${info.value}${info.unit || ""}(${info.status || "—"})`);
  }
  return lines.length ? lines.join("، ") : "قارن مباشرة حسب النبات والمرحلة.";
}
