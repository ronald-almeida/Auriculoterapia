import {course,extras,total,format,digits,validDocument,validName,validEmail,validPhone} from './catalog.js'
const el = id => document.getElementById(id)
const text = (id,value) => { el(id).textContent = value }
const checks = [...document.querySelectorAll('.bump input')]
const items = () => checks.filter(input=>input.checked).map(input=>input.value)
const inputs = [...document.querySelectorAll('.fields input')]
const show = (id,visible) => { el(id).hidden = !visible }
let mode, busy = false, active, timer, attempt, lastBody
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
    document:validDocument(value)?'':'Confira o CPF ou CNPJ.',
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
    cache:'no-store',signal:AbortSignal.timeout(body?.action==='renew'?41000:body?.action==='create'?32000:16000)
  })
  const result=await response.json()
  if(!response.ok){
    const error=new Error(result.error || 'Erro de comunicação.',{cause:response.status})
    error.ref=result.ref
    error.canRestart=result.canRestart===true
    throw error
  }
  return result
}
const label = value => { el('buy').lastElementChild.textContent=value }
function lock(locked){
  for(const input of [...inputs,...checks]) input.disabled=locked
}
const dialog=el('payment')
const renew=el('renew')
const terminal={
  APPROVED:'Pagamento confirmado!',REFUNDED:'Pagamento estornado.',
  DISPUTE:'Pagamento em contestação.',DISPUTE_ACCEPTED:'Contestação aceita.'
}
const retryable=['CANCELLED','REJECTED','EXPIRED']
const windowMs=600000
let sequence=0, ticker, lookupUntil=0, checkedList=false, lookupRef=''
const lookupBudget=10000
const hasCode=()=>Boolean(active?.emv || active?.qr)
function stopWatching(){
  sequence++
  lookupUntil=0
  clearTimeout(timer)
  clearInterval(ticker)
}
function remaining(){
  return Math.max(0,active.deadline-Date.now())
}
function expired(){
  return retryable.includes(active.status) || (active.status==='PENDING' && !remaining())
}
function clearCode(){
  show('code',false)
  el('qr').removeAttribute('src')
  el('emv').value=''
}
function clearChoices(){
  dialog.classList.remove('seeking')
  show('countdown',true)
  for(const id of ['retry-code','replace','confirm-replace','another','renew']) show(id,false)
}
function renderPendingCode(){
  const ready=hasCode()
  dialog.classList.toggle('seeking',!ready)
  show('retry-code',false)
  show('code',true)
  show('countdown',ready)
  show('qr',Boolean(active.qr))
  show('copy',Boolean(active.emv))
  el('emv').closest('label').hidden=!active.emv
  if(active.qr) el('qr').src=active.qr
  el('emv').value=active.emv||''
  text('copy','Copiar código Pix')
  text('close',ready?'Fechar':'Voltar ao formulário')
  if(!ready){
    text('title','Buscando seu Pix')
    text('instruction','A cobrança foi criada. Estamos buscando o código para você pagar.')
    return
  }
  lookupUntil=0
  text('title','Pague com Pix')
  const how=active.qr && active.emv?'Escaneie o QR Code ou copie o código para o aplicativo do seu banco.':
    active.qr?'Escaneie o QR Code pelo aplicativo do seu banco.':'Copie o código Pix para o aplicativo do seu banco.'
  text('instruction',how+' Confira o valor e o favorecido antes de pagar.')
  text('state','Aguardando pagamento…')
}
function pauseLookup(){
  // Invalida a resposta em voo e mantém apenas o relógio de validade.
  sequence++
  clearTimeout(timer)
  lookupUntil=0
  active.paused=true
  active.lookupRef=lookupRef
  save(active)
  show('retry-code',true)
  show('countdown',false)
  text('title','Código Pix ainda indisponível')
  text('instruction','A AnubisPay registrou o pedido, mas o código ainda não chegou. Busque o código da mesma cobrança sem criar outro Pix.')
  text('state','Se já pagou, não pague novamente.'+(lookupRef?' Referência '+lookupRef+'.':''))
  text('close','Voltar ao formulário')
  dialog.scrollTop=0
}
function startLookup(){
  checkedList=false
  lookupRef=active.lookupRef||''
  lookupUntil=Date.now()+lookupBudget
}
el('retry-code').onclick=()=>{
  if(busy || !active?.paused || expired() || hasCode()) return
  active.paused=false
  openPayment()
}
el('qr').onerror=()=>{
  if(!active?.qr || !dialog.open || expired() || !el('confirm-replace').hidden) return
  active.qr=null
  save(active)
  if(active.emv) renderPendingCode()
  else {
    renderPendingCode()
    pauseLookup()
  }
}
function showExpired(){
  lookupUntil=0
  clearChoices()
  clearInterval(ticker)
  clearCode()
  dialog.classList.add('expired')
  text('title',active.status==='REJECTED'?'Pix recusado':'Validade do QR Code encerrada')
  text('instruction',active.renewable?'Gere outro Pix com os mesmos dados e o mesmo valor.':'Volte ao formulário para gerar um novo Pix.')
  text('state','Se já pagou, não pague novamente.')
  show('renew',active.renewable===true)
  text('close','Voltar ao formulário')
  label('GERAR PIX')
  dialog.scrollTop=0
}
function tick(){
  if (!remaining()) return showExpired()
  if(lookupUntil && !hasCode() && el('confirm-replace').hidden){
    const wait=Math.ceil((lookupUntil-Date.now())/1000)
    if(wait<=0) return pauseLookup()
    text('state','Tentando por mais '+wait+' s…')
  }
  const seconds=Math.ceil(remaining()/1000)
  text('clock',[Math.floor(seconds/60),seconds%60].map(v=>String(v).padStart(2,'0')).join(':'))
  el('countdown').classList.toggle('ending',seconds<=60)
}
function finish(status){
  stopWatching()
  clearChoices()
  show('another',status==='APPROVED'||status==='REFUNDED')
  clearCode()
  show('renew',false)
  dialog.classList.remove('expired')
  text('title',terminal[status])
  text('instruction',status==='APPROVED'?'Guarde o número da transação. Em caso de dúvidas sobre o acesso, entre em contato com o suporte.':'Entre em contato com o suporte se precisar de ajuda.')
  text('state','')
  text('close','Fechar')
  active={...active,status,qr:null,emv:null}
  save(active)
  label('Consultar pagamento')
}
function accept(result,selected){
  if(result.cents!==total(selected) || !result.token || !result.id) throw new Error()
  const savedAt=Date.now()
  const duration=Number.isFinite(result.remainingMs)?result.remainingMs:Date.parse(result.expires)-savedAt
  const deadline=savedAt+Math.min(windowMs,Number.isFinite(duration)?Math.max(0,duration):windowMs)
  active={...result,items:selected,savedAt,deadline,status:result.status||'PENDING'}
  save(active)
  label('Ver meu Pix')
}
function openPayment(){
  stopWatching()
  clearChoices()
  clearCode()
  dialog.classList.remove('expired')
  show('renew',false)
  text('close','Fechar')
  text('title','Pague com Pix')
  text('due',format(active.cents))
  text('instruction','Escaneie o QR Code ou copie o código para o aplicativo do seu banco. Confira o valor e o favorecido antes de pagar.')
  text('reference','Pix via AnubisPay · '+active.id)
  text('state','Aguardando pagamento…')
  if(Object.hasOwn(terminal,active.status)) finish(active.status)
  else if(expired()) showExpired()
  else{
    renderPendingCode()
    show('replace',active.renewable===true)
    if(!hasCode()){
      startLookup()
      if(active.paused) pauseLookup()
    }
    ticker=setInterval(tick,250)
    tick()
  }
  if(!dialog.open) dialog.showModal()
  dialog.scrollTop=0
  if(!retryable.includes(active.status) && (!active.paused || expired())) poll(sequence)
}
function resetForm(){
  stopWatching()
  active=null
  attempt=null
  lastBody=null
  save(null)
  lock(false)
  label('GERAR PIX')
}
function sessionEnded(){
  clearChoices()
  resetForm()
  dialog.classList.remove('expired')
  clearCode()
  show('renew',false)
  text('title','Consulta expirada')
  text('instruction','Se você já pagou, não faça um novo pagamento.')
  text('state','Caso contrário, volte ao formulário para gerar outro Pix.')
  text('close','Voltar ao formulário')
}
async function poll(version){
  if(version!==sequence || !active || !dialog.open) return
  try {
    const needCode=!hasCode() && !expired()
    const checkList=needCode && !checkedList
    if(checkList) checkedList=true
    const {status,remainingMs,qr,emv,ref}=await request({action:'status',token:active.token,needCode,checkList})
    if(version!==sequence || !dialog.open) return
    if(ref) lookupRef=ref
    if(Object.hasOwn(terminal,status)) return finish(status)
    if(retryable.includes(status)){
      active.status=status
      save(active)
      return showExpired()
    }
    if(status!=='PENDING') throw new Error()
    if(Number.isFinite(remainingMs) && Date.now()+remainingMs<active.deadline){
      active.deadline=Date.now()+remainingMs
      save(active)
    }
    if(expired()){
      if(!dialog.classList.contains('expired')) showExpired()
    }else if(!hasCode() && (emv || qr)){
      active.paused=false
      delete active.lookupRef
      active.emv=emv
      active.qr=qr
      save(active)
      if(el('confirm-replace').hidden) renderPendingCode()
    }else if(hasCode() && el('confirm-replace').hidden) text('state','Aguardando pagamento…')
  }catch(e){
    if(version!==sequence || !dialog.open) return
    if(e.cause===403) return sessionEnded()
    if(e.ref) lookupRef=e.ref
    if(!expired() && hasCode()) text('state','Falha ao consultar o pagamento. Tentando novamente…'+(e.ref?' Referência '+e.ref+'.':''))
  }
  if(dialog.open && version===sequence) timer=setTimeout(()=>poll(version),expired()?15000:hasCode()?6000:2500)
}
el('replace').onclick=()=>{
  if(busy || !active?.renewable || active.status!=='PENDING' || expired()) return
  clearCode()
  clearChoices()
  text('state','')
  text('close','Fechar')
  show('confirm-replace',true)
  show('renew',true)
  text('title','Gerar outro Pix?')
  text('instruction','O novo código terá os mesmos dados, produtos e valor.')
  dialog.scrollTop=0
}
el('keep').onclick=()=>{if(!busy && active) openPayment()}
el('another').onclick=()=>{
  if(busy || !['APPROVED','REFUNDED'].includes(active?.status)) return
  dialog.close()
  resetForm()
  el('email').focus()
}
renew.onclick=async()=>{
  const replace=!el('confirm-replace').hidden
  if(busy || !active?.renewable || (!expired() && !replace)) return
  stopWatching()
  busy=true
  const previous=active
  renew.disabled=true
  el('keep').disabled=true
  el('buy').disabled=true
  text('renew','Gerando Pix…')
  text('state','')
  try{
    const result=await request({action:'renew',token:previous.token,replace:true})
    if(result.token){
      accept(result,previous.items)
      if(dialog.open) openPayment()
    }else if(Object.hasOwn(terminal,result.status)){
      finish(result.status)
    }else if(result.status==='PENDING' && result.remainingMs>0){
      previous.status='PENDING'
      previous.deadline=Date.now()+Math.min(result.remainingMs,windowMs)
      save(previous)
      if(dialog.open) openPayment()
    }else throw new Error()
  }catch(e){
    if(e.cause===403) return sessionEnded()
    const message=e.ref?e.message:'Não foi possível verificar a emissão do Pix. Se já pagou, não repita o pagamento.'
    if(dialog.open){
      text('state',message)
      const version=sequence
      timer=setTimeout(()=>poll(version),6000)
    }else text('error',message)
  }finally{
    busy=false
    el('buy').disabled=false
    renew.disabled=false
    el('keep').disabled=false
    text('renew','GERAR NOVO PIX')
  }
}
dialog.addEventListener('close',()=>{
  if(dialog.open) return
  stopWatching()
  if(!busy && active && expired()) resetForm()
  else if(!busy && active?.status==='PENDING' && !hasCode()){
    // Desbloqueia a página. O botão principal permite voltar à mesma cobrança.
    lock(false)
    label('RETOMAR MEU PIX')
  }
})
document.addEventListener('visibilitychange',()=>{
  if(!document.hidden && dialog.open && !busy && active?.status==='PENDING') tick()
})
el('close').onclick=()=>dialog.close()
el('privacy').onclick=()=>el('policy').showModal()
el('copy').onclick=async()=>{
  if(!active?.emv || expired()) return
  try {await navigator.clipboard.writeText(active.emv);text('copy','Código copiado!')}
  catch {el('emv').focus();el('emv').select();text('copy','Selecione e copie o código acima')}
}
el('new-attempt').onclick=()=>{
  if(busy || active || !attempt) return
  if(!window.confirm('Já pagou? Não gere outra cobrança. Se ainda não pagou, confirme para iniciar um novo pedido com os mesmos dados.')) return
  attempt=null
  el('checkout').requestSubmit()
}
// Se o comprador decidir editar o cadastro ou a seleção, não volte a impor
// os itens do pedido anterior ao enviar o formulário.
el('checkout').addEventListener('input',()=>{
  if(busy || dialog.open || !active || hasCode() || active.status!=='PENDING') return
  resetForm()
  text('error','Você alterou o pedido. Ao gerar um novo Pix, pague somente o código mais recente.')
})
el('checkout').addEventListener('submit',async e=>{
  e.preventDefault()
  if (busy || mode!=='live') return
  if (active){
    lock(true)
    if(active.paused) active.paused=false
    return openPayment()
  }
  show('new-attempt',false)
  const invalid=inputs.filter(input=>!validate(input))
  if(invalid.length) return invalid[0].focus()
  text('error','')
  const selected=items()
  const body={action:'create',items:selected,name:el('name').value.trim(),email:el('email').value.trim(),
    phone:digits(el('phone').value),document:digits(el('document').value)}
  const signature=JSON.stringify(body)
  if(!attempt || signature!==lastBody) attempt=crypto.randomUUID()
  lastBody=signature
  busy=true
  lock(true)
  el('buy').disabled=true
  label('Gerando Pix…')
  try{
    const result=await request({...body,order:attempt})
    accept(result,selected)
    openPayment()
  }catch(e){
    text('error',typeof e.cause==='number'?e.message:'Falha de conexão. Se já pagou, não pague novamente. Consulte o suporte.')
    lock(false)
    show('new-attempt',e.canRestart===true || typeof e.cause!=='number')
    label('TENTAR NOVAMENTE')
  }finally{busy=false;el('buy').disabled=false}
})
async function init(){
  try{mode=(await request()).mode}catch{mode='offline'}
  if(mode==='live'){
    lock(false)
    try{
      const saved=JSON.parse(sessionStorage.getItem('pix-order'))
      if(saved?.token && saved.savedAt+86400000>Date.now() && total(saved.items)===saved.cents){
        const fallback=Math.min(saved.savedAt+windowMs,Date.parse(saved.expires)||Infinity)
        active={...saved,status:saved.status||'PENDING',deadline:saved.deadline??fallback}
        checks.forEach(input=>input.checked=saved.items.includes(input.value))
        update()
        lock(true)
        label('Consultar pagamento')
        openPayment()
      } else save(null)
    }catch{save(null)}
  }else{
    lock(true)
    text('error','Pix temporariamente indisponível. Entre em contato com o suporte.')
    return
  }
  el('buy').disabled=false
}
init()
