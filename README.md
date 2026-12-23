# Entendendo Auriculoterapia • Checkout Pix

Este projeto publica uma página própria e duas funções Node.js na Vercel. O pagamento é processado pela AnubisPay. O checkout funciona fora da Hotmart e não cria matrículas nem envia e-mails de acesso. Combine a entrega com a equipe do curso antes de divulgar o link.

| Seleção | Total no Pix |
|---|---:|
| Curso principal | R$ 295,62 |
| Curso + Entendendo o Stiper | R$ 346,37 |
| Curso + Entendendo os Pontos | R$ 411,37 |
| Curso + ambos | R$ 462,12 |

O preço anterior mostrado é de R$ 695,62. Os adicionais são opcionais e custam R$ 50,75 e R$ 115,75, respectivamente.

## 1. Publicar o checkout

1. Extraia o ZIP. Crie um repositório privado no GitHub e envie todo o conteúdo extraído. Na raiz devem aparecer `package.json`, `vercel.json` e as pastas `api`, `lib`, `public` e `tests`. Não envie o ZIP como único arquivo.
2. Na Vercel, escolha **Add New → Project** e importe o repositório. Selecione **Other**, mantenha a raiz do projeto e use Node.js 24.x. O arquivo `vercel.json` configura o build e a saída pública. Não selecione `public` como raiz do projeto.
3. Clique em **Deploy**. Enquanto o Pix não estiver configurado, os campos e o botão **GERAR PIX** ficam desativados.
4. Abra a loja pelo endereço de produção na Vercel. O checkout identifica o domínio automaticamente.

## 2. Ativar cobranças

Confirme que a conta da AnubisPay está autorizada a receber pela oferta, que o limite por cobrança comporta R$ 462,12 e que a identificação da venda está correta. A página utiliza Roselaine Aparecida de Oliveira Ltda e contato@roselaineoliveira.com.br. Revise os dados comerciais, a política de privacidade e as condições de entrega antes da publicação.

Na AnubisPay, acesse **Integração → API Keys** e crie uma chave privada com permissões de leitura e escrita. Se houver restrição por IP, confira se os IPs de saída do projeto na Vercel estão autorizados.

Na Vercel, abra **Settings → Environment Variables** e selecione apenas **Production**. Preencha as duas variáveis e faça um novo deploy.

| Variável | Valor |
|---|---|
| `PIX_MODE` | `live` |
| `ANUBIS_PRIVATE_KEY` | Chave privada da AnubisPay, marcada como sensível |

A página e a API devem estar no mesmo domínio. Requisições de outros sites recebem HTTP 403. Para suspender as cobranças, altere `PIX_MODE` para `offline` e publique novamente.

**Nunca compartilhe a chave no chat, no GitHub ou no código público.** O arquivo `.env.example` contém apenas nomes e valores vazios. Aplique limites de requisições a POST /api/pix no Firewall da Vercel conforme seu tráfego. Lembre que cada aba com Pix aberto consulta o status aproximadamente dez vezes por minuto.

### Como verificar a configuração

Abra `/api/pix` no domínio de produção. A resposta `{"mode":"live"}` indica que as variáveis foram carregadas. Essa consulta não valida a chave junto à AnubisPay e não emite cobrança. Se aparecer `offline`, verifique as variáveis em **Production** e faça um novo **Redeploy**.

### Como acompanhar as vendas

O botão **GERAR PIX** gera a cobrança com um identificador de tentativa. O cliente pode copiar o código ou escanear o QR Code gerado localmente a partir do EMV. Um token criptografado e autenticado, válido por 24 horas, permite consultar e renovar o Pix após recarregar a mesma aba. Não é preciso configurar outra chave. A página não solicita senha bancária.

Acompanhe as transações no painel da AnubisPay. Confira o status **APPROVED**, o valor, o identificador do pedido e os itens antes de liberar o curso. Os dados da API incluem `metadata.order_id`, `metadata.product` e `metadata.extras` com os identificadores `stiper` e `pontos`. Em caso de timeout, confira o painel antes de iniciar outra tentativa. Nunca libere o curso com base em uma captura de tela.

