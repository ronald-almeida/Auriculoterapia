import { createHmac, timingSafeEqual, createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import QRCode from 'qrcode'
import { course, total, digits, validDocument, validPhone, validName, validEmail } from '../public/catalog.js'

const endpoint = 'https://api.anubispay.net/v1/payments/transactions'
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id)
const sha = (key, data) => createHmac('sha256', key).update(data).digest()
const same = (digest, hex) => typeof hex === 'string' && /^[a-f\d]{64}$/i.test(hex) &&
  timingSafeEqual(digest, Buffer.from(hex, 'hex'))
export function asCents(value) {
  if (!['number','string'].includes(typeof value) || !/^\d+(\.\d{1,2})?$/.test(String(value))) return null
  const cents = Math.round(Number(value)*100)
  return Number.isSafeInteger(cents) && cents>0 ? cents : null
}
export function json(data, status=200) {
  return Response.json(data,{status,headers:{'Cache-Control':'no-store'}})
}
const fail = (status=400,error='Confira os dados e tente novamente.')=>json({error},status)
function config(source) {
  const env={}
  for(const name of ['PIX_MODE','ANUBIS_PRIVATE_KEY','ANUBIS_PREVIOUS_PRIVATE_KEY','UPSTASH_REDIS_REST_URL','UPSTASH_REDIS_REST_TOKEN']){
    env[name]=String(source[name]??'').trim()
  }
  return env
}
function ready(env) {
  return env.PIX_MODE==='live' && Boolean(env.ANUBIS_PRIVATE_KEY) &&
    Boolean(env.UPSTASH_REDIS_REST_URL)===Boolean(env.UPSTASH_REDIS_REST_TOKEN) &&
    (!env.UPSTASH_REDIS_REST_URL || env.UPSTASH_REDIS_REST_URL.startsWith('https://'))
}

