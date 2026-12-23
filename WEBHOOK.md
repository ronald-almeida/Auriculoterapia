# Avisos de Pix da Nexum Pay

Em Vercel → Settings → Environment Variables → Production, adicione `PIX_WEBHOOK_URL` com o endereço HTTPS da automação que recebe as duas mensagens. Mantenha as configurações Nexum e publique o projeto completo. Se alterar variáveis, faça Redeploy. Não coloque o endereço privado no GitHub.

O destino deve aceitar POST com `Content-Type: text/plain; charset=utf-8` e responder com HTTP 2xx em menos de 1,8 segundo para geração e 4,5 segundos para pagamento. O corpo é uma linha de texto. Exemplos para duas compras de valores diferentes:

```text
🟡 PIX GERADO  —  R$ 295,62
✅ PIX PAGO  —  R$ 462,12
```

O valor é o total bruto da cobrança com os adicionais. A automação recebe somente a mensagem no corpo. Se o serviço exigir JSON ou autenticação própria, use um receptor compatível.

## Como funciona

O servidor informa à Nexum o caminho público `/api/nexum-webhook` ao emitir cada novo Pix. Em produção, usa o domínio padrão da Vercel. Se esse domínio exigir login, redirecionar ou não estiver disponível, configure `NEXUM_CALLBACK_URL` com o endereço HTTPS público completo desse caminho. A variável de destino é diferente do endereço de retorno. Sem PIX_WEBHOOK_URL o checkout segue emitindo normalmente, sem registrar notificações novas.

O checkout envia PIX GERADO diretamente ao receber o código ou imagem na resposta de criação pendente. Uma falha nessa entrega é registrada e o comprador continua recebendo o código. Retornos PENDING posteriores são ignorados para não repetir o aviso. A Nexum envia PAID mesmo com a aba fechada. O servidor confere X-Webhook-Token, pedido, valor e situação antes de encaminhar PIX PAGO.

O cabeçalho X-Pix-Event contém `pix.generated` ou `pix.paid`. Habilite ambos no destino. Se o log indicar pix_webhook_delivered para pix.generated e só aparecer o pagamento no aplicativo, verifique filtros e regras da automação de destino.

 Os Pix criados antes da configuração não recebem esses avisos retroativamente. A integração anterior da AnubisPay não usa este fluxo.

O cabeçalho Idempotency-Key identifica cada evento. Configure o destino para ignorar chaves repetidas. Quando o destino falha no evento de pagamento, o servidor responde 502 à Nexum para permitir novas tentativas. A Nexum limita essas tentativas. Nos logs da Vercel consulte pix_webhook_configuration, pix_webhook_delivered ou pix_webhook_failed. Não use mensagens como autorização para liberar o curso.

Opcionalmente configure PIX_WEBHOOK_SECRET no servidor e na automação para validar X-Webhook-Signature. O valor é sha256= seguido do HMAC-SHA256 em hexadecimal do corpo UTF-8 exato, usando o segredo compartilhado. Mantenha a credencial da Nexum estável durante cobranças pendentes porque ela autentica os retornos.

[Documentação da Nexum Pay](https://app.botnexumpay.com/api/index.html)
