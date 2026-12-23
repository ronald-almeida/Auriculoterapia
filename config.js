/* =========================================================================
   CONFIGURAÇÃO DO PRODUTO  —  edite SOMENTE este arquivo.
   Os valores já estão preenchidos conforme solicitado.
   ========================================================================= */
window.CHECKOUT_CONFIG = {
  // --- Marca / topo da página ---
  brandName: "Sua Marca",            // << troque pelo nome da sua marca
  brandLogo: "assets/logo.png",      // << coloque sua logo em assets/logo.png (ou use uma URL)

  // --- Produto principal ---
  product: {
    name: "Nome do seu produto",     // << troque pelo nome do produto
    description: "Descrição curta do que o cliente recebe.", // << troque
    image: "assets/produto.png",     // << imagem do produto (ou URL)
    price: 295.62                    // Valor principal em reais
  },

  // --- Order bumps (ofertas adicionais na caixa de seleção) ---
  orderBumps: [
    {
      id: "bump1",
      name: "Oferta adicional 1",    // << troque pelo nome da oferta
      description: "Descrição da oferta adicional 1.",
      price: 50.75                   // Valor do 1º order bump
    },
    {
      id: "bump2",
      name: "Oferta adicional 2",    // << troque pelo nome da oferta
      description: "Descrição da oferta adicional 2.",
      price: 115.75                  // Valor do 2º order bump
    }
  ],

  // Tempo (em segundos) para o QR Code PIX expirar (10 minutos)
  pixExpireSeconds: 10 * 60,

  // Intervalo (ms) para verificar se o pagamento foi aprovado
  statusPollIntervalMs: 4000
};
