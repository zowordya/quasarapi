import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {geminiProvider} from '../dist/providers/gemini.js';
import {toInteraction,interactionUsage} from '../dist/providers/gemini-interactions.js';

test('Gemini Interactions: endpoint, revision, conversation, streaming and billed usage',async()=>{
 let requests=0,mode='ok',last;
 const fixture={id:'fixture',status:'completed',created:'2026-06-09T12:01:25Z',usage:{total_tokens:197,total_input_tokens:8,total_output_tokens:12},steps:[{type:'thought',signature:'private-thought'},{type:'model_output',content:[{type:'text',text:'AI learns patterns.'}]}]};
 const event=(type,data)=>`event: ${type}\ndata: ${JSON.stringify({event_type:type,...data})}\n\n`;
 const server=http.createServer(async(req,res)=>{let text='';for await(const chunk of req)text+=chunk;requests++;last={url:req.url,headers:req.headers,body:JSON.parse(text)};
 if(mode==='http-error'){res.writeHead(429,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{message:'quota exceeded'}}));return;}
 if(last.body.stream){res.writeHead(200,{'Content-Type':'text/event-stream'});res.write(event('step.start',{index:0,step:{type:'thought'}}));res.write(event('step.delta',{index:0,delta:{type:'text',text:'HIDDEN'}}));res.write(event('step.start',{index:1,step:{type:'model_output'}}));res.write(event('step.delta',{index:1,delta:{type:'text',text:'AI learns '}}));res.write(event('step.delta',{index:1,delta:{type:'text',text:'patterns.'}}));if(mode!=='truncated')res.write(event('interaction.completed',{interaction:fixture}));res.end();return;}
 res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(mode==='failed'?{...fixture,status:'failed',error:{message:'generation failed'}}:fixture));});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const channel={id:'gemini',type:'gemini',geminiApi:'interactions',baseUrl:`http://127.0.0.1:${server.address().port}/v1beta`,apiKey:'mock-key',models:['gemini*'],priority:1,enabled:true};
 const body={model:'gemini-4-hydrogen',messages:[{role:'system',content:'Be brief'},{role:'user',content:'Hello'},{role:'assistant',content:'Hi'},{role:'user',content:'Explain AI'}],max_tokens:256,temperature:0.3};
 const call=(b=body)=>geminiProvider.chat({channel,model:body.model,body:b,signal:new AbortController().signal,timeoutMs:2000});
 try{
 let r=await call();assert.equal(r.ok,true);assert.equal(r.json.choices[0].message.content,'AI learns patterns.');assert.equal(r.usage.total_tokens,197);assert.equal(r.usage.completion_tokens,189);assert.equal(last.url,'/v1beta/interactions');assert.equal(last.headers['api-revision'],'2026-05-20');assert.equal(last.headers['x-goog-api-key'],'mock-key');assert.equal(last.body.store,false);assert.equal(last.body.system_instruction,'Be brief');assert.equal(last.body.generation_config.max_output_tokens,256);assert.deepEqual(last.body.input.map(s=>s.type),['user_input','model_output','user_input']);assert.ok(!JSON.stringify(r.json).includes('private-thought'));
 r=await call({...body,stream:true});assert.equal(r.ok,true);const sse=await new Response(r.stream).text();assert.ok(sse.includes('AI learns '));assert.ok(sse.includes('patterns.'));assert.ok(!sse.includes('HIDDEN'));assert.ok(sse.includes('"total_tokens":197'));assert.ok(sse.includes('[DONE]'));
 const before=requests;r=await call({...body,tools:[{type:'function',function:{name:'weather'}}]});assert.equal(r.ok,false);assert.equal(r.status,400);assert.equal(requests,before);
 mode='failed';r=await call();assert.equal(r.ok,false);assert.equal(r.status,502);assert.equal(r.usage.total_tokens,197);
 mode='http-error';r=await call();assert.equal(r.status,429);assert.equal(r.error.error.message,'quota exceeded');
 mode='truncated';r=await call({...body,stream:true});await assert.rejects(new Response(r.stream).text(),/without interaction.completed/);
 assert.deepEqual(interactionUsage({total_input_tokens:10,total_output_tokens:5,total_thought_tokens:20,total_cached_tokens:8,total_tokens:35}),{prompt_tokens:10,completion_tokens:25,total_tokens:35});
 assert.throws(()=>toInteraction({...body,messages:[{role:'user',content:[{type:'image_url',image_url:{url:'https://example.com/image.png'}}]}]},body.model),/multimodal/);
 }finally{await new Promise(resolve=>server.close(resolve));}
});
