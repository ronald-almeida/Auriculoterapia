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
  for(const config of [{},{...env,ANUBIS_PRIVATE_KEY:'  '}])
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
    assert.equal('webhookUrl' in payload,false)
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
test('consulta com token confere aprovação e não aceita renovação',async t=>{
  const mock=t.mock.method(globalThis,'fetch',async(url,opts)=>ok(opts.method==='GET'?{...tx,status:'APPROVED'}:tx))
  const {token}=await (await payment(post(body),env)).json()
  assert.equal((await payment(post({action:'status',token:token+'a'}),env)).status,403)
  assert.equal((await payment(post({action:'renew',token}),env)).status,400)
  const data=await (await payment(post({action:'status',token}),env)).json()
  assert.deepEqual(data,{status:'APPROVED'})
  assert.deepEqual(mock.mock.calls.map(c=>c.arguments[1].method),['POST','GET'])
})
test('pendente continua consultável após 10 minutos e 24 horas, mesmo com data passada no Pix',async t=>{
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  const current=structuredClone(tx)
  current.pix.createdAt=new Date(now-86400000).toISOString()
  current.pix.expirationDate=new Date(now-10000).toISOString()
  const mock=t.mock.method(globalThis,'fetch',async()=>ok(current))
  const first=await (await payment(post(body),env)).json()
  assert.equal(first.emv,tx.pix.qrCode.emv)
  assert.ok(first.qr.startsWith('data:image/png'))
  for(const name of ['remainingMs','expires','renewable','deadline']) assert.ok(!(name in first))
  for(const elapsed of [601000,86400001,604800000]){
    now+=elapsed
    const res=await (await payment(post({action:'status',token:first.token,needCode:true}),env)).json()
    assert.equal(res.status,'PENDING')
    assert.equal(res.emv,first.emv)
    assert.ok(!('remainingMs' in res))
  }
  current.status='APPROVED'
  const paid=await (await payment(post({action:'status',token:first.token}),env)).json()
  assert.deepEqual(paid,{status:'APPROVED'})
  assert.equal(mock.mock.calls.filter(c=>c.arguments[1].method==='POST').length,1)
})
test('configuração antiga de webhook não interfere na cobrança nem exige domínio',async t=>{
  const mock=t.mock.method(globalThis,'fetch',async()=>ok(tx))
  const req=new Request('http://localhost:3000/api/pix',{method:'POST',
    headers:{origin:'http://localhost:3000','Content-Type':'application/json'},body:JSON.stringify(body)})
  const res=await payment(req,{...env,UPSTASH_REDIS_REST_URL:'invalido'})
  assert.equal(res.status,200)
  assert.ok(!('webhookUrl' in JSON.parse(mock.mock.calls[0].arguments[1].body)))
})
test('servidor respeita encerramento informado pelo gateway',async t=>{
  const item=structuredClone(tx)
  t.mock.method(globalThis,'fetch',async()=>ok(item))
  const {token}=await (await payment(post(body),env)).json()
  for(const status of ['CANCELLED','REJECTED','EXPIRED','REFUNDED']){
    item.status=status
    const data=await (await payment(post({action:'status',token,needCode:true}),env)).json()
    assert.deepEqual(data,{status})
  }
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
test('consulta não inclui dados de cadastro nem reutiliza o fluxo de renovação',async t=>{
  t.mock.method(globalThis,'fetch',async()=>ok(tx))
  const {token}=await (await payment(post(body),env)).json()
  const data=JSON.parse(Buffer.from(token.split('.')[1],'base64url'))
  assert.deepEqual(data,{id:tx.id,cents:46212,order:body.order})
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

test('imagem PNG continua disponível se a consulta do mesmo pedido vier com campo vazio',async t=>{
  t.mock.method(globalThis,'fetch',async()=>ok(tx))
  const image=(await (await payment(post(body),env)).json()).qr
  globalThis.fetch.mock.mockImplementation(async(url,options)=>ok(options.method==='POST'
    ? {...tx,metadata:null,pix:{qrCode:{image}}}
    : {...tx,pix:{qrCode:{image:''}}}))
  const result=await (await payment(post(body),env)).json()
  assert.equal(result.qr,image)
  assert.equal(result.status,'PENDING')
})

test('recupera o texto de outros formatos de QR sem pedir outra cobrança',async t=>{
  let current=tx
  const mock=t.mock.method(globalThis,'fetch',async()=>ok(current))
  const image=(await (await payment(post(body),env)).json()).qr
  const emv=tx.pix.qrCode.emv
  for(const pix of [{qrCode:{image:'https://api.qrserver.com/v1/create-qr-code?data='+emv}},
    {qrCode:{image:'https://quickchart.io/qr?text='+emv}},
    {qrCode:{emv:Buffer.from(emv).toString('base64')}},{qr_code:{payload:emv}},{copyPaste:emv}]){
    current={...tx,pix}
    const result=await (await payment(post(body),env)).json()
    assert.equal(result.emv,emv)
    assert.equal(result.qr,image)
  }
  current={...tx,pix:{qrCode:{image:image.split(',')[1]}}}
  assert.equal((await (await payment(post(body),env)).json()).qr,image)
  assert.equal(mock.mock.callCount(),7)
})

test('só aceita imagem remota na origem autorizada da API',async t=>{
  let url='https://api.anubispay.net/pix/teste.png'
  t.mock.method(globalThis,'fetch',async()=>ok({...tx,pix:{qrCode:{image:url}}}))
  assert.equal((await (await payment(post(body),env)).json()).qr,url)
  for(url of ['https://api.anubispay.net.example.org/image','https://api.anubispay.net@evil.example.org/qr','http://api.anubispay.net/teste.png']){
    assert.equal((await (await payment(post(body),env)).json()).qr,undefined)
  }
})

const nx={...env,PIX_PROVIDER:'nexum',NEXUM_CHAT_ID:'123',NEXUM_API_CREDENTIAL:'mock-nexum'}
const pix={ok:true,tx_id:'txn_nexum',amount:462.12,status:'PENDING',qr_code_text:'000201-TESTE'}
test('Nexum usa somente CPF, normaliza nome e preserva idempotência, valor e segredo',async t=>{
  const mock=t.mock.method(globalThis,'fetch',async(url,o)=>{
    assert.equal(url,'https://api.botnexumpay.com/api/public/pix/create')
    assert.equal(o.headers.Origin,'https://botnexumpay.com')
    assert.equal(o.headers['X-API-Chat-Id'],'123')
    assert.equal(o.headers['X-API-Credential'],'mock-nexum')
    assert.equal(o.headers['Idempotency-Key'],body.order)
    assert.deepEqual(JSON.parse(o.body),{generatedName:'Joao D Avila',generatedEmail:body.email,
      generatedDocument:body.document,amount:462.12,externalReference:body.order})
    return Response.json(pix)
  })
  assert.equal((await payment(post({...body,document:'11222333000181'}),nx)).status,400)
  for(let i=0;i<2;i++){
    const result=await (await payment(post({...body,name:"João D'Ávila"}),nx)).json()
    assert.equal(result.emv,pix.qr_code_text)
    assert.match(result.qr,/^data:image\/png/)
    assert.ok(!JSON.stringify(result).includes(nx.NEXUM_API_CREDENTIAL))
  }
  assert.equal(mock.mock.callCount(),2)
})
test('Nexum aceita PNG sem texto e mantém consultas no provedor original após a troca',async t=>{
  const image=await (await import('qrcode')).default.toDataURL('teste')
  const mock=t.mock.method(globalThis,'fetch',async(url,o)=>{
    if(o.method==='POST')return Response.json({...pix,qr_code_text:null,qr_code_base64:image.split(',')[1]})
    assert.equal(url,'https://api.botnexumpay.com/api/public/pix/status/'+pix.tx_id)
    return Response.json({...pix,status:'PAID'})
  })
  const {token,qr}=await (await payment(post(body),nx)).json()
  assert.equal(qr,image)
  assert.equal((await payment(post({action:'status',token:token+'f'}),nx)).status,403)
  const result=await payment(post({action:'status',token}),{...nx,PIX_PROVIDER:'anubis'})
  assert.deepEqual(await result.json(),{status:'APPROVED'})
  assert.equal(mock.mock.callCount(),2)
})
test('Nexum bloqueia ID ou valor divergente e repassa Retry-After sem emitir novamente',async t=>{
  logs(t)
  let current=pix
  const mock=t.mock.method(globalThis,'fetch',async()=>Response.json(current))
  const {token}=await (await payment(post(body),nx)).json()
  for(const change of [{amount:10},{tx_id:'outro'},{external_reference:'outro'}]){
    current={...pix,status:'PAID',...change}
    assert.equal((await payment(post({action:'status',token}),nx)).status,503)
  }
  mock.mock.mockImplementation(async()=>new Response('',{status:429,headers:{'Retry-After':'95'}}))
  const res=await payment(post({action:'status',token}),nx)
  assert.equal(res.headers.get('Retry-After'),'95')
  assert.equal(res.status,429)
  assert.equal(mock.mock.calls.filter(c=>c.arguments[1].method==='POST').length,1)
})
test('Nexum sem credencial não emite pela Anubis e não troca o provedor do pedido antigo',async t=>{
  logs(t)
  const mock=t.mock.method(globalThis,'fetch',async(url,o)=>{
    assert.ok(url.startsWith('https://api.anubispay.net/'))
    return ok(o.method==='POST'?tx:{...tx,status:'APPROVED'})
  })
  assert.equal((await payment(post(body),{...nx,NEXUM_API_CREDENTIAL:''})).status,503)
  const {token}=await (await payment(post(body),env)).json()
  const res=await payment(post({action:'status',token}),nx)
  assert.equal((await res.json()).status,'APPROVED')
  assert.equal(mock.mock.callCount(),2)
})
