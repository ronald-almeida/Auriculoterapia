import { createHmac, timingSafeEqual, createDecipheriv, randomUUID } from 'node:crypto'
import QRCode from 'qrcode'
import { course, format, total, digits, validDocument, validPhone, validName, validEmail } from '../public/catalog.js'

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
  for(const name of ['PIX_WEBHOOK_URL','PIX_WEBHOOK_SECRET','NEXUM_CALLBACK_URL','VERCEL_PROJECT_PRODUCTION_URL','VERCEL_ENV','VERCEL_URL','PIX_MODE','PIX_PROVIDER','NEXUM_CHAT_ID','NEXUM_API_CREDENTIAL','ANUBIS_PRIVATE_KEY','ANUBIS_PREVIOUS_PRIVATE_KEY','UPSTASH_REDIS_REST_URL','UPSTASH_REDIS_REST_TOKEN']){
    env[name]=String(source[name]??'').trim()
  }
  env.PIX_MODE=env.PIX_MODE.toLowerCase()
  env.PIX_PROVIDER=env.PIX_PROVIDER.toLowerCase()
  env.PIX_PROVIDER ||= (env.NEXUM_CHAT_ID || env.NEXUM_API_CREDENTIAL)?'nexum':'anubis'
  return env
}
function ready(env) {
  return env.PIX_MODE==='live' && Boolean(env.ANUBIS_PRIVATE_KEY)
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
    KEY_FORMAT:unavailable, OFFLINE:unavailable,
    CONFLICT:'Este pedido já foi iniciado. Consulte o suporte antes de repetir.'
  }
  const status=({DATA:400,LIMIT:400,CONFLICT:409,RATE:429,TIMEOUT:504,OFFLINE:503,
    AUTH:503,ACCESS:503,IP:503,PERMISSION:503,KEY_FORMAT:503,MISMATCH:503})[issue.code]??502
  const message=messages[issue.code]??uncertain
  return json({error:message+' Referência '+ref+'.',ref},status)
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
function candidates(tx){
  const values=[]
  for(const item of [tx.pix,tx]){
    if(!item) continue
    for(const qr of [item.qrCode,item.qrcode,item.qr_code]){
      values.push(qr?.emv,qr?.text,qr?.payload,qr?.image,qr?.base64,qr)
    }
    values.push(item.emv,item.copyPaste,item.copyAndPaste,item.pixCopiaECola,
      item.pixCopyPaste,item.qrCodeImage,item.qrCodeBase64)
  }
  return values.filter(v=>typeof v==='string' && v.length<=350000).map(v=>v.trim()).filter(Boolean)
}
function extractText(raw){
  if(!raw || raw.length>16000) return null
  let code=raw.trim()
  if(/^MDAwMjAx/.test(code)) code=Buffer.from(code,'base64').toString('utf8').trim()
  if(/^%30%30%30%32%30%31/i.test(code)){
    try{code=decodeURIComponent(code)}catch{return null}
  }
  if(code.startsWith('000201') && code.length<=4096 && !/[\x00-\x1F\uFFFD]/.test(code)) return code
  return null
}
function pixCode(tx){
  for(const raw of candidates(tx)){
    const code=extractText(raw)
    if(code) return code
    if(!raw.startsWith('https://') || raw.length>16000) continue
    // Só lemos o texto embutido em URLs de geradores conhecidos.
    const url=URL.parse(raw.replaceAll('&amp;','&'))
    if(!url || !['api.qrserver.com','quickchart.io','api.anubispay.net','chart.googleapis.com'].includes(url.hostname)) continue
    for(const key of ['data','text','chl','emv']){
      const embedded=extractText(url.searchParams.get(key))
      if(embedded) return embedded
    }
  }
  return null
}
function pixImage(tx){
  for(const raw of candidates(tx)){
    const base64=raw.replace(/^data:image\/png;base64,/i,'').replace(/\s/g,'')
    if(/^iVBORw0KGgo[A-Za-z0-9+/]+=*$/.test(base64)) return 'data:image/png;base64,'+base64
    if(!raw.startsWith('https://') || raw.length>4096) continue
    const url=URL.parse(raw)
    if(url?.origin==='https://api.anubispay.net' && !url.username && !url.password) return url.href
  }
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
  return {...tx,qrCode:{emv:pixCode(tx)||pixCode(row),image:pixImage(tx)||pixImage(row)}}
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
    const rows=await api(env,'?type=charge&status=pending&limit=100',{list:true},2600)
    const found=rows.filter(row=>row?.id===tx.id && row.metadata?.order_id===ticket.order)
    reason=found.length===0?'NOT_LISTED':'INCONSISTENT'
    if(found.length===1){
      const row=normalize(found[0])
      if(row.type==='CHARGE' && row.status==='PENDING' && row.currency==='BRL' &&
          asCents(row.amount)===ticket.cents && (!row.paymentMethod||row.paymentMethod==='pix')){
        reason='EMPTY'
        const code=await renderCode(row)
        if(code.emv || code.qr) return code
      }
    }
  }catch(error){reason=error instanceof PixError?error.code:'LOOKUP_FAILED'}
  const ref=randomUUID().slice(0,8).toUpperCase()
  console.warn(JSON.stringify({event:'pix_code_missing',ref,reason,
    hasCandidate:candidates(tx).length>0,hasImage:Boolean(tx.pix?.qrCode?.image),hasEmv:Boolean(tx.pix?.qrCode?.emv)}))
  return {ref}
}
function matches(tx,cents,order){
  return tx.currency==='BRL' && tx.paymentMethod==='pix' &&
    asCents(tx.amount)===cents && tx.metadata?.order_id===order
}
// Referência assinada e restrita à consulta. Não contém dados pessoais.
function ticket(key,{id,cents,order}){
  const text=Buffer.from(JSON.stringify({id,cents,order})).toString('base64url')
  return 'v3.'+text+'.'+sha(key,'checkout:status:v3:'+text).toString('hex')
}
function readTicket(env,token){
  if(typeof token!=='string'||token.length>3900) return
  const parts=token.split('.')
  for(const key of [env.ANUBIS_PRIVATE_KEY,env.ANUBIS_PREVIOUS_PRIVATE_KEY]){
    if(!key) continue
    try{
      let data
      if(parts.length===3 && parts[0]==='v3'){
        if(!same(sha(key,'checkout:status:v3:'+parts[1]),parts[2])) continue
        data=JSON.parse(Buffer.from(parts[1],'base64url'))
      }else if(parts.length===2){
        // Compatibilidade com cobranças das versões anteriores.
        const [text,sig]=parts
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
        if(!(data.exp>Date.now())) return
      }
      if(validId(data?.id)&&validId(data.order)&&Number.isSafeInteger(data.cents))
        return {id:data.id,order:data.order,cents:data.cents}
    }catch{ /* tenta a chave anterior */ }
  }
}
// O destino externo só pode ser definido no ambiente do servidor.
function destination(env){
  const url=URL.parse(env.PIX_WEBHOOK_URL)
  return url?.protocol==='https:' && !url.username && !url.password && !url.hash ? url.href : null
}
function callbackKey(env,order,cents){
  return sha(env.NEXUM_API_CREDENTIAL,JSON.stringify(['pix-hook-v1',env.NEXUM_CHAT_ID,order,cents]))
}
function attachWebhook(env,payload,cents){
  if(!env.PIX_WEBHOOK_URL) return
  const host=(env.VERCEL_ENV==='production' && env.VERCEL_PROJECT_PRODUCTION_URL)||env.VERCEL_URL
  const url=env.NEXUM_CALLBACK_URL || (host && 'https://'+host+'/api/nexum-webhook')
  const cb=URL.parse(url)
  if(!destination(env)||cb?.protocol!=='https:'||cb.username||cb.password||cb.hash||
     cb.pathname!=='/api/nexum-webhook'||destination(env)===cb.href){
    console.error(JSON.stringify({event:'pix_webhook_configuration',code:'CHECK_URLS'}))
    return
  }
  payload.webhook={url:cb.href,token:callbackKey(env,payload.externalReference,cents).toString('hex')}
}
export async function nexumWebhook(req,source=process.env){
  const env=config(source)
  if(req.method!=='POST') return fail(405)
  if(!env.NEXUM_API_CREDENTIAL||!env.NEXUM_CHAT_ID||!destination(env)) return fail(503,unavailable)
  if(!req.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return fail(415)
  if(Number(req.headers.get('content-length'))>65536) return fail(413)
  const raw=await req.text()
  if(Buffer.byteLength(raw)>65536) return fail(413)
  let data
  try{data=JSON.parse(raw)}catch{return fail()}
  const tx=data?.transaction, order=tx?.external_reference, cents=asCents(tx?.amount)
  if(!validId(order)||!cents||!validId(data.tx_id)||data.tx_id!==tx.id) return fail()
  if(!same(callbackKey(env,order,cents),req.headers.get('X-Webhook-Token'))) return fail(401)
  if(data.event!=='pix.status_changed'||tx.status!==data.status) return fail()
  if(!['PENDING','PAID'].includes(data.status)) return json({ignored:true})
  const paid=data.status==='PAID'
  if(data.paid!==paid || (paid && tx.amount_paid!=null && asCents(tx.amount_paid)!==cents)) return fail()
  // A geração já é enviada na resposta da emissão.
  if(!paid) return json({ignored:true})
  return deliverEvent(env,data.tx_id,cents,true)
}
async function deliverEvent(env,id,cents,paid){
  const event=paid?'pix.paid':'pix.generated'
  const eventId='nexum:'+id+':'+event
  const label=paid?'✅ PIX PAGO':'🟡 PIX GERADO'
  const body=label+'  —  '+format(cents).replace(/\s/g,' ')
  const headers={'Content-Type':'text/plain; charset=utf-8','Idempotency-Key':eventId,'X-Pix-Event':event}
  if(env.PIX_WEBHOOK_SECRET) headers['X-Webhook-Signature']='sha256='+sha(env.PIX_WEBHOOK_SECRET,body).toString('hex')
  let http=0
  try{
    const result=await fetch(destination(env),{method:'POST',headers,body,redirect:'error',signal:AbortSignal.timeout(paid?4500:1800)})
    http=result.status
    if(result.ok){
      console.info(JSON.stringify({event:'pix_webhook_delivered',eventId,http}))
      return json({ok:true})
    }
  }catch{ /* Não registrar o endereço ou os dados do comprador. */ }
  console.error(JSON.stringify({event:'pix_webhook_failed',eventId,http}))
  return fail(502,'Falha na entrega do evento.')
}
function nexumReady(env){
  return env.PIX_MODE==='live' && Boolean(env.NEXUM_CHAT_ID && env.NEXUM_API_CREDENTIAL)
}
function nexumKey(env){
  return sha(env.NEXUM_API_CREDENTIAL,'nexum:status:'+env.NEXUM_CHAT_ID).toString('hex')
}
function normalizeNexumStatus(raw){
  const status=String(raw||'').toUpperCase()
  if(['PAID','APPROVED','COMPLETED','SUCCESS','CONFIRMED','COMPLETO'].includes(status)) return 'APPROVED'
  if(['FAILED','FAIL','ERROR','REJECTED'].includes(status)) return 'REJECTED'
  if(['CANCELLED','CANCELED'].includes(status)) return 'CANCELLED'
  if(['REFUNDED','EXPIRED'].includes(status)) return status
  if(['PENDING','PENDENTE','PROCESSING','WAITING','INITIATED','CREATED','RESERVED','UNKNOWN'].includes(status)) return 'PENDING'
  throw new PixError('INVALID_STATUS','nexum')
}
async function nexum(env,{order,cents,id},payload){
  if(payload) attachWebhook(env,payload,cents)
  const path=payload?'create':'status/'+id
  const stage=payload?'nexum_create':'nexum_status'
  let response
  try{
    response=await fetch('https://api.botnexumpay.com/api/public/pix/'+path,{
      method:payload?'POST':'GET',redirect:'error',cache:'no-store',
      signal:AbortSignal.timeout(payload?19000:10000),
      headers:{Accept:'application/json',Origin:'https://botnexumpay.com',
        'X-API-Chat-Id':env.NEXUM_CHAT_ID,'X-API-Credential':env.NEXUM_API_CREDENTIAL,
        ...(payload && {'Content-Type':'application/json','Idempotency-Key':order})},
      body:payload && JSON.stringify(payload)
    })
  }catch(e){throw new PixError(e.name==='TimeoutError'?'TIMEOUT':'NETWORK',stage)}
  if(response.status===429){
    const retry=response.headers.get('retry-after')
    const seconds=/^\d+$/.test(retry)?Number(retry):Math.ceil((Date.parse(retry)-Date.now())/1000)
    const delay=Math.max(30,Number.isFinite(seconds)?seconds:30)
    const error=report(new PixError('RATE',stage,429),payload?'create':'status')
    error.headers.set('Retry-After',String(delay))
    return error
  }
  const data=await response.json().catch(()=>null)
  if(!response.ok) throw new PixError(providerCode(response.status,data),stage,response.status)
  if(data?.ok!==true || !validId(data.tx_id) || (id && data.tx_id!==id) ||
     asCents(data.amount)!==cents || (data.external_reference!=null && data.external_reference!==order))
    throw new PixError('MISMATCH',stage)
  const status=normalizeNexumStatus(data.status)
  const result={status}
  if(payload){
    if(payload.webhook && (data.callback_configured===false || data.webhook?.configured===false))
      console.warn(JSON.stringify({event:'pix_webhook_configuration',code:'NOT_REGISTERED'}))
    result.id=data.tx_id
    result.cents=cents
    result.token='nx.'+ticket(nexumKey(env),{id:data.tx_id,cents,order})
  }
  if(status==='PENDING'){
    const image=data.qr_code_base64
    const emv=data.qr_code_text
    const code=await renderCode({pix:{qrCode:{emv,base64:image}}})
    Object.assign(result,code)
    if(payload && destination(env) && (code.emv || code.qr)){
      // Uma falha no aviso não pode impedir a exibição de um Pix válido.
      await deliverEvent(env,data.tx_id,cents,false)
    }
    if(payload && !code.emv && !code.qr){
      result.ref=randomUUID().slice(0,8).toUpperCase()
      console.warn(JSON.stringify({event:'pix_code_missing',provider:'nexum',ref:result.ref,
        hasImage:Boolean(image),hasEmv:Boolean(emv)}))
    }
  }
  return json(result)
}
async function create(env,body){
  const {name,email,phone,document,items,order}=body
  const cents=total(items)
  if(!cents || body.amount!==undefined || ![name,email,phone,document,order].every(x=>typeof x==='string') ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(order) ||
    !validEmail(email)||!validName(name)||!validPhone(phone)||!validDocument(document)) return fail()
  const amount=cents/100
  if(asCents(amount)!==cents) return fail()
  if(body.provider && body.provider!==env.PIX_PROVIDER) return fail(409,'O provedor mudou. Confira o pedido antes de recarregar a página.')
  if(env.PIX_PROVIDER==='nexum'){
    const generatedName=name.normalize('NFD').replace(/\p{M}/gu,'').replace(/[^a-zA-Z ]/g,' ').trim().replace(/ +/g,' ')
    if(digits(document).length!==11 || !validName(generatedName)) return fail(400,'Confira o nome completo e o CPF.')
    return nexum(env,{order,cents},{amount,generatedName,generatedEmail:email.trim(),
      generatedDocument:digits(document),externalReference:order})
  }
  const payload={
    amount,customerName:name.trim(),customerPhone:digits(phone),customerEmail:email,
    customerDocument:digits(document),customerDocumentType:digits(document).length===11?'cpf':'cnpj',
    description:course.title+' • '+order.slice(0,8),
    metadata:{order_id:order,product:'auriculoterapia',extras:items.join(',')}
  }
  const tx=await issue(env,payload,order)
  if(!matches(tx,cents,order)) throw new PixError('MISMATCH','verify')
  if(!['PENDING','CANCELLED','EXPIRED','APPROVED','REFUNDED','DISPUTE','DISPUTE_ACCEPTED','REJECTED'].includes(tx.status))
    throw new PixError('INVALID_STATUS','verify')
  const token=ticket(env.ANUBIS_PRIVATE_KEY,{id:tx.id,cents,order})
  const result={token,cents,id:tx.id,status:tx.status}
  if(tx.status!=='PENDING') return json(result)
  return json({...result,...await renderCode(tx)})
}
export async function payment(req,source=process.env){
  const env=config(source)
  const live=env.PIX_PROVIDER==='nexum'?nexumReady(env):env.PIX_PROVIDER==='anubis' && ready(env)
  if(req.method==='GET') return json({mode:live?'live':'offline',...(env.PIX_PROVIDER==='nexum' && {provider:'nexum'})})
  if(req.method!=='POST') return fail(405)
  if(!live){
    const missing=[]
    if(env.PIX_MODE!=='live') missing.push('PIX_MODE')
    if(env.PIX_PROVIDER==='nexum'){
      if(!env.NEXUM_CHAT_ID) missing.push('NEXUM_CHAT_ID')
      if(!env.NEXUM_API_CREDENTIAL) missing.push('NEXUM_API_CREDENTIAL')
    }else if(env.PIX_PROVIDER==='anubis'){
      if(!env.ANUBIS_PRIVATE_KEY) missing.push('ANUBIS_PRIVATE_KEY')
    }else missing.push('PIX_PROVIDER')
    console.warn(JSON.stringify({event:'pix_config',missing}))
    return report(new PixError('OFFLINE','config'),'request')
  }
  const checkout=new URL(req.url)
  if(req.headers.get('origin')!==checkout.origin) return fail(403)
  if(!req.headers.get('content-type')?.startsWith('application/json')) return fail(415)
  const raw=await req.text()
  if(raw.length>4096) return fail(413)
  let body
  try{body=JSON.parse(raw)}catch{return fail()}
  if(!['create','status'].includes(body?.action)) return fail()
  try{
    if(body.action==='create') return await create(env,body)
    if(typeof body.token==='string' && body.token.startsWith('nx.v3.')){
      if(!nexumReady(env)) return fail(503,unavailable)
      const t=readTicket({ANUBIS_PRIVATE_KEY:nexumKey(env)},body.token.slice(3))
      if(!t) return fail(403)
      return await nexum(env,t)
    }
    if(!ready(env)) return fail(503,unavailable)
    const t=readTicket(env,body.token)
    if(!t) return fail(403,'Não foi possível validar o pedido. Consulte o suporte antes de pagar.')
    const needsCode=body.needCode===true
    const tx=await api(env,'/'+t.id,{},needsCode?4600:10000)
    if(tx.id!==t.id||!matches(tx,t.cents,t.order)) throw new PixError('MISMATCH','verify')
    const state={status:tx.status}
    if(!body.token.startsWith('v3.')) state.token=ticket(env.ANUBIS_PRIVATE_KEY,t)
    if(needsCode && tx.status==='PENDING')
      return json({...state,...await recoverCode(env,tx,t,body.checkList===true)})
    return json(state)
  }catch(e){return report(e,body.action)}
}
export async function webhook(req,source=process.env){
  const env=config(source)
  if(req.method!=='POST') return fail(405)
  if(!ready(env)||!env.UPSTASH_REDIS_REST_URL.startsWith('https://')||!env.UPSTASH_REDIS_REST_TOKEN) return fail(503,unavailable)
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
