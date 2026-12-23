import {course,extras,total,format,digits,validDocument,validName,validEmail,validPhone} from './catalog.js'
const el = id => document.getElementById(id)
const text = (id,value) => { el(id).textContent = value }
const checks = [...document.querySelectorAll('.bump input')]
const items = () => checks.filter(input=>input.checked).map(input=>input.value)
const inputs = [...document.querySelectorAll('.fields input')]
const show = (id,visible) => { el(id).hidden = !visible }
let retryCreateAt=0, provider="nexum", busy = false, active, timer, attempt, lastBody
const save = v => {
  try {
    if (v) sessionStorage.setItem('pix-order', JSON.stringify(v))
    else sessionStorage.removeItem('pix-order')
  } catch { /* O pagamento também funciona sem armazenamento local. */ }
}
function update() {
  const ids = items()
  checks.forEach(input=>{
    input.nextElementSibling.textContent = input.checked ? 'Produto adicionado' : 'Adicionar produto'
  })
  el('rows').replaceChildren(...[course,...ids.map(id=>extras[id])].map(item=>{
    const row=document.createElement('div')
    row.className='row'
    for (const value of [item.title,format(item.cents)]) {
      const span=document.createElement('span')
      span.textContent=value
      row.append(span)
    }
    return row
  }))
  text('total',format(total(ids)))
}
text('price',format(course.cents))
for(const [name,item] of Object.entries(extras)) text('price-'+name,format(item.cents))
checks.forEach(input=>input.addEventListener('change',update))
update()
function maskDoc(value){
  const s=digits(value).slice(0,14)
  return s.length<=11
    ? s.replace(/^(\d{3})(\d)/,'$1.$2').replace(/(\d{3})(\d)/,'$1.$2').replace(/(\d{3})(\d{1,2})$/,'$1-$2')
    : s.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d*)$/,'$1.$2.$3/$4-$5').replace(/-$/,'')
}
function maskPhone(value){
  let s=digits(value)
  if (s.length===13 && s.startsWith('55')) s=s.slice(2)
  return s.slice(0,11).replace(/^(\d{2})(\d)/,'($1) $2').replace(/(\d{5})(\d)/,'$1-$2')
}
function validate(input){
  const value=input.value.trim()
  const messages={
    email:validEmail(value)?'':'Digite um e-mail válido.',
    confirm:value && value.toLowerCase()===el('email').value.trim().toLowerCase()?'':'Os e-mails precisam ser iguais.',
    name:validName(value)?'':'Informe seu nome e sobrenome.',
    document:validDocument(value) && (provider!=='nexum'||digits(value).length===11)?'':provider==='nexum'?'Confira o CPF.':'Confira o CPF ou CNPJ.',
    phone:validPhone(value)?'':'Informe o celular com DDD e 9 dígitos.'
  }
  const message=messages[input.id]
  text('issue-'+input.id,message)
  input.setAttribute('aria-invalid',Boolean(message))
  return !message
}
for(const input of inputs){
  const issue=document.createElement('span')
  issue.id='issue-'+input.id
  issue.className='issue'
  input.closest('label').append(issue)
  input.setAttribute('aria-describedby',issue.id)
  input.addEventListener('blur',()=>validate(input))
  input.addEventListener('input',()=>{
    if (input.id==='phone' || input.id==='document') {
      const cursor=input.selectionStart, before=input.value
      input.value=input.id==='phone'?maskPhone(before):maskDoc(before)
      if(cursor<before.length) {
        const pos=Math.max(0,cursor+input.value.length-before.length)
        input.setSelectionRange(pos,pos)
      }
    }
    if(input.getAttribute('aria-invalid')==='true') validate(input)
    if(input.id==='email' && el('confirm').value) validate(el('confirm'))
  })
}
async function request(body){
  const response=await fetch('/api/pix', {
    ...(body && {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),
    cache:'no-store',signal:AbortSignal.timeout(body?.action==='create'?32000:16000)
  })
  const result=await response.json()
  if(!response.ok){
    const error=new Error(result.error || 'Erro de comunicação.',{cause:response.status})
    error.retryAfter=Number(response.headers.get('Retry-After'))||0
    error.ref=result.ref
    throw error
  }
  return result
}
const label = value => { el('buy').lastElementChild.textContent=value }
function lock(locked){
  for(const input of [...inputs,...checks]) input.disabled=locked
}
const dialog=el('payment')
const finalStates={
  APPROVED:'Pagamento confirmado!',
  CANCELLED:'Pix cancelado pelo provedor',
  EXPIRED:'Pix encerrado pelo provedor',
  REJECTED:'Pagamento recusado',
  REFUNDED:'Pagamento estornado',
  DISPUTE:'Pagamento em contestação',
  DISPUTE_ACCEPTED:'Contestação aceita'
}
let querying=false, checksWithoutCode=0
function hasCode(){
  return Boolean(active?.emv || active?.qr)
}
function draw(){
  const status=active.status
  const pending=status==='PENDING'
  const allowed=pending && hasCode()
  const qr=allowed && Boolean(active.qr)
  const emv=allowed && Boolean(active.emv)
  text('due',format(active.cents))
  text('reference','Pix via '+(active.nexum?'Nexum Pay':'AnubisPay')+' · '+active.id)
  dialog.classList.toggle('paid',status==='APPROVED')
  show('retry',pending && !allowed && !active.nexum)
  show('code',allowed)
  show('qr',qr)
  show('emv-label',emv)
  show('copy',emv)
  if(qr && el('qr').getAttribute('src')!==active.qr) el('qr').src=active.qr
  if(!qr) el('qr').removeAttribute('src')
  el('emv').value=emv?active.emv:''
  text('copy','Copiar código Pix')
  text('close','Fechar')
  if(pending){
    label('VER MEU PIX')
    text('title',allowed?'Pague com Pix':'Seu pedido foi registrado')
    const how=qr && emv?'Escaneie o QR Code ou copie o código para o aplicativo do seu banco.':
      qr?'Escaneie o QR Code pelo aplicativo do seu banco.':'Copie o código Pix para o aplicativo do seu banco.'
    text('instruction',!allowed && active.nexum?'O pedido foi registrado sem código disponível. Informe o número ao suporte antes de fazer outro pagamento.':allowed?how+' Confira o valor e o favorecido antes de pagar.':
      'O código ainda não está disponível. Vamos consultar este pedido automaticamente. Você também pode tentar agora sem gerar outra cobrança.')
    text('state',allowed?'Aguardando pagamento…':active.ref?'Informe ao suporte a referência '+active.ref+'.':'Se já pagou, não pague novamente.')
  }else{
    text('title',finalStates[status]||'Não foi possível consultar o pedido')
    label(status==='APPROVED'?'PAGAMENTO CONFIRMADO':'VER PEDIDO')
    const closed=['REJECTED','CANCELLED','EXPIRED'].includes(status)
    text('instruction',status==='APPROVED'?'Recebemos a confirmação do pagamento. Guarde o número do pedido.':
      closed?'Se não houve débito, feche esta janela para retornar ao formulário.':
      'Consulte o suporte com o número do pedido antes de fazer outro pagamento.')
    text('state',status==='APPROVED'?'Pagamento recebido via Pix':'')
  }
}
function openPayment(){
  draw()
  if(!dialog.open) dialog.showModal()
  dialog.scrollTop=0
}
function setActive(data,selected){
  const status=data.status||'PENDING'
  if(!data.token || !data.id || !data.cents || data.cents!==total(selected)) throw new Error('Pedido inválido')
  if(status!=='PENDING' && !Object.hasOwn(finalStates,status)) throw new Error('Estado inválido')
  clearTimeout(timer)
  checksWithoutCode=0
  // Retoma pedidos antigos ignorando contadores, pausas e prazos locais.
  active={id:data.id,token:data.token,cents:data.cents,items:selected,
    status,nexum:data.token.startsWith('nx.'),next:data.next||0,ref:data.ref,qr:data.qr||null,emv:data.emv||null}
  checks.forEach(input=>input.checked=selected.includes(input.value))
  update()
  lock(true)
  save(active)
  openPayment()
  poll()
}
function release(){
  clearTimeout(timer)
  active=null
  attempt=null
  lastBody=null
  save(null)
  lock(false)
  label('GERAR PIX')
}
// O código só é retirado quando o provedor informa que a cobrança terminou.
async function poll(){
  if(!active || active.status!=='PENDING' || querying) return
  clearTimeout(timer)
  if(active.nexum && active.next>Date.now()){
    timer=setTimeout(poll,Math.min(active.next-Date.now(),2147483647))
    return
  }
  if(active.nexum){active.next=Date.now()+30000;save(active)}
  querying=true
  el('retry').disabled=true
  const current=active
  const needCode=!hasCode()
  try{
    const response=await request({action:'status',token:current.token,needCode,
      checkList:needCode && checksWithoutCode++%6===0})
    if(current!==active) return
    if(response.token){
      active.token=response.token
      save(active)
    }
    if(Object.hasOwn(finalStates,response.status)){
      active.status=response.status
      active.emv=null
      active.qr=null
      save(active)
      draw()
      text('error','')
      if(!dialog.open) openPayment()
      return
    }
    if(response.status!=='PENDING') throw new Error('Estado desconhecido')
    if(needCode && (response.emv || response.qr)){
      active.emv=response.emv||null
      active.qr=response.qr||null
      save(active)
      draw()
    }else if(!needCode){
      text('state','Aguardando pagamento…')
    }else if(response.ref){
      active.ref=response.ref
      save(active)
      text('state','Se o código não chegar, informe ao suporte a referência '+response.ref+'.')
    }
  }catch(error){
    if(current!==active) return
    if(active.nexum && error.retryAfter) active.next=Date.now()+error.retryAfter*1000
    if(error.cause===403){
      active.status='UNVERIFIED'
      save(null)
      draw()
      text('error','Não foi possível verificar o pedido '+active.id+'. Confira com o suporte antes de fazer outro pagamento.')
      if(!dialog.open) release()
      return
    }
    text('state','A consulta falhou. Vamos tentar de novo automaticamente. Se já pagou, não repita o pagamento.')
  }finally{
    querying=false
    el('retry').disabled=false
    if(current===active && active.status==='PENDING'){
      if(active.nexum){
        active.next=Math.max(active.next,Date.now()+30000)
        save(active)
        timer=setTimeout(poll,Math.min(active.next-Date.now(),2147483647))
      }else timer=setTimeout(poll, hasCode() || checksWithoutCode>4 ? 6000 : 2500)
    }
  }
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden) poll()})
window.addEventListener('online',poll)
window.addEventListener('pageshow',event=>{if(event.persisted) poll()})
dialog.addEventListener('close',()=>{
  if(active && ['REJECTED','CANCELLED','EXPIRED','UNVERIFIED'].includes(active.status)) release()
})
el('retry').onclick=async()=>{
  if(querying || hasCode()) return
  checksWithoutCode=0
  text('state','Consultando o mesmo pedido…')
  await poll()
}
el('close').onclick=()=>dialog.close()
el('privacy').onclick=()=>el('policy').showModal()
el('qr').onerror=()=>{
  if(!active?.qr || active.status!=='PENDING') return
  active.qr=null
  save(active)
  draw()
}
el('copy').onclick=async()=>{
  if(!active?.emv || active.status!=='PENDING') return
  try{await navigator.clipboard.writeText(active.emv);text('copy','Código copiado!')}
  catch{el('emv').focus();el('emv').select();text('copy','Selecione e copie o código acima')}
}
el('checkout').addEventListener('submit',async e=>{
  e.preventDefault()
  if(busy) return
  if(active){openPayment();poll();return}
  if(retryCreateAt>Date.now()){
    text('error','Aguarde '+Math.ceil((retryCreateAt-Date.now())/1000)+' segundos antes de tentar novamente.')
    return
  }
  const invalid=inputs.filter(input=>!validate(input))
  if(invalid.length) return invalid[0].focus()
  text('error','')
  const selected=items()
  const body={action:'create',provider,items:selected,name:el('name').value.trim(),email:el('email').value.trim(),
    phone:digits(el('phone').value),document:digits(el('document').value)}
  const signature=JSON.stringify(body)
  if(!attempt || lastBody!==signature) attempt=crypto.randomUUID()
  lastBody=signature
  busy=true
  lock(true)
  el('buy').disabled=true
  label('Gerando Pix…')
  try{
    const result=await request({...body,order:attempt})
    setActive(result,selected)
    lastBody=null
  }catch(e){
    if(e.retryAfter) retryCreateAt=Date.now()+1000*e.retryAfter
    text('error',typeof e.cause==='number'?e.message:'Não recebemos a resposta. Se já pagou, não pague novamente. Consulte o suporte.')
    lock(false)
    label('GERAR PIX')
  }finally{busy=false;el('buy').disabled=false}
})
async function identifyProvider(){
  try{
    const cfg=await request()
    if(busy || attempt || cfg.mode!=='live') return
    provider=cfg.provider||'anubis'
    text('processor',provider==='nexum'?'Nexum Pay':'AnubisPay')
    if(provider==='anubis'){
      text('doc-label','CPF/CNPJ')
      el('document').placeholder='Digite seu CPF ou CNPJ'
    }else el('document').maxLength=14
  }catch{ /* A consulta inicial serve apenas para identificar o provedor. */ }
}
function init(){
  identifyProvider()
  try{
    const saved=JSON.parse(sessionStorage.getItem('pix-order'))
    if(saved?.id && saved.token && total(saved.items)===saved.cents){
      setActive(saved,saved.items)
    }else if(saved?.id){
      // A versão de conferência manual não emitiu autorização para consulta.
      text('error','Há um pedido anterior sem confirmação automática. Confira o pagamento com o suporte antes de gerar outro Pix.')
    }else save(null)
  }catch{save(null)}
}
init()
