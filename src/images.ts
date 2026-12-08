import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
/** Image downloads pin a public IPv4 address and never follow redirects. */
export async function downloadImage(input: string, maxBytes: number): Promise<{mimeType:string;data:string}> {
  const url = new URL(input);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw Error("Invalid image URL");
  const host=url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [{address:host,family:isIP(host)}] : await lookup(host,{all:true});
  const safe = (ip:string) => {if(isIP(ip)!==4)return false;const [a,b]=ip.split('.').map(Number);return !(a===0||a===10||a===127||a>=224||a===169&&b===254||a===172&&b>=16&&b<=31||a===192&&(b===168||b===0)||a===100&&b>=64&&b<=127||a===198&&(b===18||b===19));};
  if(!addresses.length||addresses.some(a=>!safe(a.address)))throw Error("Image URL must resolve to a public IPv4 address");
  return new Promise((resolve,reject)=>{
    const request=(url.protocol==='https:'?https:http).get(url,{lookup:(_hostname,_options,callback)=>callback(null,addresses[0].address,4),headers:{Accept:'image/*'},signal:AbortSignal.timeout(30000)},res=>{
      const type=(res.headers['content-type']??'').split(';')[0];
      if(res.statusCode!==200||!type.startsWith('image/')||Number(res.headers['content-length']??0)>maxBytes){res.destroy();reject(Error('Invalid image response'));return;}
      let size=0;const chunks:Buffer[]=[];
      res.on('data',(chunk:Buffer)=>{size+=chunk.length;if(size>maxBytes){res.destroy(Error('Image too large'));return;}chunks.push(chunk);});
      res.on('error',reject);res.on('aborted',()=>reject(Error('Image aborted')));res.on('end',()=>resolve({mimeType:type,data:Buffer.concat(chunks).toString('base64')}));
    });request.on('error',reject);
  });
}
