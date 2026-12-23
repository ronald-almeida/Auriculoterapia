import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHmac} from 'node:crypto'
import {total,validDocument} from '../public/catalog.js'
import {payment,asCents,webhook} from '../lib/payments.js'

const env={PIX_MODE:'live',ANUBIS_PRIVATE_KEY:'mock-only'}
const shop='https://loja.example.org'
const withStore={...env,UPSTASH_REDIS_REST_TOKEN:'mock',UPSTASH_REDIS_REST_URL:'https://store.example.org'}
const body={action:'create',items:['stiper','pontos'],name:'Teste Local',email:'teste@example.org',
  phone:'11999999999',document:'52998224725',order:'01234567-0123-4567-8181-111111111111'}
const tx={id:'txn_123',status:'PENDING',paymentMethod:'pix',amount:462.12,currency:'BRL',
  metadata:{order_id:body.order,product:'auriculoterapia',extras:'stiper,pontos'},
  pix:{qrCode:{emv:'000201-FICTICIO-TESTE-SEM-VALOR'}}}
const post=(data, origin=shop)=>new Request(shop+'/api/pix',{
  method:'POST',headers:{'Content-Type':'application/json',origin},body:JSON.stringify(data)})
function provider(t,data=tx){
  return t.mock.method(globalThis,'fetch',async()=>Response.json({success:true,data}))
}
test('preços e itens permitidos',()=>{
  assert.deepEqual([[],['stiper'],['pontos'],body.items].map(total),[29562,34637,41137,46212])
  for(const items of [null,{},['stiper','stiper'],['__proto__'],['x']]) assert.equal(total(items),null)
})
test('valores positivos com até duas casas decimais',()=>{
  for(const amount of [0,'0.00',-1,0.009,NaN,'2.345','1e2',true]) assert.equal(asCents(amount),null)
  assert.equal(asCents('50.75'),5075)
})
test('validação de CPF e CNPJ',()=>{
  assert.ok(validDocument(body.document))
  assert.ok(validDocument('04.252.011/0001-10'))
  assert.ok(!validDocument('11111111111'))
  assert.ok(!validDocument('04.252.011/0001-11'))
})
test('modo inativo e configuração incompleta não processam cobranças',async t=>{
  const mock=provider(t)
  for(const config of [{},{...env,ANUBIS_PRIVATE_KEY:''},{...env,UPSTASH_REDIS_REST_URL:'https://test.example.org'}])
    assert.equal((await payment(post(body),config)).status,503)
  assert.equal(mock.mock.callCount(),0)
})
test('origem e dados inválidos são bloqueados antes da API',async t=>{
  const mock=provider(t)
  assert.equal((await payment(post(body,'https://outro.example.org'),env)).status,403)
  for(const change of [{amount:1},{document:''},{email:'invalido'},{phone:'123'},{items:['pontos','pontos']}])
    assert.equal((await payment(post({...body,...change}),env)).status,400)
  assert.equal(mock.mock.callCount(),0)
})
test('criação e reenvio usam o mesmo identificador e devolvem somente informações de pagamento',async t=>{
  const mock=provider(t)
  for(let i=0;i<2;i++){
    const data=await (await payment(post(body),withStore)).json()
    assert.equal(data.cents,46212)
    assert.match(data.qr,/^data:image\/png;base64,/)
    assert.equal(data.emv,tx.pix.qrCode.emv)
    assert.ok(!JSON.stringify(data).includes(body.document))
    const [url,opts]=mock.mock.calls[i].arguments
    assert.equal(url,'https://api.anubispay.net/v1/payments/transactions')
    assert.equal(opts.headers['Idempotency-Key'],'curso-'+body.order)
    assert.equal(opts.headers['X-API-Key'],env.ANUBIS_PRIVATE_KEY)
    const payload=JSON.parse(opts.body)
    assert.equal(payload.amount,462.12)
    assert.equal(payload.webhookUrl,shop+'/api/webhook')
  }
})
test('consulta exige token válido e confere o valor e o pedido antes de confirmar',async t=>{
  const current=structuredClone(tx)
  const mock=provider(t,current)
  const {token}=await (await payment(post(body),env)).json()
  const status=value=>payment(post({action:'status',token:value}),env)
  assert.equal((await status(token+'a')).status,403)
  assert.equal(mock.mock.callCount(),1)
  current.status='APPROVED'
  assert.deepEqual(await (await status(token)).json(),{status:'APPROVED'})
  assert.equal(mock.mock.calls[1].arguments[1].method,'GET')
  current.amount=1
  assert.equal((await status(token)).status,503)
  current.amount=tx.amount
  current.metadata.order_id='outro'
  assert.equal((await status(token)).status,503)
})
const event={id:'evt_123',type:'pix.in.confirmation',data:{id:tx.id,status:'APPROVED',currency:'BRL',amount:'462.12'}}
function hook(data,extra=''){
  const raw=JSON.stringify(data)
  const key=createHmac('sha256',env.ANUBIS_PRIVATE_KEY).update('anubispay:transaction-webhook:v1:'+tx.id).digest()
  const signature=createHmac('sha256',key).update(raw).digest('hex')
  return new Request(shop+'/api/webhook',{method:'POST',body:raw+extra,headers:{'X-Webhook-Signature':signature}})
}
test('webhook exige assinatura do corpo exato e confirmação no provedor',async t=>{
  const mock=provider(t)
  assert.equal((await webhook(hook(event,' '),withStore)).status,401)
  assert.equal(mock.mock.callCount(),0)
  assert.equal((await webhook(hook(event),withStore)).status,503)
  assert.equal(mock.mock.callCount(),1)
})
test('webhook registra eventos de forma idempotente sem gravar CPF ou e-mail',async t=>{
  const calls=[]
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    if(url===withStore.UPSTASH_REDIS_REST_URL){
      calls.push(JSON.parse(opts.body))
      return Response.json({result:calls.length===1?'OK':null})
    }
    return Response.json({success:true,data:{...tx,status:'APPROVED',customerEmail:body.email}})
  })
  for(let i=0;i<2;i++) assert.equal((await webhook(hook(event),withStore)).status,200)
  assert.equal(calls.length,2)
  for(const [op,key,value,flag] of calls){
    assert.deepEqual([op,key,flag],['SET','pix:event:evt_123','NX'])
    assert.equal(JSON.parse(value).status,'APPROVED')
    assert.ok(!value.includes(body.email))
  }
})

