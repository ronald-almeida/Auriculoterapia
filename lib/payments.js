import { createHmac, timingSafeEqual } from 'node:crypto'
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
// Registra o motivo técnico nos logs da Vercel, sem números (CPF, telefone) nem e-mails.
function report(step, e, started) {
  const detail = String(e?.detail || e?.message || '').replace(/\S+@\S+/g,'[email]').replace(/\d{3,}/g,'#').slice(0,200)
  console.error('[pix]', JSON.stringify({step, status:e?.cause?.code || e?.cause, type:e?.name, detail, ms:Date.now()-started}))
}
async function request(env, path, options = {}, timeout = 11000) {
  const res = await fetch(endpoint + path, {
    method: options.payload ? 'POST' : 'GET',
    headers: { Accept:'application/json', 'X-API-Key':env.ANUBIS_PRIVATE_KEY,
      ...(options.payload && {'Content-Type':'application/json','Idempotency-Key':options.key}) },
    body: options.payload && JSON.stringify(options.payload),
    signal: AbortSignal.timeout(timeout), redirect: 'error'
  })
  if (!res.ok) {
    const detail = await res.json().then(x => x?.message, () => '')
    throw Object.assign(new Error('provider', {cause:res.status}), {detail})
  }
  return res.json()
}
async function api(...args) {
  const body = await request(...args)
  // Aceita a transação dentro de `data` (OpenAPI) ou direto na resposta.
  const tx = body?.data ?? body
  if (body?.success === false || !validId(tx?.id)) throw new Error('response')
  return tx
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const hasPix = tx => typeof tx.pix?.qrCode?.emv === 'string' && tx.pix.qrCode.emv.startsWith('000201')
// Resultado incerto: a cobrança pode existir mesmo sem resposta da AnubisPay.
// Procura pelo pedido em vez de reenviar, para nunca gerar uma segunda cobrança.
async function recover(env, cents, order, deadline, pause) {
  const since = new Date(Date.now()-86400000).toISOString().slice(0,10)
  while (Date.now() < deadline) {
    const started = Date.now()
    const limit = () => Math.max(1,Math.min(8000,deadline-Date.now()))
    try {
      const list = await request(env,'?type=charge&limit=100&startDate='+since,{},limit())
      const found = Array.isArray(list.data) && list.data.find(x => x?.metadata?.order_id === order && validId(x.id))
      if (found) {
        const tx = await api(env,'/'+found.id,{},limit())
        if (tx.id === found.id && matches(tx,cents,order) && (tx.status !== 'PENDING' || hasPix(tx))) return tx
      }
    } catch (e) {
      report('recover',e,started)
      if ([401,403].includes(e.cause)) return
    }
    await wait(Math.min(pause,Math.max(0,deadline-Date.now())))
  }
}
function matches(tx, cents, order) {
  return tx.currency === 'BRL' && tx.paymentMethod === 'pix' &&
    asCents(tx.amount) === cents && tx.metadata?.order_id === order
}
function ticket(key, data) {
  const text = Buffer.from(JSON.stringify({...data, exp:Date.now()+86400000})).toString('base64url')
  return text + '.' + sha(key, 'status:' + text).toString('hex')
}
function readTicket(env, token) {
  if (typeof token !== 'string' || token.length > 1000) return
  const [text, sig, ...tail] = token.split('.')
  if (tail.length || ![env.ANUBIS_PRIVATE_KEY, env.ANUBIS_PREVIOUS_PRIVATE_KEY].some(k =>
    k && same(sha(k, 'status:' + text), sig))) return
  const data = JSON.parse(Buffer.from(text,'base64url'))
  if (data.exp > Date.now() && validId(data.id)) return data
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
  const started = Date.now()
  let tx
  try {
    tx = await api(env, '', {payload,key:'curso-' + order}, Number(env.PIX_CREATE_TIMEOUT_MS) || 25000)
  } catch (e) {
    report('create',e,started)
    // Nestes casos a AnubisPay recusou o pedido e nenhuma cobrança foi criada.
    if ([400,401,403,503].includes(e.cause)) throw e
    tx = await recover(env,cents,order,Date.now()+(Number(env.PIX_RECOVER_MS) || 20000),Number(env.PIX_RECOVER_PAUSE_MS) || 2000)
    if (!tx) throw e
  }
  if (!matches(tx, cents, order)) return unavailable()
  const token = ticket(env.ANUBIS_PRIVATE_KEY,{id:tx.id,cents,order})
  if (tx.status !== 'PENDING') return json({token, cents, id:tx.id})
  if (!hasPix(tx)) return unavailable()
  const {emv} = tx.pix.qrCode
  const qr = await QRCode.toDataURL(emv, {width:360,margin:4})
  return json({token, cents, id:tx.id, qr, emv, expires:/T.*(Z|[+-]\d\d:?\d\d)$/.test(tx.pix.expirationDate) ? tx.pix.expirationDate : null})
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
  const started = Date.now()
  try {
    if (body?.action === 'create') return await create(env,body,checkout)
    if (body?.action !== 'status') return fail()
    const t = readTicket(env,body.token)
    if (!t) return fail(403, 'Consulta expirada. Confira o pagamento com o suporte.')
    const tx = await api(env,'/'+t.id)
    if (tx.id !== t.id || !matches(tx,t.cents,t.order)) return unavailable()
    return json({status:tx.status})
  } catch (e) {
    report(body?.action === 'status' ? 'status' : 'final',e,started)
    if ([401,403,503].includes(e.cause)) return unavailable()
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
