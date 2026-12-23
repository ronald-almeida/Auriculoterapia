/* =========================================================================
   POST /api/webhook
   Recebe os eventos da AnubisPay. Valida a assinatura HMAC-SHA256
   (header X-Webhook-Signature) com o webhook secret (whsec_...).
   Responde 200 imediatamente para confirmar o recebimento.

   Precisamos do corpo BRUTO (raw) para validar a assinatura, por isso o
   bodyParser está desligado.
   ========================================================================= */
const crypto = require("crypto");

// Vercel: desliga o parser para termos o corpo bruto
module.exports.config = { api: { bodyParser: false } };

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function timingSafeEqual(a, b) {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).end("Method Not Allowed");
  }

  const secret = process.env.ANUBIS_WEBHOOK_SECRET;
  if (!secret) {
    console.error("ANUBIS_WEBHOOK_SECRET não configurada.");
    return res.status(500).end();
  }

  try {
    const raw = await readRawBody(req);
    const signature = req.headers["x-webhook-signature"] || "";

    // Assinatura esperada = HMAC-SHA256(corpo bruto) em hex
    const expected = crypto.createHmac("sha256", secret).update(raw).digest("hex");

    if (!signature || !timingSafeEqual(signature, expected)) {
      console.warn("Webhook com assinatura inválida.");
      return res.status(401).end("Invalid signature");
    }

    const event = JSON.parse(raw.toString("utf8") || "{}");

    // -------------------------------------------------------------------
    // Trate o evento aqui (liberar acesso, enviar e-mail, gravar no banco…).
    // Ex.: status aprovado -> liberar produto para event.customerEmail.
    //
    // const status = (event.status || event.data?.status || "").toLowerCase();
    // const txId   = event.id || event.data?.id;
    // if (["paid","approved","completed","confirmed"].includes(status)) {
    //    // ...sua lógica de liberação...
    // }
    // -------------------------------------------------------------------
    console.log("Webhook recebido:", event?.status || event?.type || "evento");

    // Confirma o recebimento imediatamente
    return res.status(200).json({ received: true });
  } catch (err) {
    console.error("webhook error:", err);
    // Ainda respondemos 200 para evitar reenvios em massa por erro de parse,
    // mas logamos para investigar. Ajuste se preferir 500 + retry do provedor.
    return res.status(200).json({ received: true });
  }
};
