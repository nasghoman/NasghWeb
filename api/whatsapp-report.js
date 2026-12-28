function stripHtml(html = "") {
  return String(html)
    .replace(/<\/tr>/gi, "\n")
    .replace(/<\/t[dh]>/gi, " | ")
    .replace(/<[^>]+>/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function buildReportText({ soil, plantName, stage, statusSummary, advice, pipelineMeta }) {
  const lines = ["🌱 تقرير نَسغ (Nasgh)"];

  if (plantName || stage) {
    lines.push(`المحصول / المرحلة: ${plantName || "—"} (${stage || "—"})`);
  }

  if (soil) {
    lines.push(
      `التربة: T=${soil.t ?? "—"}°م | M=${soil.m ?? "—"}% | EC=${soil.ec ?? "—"} | pH=${soil.ph ?? "—"} | N=${soil.n ?? "—"} | P=${soil.p ?? "—"} | K=${soil.k ?? "—"}`
    );
  }

  if (pipelineMeta) {
    lines.push(
      `المعالجة الخلفية: IQR/EMA (${pipelineMeta.cleanCount ?? "—"}/${pipelineMeta.rawCount ?? "—"} عينة، محذوف ${pipelineMeta.removedCount ?? 0})`
    );
  }

  if (statusSummary && typeof statusSummary === "object") {
    const flags = Object.values(statusSummary)
      .filter((item) => item && item.status && item.status !== "مناسب" && item.status !== "غير معروف")
      .map((item) => `${item.label}: ${item.status}`);
    if (flags.length) {
      lines.push(`تنبيهات العناصر: ${flags.join("، ")}`);
    }
  }

  const cleanAdvice = stripHtml(advice);
  if (cleanAdvice) {
    lines.push(`التوصية:\n${cleanAdvice}`);
  }

  return lines.join("\n").slice(0, 1500);
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const { to, soil, plantName, stage, statusSummary, advice, pipelineMeta } = req.body || {};
  const cleanPhone = String(to || "").replace(/[^\d+]/g, "");

  if (!cleanPhone) {
    return res.status(400).json({ error: "رقم الواتساب مطلوب بصيغة دولية مثل +9689xxxxxxx" });
  }

  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  const from = process.env.TWILIO_WHATSAPP_FROM; // مثال: whatsapp:+14155238886

  if (!sid || !token || !from) {
    return res.status(500).json({ error: "إعدادات Twilio غير مكتملة في متغيرات البيئة" });
  }

  const bodyText = buildReportText({
    soil,
    plantName,
    stage,
    statusSummary,
    advice,
    pipelineMeta,
  });

  const params = new URLSearchParams({
    From: from.startsWith("whatsapp:") ? from : `whatsapp:${from}`,
    To: cleanPhone.startsWith("whatsapp:") ? cleanPhone : `whatsapp:${cleanPhone}`,
    Body: bodyText,
  });

  try {
    const response = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`,
      {
        method: "POST",
        headers: {
          Authorization: "Basic " + Buffer.from(`${sid}:${token}`).toString("base64"),
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: params,
      }
    );

    const data = await response.json();
    if (!response.ok) {
      return res.status(response.status).json({ error: data.message || "فشل إرسال واتساب", details: data });
    }

    return res.status(200).json({ ok: true, sid: data.sid, status: data.status });
  } catch (err) {
    return res.status(500).json({ error: err.message || "خطأ في الاتصال بـ Twilio" });
  }
}
