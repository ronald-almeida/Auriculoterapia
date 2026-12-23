import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHmac} from 'node:crypto'
import {payment,webhook,asCents} from '../lib/payments.js'
import {total,validDocument} from '../public/catalog.js'

const env={PIX_MODE:'live',ANUBIS_PRIVATE_KEY:'mock-only'}
const shop='https://loja.example.org'
const withStore={...env,UPSTASH_REDIS_REST_TOKEN:'mock',UPSTASH_REDIS_REST_URL:'https://store.example.org'}
const body={action:'create',items:['stiper','pontos'],name:'Teste Local',email:'teste@example.org',
  phone:'11999999999',document:'52998224725',order:'01234567-0123-4567-8181-111111111111'}
const tx={id:'txn_123',status:'PENDING',paymentMethod:'pix',amount:462.12,currency:'BRL',
  metadata:{order_id:body.order,product:'auriculoterapia',extras:'stiper,pontos'},
  pix:{qrCode:{emv:'000201-FICTICIO-TESTE-SEM-VALOR'}}}
const post=(data,origin=shop)=>new Request(shop+'/api/pix',{
  method:'POST',headers:{'Content-Type':'application/json',origin},body:JSON.stringify(data)})
const ok=data=>Response.json({success:true,data})
function logs(t){
  const entries=[]
  t.mock.method(console,'error',line=>entries.push(JSON.parse(line)))
  return entries
}
test('valores em centavos, adicionais e documentos',()=>{
  assert.deepEqual([[],['stiper'],['pontos'],body.items].map(total),[29562,34637,41137,46212])
  for(const items of [null,{},['stiper','stiper'],['__proto__'],['x']]) assert.equal(total(items),null)
  for(const amount of [0,'0.00',-1,0.009,NaN,'2.345','1e2',true]) assert.equal(asCents(amount),null)
  assert.equal(asCents('50.75'),5075)
  assert.ok(validDocument(body.document))
  assert.ok(validDocument('04.252.011/0001-10'))
  assert.ok(!validDocument('11111111111'))
})
test('origem, dados e configuração incompletos são bloqueados',async t=>{
  logs(t)
  const mock=t.mock.method(globalThis,'fetch',async()=>ok(tx))
  assert.equal((await payment(post(body,'https://outro.example.org'),env)).status,403)
  for(const change of [{amount:1},{document:''},{email:'invalido'},{phone:'123'},{items:['pontos','pontos']}])
    assert.equal((await payment(post({...body,...change}),env)).status,400)
  for(const config of [{},{...env,ANUBIS_PRIVATE_KEY:'  '},{...env,UPSTASH_REDIS_REST_URL:'https://test.example.org'}])
    assert.equal((await payment(post(body),config)).status,503)
  assert.equal(mock.mock.callCount(),0)
})
test('a consulta pública só indica configuração local, sem chamar o provedor',async t=>{
  const mock=t.mock.method(globalThis,'fetch',async()=>ok(tx))
  for (const [config,mode] of [[{},'offline'],[env,'live']]) {
    const result=await payment(new Request(shop+'/api/pix'),config)
    assert.deepEqual(await result.json(),{mode})
  }
  assert.equal(mock.mock.callCount(),0)
})
test('API remove espaços externos na chave, preserva valor e chave de idempotência',async t=>{
  const mock=t.mock.method(globalThis,'fetch',async()=>ok(tx))
  for(let i=0;i<2;i++){
    const data=await (await payment(post(body),{...withStore,ANUBIS_PRIVATE_KEY:'  mock-only\n'})).json()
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
for(const [http,msg,code] of [[400,'acima do limite','LIMIT'],[401,'chave','AUTH'],[403,'IP não autorizado','IP'],[403,'permissão de escrita','PERMISSION'],[403,'','ACCESS'],[409,'','CONFLICT'],[422,'','DATA'],[429,'','RATE'],[500,'','PROVIDER'],[502,'','RECONCILE'],[503,'','UNAVAILABLE']]){
  test('classifica '+http+' '+code+' sem dados sensíveis, sem reenvio automático',async t=>{
    const entries=logs(t)
    const mock=t.mock.method(globalThis,'fetch',async()=>Response.json({error:true,message:msg+JSON.stringify(body)+env.ANUBIS_PRIVATE_KEY},{status:http}))
    const res=await payment(post(body),env)
    const result=await res.json()
    assert.ok(!res.ok)
    const methods=mock.mock.calls.map(c=>c.arguments[1].method)
    assert.deepEqual(methods,http>=500?['POST','GET']:['POST'])
    assert.equal(entries[0].code,code)
    assert.equal(entries[0].providerHttp,http)
    assert.ok(result.error.includes(entries[0].ref))
    for(const field of [body.email,body.document,body.phone,env.ANUBIS_PRIVATE_KEY,body.name])
      assert.ok(!JSON.stringify([entries,result]).includes(field))
  })
}
test('timeout, falha de rede e resposta inválida geram diagnósticos distintos',async t=>{
  const entries=logs(t)
  const replies=[()=>{throw new DOMException('x','TimeoutError')},()=>{throw new TypeError('x')},()=>new Response('html'),()=>ok({})]
  t.mock.method(globalThis,'fetch',async(url,o)=>o.method==='GET'?ok([]):replies.shift()())
  for(const code of ['TIMEOUT','NETWORK','INVALID_JSON','INVALID_RESPONSE']){
    await payment(post(body),env)
    assert.equal(entries.at(-1).code,code)
  }
})
test('consulta apenas a cobrança criada se faltarem o QR ou os metadados',async t=>{
  const mock=t.mock.method(globalThis,'fetch',async(url,opts)=>ok(opts.method==='GET'?tx:{id:tx.id}))
  const result=await (await payment(post(body),env)).json()
  assert.equal(result.emv,tx.pix.qrCode.emv)
  assert.deepEqual(mock.mock.calls.map(c=>c.arguments[1].method),['POST','GET'])
  assert.ok(mock.mock.calls[1].arguments[0].endsWith('/'+tx.id))
})
test('não exibe QR de outra transação ou de valor alterado',async t=>{
  const entries=logs(t)
  t.mock.method(globalThis,'fetch',async(url,opts)=>ok(opts.method==='GET'?{...tx,id:'errado'}:{id:tx.id}))
  assert.equal((await payment(post(body),env)).status,503)
  assert.equal(entries[0].code,'MISMATCH')
  globalThis.fetch.mock.mockImplementation(async()=>ok({...tx,amount:5}))
  assert.equal((await payment(post(body),env)).status,503)
})
test('consulta com token confirma o pedido e impede renovação após aprovação',async t=>{
  const mock=t.mock.method(globalThis,'fetch',async(url,opts)=>ok(opts.method==='GET'?{...tx,status:'APPROVED'}:tx))
  const {token}=await (await payment(post(body),env)).json()
  assert.equal((await payment(post({action:'status',token:token+'a'}),env)).status,403)
  for(const action of ['status','renew']){
    const data=await (await payment(post({action,token}),env)).json()
    assert.deepEqual(data,{status:'APPROVED'})
  }
  assert.deepEqual(mock.mock.calls.map(c=>c.arguments[1].method),['POST','GET','GET'])
})
test('renovação padrão aguarda dez minutos e mantém a chave na repetição',async t=>{
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  const charges=[]
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    if(opts.method==='GET') return ok(tx)
    charges.push(opts.headers['Idempotency-Key'])
    const payload=JSON.parse(opts.body)
    assert.equal(payload.amount,462.12)
    assert.equal(payload.metadata.extras,'stiper,pontos')
    return ok({...tx,id:charges.length===1?tx.id:'txn_456',metadata:payload.metadata})
  })
  const first=await (await payment(post(body),env)).json()
  assert.equal(first.remainingMs,600000)
  const renew=()=>payment(post({action:'renew',token:first.token}),env)
  now+=599000
  assert.deepEqual(await (await renew()).json(),{status:'PENDING',remainingMs:1000})
  now+=1000
  const next=await (await renew()).json()
  assert.equal(next.remainingMs,600000)
  assert.notEqual(next.id,first.id)
  await renew()
  assert.notEqual(charges[0],charges[1])
  assert.equal(charges[1],charges[2])
})
test('confere a assinatura de webhook antes de consultar e registrar',async t=>{
  const event={id:'evt_123',type:'pix.in.confirmation',data:{id:tx.id,status:'APPROVED',currency:'BRL',amount:'462.12'}}
  const raw=JSON.stringify(event)
  const key=createHmac('sha256',env.ANUBIS_PRIVATE_KEY).update('anubispay:transaction-webhook:v1:'+tx.id).digest()
  const sig=createHmac('sha256',key).update(raw).digest('hex')
  const hook=extra=>new Request(shop+'/api/webhook',{method:'POST',body:raw+extra,headers:{'X-Webhook-Signature':sig}})
  const mock=t.mock.method(globalThis,'fetch',async url=>url===withStore.UPSTASH_REDIS_REST_URL?Response.json({result:'OK'}):ok({...tx,status:'APPROVED'}))
  assert.equal((await webhook(hook(' '),withStore)).status,401)
  assert.equal(mock.mock.callCount(),0)
  assert.equal((await webhook(hook(''),withStore)).status,200)
  assert.equal(mock.mock.callCount(),2)
})

test('uma resposta perdida recupera o pedido correto entre cobranças com os mesmos dados',async t=>{
  const record={...tx,type:'CHARGE',customerDocument:body.document,customerEmail:body.email}
  const other={...record,id:'txn_outro',metadata:{...tx.metadata,order_id:'outro'}}
  const mock=t.mock.method(globalThis,'fetch',async(url,o)=>{
    if(o.method==='POST') throw new DOMException('demora','TimeoutError')
    if(url.includes('?type=charge')) return ok([other,record])
    assert.ok(url.endsWith('/'+tx.id))
    return ok(tx)
  })
  const result=await (await payment(post(body),env)).json()
  assert.equal(result.id,tx.id)
  assert.equal(result.emv,tx.pix.qrCode.emv)
  assert.deepEqual(mock.mock.calls.map(c=>c.arguments[1].method),['POST','GET','GET'])
})
test('não cruza pedidos com mesmo CPF, e-mail e valor se o identificador for diferente',async t=>{
  logs(t)
  const mock=t.mock.method(globalThis,'fetch',async(url,o)=>{
    if(o.method==='POST') return new Response('erro',{status:502})
    return ok([{...tx,type:'CHARGE',customerEmail:body.email,customerDocument:body.document,
      metadata:{...tx.metadata,order_id:'pedido-de-outra-aba'}}])
  })
  const res=await payment(post(body),env)
  assert.equal(res.status,502)
  assert.ok(!(await res.json()).emv)
  assert.equal(mock.mock.callCount(),2)
})
test('QR atrasado é obtido via consulta sem outra emissão',async t=>{
  const mock=t.mock.method(globalThis,'fetch',async()=>ok({...tx,pix:null}))
  const pending=await (await payment(post(body),env)).json()
  assert.equal(pending.status,'PENDING')
  assert.equal(pending.emv,undefined)
  mock.mock.mockImplementation(async()=>ok({...tx,pix:null,qrCode:tx.pix.qrCode.emv,status:'pending',paymentMethod:'PIX'}))
  const result=await (await payment(post({action:'status',token:pending.token,needCode:true}),env)).json()
  assert.equal(result.emv,tx.pix.qrCode.emv)
  assert.match(result.qr,/^data:image\/png/)
  assert.deepEqual(mock.mock.calls.map(c=>c.arguments[1].method),['POST','GET','GET'])
})
test('permite várias emissões intencionais com o mesmo CPF e e-mail, sem duplicar cliques',async t=>{
  const records=new Map(),ids=new Map()
  t.mock.method(globalThis,'fetch',async(url,o)=>{
    if(o.method==='GET') return ok(records.get(url.split('/').at(-1)))
    const payload=JSON.parse(o.body)
    assert.equal(payload.customerDocument,body.document)
    assert.equal(payload.customerEmail,body.email)
    assert.equal(payload.amount,462.12)
    const key=o.headers['Idempotency-Key']
    if(!ids.has(key)){
      const id='txn_'+ids.size
      ids.set(key,id)
      records.set(id,{...tx,id,metadata:payload.metadata,pix:{qrCode:{emv:'000201-TESTE-'+id}}})
    }
    return ok(records.get(ids.get(key)))
  })
  let prev=await (await payment(post(body),env)).json()
  const original=prev
  for(let i=0;i<6;i++){
    const req={action:'renew',token:prev.token,replace:true}
    const next=await (await payment(post(req),env)).json()
    const twice=await (await payment(post(req),env)).json()
    assert.equal(twice.id,next.id)
    assert.notEqual(next.id,prev.id)
    assert.notEqual(next.emv,prev.emv)
    assert.ok(next.remainingMs>595000 && next.remainingMs<=600000)
    prev=next
  }
  assert.equal(ids.size,7)
  const replay=await (await payment(post(body),env)).json()
  assert.equal(replay.id,original.id)
  await payment(post({action:'renew',token:replay.token,replace:true}),env)
  assert.equal(ids.size,7)
  records.get(prev.id).status='APPROVED'
  const paid=await (await payment(post({action:'renew',token:prev.token,replace:true}),env)).json()
  assert.equal(paid.status,'APPROVED')
  assert.equal(ids.size,7)
})

test('um campo em branco não esconde outro código Pix válido da mesma cobrança',async t=>{
  const mock=t.mock.method(globalThis,'fetch',async()=>ok({...tx,pix:{qrCode:{emv:''}},qrCode:tx.pix.qrCode.emv}))
  const result=await (await payment(post(body),env)).json()
  assert.equal(result.emv,tx.pix.qrCode.emv)
  assert.equal(mock.mock.callCount(),1)
})
test('lê Pix em texto, imagem PNG ou na URL de imagem documentada sem acessar outro servidor',async t=>{
  let current=tx
  const mock=t.mock.method(globalThis,'fetch',async()=>ok(current))
  const image=(await (await payment(post(body),env)).json()).qr
  const emv=tx.pix.qrCode.emv
  for(const pix of [{qrCode:emv},{emv},{qrCode:{image:'https://api.qrserver.com/v1/create-qr-code/?size=200x200&data='+encodeURIComponent(emv)}}]){
    current={...tx,pix}
    const result=await (await payment(post(body),env)).json()
    assert.equal(result.emv,emv)
    assert.equal(result.qr,image)
  }
  current={...tx,pix:{qrCode:{image}}}
  const result=await (await payment(post(body),env)).json()
  assert.equal(result.qr,image)
  assert.equal(result.emv,undefined)
  assert.equal(mock.mock.callCount(),5)
  for(const call of mock.mock.calls) assert.ok(call.arguments[0].startsWith('https://api.anubispay.net/'))
})
test('se o detalhe não contiver o código, usa apenas a mesma transação na listagem',async t=>{
  const current={...tx,pix:{qrCode:{emv:null}}}
  const record={...current,type:'CHARGE',qrCode:tx.pix.qrCode.emv}
  const warnings=[]
  t.mock.method(console,'warn',entry=>warnings.push(JSON.parse(entry)))
  let rows=[{...record,id:'txn_outro',qrCode:'000201-OUTRO'},record]
  const mock=t.mock.method(globalThis,'fetch',async url=>ok(url.includes('?type=charge')?rows:current))
  const {token}=await (await payment(post(body),env)).json()
  const lookup=async()=> (await payment(post({action:'status',token,needCode:true,checkList:true}),env)).json()
  const result=await lookup()
  assert.equal(result.emv,record.qrCode)
  assert.match(result.qr,/^data:image\/png/)
  for(const invalid of [{id:'outro'},{amount:1},{status:'APPROVED'},{currency:'USD'},{metadata:{order_id:'errado'}}]){
    rows=[{...record,...invalid}]
    const pending=await lookup()
    assert.equal(pending.emv,undefined)
    assert.equal(pending.qr,undefined)
    assert.equal(pending.ref,warnings.at(-1).ref)
    assert.equal(warnings.at(-1).event,'pix_code_missing')
  }
  assert.equal(mock.mock.calls.filter(c=>c.arguments[1].method==='POST').length,1)
  for(const field of [body.email,body.phone,body.document,tx.id,tx.pix.qrCode.emv,token]) assert.ok(!JSON.stringify(warnings).includes(field))
})
test('consulta tardia preserva pagamento já aprovado e evita busca em lista',async t=>{
  const mock=t.mock.method(globalThis,'fetch',async(url,o)=>ok(o.method==='GET'?{...tx,pix:null,status:'APPROVED'}:tx))
  const {token}=await (await payment(post(body),env)).json()
  const result=await (await payment(post({action:'status',token,needCode:true,checkList:true}),env)).json()
  assert.deepEqual(result,{status:'APPROVED'})
  assert.equal(mock.mock.callCount(),2)
})
