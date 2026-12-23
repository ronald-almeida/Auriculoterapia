import { createHmac, timingSafeEqual, createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import QRCode from 'qrcode'
import { course, total, digits, validDocument, validPhone, validName, validEmail } from '../public/catalog.js'

const endpoint = 'https://api.anubispay.net/v1/payments/transactions'
const idPattern = /^[a-zA-Z0-9_-]{1,128}$/
const sha = (key, data) => createHmac('sha256', key).update(data).digest()
const same = (digest, hex) => typeof hex === 'string' && /^[a-f\d]{64}$/i.test(hex) &&
  timingSafeEqual(digest, Buffer.from(hex, 'hex'))
export function asCents(value) {
  if (!['number','string'].includes(typeof value) || !/^\d+(\.\d{1,2})?$/.test(String(value))) return null
  const cents = Math.round(Number(value) * 100)
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null
}
export function json(data, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } })
}
const fail = (status = 400, error = 'Confira os dados e tente novamente.') => json({error}, status)
const unavailable = () => fail(503, 'Pagamento indisponível. Entre em contato com o suporte.')
const validId = id => typeof id === 'string' && idPattern.test(id)

function ready(env) {
  return env.PIX_MODE === 'live' && Boolean(env.ANUBIS_PRIVATE_KEY) &&
    Boolean(env.UPSTASH_REDIS_REST_URL) === Boolean(env.UPSTASH_REDIS_REST_TOKEN) &&
    (!env.UPSTASH_REDIS_REST_URL || env.UPSTASH_REDIS_REST_URL.startsWith('https://'))
}
async function api(env, path, options = {}, timeout = 11000) {
  const res = await fetch(endpoint + path, {
    method: options.payload ? 'POST' : 'GET',
    headers: { Accept:'application/json', 'X-API-Key':env.ANUBIS_PRIVATE_KEY,
      ...(options.payload && {'Content-Type':'application/json','Idempotency-Key':options.key}) },
    body: options.payload && JSON.stringify(options.payload),
    signal: AbortSignal.timeout(timeout), redirect: 'error'
  })
  if (!res.ok) throw new Error('provider', {cause:res.status})
  const body = await res.json()
  if (!body.success || !validId(body.data?.id)) throw new Error('response')
  return body.data
}
function matches(tx, cents, order) {
  return tx.currency === 'BRL' && tx.paymentMethod === 'pix' &&
    asCents(tx.amount) === cents && tx.metadata?.order_id === order
}
// A aba pode renovar após uma recarga sem guardar CPF ou contato em texto aberto.
const windowMs = 10 * 60 * 1000
function deadlineFor(pix, start) {
  const end = Date.parse(pix?.expirationDate)
  return Math.min(start + windowMs, Number.isFinite(end) ? end : Infinity)
}
function ticket(key, data) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm',sha(key,'checkout:pix:ticket:v2'),iv)
  const payload = JSON.stringify({...data,exp:Date.now()+86400000})
  const sealed = Buffer.concat([iv,cipher.update(payload,'utf8'),cipher.final(),cipher.getAuthTag()])
  return 'v2.'+sealed.toString('base64url')
}
function readTicket(env, token) {
  if (typeof token !== 'string' || token.length > 3900) return
  const [text,sig,...tail] = token.split('.')
  if (tail.length || !sig) return
  for (const key of [env.ANUBIS_PRIVATE_KEY,env.ANUBIS_PREVIOUS_PRIVATE_KEY]) {
    if (!key) continue
    try {
      let data
      if (text === 'v2') {
        const bytes = Buffer.from(sig,'base64url')
        if (bytes.length < 29 || bytes.toString('base64url') !== sig) return
        const decipher = createDecipheriv('aes-256-gcm',sha(key,'checkout:pix:ticket:v2'),bytes.subarray(0,12))
        decipher.setAuthTag(bytes.subarray(-16))
        data = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12,-16)),decipher.final()]))
      } else {
        // Mantém consultas de pedidos iniciados antes desta atualização.
        if (!same(sha(key,'status:'+text),sig)) continue
        data = JSON.parse(Buffer.from(text,'base64url'))
      }
      if (data.exp > Date.now() && validId(data.id)) return data
    } catch { /* Tenta a chave anterior durante a rotação. */ }
  }
}
async function create(env, body, checkout) {
  if (env.UPSTASH_REDIS_REST_URL && (checkout.protocol !== 'https:' || checkout.port)) return unavailable()
  const {name,email,phone,document,items,order} = body
  const cents = total(items)
  if (!cents || body.amount !== undefined || ![name,email,phone,document,order].every(x => typeof x === 'string') ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(order) ||
      !validEmail(email) || !validName(name) || !validPhone(phone) || !validDocument(document)) return fail()
  const amount = cents / 100
  if (asCents(amount) !== cents) return fail()
  const payload = {
    amount, customerName:name.trim(), customerPhone:digits(phone), customerEmail:email,
    customerDocument:digits(document), customerDocumentType:digits(document).length === 11 ? 'cpf' : 'cnpj',
    description:course.title + ' • ' + order.slice(0,8),
    metadata:{order_id:order, product:'auriculoterapia', extras:items.join(',')},
    ...(env.UPSTASH_REDIS_REST_URL && {webhookUrl:checkout.origin + '/api/webhook'})
  }
  const tx = await api(env, '', {payload,key:'curso-' + order})
  if (!matches(tx, cents, order)) return unavailable()
  const created = Date.parse(tx.pix?.createdAt)
  const start = Number.isFinite(created) ? Math.min(created,Date.now()) : Date.now()
  const deadline = deadlineFor(tx.pix,start)
  const next = {name:payload.customerName,email,phone:payload.customerPhone,
    document:payload.customerDocument,items,order:randomUUID()}
  const token = ticket(env.ANUBIS_PRIVATE_KEY,{id:tx.id,cents,order,deadline,next})
  const result = {token,cents,id:tx.id,status:tx.status,renewable:true}
  if (tx.status !== 'PENDING') return json(result)
  const emv = tx.pix?.qrCode?.emv
  if (typeof emv !== 'string' || !emv.startsWith('000201')) return unavailable()
  const qr = await QRCode.toDataURL(emv, {width:360,margin:4})
  return json({...result,qr,emv,expires:new Date(deadline).toISOString(),remainingMs:Math.max(0,deadline-Date.now())})
}
export async function payment(req, env = process.env) {
  const live = ready(env)
  if (req.method === 'GET') return json({mode:live?'live':'offline'})
  if (req.method !== 'POST') return fail(405)
  if (!live) return unavailable()
  // O destino é o endereço da requisição recebida pela função da Vercel.
  // Nunca use o Origin enviado pelo cliente para montar o webhook.
  const checkout = new URL(req.url)
  if (req.headers.get('origin') !== checkout.origin) return fail(403)
  if (!req.headers.get('content-type')?.startsWith('application/json')) return fail(415)
  const raw = await req.text()
  if (raw.length > 4096) return fail(413)
  let body
  try { body = JSON.parse(raw) } catch { return fail() }
  try {
    if (body?.action === 'create') return await create(env,body,checkout)
    if (!['status','renew'].includes(body?.action)) return fail()
    const t = readTicket(env,body.token)
    if (!t) return fail(403, 'Consulta expirada. Confira o pagamento com o suporte.')
    const tx = await api(env,'/'+t.id)
    if (tx.id !== t.id || !matches(tx,t.cents,t.order)) return unavailable()
    const end = Math.min(t.deadline ?? t.exp-86400000+windowMs, deadlineFor(tx.pix,Date.now()))
    const remainingMs = Math.max(0,end-Date.now())
    const state = tx.status === 'PENDING' ? {status:tx.status,remainingMs} : {status:tx.status}
    if (body.action === 'status') return json(state)
    // A autorização para repetir usa a consulta acima e os dados autenticados do pedido.
    const retryable = ['CANCELLED','REJECTED','EXPIRED'].includes(tx.status) ||
      (tx.status === 'PENDING' && remainingMs === 0)
    if (!retryable) return json(state)
    if (!t.next || total(t.next.items)!==t.cents) return fail(409,'Confira os dados do pedido antes de continuar.')
    // Duplo clique e reenvio por falha de rede usam a mesma chave de idempotência.
    return await create(env,t.next,checkout)
  } catch (e) {
    if (e.cause === 400) return fail(400, 'A AnubisPay recusou os dados. Revise o cadastro.')
    if (e.cause === 409) return fail(409, 'Este pedido já foi iniciado. Consulte o suporte antes de repetir.')
    return fail(502, 'Não foi possível confirmar a operação. Se já pagou, não pague novamente. Consulte o suporte.')
  }
}

