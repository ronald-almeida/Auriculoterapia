import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHmac} from 'node:crypto'
import {payment,nexumWebhook} from '../lib/payments.js'

const env={PIX_MODE:'live',PIX_PROVIDER:'nexum',NEXUM_CHAT_ID:'123',NEXUM_API_CREDENTIAL:'mock',
  VERCEL_ENV:'production',VERCEL_PROJECT_PRODUCTION_URL:'shop.example.org',VERCEL_URL:'preview.example.org',
  PIX_WEBHOOK_URL:'https://events.example.org/in',PIX_WEBHOOK_SECRET:'test-only'}
const order='10000000-2222-3333-4444-555555555555'
const root='https://shop.example.org'
const incoming=(url,body,token)=>new Request(url,{method:'POST',headers:{origin:root,
  'Content-Type':'application/json',...(token && {'X-Webhook-Token':token})},body:JSON.stringify(body)})
async function fixture(t,items=[],amount=295.62,initialHttp=200){
  let hook
  const sent=[]
  let http=initialHttp
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    if(url===env.PIX_WEBHOOK_URL){
      sent.push(opts)
      return new Response('',{status:http})
    }
    assert.equal(url,'https://api.botnexumpay.com/api/public/pix/create')
    const data=JSON.parse(opts.body)
    assert.equal(data.amount,amount)
    hook=data.webhook
    return Response.json({ok:true,tx_id:'nx123',amount,status:'PENDING',qr_code_text:'000201-FICTICIO'})
  })
  const res=await payment(incoming(root+'/api/pix',{action:'create',items,order,name:'Teste Local',
    email:'teste@example.org',phone:'11999999999',document:'52998224725',webhook:{url:'https://invalid.example.org'}}),env)
  assert.equal(res.status,200)
  assert.equal(hook.url,root+'/api/nexum-webhook')
  const response=await res.json()
  assert.ok(response.qr && response.emv)
  assert.ok(!JSON.stringify(response).includes(hook.token))
  const notify=(paid,changes={},token=hook.token)=>{
    const status=paid?'PAID':'PENDING'
    return nexumWebhook(incoming(hook.url,{event:'pix.status_changed',tx_id:'nx123',paid,status,
      transaction:{id:'nx123',amount,amount_paid:paid?amount:0,status,external_reference:order,...changes},
      customer:{name:'Teste Local',email:'teste@example.org'}},token),env)
  }
  return {notify,sent,setHttp:value=>http=value}
}
test('duas mensagens de texto assinadas, mesma URL e sem dados pessoais',async t=>{
  const {notify,sent}=await fixture(t)
  assert.equal(sent.length,1)
  assert.equal(sent[0].headers['X-Pix-Event'],'pix.generated')
  assert.equal((await notify(false)).status,200)
  assert.equal(sent.length,1)
  assert.equal((await notify(true)).status,200)
  assert.deepEqual(sent.map(s=>s.body),['🟡 PIX GERADO  —  R$ 295,62','✅ PIX PAGO  —  R$ 295,62'])
  for(const {body,headers} of sent){
    assert.match(headers['Content-Type'],/^text\/plain/)
    assert.equal(headers['X-Webhook-Signature'],'sha256='+createHmac('sha256',env.PIX_WEBHOOK_SECRET).update(body).digest('hex'))
  }
  assert.notEqual(sent[0].headers['Idempotency-Key'],sent[1].headers['Idempotency-Key'])
})
test('token, pedido, transação, total e valor recebido precisam conferir',async t=>{
  const {notify,sent}=await fixture(t)
  assert.equal((await notify(true,{},'f'.repeat(64))).status,401)
  for(const change of [{amount:1},{amount_paid:1},{status:'PENDING'},{id:'outra'},{external_reference:'outro'}])
    assert.ok((await notify(true,change)).status>=400)
  assert.equal(sent.length,1)
})
test('adicionais, reenvio após falha e chave estável por evento',async t=>{
  const {notify,sent,setHttp}=await fixture(t,['stiper','pontos'],462.12)
  setHttp(503)
  assert.equal((await notify(true)).status,502)
  setHttp(200)
  assert.equal((await notify(true)).status,200)
  assert.equal(sent[1].body,'✅ PIX PAGO  —  R$ 462,12')
  assert.equal(sent[1].headers['Idempotency-Key'],sent[2].headers['Idempotency-Key'])
})

test('sem PENDING do provedor envia gerado e pago, mesmo se o primeiro envio falhar',async t=>{
  const {notify,sent,setHttp}=await fixture(t,['stiper'],346.37,503)
  assert.equal(sent[0].body,'🟡 PIX GERADO  —  R$ 346,37')
  setHttp(200)
  assert.equal((await notify(true)).status,200)
  assert.equal(sent[1].headers['X-Pix-Event'],'pix.paid')
  assert.equal(sent[1].body,'✅ PIX PAGO  —  R$ 346,37')
})