// As únicas informações de erro que saem da função pertencem a listas fixas.
// Não registrar erros brutos, respostas do provedor, headers, tokens nem dados do pagador.
class PixError extends Error {
  constructor(code,stage,http=0){super(code);this.code=code;this.stage=stage;this.http=http}
}
const unavailable='Pix indisponível no momento. Entre em contato com o suporte.'
const uncertain='Não conseguimos confirmar a emissão do Pix. Confira o pedido com o suporte antes de tentar novamente. Se já pagou, não pague de novo.'
function report(error,action){
  const issue=error instanceof PixError?error:new PixError('INTERNAL','checkout')
  const ref=randomUUID().slice(0,8).toUpperCase()
  console.error(JSON.stringify({event:'pix_error',ref,action,stage:issue.stage,code:issue.code,providerHttp:issue.http||null}))
  const messages={
    DATA:'Confira o nome, CPF ou CNPJ, celular e e-mail.',
    LIMIT:'O valor do pedido ultrapassa o limite de pagamento. Fale com o suporte.',
    RATE:'Muitas solicitações. Aguarde um pouco antes de tentar novamente.',
    AUTH:unavailable, ACCESS:unavailable, IP:unavailable, PERMISSION:unavailable,
    KEY_FORMAT:unavailable, OFFLINE:unavailable, WEBHOOK_URL:unavailable,
    CONFLICT:'Este pedido já foi iniciado. Consulte o suporte antes de repetir.'
  }
  const status=({DATA:400,LIMIT:400,CONFLICT:409,RATE:429,TIMEOUT:504,OFFLINE:503,
    AUTH:503,ACCESS:503,IP:503,PERMISSION:503,KEY_FORMAT:503,WEBHOOK_URL:503,MISMATCH:503})[issue.code]??502
  const message=messages[issue.code]??uncertain
  const canRestart=action==='create' && (uncertainCodes.has(issue.code) || issue.code==='CONFLICT')
  return json({error:message+' Referência '+ref+'.',ref,canRestart},status)
}
function providerCode(status,body){
  const message=typeof body?.message==='string'?body.message.toLowerCase():''
  if(status===401) return 'AUTH'
  if(status===403){
    if(/\bip\b|allowlist|whitelist/.test(message)) return 'IP'
    if(/permiss|escrita|leitura|scope/.test(message)) return 'PERMISSION'
    return 'ACCESS'
  }
  if(status===400 || status===422){
    if(/limite|ticket|valor m[áa]ximo/.test(message)) return 'LIMIT'
    if(/webhook/.test(message)) return 'WEBHOOK_URL'
    return 'DATA'
  }
  return ({409:'CONFLICT',429:'RATE',502:'RECONCILE',503:'UNAVAILABLE',504:'TIMEOUT'})[status]??'PROVIDER'
}
async function api(env,path,options={},timeout=10000){
  const stage=options.payload?'create':'lookup'
  if(!/^[\x21-\x7E]+$/.test(env.ANUBIS_PRIVATE_KEY) || /^['"]|['"]$|^Bearer /i.test(env.ANUBIS_PRIVATE_KEY))
    throw new PixError('KEY_FORMAT',stage)
  const signal=AbortSignal.timeout(timeout)
  let response,raw
  try{
    response=await fetch(endpoint+path,{
      method:options.payload?'POST':'GET',
      headers:{Accept:'application/json','X-API-Key':env.ANUBIS_PRIVATE_KEY,
        ...(options.payload&&{'Content-Type':'application/json','Idempotency-Key':options.key})},
      body:options.payload&&JSON.stringify(options.payload),signal,redirect:'error'
    })
    raw=await response.text()
  }catch(e){
    const reason=signal.aborted||['AbortError','TimeoutError'].includes(e.name)?'TIMEOUT':
      ['ENOTFOUND','EAI_AGAIN'].includes(e.cause?.code)?'DNS':'NETWORK'
    throw new PixError(reason,stage)
  }
  let body
  try{body=JSON.parse(raw)}catch{
    if(response.ok) throw new PixError('INVALID_JSON',stage,response.status)
  }
  if(!response.ok) throw new PixError(providerCode(response.status,body),stage,response.status)
  if(options.list && body?.success===true && Array.isArray(body.data)) return body.data
  if(body?.success!==true || !validId(body.data?.id)) throw new PixError('INVALID_RESPONSE',stage,response.status)
  return normalize(body.data)
}
function normalize(tx){
  return {...tx,
    status:typeof tx.status==='string'?tx.status.toUpperCase():tx.status,
    currency:typeof tx.currency==='string'?tx.currency.toUpperCase():tx.currency,
    paymentMethod:typeof tx.paymentMethod==='string'?tx.paymentMethod.toLowerCase():tx.paymentMethod}
}
// Verifique cada campo separadamente. Uma string vazia no primeiro campo
// não pode ocultar um código válido na consulta ou na listagem.
function pixCode(tx){
  const pix=tx.pix
  for(const value of [pix?.qrCode?.emv,pix?.qrCode,pix?.emv,tx.qrCode?.emv,tx.qrCode,tx.emv]){
    if(typeof value!=='string') continue
    const code=value.trim()
    if(code.startsWith('000201') && code.length<=4096) return code
  }
  // Formato de URL do gerador de QR mostrado na documentação. O servidor
  // extrai o texto sem abrir a URL ou enviar o código a serviços externos.
  const image=pix?.qrCode?.image??tx.qrCode?.image
  if(typeof image==='string' && image.startsWith('https://api.qrserver.com/v1/create-qr-code/')){
    const code=new URL(image).searchParams.get('data')?.trim()
    if(code?.startsWith('000201') && code.length<=4096) return code
  }
  return null
}
function pixImage(tx){
  const image=tx.pix?.qrCode?.image??tx.qrCode?.image
  if(typeof image==='string' && image.length<=350000 &&
    /^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+=*$/.test(image)) return image
  return null
}
async function renderCode(tx){
  const emv=pixCode(tx)
  if(!emv) return pixImage(tx)?{qr:pixImage(tx)}:{}
  try{return {emv,qr:await QRCode.toDataURL(emv,{width:360,margin:4})}}
  catch{
    // Se a imagem falhar, o código de pagamento continua utilizável.
    console.warn(JSON.stringify({event:'pix_warning',stage:'render',code:'QR'}))
    return {emv}
  }
}
// O gateway pode concluir a emissão mesmo quando a resposta HTTP se perde.
// A busca é feita apenas no servidor, pelo UUID exato da tentativa.
const uncertainCodes=new Set(['TIMEOUT','NETWORK','INVALID_JSON','INVALID_RESPONSE','RECONCILE','PROVIDER','UNAVAILABLE'])
async function findCharge(env,payload){
  const rows=await api(env,'?type=charge&limit=50',{list:true},3500)
  const matching=rows.filter(row=>row?.metadata?.order_id===payload.metadata.order_id)
  if(matching.length!==1) return
  const row=normalize(matching[0])
  if(!validId(row.id) || row.type!=='CHARGE' || row.currency!=='BRL' ||
     row.metadata.product!==payload.metadata.product || row.metadata.extras!==payload.metadata.extras ||
     asCents(row.amount)!==asCents(payload.amount) ||
     (row.customerDocument && digits(String(row.customerDocument))!==payload.customerDocument) ||
     (row.customerEmail && row.customerEmail.toLowerCase()!==payload.customerEmail.toLowerCase())) return
  // A listagem não garante o método de pagamento. Conferir na consulta individual.
  const tx=await api(env,'/'+row.id,{},3800)
  if(tx.id!==row.id || !matches(tx,asCents(payload.amount),payload.metadata.order_id))
    throw new PixError('MISMATCH','verify')
  return {...tx,qrCode:pixCode(tx)||pixCode(row)}
}
async function issue(env,payload,order){
  let tx
  try{
    tx=await api(env,'',{payload,key:'curso-'+order},19000)
  }catch(error){
    if(!uncertainCodes.has(error.code)) throw error
    try{
      tx=await findCharge(env,payload)
    }catch(lookup){
      if(lookup.code==='MISMATCH') throw lookup
    }
    if(!tx) throw error
    console.info(JSON.stringify({event:'pix_recovered',stage:'lookup',code:error.code}))
    return tx
  }
  if(tx.currency==null || tx.paymentMethod==null || tx.amount==null || tx.metadata?.order_id==null ||
    tx.status==null || (tx.status==='PENDING'&&!pixCode(tx)&&!pixImage(tx))){
    let details
    try{details=await api(env,'/'+tx.id,{},5800)}catch(error){
      if(tx.status==='PENDING' && matches(tx,asCents(payload.amount),order) &&
        (uncertainCodes.has(error.code)||error.http===404)) return tx
      throw error
    }
    if(details.id!==tx.id) throw new PixError('MISMATCH','verify')
    const emv=pixCode(details)||pixCode(tx)
    const image=pixImage(details)||pixImage(tx)
    tx={...details,qrCode:{emv,image},pix:{...tx.pix,...details.pix}}
  }
  return tx
}
// A consulta individual já validou o pagamento. Só use o QR da listagem
// quando também coincidirem o ID da transação, o pedido, o estado e o valor.
async function recoverCode(env,tx,ticket,checkList){
  const direct=await renderCode(tx)
  if(direct.emv || direct.qr || !checkList) return direct
  let reason='EMPTY'
  try{
    const rows=await api(env,'?type=charge&status=pending&limit=50',{list:true},2600)
    const found=rows.filter(row=>row?.id===tx.id && row.metadata?.order_id===ticket.order)
    if(found.length===1){
      const row=normalize(found[0])
      if(row.type==='CHARGE' && row.status==='PENDING' && row.currency==='BRL' &&
          asCents(row.amount)===ticket.cents && (!row.paymentMethod||row.paymentMethod==='pix')){
        const code=await renderCode(row)
        if(code.emv || code.qr) return code
      }
    }
  }catch(error){reason=error instanceof PixError?error.code:'LOOKUP_FAILED'}
  const ref=randomUUID().slice(0,8).toUpperCase()
  console.warn(JSON.stringify({event:'pix_code_missing',ref,reason,
    hasImage:Boolean(tx.pix?.qrCode?.image),hasEmv:Boolean(tx.pix?.qrCode?.emv)}))
  return {ref}
}
function matches(tx,cents,order){
  return tx.currency==='BRL' && tx.paymentMethod==='pix' &&
    asCents(tx.amount)===cents && tx.metadata?.order_id===order
}
const windowMs=600000
function deadlineFor(pix,start){
  const end=Date.parse(pix?.expirationDate)
  return Math.min(start+windowMs, Number.isFinite(end)?end:Infinity)
}
function ticket(key,data){
  const iv=randomBytes(12)
  const cipher=createCipheriv('aes-256-gcm',sha(key,'checkout:pix:ticket:v2'),iv)
  const payload=JSON.stringify({...data,exp:Date.now()+86400000})
  const sealed=Buffer.concat([iv,cipher.update(payload,'utf8'),cipher.final(),cipher.getAuthTag()])
  return 'v2.'+sealed.toString('base64url')
}
function readTicket(env,token){
  if(typeof token!=='string'||token.length>3900) return
  const [text,sig,...tail]=token.split('.')
  if(tail.length||!sig) return
  for(const key of [env.ANUBIS_PRIVATE_KEY,env.ANUBIS_PREVIOUS_PRIVATE_KEY]){
    if(!key) continue
    try{
      let data
      if(text==='v2'){
        const bytes=Buffer.from(sig,'base64url')
        if(bytes.length<29 || bytes.toString('base64url')!==sig) return
        const decipher=createDecipheriv('aes-256-gcm',sha(key,'checkout:pix:ticket:v2'),bytes.subarray(0,12))
        decipher.setAuthTag(bytes.subarray(-16))
        data=JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12,-16)),decipher.final()]))
      }else{
        if(!same(sha(key,'status:'+text),sig)) continue
        data=JSON.parse(Buffer.from(text,'base64url'))
      }
      if(data.exp>Date.now()&&validId(data.id)) return data
    }catch{ /* tenta a chave anterior */ }
  }
}
async function create(env,body,checkout){
  if(env.UPSTASH_REDIS_REST_URL && (checkout.protocol!=='https:'||checkout.port))
    throw new PixError('WEBHOOK_URL','config')
  const {name,email,phone,document,items,order}=body
  const cents=total(items)
  if(!cents || body.amount!==undefined || ![name,email,phone,document,order].every(x=>typeof x==='string') ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(order) ||
    !validEmail(email)||!validName(name)||!validPhone(phone)||!validDocument(document)) return fail()
  const amount=cents/100
  if(asCents(amount)!==cents) return fail()
  const payload={
    amount,customerName:name.trim(),customerPhone:digits(phone),customerEmail:email,
    customerDocument:digits(document),customerDocumentType:digits(document).length===11?'cpf':'cnpj',
    description:course.title+' • '+order.slice(0,8),
    metadata:{order_id:order,product:'auriculoterapia',extras:items.join(',')},
    ...(env.UPSTASH_REDIS_REST_URL&&{webhookUrl:checkout.origin+'/api/webhook'})
  }
  const tx=await issue(env,payload,order)
  if(!matches(tx,cents,order)) throw new PixError('MISMATCH','verify')
  if(!['PENDING','CANCELLED','EXPIRED','APPROVED','REFUNDED','DISPUTE','DISPUTE_ACCEPTED','REJECTED'].includes(tx.status))
    throw new PixError('INVALID_STATUS','verify')
  const created=Date.parse(tx.pix?.createdAt)
  const start=Number.isFinite(created)?Math.min(created,Date.now()):Date.now()
  const deadline=deadlineFor(tx.pix,start)
  // O próximo pedido depende somente da transação atual. Reenvios do mesmo
  // token ou de uma resposta recuperada geram a mesma chave de renovação.
  const nextId=sha(env.ANUBIS_PRIVATE_KEY,'pix:next:'+tx.id+':'+order).toString('hex').slice(0,32)
    .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/,'$1-$2-$3-$4-$5')
  const next={name:payload.customerName,email,phone:payload.customerPhone,document:payload.customerDocument,items,order:nextId}
  const token=ticket(env.ANUBIS_PRIVATE_KEY,{id:tx.id,cents,order,deadline,next})
  const result={token,cents,id:tx.id,status:tx.status,renewable:true}
  if(tx.status!=='PENDING') return json(result)
  const code=await renderCode(tx)
  return json({...result,...code,expires:new Date(deadline).toISOString(),remainingMs:Math.max(0,deadline-Date.now())})
}
export async function payment(req,source=process.env){
  const env=config(source)
  const live=ready(env)
  if(req.method==='GET') return json({mode:live?'live':'offline'})
  if(req.method!=='POST') return fail(405)
  if(!live) return report(new PixError('OFFLINE','config'),'request')
  const checkout=new URL(req.url)
  if(req.headers.get('origin')!==checkout.origin) return fail(403)
  if(!req.headers.get('content-type')?.startsWith('application/json')) return fail(415)
  const raw=await req.text()
  if(raw.length>4096) return fail(413)
  let body
  try{body=JSON.parse(raw)}catch{return fail()}
  if(!['create','status','renew'].includes(body?.action)) return fail()
  try{
    if(body.action==='create') return await create(env,body,checkout)
    const t=readTicket(env,body.token)
    if(!t) return fail(403,'Consulta expirada. Confira o pagamento com o suporte.')
    const needsCode=body.action==='status' && body.needCode===true
    const tx=await api(env,'/'+t.id,{},needsCode?4600:10000)
    if(tx.id!==t.id||!matches(tx,t.cents,t.order)) throw new PixError('MISMATCH','verify')
    const end=Math.min(t.deadline??t.exp-86400000+windowMs,deadlineFor(tx.pix,Date.now()))
    const remainingMs=Math.max(0,end-Date.now())
    const state=tx.status==='PENDING'?{status:tx.status,remainingMs}:{status:tx.status}
    if(body.action==='status'){
      if(needsCode && tx.status==='PENDING' && remainingMs>0){
        const code=await recoverCode(env,tx,t,body.checkList===true)
        const left=Math.max(0,end-Date.now())
        return json(left?{...state,...code,remainingMs:left}:{...state,remainingMs:0})
      }
      return json(state)
    }
    const retryable=['CANCELLED','REJECTED','EXPIRED'].includes(tx.status)||(tx.status==='PENDING'&&(remainingMs===0||body.replace===true))
    if(!retryable) return json(state)
    if(!t.next||total(t.next.items)!==t.cents) return fail(409,'Confira os dados do pedido antes de continuar.')
    return await create(env,t.next,checkout)
  }catch(e){return report(e,body.action)}
}
export async function webhook(req,source=process.env){
  const env=config(source)
  if(req.method!=='POST') return fail(405)
  if(!ready(env)||!env.UPSTASH_REDIS_REST_URL) return fail(503,unavailable)
  const raw=Buffer.from(await req.arrayBuffer())
  if(raw.length>65536) return fail(413)
  let event
  try{event=JSON.parse(raw)}catch{return fail()}
  const id=event?.data?.id
  if(!validId(id)||!validId(event.id)) return fail()
  const verified=[env.ANUBIS_PRIVATE_KEY,env.ANUBIS_PREVIOUS_PRIVATE_KEY].some(key=>{
    if(!key) return false
    const derived=sha(key,'anubispay:transaction-webhook:v1:'+id)
    return same(sha(derived,raw),req.headers.get('X-Webhook-Signature'))
  })
  if(!verified) return fail(401)
  if(!['pix.in.confirmation','pix.in.failed','pix.in.expired','pix.in.reversal.confirmation'].includes(event.type) ||
    event.data.currency!=='BRL'||!asCents(event.data.amount)) return fail()
  try{
    const tx=await api(env,'/'+id,{},2600)
    const items=tx.metadata?.extras?.split(',').filter(Boolean)??[]
    const cents=total(items),order=tx.metadata?.order_id
    if(!cents||!validId(order)||tx.metadata.product!=='auriculoterapia'||tx.id!==id||
      !matches(tx,cents,order)||asCents(event.data.amount)!==cents||tx.status==='PENDING') return fail(503,unavailable)
    const record={id,order,cents,items,status:tx.status,event:event.type,checkedAt:new Date().toISOString()}
    const response=await fetch(env.UPSTASH_REDIS_REST_URL,{
      method:'POST',headers:{Authorization:'Bearer '+env.UPSTASH_REDIS_REST_TOKEN,'Content-Type':'application/json'},
      body:JSON.stringify(['SET','pix:event:'+event.id,JSON.stringify(record),'NX','EX',7776000]),
      redirect:'error',signal:AbortSignal.timeout(1200)
    })
    const saved=await response.json()
    if(!response.ok||saved.error||!['OK',null].includes(saved.result)) return fail(503,unavailable)
    return json({ok:true})
  }catch(e){return report(e instanceof PixError?e:new PixError('STORE','store'),'webhook')}
}
