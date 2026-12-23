import {nexumWebhook} from '../lib/payments.js'
export default { fetch: request => nexumWebhook(request) }