test('o checkout só habilita Pix com configuração de produção completa', async t=>{
  const mock=provider(t)
  for (const [config,mode] of [[{},'offline'],[{...env,PIX_MODE:'offline'},'offline'],[{...env,ANUBIS_PRIVATE_KEY:''},'offline'],[env,'live']]) {
    const result=await payment(new Request(shop+'/api/pix'),config)
    assert.deepEqual(await result.json(),{mode})
  }
  assert.equal(mock.mock.callCount(),0)
})

test('aceita domínio próprio e domínio Vercel, com ou sem webhook',async t=>{
  const mock=provider(t)
  for(const origin of ['https://minha-loja.vercel.app','https://comprar.example.org']) {
    for(const config of [env,withStore]) {
      const req=new Request(origin+'/api/pix?origem=loja',{
        method:'POST',headers:{origin,'Content-Type':'application/json','X-Forwarded-Host':'outro.example.org'},
        body:JSON.stringify(body)
      })
      const result=await payment(req,config)
      assert.equal(result.status,200)
      const payload=JSON.parse(mock.mock.calls.at(-1).arguments[1].body)
      assert.equal(payload.webhookUrl,config===withStore ? origin+'/api/webhook' : undefined)
    }
  }
})
test('bloqueia origem ausente e webhook em HTTP',async t=>{
  const mock=provider(t)
  const missing=post(body)
  missing.headers.delete('origin')
  assert.equal((await payment(missing,env)).status,403)
  const req=new Request('http://loja.example.org/api/pix',{method:'POST',
    headers:{origin:'http://loja.example.org','Content-Type':'application/json'},body:JSON.stringify(body)})
  assert.equal((await payment(req,withStore)).status,503)
  assert.equal(mock.mock.callCount(),0)
})

