# Entendendo Auriculoterapia — Pix 1.2.1

O curso custa R$ 295,62 via Pix. Os adicionais custam R$ 50,75 (Stiper) e R$ 115,75 (Pontos). O servidor calcula o total com base no catálogo.

## Publicar pelo GitHub e pela Vercel

1. Extraia o ZIP e atualize o repositório com o conteúdo completo. Na raiz do projeto devem ficar `vercel.json`, `package.json`, `package-lock.json` e as pastas `public`, `api`, `lib` e `tests`. O HTML e a API precisam ser publicados juntos.
2. Selecione essa raiz na Vercel. Use o preset Other e o Node.js 24.x. O arquivo `vercel.json` configura a compilação e a saída em `public`.
3. Em Settings → Environment Variables, confirme no ambiente Production que `PIX_MODE` vale `live` e que `ANUBIS_PRIVATE_KEY` contém a chave privada da AnubisPay com permissão para emitir e consultar cobranças. Use o valor puro, sem aspas e sem o prefixo Bearer. Guarde a chave apenas no servidor. Nunca envie chaves no chat nem no GitHub.
4. Publique em Production e confira se o domínio em Settings → Domains está associado ao projeto. Se a Vercel responder 404 DEPLOYMENT_NOT_FOUND, confira o endereço e a implantação ativa em Deployments. O erro ocorre antes da execução do Pix.
5. Abra a loja. A página desta versão carrega `app.js?v=121`. Abrir `/api/pix` no mesmo domínio deve retornar `{"mode":"live"}`. Isso verifica a configuração local sem emitir cobranças. Somente uma operação aceita pela AnubisPay confirma as permissões da chave.

A emissão e a consulta funcionam sem configurar o endereço da loja, uma URL de retorno, webhook ou banco de dados.

## Pagamento

- O botão GERAR PIX cria o pedido. Não há bloqueio por CPF ou e-mail. Repetições da mesma tentativa usam a mesma chave de idempotência para evitar cobranças acidentais.
- Quando há um Pix Copia e Cola, o servidor gera a imagem do QR Code localmente. Se receber uma imagem PNG incorporada ou um link de imagem HTTPS da API da AnubisPay, exibe a imagem. Se o código demorar, o checkout consulta a mesma cobrança sem emitir outra.
- Não há contagem regressiva nem prazo definido pela loja. Uma data passada não apaga o código. A AnubisPay ainda pode encerrar a cobrança. Se indicar cancelamento, recusa ou expiração, feche a janela para voltar ao formulário. Confira se houve débito antes de repetir.
- A consulta automática continua com a página aberta, mesmo após fechar a janela do Pix. A aba guarda os dados da cobrança em sessionStorage quando disponível. Use VER MEU PIX para reabrir. A consulta é retomada ao voltar do aplicativo do banco. Fechar a aba pode apagar o registro.
- Depois que a AnubisPay confirma o pedido e o servidor confere identificadores, valor, moeda e método de pagamento, a tela mostra “Pagamento confirmado!”. A matrícula e a entrega do curso são separadas. Para liberar acesso, verifique a transação no painel da AnubisPay.
- Pedidos antigos sem referência assinada precisam de conferência no painel. Oriente o comprador a não pagar duas vezes.

## Diagnóstico e testes

Em Logs na Vercel, filtre por `/api/pix` e pela referência informada na tela. O evento `pix_error` indica a etapa e o tipo de falha. O evento `pix_code_missing` indica que a consulta não encontrou um código utilizável. Em `reason`, EMPTY indica que o registro foi localizado sem código reconhecido, NOT_LISTED indica ausência entre as últimas 100 pendentes e INCONSISTENT indica uma divergência. O botão Consultar este Pix novamente consulta a mesma transação. Não compartilhe a chave, o código Pix ou os dados pessoais do comprador. Consulte a [documentação da AnubisPay](https://docs.anubispay.net) para verificar as regras da conta.

Para testar localmente, rode `npm ci` e `npm run build`. Os testes simulam o provedor. O comando `npm run dev` inicia o site em http://localhost:3000. Sem configuração, o Pix fica indisponível. Usar as credenciais reais no ambiente local pode gerar cobranças reais.

## Compatibilidade

A chave `ANUBIS_PREVIOUS_PRIVATE_KEY` é opcional durante a troca de credenciais. O receptor de webhooks antigos em `/api/webhook` só registra eventos se o armazenamento Upstash estiver configurado. Ele verifica a assinatura HMAC-SHA256 do cabeçalho `X-Webhook-Signature` e consulta a transação antes de registrar o evento. As novas cobranças não enviam endereço de webhook e a tela consulta a API diretamente pelo servidor da loja.
