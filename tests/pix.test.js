import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHmac} from 'node:crypto'
import {total,validDocument} from '../public/catalog.js'
import {payment,asCents,webhook} from '../lib/payments.js'

const env={PIX_MODE:'live',ANUBIS_PRIVATE_KEY:'mock-only',SITE_URL:'https://loja.example.org'}
const withStore={...env,UPSTASH_REDIS_REST_TOKEN:'mock',UPSTASH_REDIS_REST_URL:'https://store.example.org'}
const body={action:'create',items:['stiper','pontos'],name:'Teste Local',email:'teste@example.org',
  phone:'11999999999',document:'52998224725',order:'01234567-0123-4567-8181-111111111111'}
const tx={id:'txn_123',status:'PENDING',paymentMethod:'pix',amount:462.12,currency:'BRL',
  metadata:{order_id:body.order,product:'auriculoterapia',extras:'stiper,pontos'},
  pix:{qrCode:{emv:'000201-FICTICIO-TESTE-SEM-VALOR'}}}
const post=(data, origin=env.SITE_URL)=>new Request(env.SITE_URL+'/api/pix',{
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
    assert.equal(payload.webhookUrl,env.SITE_URL+'/api/webhook')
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
  return new Request(env.SITE_URL+'/api/webhook',{method:'POST',body:raw+extra,headers:{'X-Webhook-Signature':signature}})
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
  for (const [config,mode] of [[{},'offline'],[{...env,PIX_MODE:'offline'},'offline'],[{...env,SITE_URL:''},'offline'],[env,'live']]) {
    const result=await payment(new Request(env.SITE_URL+'/api/pix'),config)
    assert.deepEqual(await result.json(),{mode})
  }
  assert.equal(mock.mock.callCount(),0)
})