function renewalMock(t,prev){
  const charges=[]
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    if(opts.method==='GET') return Response.json({success:true,data:prev})
    const payload=JSON.parse(opts.body)
    charges.push({payload,key:opts.headers['Idempotency-Key']})
    const first=payload.metadata.order_id===body.order
    const data=first?prev:{...tx,id:'txn_456',metadata:payload.metadata,
      pix:{qrCode:{emv:'000201-OUTRO-TESTE'},expirationDate:new Date(Date.now()+7200000).toISOString()}}
    return Response.json({success:true,data})
  })
  return charges
}
test('renovação após 10 minutos preserva itens e dados e não duplica ao repetir',async t=>{
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  const charges=renewalMock(t,structuredClone(tx))
  const first=await (await payment(post(body),env)).json()
  assert.equal(first.remainingMs,600000)
  const renew=()=>payment(post({action:'renew',token:first.token,amount:1,items:[]}),env)
  now+=599000
  assert.deepEqual(await (await renew()).json(),{status:'PENDING',remainingMs:1000})
  assert.equal(charges.length,1)
  now+=1000
  const fresh=await (await renew()).json()
  assert.equal(fresh.remainingMs,600000)
  assert.notEqual(first.id,fresh.id)
  assert.notEqual(first.emv,fresh.emv)
  assert.notEqual(first.qr,fresh.qr)
  assert.notEqual(charges[0].key,charges[1].key)
  for(const field of ['amount','customerEmail','customerName','customerPhone','customerDocument'])
    assert.equal(charges[0].payload[field],charges[1].payload[field])
  assert.equal(charges[1].payload.metadata.extras,'stiper,pontos')
  await renew()
  assert.deepEqual(charges[1],charges[2])
})
test('vence antes de 10 minutos se a AnubisPay encurtar a validade',async t=>{
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  const prev=structuredClone(tx)
  prev.pix.expirationDate=new Date(now+30000).toISOString()
  const charges=renewalMock(t,prev)
  const first=await (await payment(post(body),withStore)).json()
  assert.equal(first.remainingMs,30000)
  now+=30001
  const next=await (await payment(post({action:'renew',token:first.token}),withStore)).json()
  assert.equal(next.remainingMs,600000)
  assert.equal(charges[1].payload.webhookUrl,shop+'/api/webhook')
})
test('pagamento confirmado na última consulta impede novo Pix, inclusive após o vencimento',async t=>{
  const prev=structuredClone(tx)
  prev.pix.expirationDate=new Date(Date.now()-60000).toISOString()
  const charges=renewalMock(t,prev)
  const {token}=await (await payment(post(body),env)).json()
  for(const status of ['APPROVED','REFUNDED','DISPUTE','DISPUTE_ACCEPTED']){
    prev.status=status
    assert.deepEqual(await (await payment(post({action:'renew',token}),env)).json(),{status})
  }
  assert.equal(charges.length,1)
})
test('rejeita token adulterado e aceita token anterior na rotação de chave',async t=>{
  const prev=structuredClone(tx)
  const charges=renewalMock(t,prev)
  const {token}=await (await payment(post(body),env)).json()
  prev.status='CANCELLED'
  assert.equal((await payment(post({action:'renew',token:token+'a'}),env)).status,403)
  assert.equal(charges.length,1)
  const rotated={...env,ANUBIS_PRIVATE_KEY:'rotated',ANUBIS_PREVIOUS_PRIVATE_KEY:env.ANUBIS_PRIVATE_KEY}
  const next=await (await payment(post({action:'renew',token}),rotated)).json()
  assert.equal(next.id,'txn_456')
})
