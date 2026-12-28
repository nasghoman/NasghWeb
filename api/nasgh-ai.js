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
        ? `
بيانات حالة الطقس الحية بالمزرعة:
- حرارة الجو: ${weather.airTemp}°م
- رطوبة الهواء: ${weather.airHumidity}%
- سرعة الرياح: ${weather.windSpeed} كم/س
- احتمال الأمطار: ${weather.rainProbability}%
`
        : "";

    const pipelineSection = pipelineMeta
      ? `
بيانات المعالجة الخلفية:
- العينات النظيفة: ${pipelineMeta.cleanCount ?? "—"}/${pipelineMeta.rawCount ?? "—"} (محذوف: ${pipelineMeta.removedCount ?? 0})
`
      : "";

    const omanSoilReference = `
المرجعية الفنية العامة للتربة في سلطنة عُمان:
- تفاعل التربة pH: قلوية غالباً (7.5 - 8.5)
- النيتروجين الكلي (N): منخفض غالباً (200 - 800 mg/kg)
- الفوسفور الجاهز (P-Olsen): منخفض إلى متوسط (3 - 15 mg/kg)
- البوتاسيوم المتاح (K): متوسط غالباً (80 - 300 mg/kg)
- الكالسيوم المتبادل (Ca): مرتفع (2000 - 8000 mg/kg)
- المادة العضوية: منخفضة (0.2 - 1.5%)
- ملوحة التربة (EC): تتراوح بين 0.5 إلى أكثر من 8 dS/m حسب الموقع
`;

    const crossEffectRules = enforceCrossEffects
      ? `
قواعد إلزامية للتفاعلات والبدائل (مفعّلة):
- راعِ أن بعض الأسمدة ترفع الملوحة (EC) أو تغيّر (pH) أو تتداخل مع عناصر أخرى (مثل ارتباط الفوسفور بالترب القلوية، أو أثر اليوريا/نترات الأمونيوم على الملوحة والحموضة، أو أثر غسل الأملاح على فقدان عناصر ذائبة).
- ${requireAlternatives ? 'إذا كان أي سماد أو منتج غير مناسب أو يفاقم معياراً آخر، اكتب صراحةً: "غير مناسب: <السبب> — البديل: <البديل الآمن>" ضمن عمود الحل المقترح.' : ""}
- رتب المعالجات بحيث لا تتفاقم الملوحة أو القلوية، واذكر في عمود الكمية المناسبة الجرعة العملية والترتيب/التنبيه المختصر.
`
      : "";

    const promptText = `
هذه قراءات تربة من جهاز نَسغ (soilReadings):
${JSON.stringify(soil, null, 2)}

${plantName ? `نوع النبات: ${plantName}\n` : ""}
${stage ? `مرحلة النمو الحالية: ${stage}\n` : ""}
${weatherSection}
${pipelineSection}

تحليل جاهز بين القراءات والحدود المثالية:
${comparison}

${omanSoilReference}
${crossEffectRules}

المطلوب:
قارن القراءات تلقائياً بمتطلبات نوع النبات ومرحلة النمو، واكتب توصية زراعية **مختصرة جداً ومباشرة** باللغة ${language} موجهة لمزارع عُماني، في شكل أسطر جدول HTML فقط <tr><td>...</td></tr> تتكون من ثلاثة أعمدة لكل مشكلة رصدتها:
1. المشكلة الحالية (كلمات معدودة جداً).
2. الحل المقترح (مختصر مع ذكر عدم ملاءمة المنتج والبديل إن وُجد).
3. الكمية المناسبة (استخدم وحدات صغيرة وعملية فقط مثل: جرام/متر مربع، كجم/شجرة، لتر/متر مربع، أو دقائق الري. ممنوع استخدام الفدان أو الهكتار).

الشروط العامة والتنسيق:
- ممنوع منعاً باتاً كتابة أي مقدمة أو خاتمة نصية.
- اكتب مباشرة صفوف <tr> للجدول.
- أعد النتائج داخل <tr><td>...</td></tr> فقط دون <table> ودون أي علامات markdown مثل \`\`\`html.
`;

    const payload = {
      contents: [
        {
          parts: [{ text: promptText }],
        },
      ],
    };

    const CANDIDATES = [
      { api: "v1beta", model: "gemini-2.5-flash" },
      { api: "v1beta", model: "gemini-flash-latest" },
      { api: "v1", model: "gemini-2.5-flash" },
    ];

    const errors = [];

    for (const cfg of CANDIDATES) {
      try {
        const url = `https://generativelanguage.googleapis.com/${cfg.api}/models/${cfg.model}:generateContent?key=${encodeURIComponent(apiKey)}`;
        const response = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });

        const json = await response.json().catch(() => ({}));

        if (!response.ok) {
          errors.push({
            model: `${cfg.api}/${cfg.model}`,
            status: response.status,
            message: json?.error?.message || response.statusText,
          });
          continue;
        }

        let text = json?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (text) {
          text = text.trim().replace(/```html/gi, "").replace(/```/g, "").trim();
          return res.status(200).send(text);
        }

        errors.push({ model: `${cfg.api}/${cfg.model}`, message: "Empty response" });
      } catch (err) {
        errors.push({ model: `${cfg.api}/${cfg.model}`, message: err.message });
      }
    }

    return res
      .status(502)
      .send("Gemini failed: " + JSON.stringify(errors));
  } catch (err) {
    return res.status(500).send("Server error: " + (err?.message || String(err)));
  }
}

