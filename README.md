# Checkout Pix • renovação e recuperação

Este pacote mantém o curso, os preços e os adicionais. A página informa que a AnubisPay processa o Pix. A entrega do curso permanece separada da cobrança.

## Publicar no projeto existente

1. Antes de repetir uma tentativa que falhou, consulte a área de transações da AnubisPay. Se o pagamento já foi confirmado, não cobre novamente.
2. Extraia o ZIP na raiz do repositório que já usa a Vercel. Se tiver personalizações, preserve-as. Atualize o projeto inteiro, incluindo `public/index.html`, `public/app.js`, `public/style.css`, `lib/payments.js`, `tests/pix.test.js` e `vercel.json` no mesmo commit. Os botões dependem do HTML e do JavaScript juntos. O pacote completo também inclui testes e arquivos para executar o projeto do zero. Não envie a pasta `node_modules`, senhas ou arquivos de ambiente locais.
3. Na Vercel, em **Settings → Environment Variables → Production**, confira `PIX_MODE` com valor `live` e `ANUBIS_PRIVATE_KEY` com a chave privada ativa da AnubisPay, sem aspas nem prefixo Bearer. Use a opção Sensitive. Nunca envie a chave no chat nem no GitHub.
4. Publique o commit em produção e confirme que o deploy aparece como Ready. Se mudar uma variável na Vercel, faça um novo deploy para aplicá-la.
5. Consulte [o modo público](https://auriculoterapia-five.vercel.app/api/pix). O valor `live` indica que as variáveis básicas estão preenchidas. Essa consulta não autentica no provedor.

## Quando a cobrança existe e o código não aparece

A versão 1.1.3 limita a busca automática do código a cerca de 10 segundos depois de abrir a janela do Pix. Esse prazo é separado dos 10 minutos de validade, que continuam contando desde a criação da cobrança.

1. Escolha **BUSCAR CÓDIGO NOVAMENTE** para consultar a mesma transação sem outra emissão. O servidor verifica o pedido e o valor. Se necessário, procura o código da mesma transação na listagem de cobranças pendentes. É preciso que a chave privada permita consultas.
2. Para fechar a janela, use **Voltar ao formulário**. Sem alterar os dados, o botão **RETOMAR MEU PIX** tenta recuperar o mesmo pedido. Alterar os dados ou os itens inicia outro pedido no próximo envio.
3. Se o código continuar indisponível, procure a referência no painel da Vercel em **Logs**. O evento `pix_code_missing` informa se a AnubisPay devolveu uma imagem ou um campo de texto e se a consulta complementar falhou. O registro não inclui nome, CPF, e-mail, QR ou chave. Uma referência de teste local não aparece na Vercel.
4. Verifique a transação no painel da AnubisPay antes de optar por outro Pix. A busca não cancela nem renova o pedido.

O código é lido do campo de texto do Pix, da imagem PNG incorporada ou do parâmetro de dados na URL do gerador documentado. A aplicação não acessa URLs arbitrárias enviadas pela API. Se a API não retornar um código ou imagem utilizável, a página mostra as opções de recuperação.

## Gerar outro Pix

O checkout aceita o mesmo CPF ou CNPJ e o mesmo e-mail em pedidos novos. O código de cada pedido identifica a tentativa e protege contra cliques repetidos. Os limites próprios do gateway continuam válidos.

- Durante a contagem, escolha **Gerar outro Pix com os mesmos dados** e confirme em **GERAR NOVO PIX**. Para manter o código atual, escolha **Manter este Pix**.
- Após o vencimento, escolha **GERAR NOVO PIX** para repetir os dados e os adicionais, ou **Voltar ao formulário** para editar.
- Se o código demorar, a página consulta a mesma transação. Se a imagem falhar mas o código estiver disponível, use o Pix Copia e Cola.
- Se a emissão ficar sem resposta, **TENTAR NOVAMENTE** mantém a mesma tentativa enquanto os dados não mudarem. Se precisar iniciar outra cobrança depois de conferir que a anterior não foi paga, use **Gerar outro Pix com os mesmos dados** e confirme. Não recarregue a página durante uma tentativa sem resposta.
- O botão de renovação de uma cobrança conhecida consulta o estado anterior antes de criar outra. Se houver aprovação, aparece a confirmação. Use **Iniciar outra compra** apenas para uma compra independente.

A contagem é de até 10 minutos, limitada pelo vencimento anterior da AnubisPay. Gerar outro código ou encerrar a contagem não cancela cobranças no banco. Use apenas um código para pagar. Não inicie uma nova tentativa se o banco já tiver debitado o valor.

## Localizar a causa

Abra **Vercel → projeto → Logs**. Filtre pelo domínio de produção, por `/api/pix` e pelo horário. Em uma falha após a atualização, pesquise pela referência de oito caracteres que aparece na página ou por `pix_error`. Confira o campo `code`, a etapa `stage` e `providerHttp`. O status HTTP que a Vercel devolve ao visitante pode ser diferente daquele recebido da AnubisPay. Os logs antigos podem mostrar apenas um erro 502 genérico.

| Código | Ação |
|---|---|
| KEY_FORMAT, AUTH | Confirme a chave privada ativa, sem aspas, prefixos ou quebras internas. Verifique o ambiente Production e refaça o deploy. |
| IP | Confira a lista de IPs autorizados na AnubisPay e os IPs de saída da Vercel. Se a conta exige IP fixo, use saída estática autorizada. |
| PERMISSION, ACCESS | Confirme permissões de escrita para emissão e leitura para consulta. Confira restrições de acesso com o provedor. |
| LIMIT | Confira o teto por transação. A oferta vai de R$ 295,62 até R$ 462,12 com os dois adicionais. |
| DATA | Verifique os campos do pagador e a validação no painel da AnubisPay. |
| RATE | Aguarde o fim do limite de requisições e confira o painel antes de repetir. |
| CONFLICT, RECONCILE, TIMEOUT, DNS, NETWORK, UNAVAILABLE, PROVIDER | Verifique primeiro se a operação consta no painel. Em caso de resultado incerto, confirme a conciliação com a AnubisPay antes de cobrar de novo. |
| INVALID_JSON, INVALID_RESPONSE, INVALID_STATUS, MISMATCH, EMV, QR, INTERNAL | Consulte o painel antes de tentar novamente. Informe ao suporte técnico o código, a etapa, o status do provedor e o horário. Não compartilhe dados do cliente. |
| WEBHOOK_URL, STORE | Verifique o domínio HTTPS ou o banco opcional de registro dos eventos. |

Em caso de perda da resposta da criação, o servidor pode consultar as 50 cobranças recentes na API e buscar o identificador exato do pedido. O valor, a moeda, os produtos e os dados disponíveis são conferidos antes da consulta individual. CPF e e-mail não são usados para localizar a cobrança. O checkout não devolve a listagem ao navegador. A recuperação depende de permissão de leitura e do registro do pedido nos metadados. Falhas de comunicação nunca disparam um segundo POST de criação automático.

## Webhooks

O registro opcional de webhooks usa `UPSTASH_REDIS_REST_URL` e `UPSTASH_REDIS_REST_TOKEN` juntos. Mantenha os valores já configurados ou deixe ambos vazios. A assinatura HMAC-SHA256 é verificada sobre o corpo original. Eventos são gravados por 90 dias no Redis sem nome, documento ou e-mail. Na rotação de chave, mantenha temporariamente `ANUBIS_PREVIOUS_PRIVATE_KEY` se ainda houver cobranças pendentes. Configure limites de requisições de acordo com seu volume na Vercel.

## Verificação local

Com Node.js 24, execute `npm ci`, `npm run build` e `npm run dev`. O build roda testes com respostas simuladas sem emitir Pix. A página em http://localhost:3000 fica sem pagamento na ausência de credenciais.

[Autenticação](https://docs.anubispay.net/autenticacao) · [Emissão e erros](https://docs.anubispay.net/criar-cobranca-pix) · [Consulta](https://docs.anubispay.net/buscar-transacao) · [Webhook por cobrança](https://docs.anubispay.net/webhook-por-cobranca)
