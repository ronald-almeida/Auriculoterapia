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

const fast={...env,PIX_CREATE_TIMEOUT_MS:'40',PIX_RECOVER_MS:'150',PIX_RECOVER_PAUSE_MS:'10'}
// Simula a criação sem confirmação e a cobrança aparecendo depois na consulta.
function uncertain(t,create,{after=1,found=tx}={}){
  const calls={post:0,list:0,get:0}
  const logs=t.mock.method(console,'error',()=>{})
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    if(opts.method==='POST'){calls.post++;return create(opts)}
    if(url.includes('?')) return Response.json({success:true,
      data:++calls.list>=after?[{id:'txn_outro',metadata:[]},{id:found.id,metadata:found.metadata}]:[]})
    calls.get++
    return Response.json({success:true,data:found})
  })
  return {calls,logs}
}
const refuse=(status,message='')=>()=>Response.json({error:true,message},{status})
const hang=opts=>new Promise((_,reject)=>{
  const alive=setTimeout(()=>{},5000)
  opts.signal.addEventListener('abort',()=>{clearTimeout(alive);reject(opts.signal.reason)})
})
for(const [name,create] of [['502',refuse(502)],['500',refuse(500)],['409 em andamento',refuse(409)],['demora',hang],
  ['resposta incompleta',()=>Response.json({success:true,data:{}})]])
  test('recupera o Pix já criado sem cobrar de novo: '+name,async t=>{
    const {calls}=uncertain(t,create,{after:3})
    const result=await payment(post(body),fast)
    const data=await result.json()
    assert.equal(result.status,200)
    assert.equal(data.emv,tx.pix.qrCode.emv)
    assert.match(data.qr,/^data:image\/png;base64,/)
    assert.deepEqual(calls,{post:1,list:3,get:1})
  })
test('não entrega cobrança com valor diferente nem repete a criação',async t=>{
  const {calls}=uncertain(t,refuse(502),{found:{...tx,amount:1}})
  assert.equal((await payment(post(body),fast)).status,502)
  assert.equal(calls.post,1)
})
test('recusas definitivas não disparam busca e o log não expõe dados pessoais',async t=>{
  const {calls,logs}=uncertain(t,refuse(400,'CPF 52998224725 de teste@example.org inválido'))
  assert.equal((await payment(post(body),fast)).status,400)
  assert.equal(calls.list,0)
  const output=JSON.stringify(logs.mock.calls.map(x=>x.arguments))
  assert.match(output,/400/)
  assert.ok(!output.includes(body.document) && !output.includes(body.email))
})
test('aceita a transação direto na resposta, sem o campo data',async t=>{
  t.mock.method(globalThis,'fetch',async()=>Response.json(tx,{status:201}))
  const result=await payment(post(body),env)
  assert.equal(result.status,200)
  assert.equal((await result.json()).emv,tx.pix.qrCode.emv)
})
test('o erro informa um código de diagnóstico sem dados pessoais',async t=>{
  const semPix={...tx,customerEmail:body.email,pix:{qrCode:{emv:null}}}
  const cases=[
    [refuse(502),{found:semPix},'502/SEMPIX(qrCode)/R502'],
    [refuse(502),{after:999},'502/NAOACHOU0'],
    [hang,{found:{...tx,amount:1}},'TEMPO/DIFERENTE(amount)'],
    [()=>new Response('<b>erro</b>'),{after:999},'NAOJSON/NAOACHOU0'],
    [()=>Response.json({success:true,data:{transactionId:body.email}}),{after:999},'FORMATO(success,data>transactionId)/NAOACHOU0']
  ]
  for(const [create,options,expected] of cases){
    uncertain(t,create,options)
    const result=await payment(post(body),fast)
    const {error}=await result.json()
    assert.equal(result.status,502)
    assert.ok(error.endsWith('Código: '+expected),error)
    assert.ok(!error.includes(body.email))
    t.mock.restoreAll()
  }
})
test('recupera o copia e cola mesmo em outro campo ou só na listagem',async t=>{
  const emv=tx.pix.qrCode.emv
  const bare={...tx,pix:null,paymentMethod:'PIX',amount:'462.12'}
  for(const [detail,listed] of [[{...bare,qrCode:emv},{}],[{...bare,pix:{qrCode:emv}},{}],[bare,{qrCode:{emv}}]]){
    t.mock.method(console,'error',()=>{})
    t.mock.method(globalThis,'fetch',async(url,opts)=>{
      if(opts.method==='POST') return refuse(502)()
      return Response.json({success:true,data:url.includes('?')?[{id:tx.id,metadata:tx.metadata,...listed}]:detail})
    })
    const result=await payment(post(body),fast)
    assert.equal(result.status,200)
    assert.equal((await result.json()).emv,emv)
    t.mock.restoreAll()
  }
})
test('sem código na consulta, repete uma única vez a mesma criação com a mesma chave',async t=>{
  for(const [second,status,posts] of [[tx,200,2],[{...tx,id:'txn_segunda'},502,2]]){
    const sent=[]
    t.mock.method(console,'error',()=>{})
    t.mock.method(globalThis,'fetch',async(url,opts)=>{
      if(opts.method==='POST'){
        sent.push([opts.headers['Idempotency-Key'],opts.body])
        return sent.length===1?refuse(502)():Response.json({success:true,data:second},{status:201})
      }
      const {pix,...bare}=tx
      return Response.json({success:true,data:url.includes('?')?[bare]:bare})
    })
    const result=await payment(post(body),fast)
    assert.equal(result.status,status)
    assert.equal(sent.length,posts)
    assert.deepEqual(sent[0],sent[1])
    t.mock.restoreAll()
  }
})
test('lê o código da URL do gerador de QR sem acessá-la',async t=>{
  const emv=tx.pix.qrCode.emv
  const mock=provider(t,{...tx,pix:{qrCode:{emv:null,image:'https://api.qrserver.com/v1/create-qr-code/?size=300x300&data='+encodeURIComponent(emv)}}})
  assert.equal((await (await payment(post(body),env)).json()).emv,emv)
  assert.equal(mock.mock.callCount(),1)
})
