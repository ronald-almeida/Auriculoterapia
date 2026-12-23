# Checkout Pix • Nexum Pay e AnubisPay
 
[Ativar avisos de Pix gerado e Pix pago](WEBHOOK.md)

## Publicação na Vercel

1. No painel Nexum Pay, abra Integração → Gerar credencial. Use a credencial fixa da API e o Chat ID da mesma conta. O token do bot é diferente.
2. Em Vercel → Settings → Environment Variables → Production, configure as variáveis abaixo. Guarde as credenciais exclusivamente no servidor. Não envie arquivos com segredos ao GitHub.
3. Extraia o ZIP na raiz do repositório do checkout, mantendo api, lib, public, tests e package.json no mesmo nível. Publique o conjunto completo pelo GitHub. Na Vercel use Other e Node.js 24.x. Se alterar variáveis depois, faça Redeploy.
4. Confira a página e abra o caminho `/api/pix` no domínio publicado. Com Nexum configurada, ele indica `{"mode":"live","provider":"nexum"}`. Isso verifica a presença das configurações. A validade da credencial e os limites da conta só podem ser conferidos com o provedor.

| Variável | Valor |
|---|---|
| PIX_MODE | live |
| PIX_PROVIDER | nexum |
| NEXUM_CHAT_ID | Chat ID da conta Nexum |
| NEXUM_API_CREDENTIAL | Credencial fixa, sem Bearer e sem aspas |
| ANUBIS_PRIVATE_KEY | Mantenha a chave anterior para consultar cobranças da AnubisPay |

## Fluxo de pagamento

O servidor calcula R$ 295,62 mais R$ 50,75 por Stiper e R$ 115,75 por Pontos. O botão GERAR PIX envia à Nexum o nome sem acentos, CPF, e-mail, valor e referência única. A integração Nexum aceita somente CPF. O celular não é transmitido à Nexum. A referência do pedido também é a chave de idempotência. O servidor usa a origem de API indicada pela documentação da Nexum. Não é preciso informar o domínio da loja ou cadastrar webhook para essa tela.

O servidor gera a imagem com o Pix Copia e Cola recebido ou usa o PNG da resposta. O checkout não define validade local. O provedor pode encerrar uma cobrança. A aba guarda em sessionStorage o código e a referência assinada. Com a página aberta, o checkout consulta o pagamento automaticamente, mesmo se a janela do Pix estiver fechada. Para Nexum há pelo menos 30 segundos entre consultas normais da aba. Um HTTP 429 faz a aba aguardar o Retry-After. A confirmação na tela não efetua matrícula nem entrega de curso. Confira o recebimento no painel antes de liberar acesso.

Se a Nexum retornar uma cobrança sem código, confira a transação no painel antes de repetir. A resposta documentada da consulta de status não garante o reenvio do código. Nos Logs da Vercel, pesquise pix_code_missing ou pix_error pela referência, sem compartilhar segredos ou dados do comprador. Em caso de falha de autenticação, confira as duas variáveis Nexum, a situação da conta e a origem autorizada com o provedor.

## Voltar à AnubisPay

Defina PIX_PROVIDER como anubis, confira ANUBIS_PRIVATE_KEY e faça Redeploy. Preserve as duas credenciais da Nexum enquanto houver pedidos dela em aberto. Cada consulta usa o provedor da cobrança original. A troca é manual para evitar emissão simultânea nos dois provedores. Um Pix antigo da AnubisPay não se converte em Pix da Nexum. O botão VER MEU PIX retoma o pedido da aba. Antes de iniciar um novo pedido, verifique se o anterior foi encerrado sem débito.

## Referências e testes

- [Nexum Pay](https://app.botnexumpay.com/api/index.html) e cópia de consulta em docs/nexum-referencia.txt. Na cópia, exemplos de e-mail podem aparecer mascarados.
- [AnubisPay](https://docs.anubispay.net) e backup em docs/anubis-openapi.json. O arquivo docs/anubis-1.2.1.md descreve apenas a versão anterior.
- Rode `npm ci` e `npm run build` para testar com APIs simuladas. Use `npm run dev` para abrir localmente. O modelo .env.example vem com emissão desligada. Credenciais reais em modo live podem gerar cobranças reais.