// Eventos por cobrança. A API exige HMAC intermediário binário e assinatura final hexadecimal.
export async function webhook(req, env = process.env) {
  if (req.method !== 'POST') return fail(405)
  if (!ready(env) || !env.UPSTASH_REDIS_REST_URL) return unavailable()
  const raw = Buffer.from(await req.arrayBuffer())
  if (raw.length > 65536) return fail(413)
  let event
  try { event = JSON.parse(raw) } catch { return fail() }
  const id = event?.data?.id
  if (!validId(id) || !validId(event.id)) return fail()
  const verified = [env.ANUBIS_PRIVATE_KEY,env.ANUBIS_PREVIOUS_PRIVATE_KEY].some(key => {
    if (!key) return false
    const derived = sha(key,'anubispay:transaction-webhook:v1:' + id)
    return same(sha(derived,raw),req.headers.get('X-Webhook-Signature'))
  })
  if (!verified) return fail(401)
  const events = ['pix.in.confirmation','pix.in.failed','pix.in.expired','pix.in.reversal.confirmation']
  if (!events.includes(event.type) || event.data.currency !== 'BRL' || !asCents(event.data.amount)) return fail()
  try {
    const tx = await api(env,'/'+id,{},2600)
    const items = tx.metadata?.extras?.split(',').filter(Boolean) ?? []
    const cents = total(items)
    const order = tx.metadata?.order_id
    if (!cents || !validId(order) || tx.metadata.product !== 'auriculoterapia' ||
        tx.id !== id || !matches(tx,cents,order) || asCents(event.data.amount) !== cents) return unavailable()
    if (tx.status === 'PENDING') return unavailable()
    const record = {id,order,cents,items,status:tx.status,event:event.type,checkedAt:new Date().toISOString()}
    const response = await fetch(env.UPSTASH_REDIS_REST_URL,{
      method:'POST',headers:{Authorization:'Bearer '+env.UPSTASH_REDIS_REST_TOKEN,'Content-Type':'application/json'},
      body:JSON.stringify(['SET','pix:event:'+event.id,JSON.stringify(record),'NX','EX',7776000]),
      redirect:'error', signal:AbortSignal.timeout(1200)
    })
    const saved = await response.json()
    if (!response.ok || saved.error || !['OK',null].includes(saved.result)) return unavailable()
    return json({ok:true})
  } catch { return unavailable() }
}
