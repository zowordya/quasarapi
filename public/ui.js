/* Shared, decorative SVG icons. Accessible names stay on the controls. */
(() => {
const paths = {"overview": "<rect x=\"3\" y=\"3\" width=\"7\" height=\"7\" rx=\"1\"/><rect x=\"14\" y=\"3\" width=\"7\" height=\"7\" rx=\"1\"/><rect x=\"3\" y=\"14\" width=\"7\" height=\"7\" rx=\"1\"/><rect x=\"14\" y=\"14\" width=\"7\" height=\"7\" rx=\"1\"/>", "tokens": "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M8 9h8M12 9v8M9 6h6\"/>", "keys": "<circle cx=\"8\" cy=\"8\" r=\"5\"/><path d=\"m12 12 9 9m-3-3 3-3m-6 0 3-3\"/>", "models": "<path d=\"m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5\"/>", "requests": "<path d=\"M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01\"/>", "channels": "<path d=\"M12 3v6m0 0H5v9m7-9h7v9\"/><circle cx=\"5\" cy=\"20\" r=\"2\"/><circle cx=\"19\" cy=\"20\" r=\"2\"/><circle cx=\"12\" cy=\"3\" r=\"2\"/>", "users": "<circle cx=\"9\" cy=\"8\" r=\"4\"/><path d=\"M2 21v-2a7 7 0 0 1 14 0v2M17 5a4 4 0 0 1 0 8m2 3a6 6 0 0 1 3 5\"/>", "settings": "<circle cx=\"12\" cy=\"12\" r=\"3\"/><path d=\"m9 3-1 3-3 1-2 3 2 2-1 4 3 2 3-1 2 3 4-1 1-3 3-1 1-4-3-2-1-3-4-1-2 2Z\"/>", "playground": "<path d=\"m8 5-6 7 6 7m8-14 6 7-6 7M14 3l-4 18\"/>", "sun": "<circle cx=\"12\" cy=\"12\" r=\"4\"/><path d=\"M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1\"/>", "moon": "<path d=\"M21 13A9 9 0 0 1 11 3a9 9 0 1 0 10 10Z\"/>"};
Object.assign(paths,{close:'<path d="m6 6 12 12M6 18 18 6"/>',check:'<path d="m5 12 4 4 10-10"/>',arrow:'<path d="M4 12h16m-6-6 6 6-6 6"/>',server:'<rect x="3" y="3" width="18" height="7" rx="2"/><rect x="3" y="14" width="18" height="7" rx="2"/><path d="M7 6.5h.01M7 17.5h.01"/>',database:'<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 4 16 4 16 0V5M4 12c0 4 16 4 16 0"/>',play:'<path d="m9 5 11 7-11 7Z"/>',pause:'<path d="M8 5v14M16 5v14"/>',refresh:'<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/>',plus:'<path d="M12 5v14M5 12h14"/>',eye:'<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',eyeOff:'<path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c6.5 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.53 13.53 0 0 0 2 12s3.5 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><path d="m2 2 20 20"/>'});
const icon = name => `<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${paths[name]||paths.models}</svg>`;
const captureForm = root => [...root.querySelectorAll('input,select,textarea')].filter(e=>e.id||e.name).map(e=>({id:e.id,name:e.name,value:e.value,checked:e.checked}));
const restoreForm = (root,fields) => {for(const f of fields){const e=[...root.querySelectorAll('input,select,textarea')].find(e=>f.id?e.id===f.id:e.name===f.name);if(!e)continue;const changed=e.type==='checkbox'?e.checked!==f.checked:e.value!==f.value;if(!changed)continue;e.value=f.value;if(e.type==='checkbox')e.checked=f.checked;e.dispatchEvent(new Event(e.tagName==='SELECT'||e.type==='checkbox'?'change':'input',{bubbles:true}))}};
const connectionSamples=({baseUrl,model,prompt='Hello!',maxTokens=128,key='YOUR_QUASAR_KEY'})=>{
 if(!Number.isSafeInteger(maxTokens)||maxTokens<1)throw new RangeError('Invalid maxTokens');
 const url=String(baseUrl).replace(/\/$/,''),q=JSON.stringify,sh=s=>"'"+String(s).replaceAll("'","'\"'\"'")+"'",ps=s=>"'"+String(s).replaceAll("'","''")+"'";
 const body={model:String(model),messages:[{role:'user',content:String(prompt)}],max_tokens:maxTokens};
 const envLine=(name,val)=>`${name}=${String(val).replace(/[\r\n]+/g,' ')}`;
 const cleanPrompt=String(prompt).replace(/[\r\n]+/g,' ');
 return {
 opencodeV1:JSON.stringify({$schema:'https://opencode.ai/config.json',model:'quasarapi/'+String(model),provider:{quasarapi:{name:'QuasarAPI',npm:'@ai-sdk/openai-compatible',options:{baseURL:url,apiKey:'{env:OPENAI_API_KEY}'},models:{[String(model)]:{name:String(model)}}}}},null,2),
 opencode:JSON.stringify({$schema:'https://opencode.ai/config.json',model:'quasarapi/'+String(model),providers:{quasarapi:{name:'QuasarAPI',env:['OPENAI_API_KEY'],package:'@opencode/ai/providers/openai-compatible',settings:{baseURL:url},models:{[String(model)]:{name:String(model)}}}}},null,2),
 python:`from openai import OpenAI\n\nclient = OpenAI(\n    base_url=${q(url)},\n    api_key=${q(key)}\n)\n\nresponse = client.chat.completions.create(\n    model=${q(body.model)},\n    messages=[{"role": "user", "content": ${q(body.messages[0].content)}}],\n    max_tokens=${maxTokens}\n)\nprint(response.choices[0].message.content)`,
 javascript:`const response = await fetch(${q(url+'/chat/completions')}, {\n  method: "POST",\n  headers: {\n    "Authorization": ${q('Bearer '+key)},\n    "Content-Type": "application/json"\n  },\n  body: JSON.stringify(${JSON.stringify(body,null,2).split('\n').join('\n  ')})\n});\n\nconst data = await response.json();\nif (!response.ok) throw new Error(data.error?.message || response.statusText);\nconsole.log(data.choices[0].message.content);`,
 curl:`curl ${sh(url+'/chat/completions')} \\\n  -H ${sh('Authorization: Bearer '+key)} \\\n  -H 'Content-Type: application/json' \\\n  -d ${sh(JSON.stringify(body,null,2))}`,
 powershell:`$body = @{\n    model = ${ps(body.model)}\n    messages = @(@{ role = 'user'; content = ${ps(body.messages[0].content)} })\n    max_tokens = ${maxTokens}\n} | ConvertTo-Json -Depth 6\n\n$response = Invoke-RestMethod -Method Post \x60\n    -Uri ${ps(url+'/chat/completions')} \x60\n    -Headers @{ Authorization = ${ps('Bearer '+key)} } \x60\n    -ContentType 'application/json; charset=utf-8' \x60\n    -Body ([System.Text.Encoding]::UTF8.GetBytes($body))\n$response.choices[0].message.content`,
 env:`${envLine('OPENAI_BASE_URL',url)}\n${envLine('OPENAI_API_KEY',key)}\n${envLine('OPENAI_MODEL',body.model)}`,
 aiPrompt:`Connect an OpenAI-compatible client to QuasarAPI:\n- Base URL: ${url.replace(/[\r\n]+/g,' ')}\n- Model: ${String(body.model).replace(/[\r\n]+/g,' ')}\n- Read the API key from process.env.OPENAI_API_KEY (or .env)\n- Send chat completions to POST /chat/completions with max_tokens=${maxTokens} (test prompt: ${q(cleanPrompt)})`
 };
};
const validRate=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0;
const estimateCost=(pricing,{input,output,requests})=>{
 const valid=Number.isSafeInteger(input)&&input>=0&&input<=10000000&&Number.isSafeInteger(output)&&output>=0&&output<=10000000&&Number.isSafeInteger(requests)&&requests>=1&&requests<=1000000;
 if(!valid)return {valid:false,totalTokens:null,perRequestUsd:null,totalUsd:null};
 const known=validRate(pricing?.prompt)&&validRate(pricing?.completion);
 const perRequestUsd=known?(input*pricing.prompt+output*pricing.completion)/1000000:null;
 return {valid:true,totalTokens:(input+output)*requests,perRequestUsd:Number.isFinite(perRequestUsd)?perRequestUsd:null,totalUsd:perRequestUsd!==null&&Number.isFinite(perRequestUsd*requests)?perRequestUsd*requests:null};
};
const formatUsd=(value,locale='en-US')=>{
 if(!validRate(value))return '—';
 if(value>0&&value<.00000001)return '< $'+(.00000001).toLocaleString(locale,{maximumFractionDigits:8});
 return '$'+value.toLocaleString(locale,{maximumFractionDigits:8});
};
const csvText=rows=>'\uFEFF'+rows.map(row=>row.map(value=>{let cell=String(value??'');if(/^[\s\u200B\u200C\u200D]*[=+\-@]/.test(cell)||/^[\t\r\n]/.test(cell))cell="'"+cell;return '"'+cell.replaceAll('"','""')+'"'}).join(',')).join('\r\n');
const downloadCsv=(filename,rows)=>{const url=URL.createObjectURL(new Blob([csvText(rows)],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download=filename;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000)};
const pluralRu=(n,one,few,many)=>{const mod10=n%10,mod100=n%100;if(mod100>=11&&mod100<=19)return many;if(mod10===1)return one;if(mod10>=2&&mod10<=4)return few;return many};
const normalizeGoal=value=>{const canonical=({cursor:'agent',script:'service'})[value]||value;return ['agent','service','bot','explore'].includes(canonical)?canonical:''};
window.QuasarUI = {normalizeGoal,icon,captureForm,restoreForm,connectionSamples,validRate,estimateCost,formatUsd,csvText,downloadCsv,pluralRu};
document.addEventListener('DOMContentLoaded',()=>{
 for(const b of document.querySelectorAll('nav button[data-page]')){
  const name=({usage:'requests'})[b.dataset.page]||b.dataset.page;
  if(b.firstChild?.nodeType===3)b.firstChild.remove();
  b.insertAdjacentHTML('afterbegin',icon(name));
 }
});
})();