### Quando o QR Code vence

O checkout mostra o código por até 10 minutos ou até a validade informada pela AnubisPay, o que ocorrer primeiro. Ao vencer, o código e o Pix Copia e Cola saem da tela. O cliente pode escolher **GERAR NOVO PIX** para usar os mesmos dados, adicionais e valor. A opção **Voltar ao formulário** permite editar o pedido.

A renovação depende de um clique. O servidor consulta a transação anterior e, se ela já estiver aprovada, mostra a confirmação. Se estiver vencida e pendente, cancelada ou recusada, cria outra cobrança com novo identificador. Repetir a solicitação com o mesmo token reutiliza a chave de idempotência. Em caso de falha de conexão, o botão volta a ficar disponível.

O contador controla a exibição no checkout. Ele não cancela uma cobrança no banco. Oriente o cliente a pagar somente uma vez. Se já pagou, confira a transação original antes de repetir. Pedidos iniciados na versão anterior podem exigir o preenchimento dos dados outra vez após recarregar a página.

## 3. Opcional • Registrar eventos com a página fechada

A consulta de status funciona sem banco de dados. Para também registrar notificações, conecte um banco Upstash Redis ao projeto pela Vercel Marketplace ou pelo Upstash. Cadastre as duas variáveis em **Production** e publique novamente.

- `UPSTASH_REDIS_REST_URL` recebe o endpoint HTTPS REST do banco.
- `UPSTASH_REDIS_REST_TOKEN` recebe o token REST com escrita. Marque-o como sensível.

Com apenas uma das duas variáveis preenchida, o checkout bloqueia novas cobranças. Com ambas preenchidas, o servidor envia `webhookUrl` na criação de cada Pix novo. O endereço é gerado automaticamente no domínio usado na compra, com o caminho `/api/webhook`. Esse caminho precisa aceitar POST por HTTPS na porta 443, sem redirecionamento nem proteção por login. Não é preciso cadastrar esse endereço como webhook do painel. As assinaturas de painel seguem outra regra.

O servidor verifica **X-Webhook-Signature** com HMAC-SHA256 sobre o corpo bruto usando a chave derivada por transação, consulta a AnubisPay e confere o pedido e o valor. Cada evento confirmado é gravado uma vez em `pix:event:<id do evento>` por 90 dias, sem nome, documento, e-mail ou telefone. Os eventos não substituem a consulta do status atual para entrega. Na rotação, mantenha a chave anterior temporariamente em `ANUBIS_PREVIOUS_PRIVATE_KEY` enquanto houver cobranças ou reenvios antigos.

## 4. Testes e manutenção

Com Node.js 24, execute na raiz do projeto

```sh
npm ci
npm run build
npm run dev
```

Abra [localhost na porta 3000](http://localhost:3000). O build executa testes com respostas simuladas. Nenhum teste emite cobrança real. Sem configuração, o servidor local mantém os pagamentos desativados.

Antes de divulgar a loja, valide em um iPhone físico, teste o QR e o Copia e Cola em uma operação autorizada, confira o favorecido e valide o registro no painel. Os campos de entrada têm 16 px e o zoom manual permanece disponível.

- Preços e validações ficam em `public/catalog.js`. Ao alterar preços, revise também o HTML inicial, a faixa promocional e os testes.
- Conteúdo, contato e artes ficam em `public/index.html` e `public/assets`.
- Integração e validação ficam em `lib/payments.js`. Os endpoints da Vercel ficam em `api/`.
- O checkout não importa cookies de rastreamento nem scripts da página de referência.

Documentação oficial da AnubisPay — [Autenticação](https://docs.anubispay.net/autenticacao) · [Criar cobrança](https://docs.anubispay.net/criar-cobranca-pix) · [Consultar transação](https://docs.anubispay.net/buscar-transacao) · [Webhook por cobrança](https://docs.anubispay.net/webhook-por-cobranca)
