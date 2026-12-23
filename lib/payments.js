import { createHmac, timingSafeEqual } from 'node:crypto'
import QRCode from 'qrcode'
import { total, digits, validDocument, validPhone, validName, validEmail } from '../public/catalog.js'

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

// Pix direto: com PIX_KEY preenchida, o site monta o código sem usar a AnubisPay.
const plain = (value, max) => String(value ?? '').normalize('NFD').replace(/[^A-Za-z0-9 ]/g,'').replace(/ +/g,' ').trim().slice(0,max).trim().toUpperCase()
export function pixKey(value) {
  const key = String(value ?? '').trim()
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(key)) return key.length <= 77 ? key.toLowerCase() : null
  if (/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(key)) return key.toLowerCase()
  if (/^\+55[\d ()-]+$/.test(key)) return validPhone(digits(key).slice(2)) ? '+' + digits(key) : null
  return /^[\d./-]+$/.test(key) && validDocument(key) ? digits(key) : null
}
function crc16(text) {
  let crc = 0xffff
  for (const byte of Buffer.from(text)) {
    crc ^= byte << 8
    for (let i = 0; i < 8; i++) crc = (crc & 0x8000 ? crc << 1 ^ 0x1021 : crc << 1) & 0xffff
  }
  return crc.toString(16).toUpperCase().padStart(4,'0')
}
export function pixCode({key, name, city, cents, txid}) {
  const field = (id, value) => id + String(value.length).padStart(2,'0') + value
  const text = field('00','01') + field('26',field('00','br.gov.bcb.pix') + field('01',key)) +
    field('52','0000') + field('53','986') + field('54',(cents / 100).toFixed(2)) + field('58','BR') +
    field('59',name) + field('60',city) + field('62',field('05',txid)) + '6304'
  return text + crc16(text)
}
function receiver(env) {
  const data = {key:pixKey(env.PIX_KEY), name:plain(env.PIX_NAME,25), city:plain(env.PIX_CITY,15)}
  return data.key && data.name && data.city ? data : null
}
function ready(env) {
  if (env.PIX_KEY) return env.PIX_MODE === 'live' && Boolean(receiver(env))
  return env.PIX_MODE === 'live' && providerReady(env)
}
function providerReady(env) {
  return Boolean(env.ANUBIS_PRIVATE_KEY) &&
    Boolean(env.UPSTASH_REDIS_REST_URL) === Boolean(env.UPSTASH_REDIS_REST_TOKEN) &&
    (!env.UPSTASH_REDIS_REST_URL || env.UPSTASH_REDIS_REST_URL.startsWith('https://'))
}
// Registra o motivo técnico nos logs da Vercel, sem números (CPF, telefone) nem e-mails.
function report(step, e, started) {
  const detail = String(e?.detail || e?.message || '').replace(/\S+@\S+/g,'[email]').replace(/\d{3,}/g,'#').slice(0,200)
  console.error('[pix]', JSON.stringify({step, code:e?.trace || code(e), status:e?.cause?.code || e?.cause, type:e?.name, detail, ms:Date.now()-started}))
}
// Código curto exibido com o erro: só status e nomes de campos, nunca valores.
function code(e) {
  if (typeof e?.cause === 'number') return String(e.cause)
  if (e?.name === 'TimeoutError') return 'TEMPO'
  if (e?.name === 'SyntaxError') return 'NAOJSON'
  if (e?.message === 'response') return 'FORMATO' + (e.fields ? '(' + e.fields + ')' : '')
  return 'REDE'
}
const fields = x => x && typeof x === 'object' ? Object.keys(x).filter(k => /^[a-z_]{1,24}$/i.test(k)).slice(0,8).join(',') : typeof x
async function request(env, path, options = {}, timeout = 11000) {
  const res = await fetch(endpoint + path, {
    method: options.payload ? 'POST' : 'GET',
    headers: { Accept:'application/json', 'X-API-Key':env.ANUBIS_PRIVATE_KEY,
      ...(options.payload && {'Content-Type':'application/json','Idempotency-Key':options.key}) },
    body: options.payload && JSON.stringify(options.payload),
    signal: AbortSignal.timeout(timeout), redirect: 'error'
  })
  if (!res.ok) {
    const detail = await res.json().then(x => x?.message || (typeof x?.error === 'string' ? x.error : 'campos ' + fields(x)), () => 'resposta sem JSON')
    throw Object.assign(new Error('provider', {cause:res.status}), {detail})
  }
  return res.json()
}
async function api(...args) {
  const body = await request(...args)
  // Aceita a transação dentro de `data` (OpenAPI) ou direto na resposta.
  const tx = body?.data ?? body
  if (body?.success === false || !validId(tx?.id)) {
    throw Object.assign(new Error('response'),{fields:fields(body) + (body?.data ? '>' + fields(body.data) : '')})
  }
  return tx
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
// O copia e cola costuma vir em pix.qrCode.emv, mas a consulta pode trazê-lo em outro campo.
function findEmv(value, depth = 0) {
  if (typeof value === 'string') {
    let text = value.trim()
    // Imagem do gerador usado pela AnubisPay: o código vai no parâmetro data. A URL nunca é acessada.
    if (text.startsWith('https://api.qrserver.com/')) text = URL.parse(text)?.searchParams.get('data')?.trim() ?? ''
    return text.startsWith('000201') ? text : undefined
  }
  if (!value || typeof value !== 'object' || depth > 4) return
  for (const [key,item] of Object.entries(value)) {
    if (key === 'metadata') continue
    const emv = findEmv(item,depth+1)
    if (emv) return emv
  }
}
// Resultado incerto: a cobrança pode existir mesmo sem resposta da AnubisPay.
// Procura pelo pedido em vez de reenviar, para nunca gerar uma segunda cobrança.
async function recover(env, cents, order, deadline, pause, trace, replay) {
  let replayed = false
  const since = new Date(Date.now()-86400000).toISOString().slice(0,10)
  while (Date.now() < deadline) {
    const started = Date.now()
    const limit = () => Math.max(1,Math.min(8000,deadline-Date.now()))
    try {
      const list = await request(env,'?type=charge&limit=100&startDate='+since,{},limit())
      const found = Array.isArray(list.data) && list.data.find(x => x?.metadata?.order_id === order && validId(x.id))
      trace.search = found ? 'ACHOU' : Array.isArray(list.data) ? 'NAOACHOU' + list.data.length : 'LISTA(' + fields(list) + ')'
      if (found) {
        const tx = await api(env,'/'+found.id,{},limit())
        const emv = findEmv(tx) || findEmv(found)
        const wrong = differences(tx,cents,order)
        if (tx.id === found.id && !wrong.length && (tx.status !== 'PENDING' || emv)) return {...tx,emv}
        trace.search = wrong.length ? 'DIFERENTE(' + wrong + ')' : 'SEMPIX(' + fields(tx.pix) + ')'
        // Cobrança consultada, pendente e sem código: repete uma única vez a mesma criação,
        // com a mesma Idempotency-Key e o mesmo corpo, para receber a resposta original.
        if (tx.id === found.id && !wrong.length && !replayed) {
          replayed = true
          const again = Date.now()
          try {
            const same = await replay(Math.max(1,Math.min(12000,deadline-Date.now())))
            if (same.id === tx.id && matches(same,cents,order) && findEmv(same)) return same
            trace.replay = same.id === tx.id ? 'SEMPIX' : 'OUTROID'
          } catch (e) {
            report('replay',e,again)
            trace.replay = code(e)
          }
        }
      }
    } catch (e) {
      report('recover',e,started)
      trace.search = 'ERRO' + code(e)
      if ([401,403].includes(e.cause)) return
    }
    await wait(Math.min(pause,Math.max(0,deadline-Date.now())))
  }
}
function differences(tx, cents, order) {
  const checks = {
    currency:String(tx.currency).toUpperCase() === 'BRL',
    paymentMethod:String(tx.paymentMethod).toLowerCase() === 'pix',
    amount:asCents(tx.amount) === cents,
    order:tx.metadata?.order_id === order
  }
  return Object.keys(checks).filter(key => !checks[key])
}
const matches = (...args) => differences(...args).length === 0
async function create(env, body, checkout) {
  if (!env.PIX_KEY && env.UPSTASH_REDIS_REST_URL && (checkout.protocol !== 'https:' || checkout.port)) return unavailable()
  const {name,email,phone,document,items,order} = body
  const cents = total(items)
  if (!cents || body.amount !== undefined || ![name,email,phone,document,order].every(x => typeof x === 'string') ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(order) ||
      !validEmail(email) || !validName(name) || !validPhone(phone) || !validDocument(document)) return fail()
  const amount = cents / 100
  if (asCents(amount) !== cents) return fail()
  if (env.PIX_KEY) {
    // S e P no identificador indicam os adicionais (Stiper e Pontos).
    const txid = 'AUR' + (items.includes('stiper') ? 'S' : '') + (items.includes('pontos') ? 'P' : '') +
      order.replace(/-/g,'').slice(0,12).toUpperCase()
    const emv = pixCode({...receiver(env),cents,txid})
    return json({cents, id:txid, emv, qr:await QRCode.toDataURL(emv,{width:360,margin:4}), expires:null})
  }
  const payload = {
    amount, customerName:name.trim(), customerPhone:digits(phone), customerEmail:email,
    customerDocument:digits(document), ...(digits(document).length === 14 && {customerDocumentType:'cnpj'}),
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
    const trace = {search:'TEMPO'}
    tx = await recover(env,cents,order,Date.now()+(Number(env.PIX_RECOVER_MS) || 20000),Number(env.PIX_RECOVER_PAUSE_MS) || 2000,trace,
      timeout => api(env, '', {payload,key:'curso-' + order}, timeout))
    if (!tx) throw Object.assign(e,{trace:code(e) + '/' + trace.search + (trace.replay ? '/R' + trace.replay : '')})
  }
  if (!matches(tx, cents, order)) return unavailable()
  if (tx.status !== 'PENDING') return fail(409, 'Este pedido já foi processado. Consulte o suporte.')
  const emv = tx.emv || findEmv(tx)
  if (!emv) return unavailable()
  const qr = await QRCode.toDataURL(emv, {width:360,margin:4})
  return json({cents, id:tx.id, qr, emv, expires:/T.*(Z|[+-]\d\d:?\d\d)$/.test(tx.pix?.expirationDate) ? tx.pix.expirationDate : null})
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
    if (body?.action !== 'create') return fail()
    return await create(env,body,checkout)
  } catch (e) {
    report('final',e,started)
    if ([401,403,503].includes(e.cause)) return unavailable()
    if (e.cause === 400) return fail(400, 'A AnubisPay recusou os dados. Revise o cadastro.')
    if (e.cause === 409) return fail(409, 'Este pedido já foi iniciado. Consulte o suporte antes de repetir.')
    return fail(502, 'Não foi possível confirmar a operação. Se já pagou, não pague novamente. Consulte o suporte.' + (e.trace ? ' Código: ' + e.trace : ''))
  }
}

// Eventos por cobrança. A API exige HMAC intermediário binário e assinatura final hexadecimal.
export async function webhook(req, env = process.env) {
  if (req.method !== 'POST') return fail(405)
  if (env.PIX_MODE !== 'live' || !providerReady(env) || !env.UPSTASH_REDIS_REST_URL) return unavailable()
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
