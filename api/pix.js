import { payment } from '../lib/payments.js'
export default { fetch: request => payment(request) }
