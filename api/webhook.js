import { webhook } from '../lib/payments.js'
export default { fetch: request => webhook(request) }
