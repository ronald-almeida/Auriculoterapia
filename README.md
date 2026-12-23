# Checkout PIX (nativo)

Checkout próprio com pagamento **somente via PIX** (AnubisPay), pronto para
**GitHub + Vercel**. A chave de API fica protegida no backend serverless —
nunca é exposta no navegador.

## O que já está pronto

- ✅ Checkout responsivo, visual próprio (sem marca de terceiros)
- ✅ **Somente PIX** via AnubisPay (QR Code + Copia e Cola)
- ✅ Valor principal **R$ 295,62**
- ✅ Order bump 1: **R$ 50,75** · Order bump 2: **R$ 115,75**
- ✅ **Sem zoom no iPhone** ao focar os campos (`font-size:16px` + viewport)
- ✅ **PIX persistente (10 min):** se o cliente sair e voltar, o PIX reaparece
  com o tempo restante; ao expirar, botões para **gerar de novo (mesmos dados)**
  ou **trocar dados**
- ✅ Verificação de status por ID + webhook com validação HMAC-SHA256

## Estrutura

```
checkout-pix/
├── index.html            # página do checkout
├── styles.css            # estilos
├── app.js                # lógica do frontend (sem chaves)
├── config.js             # <<< EDITE AQUI: marca, produto, preços
├── assets/               # logo.png e produto.png
├── api/
│   ├── create-payment.js # cria a cobrança PIX
│   ├── payment-status.js # consulta status por ID (polling)
│   └── webhook.js        # recebe confirmação (valida HMAC)
├── vercel.json
├── package.json
├── .env.example
└── .gitignore
```

## 1) Personalize (único arquivo obrigatório: `config.js`)

Edite `config.js` com o nome da marca, nome/descrição/imagem do produto.
Os **preços já estão preenchidos** (295,62 / 50,75 / 115,75).
Coloque `logo.png` e `produto.png` em `assets/` (ou use URLs em `config.js`).

## 2) Suba no GitHub

```bash
cd checkout-pix
git init
git add .
git commit -m "Checkout PIX nativo"
git branch -M main
git remote add origin https://github.com/SEU_USUARIO/SEU_REPO.git
git push -u origin main
```

## 3) Deploy na Vercel

1. Em vercel.com → **Add New → Project** → importe o repositório.
2. Framework Preset: **Other** (não precisa de build).
3. Em **Settings → Environment Variables**, adicione:
   - `ANUBIS_API_KEY` = sua chave da AnubisPay
   - `ANUBIS_WEBHOOK_SECRET` = seu secret do webhook (`whsec_...`)
4. **Deploy**.

## 4) Configure o webhook na AnubisPay

Aponte o webhook para:

```
https://SEU_DOMINIO.vercel.app/api/webhook
```

No `api/webhook.js` há um trecho marcado para você liberar o acesso / enviar
e-mail quando o pagamento for aprovado.

## Teste local (opcional)

```bash
npm i -g vercel
vercel dev
```

Crie um `.env.local` a partir do `.env.example` com suas chaves.

## ⚠️ Confira no OpenAPI

O endpoint de **consulta de status por ID** foi assumido como
`GET /payments/transactions/{id}`. Confirme em
<https://docs.anubispay.net/openapi.json> e ajuste `api/payment-status.js`
se o caminho ou o campo de status forem diferentes.
