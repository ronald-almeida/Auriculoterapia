import {course,extras,total,format,digits,validDocument,validName,validEmail,validPhone} from './catalog.js'
const el = id => document.getElementById(id)
const text = (id,value) => { el(id).textContent = value }
const checks = [...document.querySelectorAll('.bump input')]
const items = () => checks.filter(input=>input.checked).map(input=>input.value)
const inputs = [...document.querySelectorAll('.fields input')]
const show = (id,visible) => { el(id).hidden = !visible }
let mode, busy = false, active, timer, polling = false, attempt, lastBody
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
    cache:'no-store',signal:AbortSignal.timeout(16000)
  })
  const result=await response.json()
  if(!response.ok) throw new Error(result.error || 'Erro de comunicação.',{cause:response.status})
  return result
}
const label = value => { el('buy').lastElementChild.textContent=value }
function lock(locked){
  for(const input of [...inputs,...checks]) input.disabled=locked
}
function openPayment(){
  const demo=mode==='demo'
  text('title',demo?'Simulação de pagamento':'Pague com Pix')
  text('due',format(active.cents))
  text('instruction',demo?'Demonstração sem cobrança. Na versão ativa, a AnubisPay gera o QR Code e o Pix Copia e Cola.':'Escaneie o QR Code ou copie o código para o aplicativo do seu banco. Confira o valor e o favorecido antes de pagar.')
  text('state','')
  text('reference',demo?'':'Transação '+active.id)
  show('code',Boolean(active.qr))
  if(active.qr) {
    el('qr').src=active.qr
    el('emv').value=active.emv
    text('copy','Copiar código Pix')
  }
  el('payment').showModal()
  if (!demo) poll()
}
async function poll(){
  if(polling || !active || !el('payment').open) return
  polling=true
  clearTimeout(timer)
  text('state','Aguardando pagamento…')
  try {
    const {status}=await request({action:'status',token:active.token})
    if(status==='PENDING'){
      if(active.expires && Date.parse(active.expires)<=Date.now()){
        show('code',false)
        text('state','Validade encerrada. Aguardando confirmação da AnubisPay.')
      } else if(!active.qr) text('state','Cobrança pendente. Consulte o suporte antes de pagar.')
    } else {
      const messages={APPROVED:'Pagamento confirmado!',CANCELLED:'Pix cancelado ou expirado.',REJECTED:'Pagamento recusado.',REFUNDED:'Pagamento estornado.',DISPUTE:'Pagamento em contestação.',DISPUTE_ACCEPTED:'Contestação aceita.'}
      if(!Object.hasOwn(messages,status)) throw new Error()
      text('title',messages[status])
      text('instruction',status==='APPROVED'?'Guarde o número da transação. Em caso de dúvidas sobre o acesso, entre em contato com o suporte.':'Entre em contato com o suporte se precisar de ajuda.')
      text('state','')
      show('code',false)
      if(['CANCELLED','REJECTED'].includes(status)){
        active=null
        attempt=null
        save(null)
        lock(false)
        label('Gerar novo Pix')
      } else {
        active={...active,qr:null,emv:null}
        save(active)
        label('Consultar pagamento')
      }
      return
    }
  } catch(e) {
    text('state',e.cause===403?e.message:'Não foi possível consultar o pagamento. Tentando novamente…')
    if(e.cause===403) {
      show('code',false)
      text('title','Consulta expirada')
      text('instruction','Se você já pagou, não faça um novo pagamento.')
      save(null)
      return
    }
  } finally {polling=false}
  if(el('payment').open) timer=setTimeout(poll,6000)
}
el('payment').addEventListener('close',()=>clearTimeout(timer))
el('close').onclick=()=>el('payment').close()
el('privacy').onclick=()=>el('policy').showModal()
el('copy').onclick=async()=>{
  try {await navigator.clipboard.writeText(active.emv);text('copy','Código copiado!')}
  catch {el('emv').focus();el('emv').select();text('copy','Selecione e copie o código acima')}
}
el('checkout').addEventListener('submit',async e=>{
  e.preventDefault()
  if (busy || !['live','demo'].includes(mode)) return
  if (active && mode==='live') return openPayment()
  const invalid=inputs.filter(input=>!validate(input))
  if(invalid.length) return invalid[0].focus()
  text('error','')
  const selected=items()
  if(mode==='demo'){
    active={cents:total(selected)}
    return openPayment()
  }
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
    if(result.cents!==total(selected) || !result.token) throw new Error()
    active={...result,items:selected,savedAt:Date.now()}
    save(active)
    label('Ver meu Pix')
    openPayment()
  }catch(e){
    text('error',typeof e.cause==='number'?e.message:'Falha de conexão. Se já pagou, não pague novamente. Consulte o suporte.')
    lock(false)
    label('Tentar novamente')
  }finally{busy=false;el('buy').disabled=false}
})
async function init(){
  try{mode=(await request()).mode}catch{mode='offline'}
  if(mode==='demo'){
    text('notice','Demonstração • Use dados fictícios. Nenhuma cobrança será emitida.')
    show('notice',true)
    label('Simular compra')
  }else if(mode==='live'){
    try{
      const saved=JSON.parse(sessionStorage.getItem('pix-order'))
      if(saved?.token && saved.savedAt+86400000>Date.now() && total(saved.items)===saved.cents){
        active=saved
        checks.forEach(input=>input.checked=saved.items.includes(input.value))
        update()
        lock(true)
        label('Consultar pagamento')
        openPayment()
      } else save(null)
    }catch{save(null)}
  }else{
    text('notice','Pagamento temporariamente indisponível. Entre em contato com o suporte.')
    show('notice',true)
    return
  }
  el('buy').disabled=false
}
init()
