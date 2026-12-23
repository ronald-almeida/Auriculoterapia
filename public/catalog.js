export const course = { title: 'Entendendo Auriculoterapia', cents: 29562 }
export const extras = {
  stiper: { title: 'Entendendo o Stiper', cents: 5075 },
  pontos: { title: 'Entendendo os Pontos', cents: 11575 }
}
export const format = cents => (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
export function total(items) {
  if (!Array.isArray(items) || items.length > 2 || new Set(items).size !== items.length ||
      items.some(id => typeof id !== 'string' || !Object.hasOwn(extras, id))) return null
  return items.reduce((sum, id) => sum + extras[id].cents, course.cents)
}
export const digits = value => value.replace(/\D/g, '')
export function validDocument(value) {
  const n = digits(value)
  if (![11, 14].includes(n.length) || /^(.)\1+$/.test(n)) return false
  const digit = len => {
    let sum = 0
    for (let i = 0; i < len; i++) {
      const w = len - i + 1
      sum += +n[i] * (n.length === 14 && w > 9 ? w - 8 : w)
    }
    const r = sum % 11
    return (r < 2 ? 0 : 11 - r) === +n[len]
  }
  return digit(n.length - 2) && digit(n.length - 1)
}
export const validPhone = phone => /^[1-9]{2}9\d{8}$/.test(digits(phone))
export const validName = name => name.trim().length <= 120 && /^\p{L}[\p{L}\p{M}.'’-]*( +[\p{L}\p{M}.'’-]+)+$/u.test(name.trim())
export const validEmail = email => email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
