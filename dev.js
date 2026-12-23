import nexumWebhook from './api/nexum-webhook.js'
import http from 'node:http'
import {readFile} from 'node:fs/promises'
import {extname} from 'node:path'
import pix from './api/pix.js'
import webhook from './api/webhook.js'
const mime={'.js':'text/javascript','.css':'text/css','.html':'text/html; charset=utf-8','.webp':'image/webp','.png':'image/png','.woff2':'font/woff2'}
const config=JSON.parse(await readFile('vercel.json'))
const port=Number(process.env.PORT||3000)
http.createServer(async (req,res)=>{
  try{
    const host=req.headers.host
    if (!['localhost:'+port,'127.0.0.1:'+port].includes(host)) {
      res.writeHead(400);return res.end()
    }
    const url=new URL(req.url,'http://'+host)
    if (url.origin!=='http://'+host) {res.writeHead(400);return res.end()}
    for (const {key,value} of config.headers[0].headers) res.setHeader(key,value)
    const handler=url.pathname==='/api/nexum-webhook'?nexumWebhook:url.pathname==='/api/pix'?pix:url.pathname==='/api/webhook'?webhook:null
    if(handler){
      const response=await handler.fetch(new Request(url,{method:req.method,headers:req.headers,
        ...(!['GET','HEAD'].includes(req.method)&&{body:req,duplex:'half'})}))
      res.writeHead(response.status,Object.fromEntries(response.headers))
      return res.end(Buffer.from(await response.arrayBuffer()))
    }
    const path=url.pathname==='/'?'/index.html':url.pathname
    if(!/^\/(assets\/)?[\w.-]+$/.test(path)||!mime[extname(path)]) throw new Error()
    const data=await readFile('public'+path)
    res.setHeader('Content-Type',mime[extname(path)])
    res.end(data)
  }catch{res.writeHead(404);res.end()}
}).listen(port,'127.0.0.1',()=>console.log('http://localhost:'+port))