function buildComparison(soil, targets) {
  if (!targets) {
    return "لا توجد حدود مثالية مسبقة؛ قارن القراءات مباشرة بالمدى المناسب لنوع النبات ومرحلة النمو.";
  }

  const params = [
    { key: "temp", label: "درجة الحرارة", field: "temp", unit: "°م" },
    { key: "moisture", label: "رطوبة التربة", field: "moisture", unit: "%" },
    { key: "ec", label: "الملوحة EC", field: "ec", unit: "µS/cm" },
    { key: "ph", label: "درجة الحموضة pH", field: "ph", unit: "" },
    { key: "n", label: "النيتروجين (N)", field: "n", unit: "mg/kg" },
    { key: "p", label: "الفوسفور (P)", field: "p", unit: "mg/kg" },
    { key: "k", label: "البوتاسيوم (K)", field: "k", unit: "mg/kg" },
  ];

  const lines = [];
  for (const p of params) {
    const t = targets[p.key];
    const value = soil[p.field];
    if (!t || typeof value === "undefined" || value === null) continue;

    const vNum = Number(value);
    const min = Number(t.min);
    const max = Number(t.max);
    if (Number.isNaN(vNum) || Number.isNaN(min) || Number.isNaN(max) || max <= min) continue;

    let status = "مناسب";
    if (vNum < min) status = "نقص";
    else if (vNum > max) status = "زيادة";

    lines.push(
      `- ${p.label}: القراءة الحالية ${vNum} ${p.unit}، والمدى المثالي من ${min} إلى ${max} ${p.unit} → الحالة: ${status}.`
    );
  }

  return lines.length
    ? lines.join("\n")
    : "لم أستطع مطابقة القراءات مع الحدود المثالية؛ قارن القراءات مباشرة حسب النبات والمرحلة.";
}

function buildComparisonFromSummary(statusSummary) {
  if (!statusSummary || typeof statusSummary !== "object") {
    return "لا يوجد statusSummary؛ قارن القراءات مباشرة حسب النبات والمرحلة.";
  }

  const lines = [];
  for (const key of Object.keys(statusSummary)) {
    const info = statusSummary[key];
    if (!info) continue;

    const label = info.label || key;
    const value = typeof info.value === "number" ? info.value : Number(info.value);
    const unit = info.unit || "";
    const min = typeof info.min === "number" ? info.min : Number(info.min);
    const max = typeof info.max === "number" ? info.max : Number(info.max);
    const status = info.status || "غير معروف";

    lines.push(
      `- ${label}: القراءة الحالية ${value} ${unit}، والمدى المثالي من ${min} إلى ${max} ${unit} → الحالة: ${status}.`
    );
  }

  return lines.length
    ? lines.join("\n")
    : "statusSummary فارغ؛ قارن القراءات مباشرة حسب النبات والمرحلة.";
}
