/* =========================================================================
   POST /api/create-payment
   Cria a cobrança PIX na AnubisPay. A chave (ANUBIS_API_KEY) vive só aqui,
   no servidor — nunca chega ao navegador do cliente.
   ========================================================================= */
const ANUBIS_BASE = "https://api.anubispay.net/v1";

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Método não permitido." });
  }

  const apiKey = process.env.ANUBIS_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: "ANUBIS_API_KEY não configurada." });
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};
    const { amount, customerName, customerEmail, customerPhone, customerDocument } = body;

    // Validação básica no servidor
    if (!(Number(amount) > 0)) return res.status(400).json({ error: "Valor inválido." });
    if (!customerName || !customerEmail || !customerPhone || !customerDocument) {
      return res.status(400).json({ error: "Dados do cliente incompletos." });
    }

    const anubisRes = await fetch(`${ANUBIS_BASE}/payments/transactions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": apiKey,
      },
      body: JSON.stringify({
        amount: Number(Number(amount).toFixed(2)),
        customerName,
        customerEmail,
        customerPhone,
        customerDocument,
      }),
    });

    const data = await anubisRes.json().catch(() => ({}));

    if (!anubisRes.ok) {
      return res.status(anubisRes.status).json({
        error: data?.message || data?.error || "Falha ao criar a cobrança PIX.",
      });
    }

    // Extrai os campos de forma defensiva (a estrutura pode variar)
    const transactionId = data.id || data.transactionId || data.transaction?.id || null;
    const emv = data.pix?.qrCode?.emv || data.pix?.emv || data.qrCode?.emv || null;
    const qrImage = data.pix?.qrCode?.image || data.pix?.image || data.qrCode?.image || null;

    if (!emv) {
      return res.status(502).json({ error: "A resposta do provedor não trouxe o PIX." });
    }

    return res.status(200).json({ transactionId, emv, qrImage });
  } catch (err) {
    console.error("create-payment error:", err);
    return res.status(500).json({ error: "Erro interno ao gerar o PIX." });
  }
};
