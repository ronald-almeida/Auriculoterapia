/* =========================================================================
   GET /api/payment-status?id=TRANSACTION_ID
   Consulta o status da transação por ID (regra de ouro: verificar por ID
   antes de qualquer duplicação). Retorna { paid, status }.

   OBS: confirme o caminho GET no OpenAPI (https://docs.anubispay.net/openapi.json).
   Aqui assumimos GET /payments/transactions/{id}. Se for diferente, ajuste a
   URL abaixo e a leitura do campo de status.
   ========================================================================= */
const ANUBIS_BASE = "https://api.anubispay.net/v1";

// Status que consideramos "pago"
const PAID_STATUSES = ["paid", "approved", "completed", "confirmed", "succeeded"];

module.exports = async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Método não permitido." });
  }

  const apiKey = process.env.ANUBIS_API_KEY;
  if (!apiKey) return res.status(500).json({ error: "ANUBIS_API_KEY não configurada." });

  const id = req.query.id;
  if (!id) return res.status(400).json({ error: "ID da transação ausente." });

  try {
    const anubisRes = await fetch(
      `${ANUBIS_BASE}/payments/transactions/${encodeURIComponent(id)}`,
      { headers: { "X-API-Key": apiKey } }
    );
    const data = await anubisRes.json().catch(() => ({}));

    if (!anubisRes.ok) {
      return res.status(anubisRes.status).json({ paid: false, error: data?.message || "Consulta falhou." });
    }

    const status = String(data.status || data.transaction?.status || "").toLowerCase();
    const paid = PAID_STATUSES.includes(status);

    return res.status(200).json({ paid, status });
  } catch (err) {
    console.error("payment-status error:", err);
    return res.status(500).json({ paid: false, error: "Erro ao consultar status." });
  }
};
