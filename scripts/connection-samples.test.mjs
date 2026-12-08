import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const sandbox={window:{},document:{addEventListener(){}}};
vm.runInNewContext(fs.readFileSync(new URL('../public/ui.js',import.meta.url),'utf8'),sandbox);
const samples=sandbox.window.QuasarUI.connectionSamples;

test('connection examples preserve quotes, newlines and Unicode as request data',async()=>{
 const model='model-"\\\n\'$(whoami)',prompt='Привет 👋\n"quoted"; @\'\n$(echo data)';
 const snippets=samples({baseUrl:'https://example.test/v1/',model,prompt,key:'synthetic-key',maxTokens:128});
 let request;
 const run=vm.runInNewContext('(async()=>{'+snippets.javascript+'})',{
  fetch:async(url,options)=>{request={url,options};return {ok:true,json:async()=>({choices:[{message:{content:'ok'}}]})}},
  console:{log(){}}
 });
 await run();
 assert.equal(request.url,'https://example.test/v1/chat/completions');
 assert.deepEqual(JSON.parse(request.options.body),{model,messages:[{role:'user',content:prompt}],max_tokens:128});
 assert.equal(request.options.headers.Authorization,'Bearer synthetic-key');
 assert.ok(snippets.curl.includes("'\"'\"'"));
 assert.ok(snippets.powershell.includes('UTF8.GetBytes($body)'));
 assert.ok(snippets.env.includes('OPENAI_BASE_URL=https://example.test/v1\nOPENAI_API_KEY=synthetic-key\nOPENAI_MODEL='));
 assert.ok(!snippets.env.includes('\n\n'));
 assert.ok(snippets.aiPrompt.includes('https://example.test/v1') && snippets.aiPrompt.includes('OPENAI_API_KEY') && !snippets.aiPrompt.includes('synthetic-key'));
});

test('JavaScript example reports a non-success response',async()=>{
 const {javascript}=samples({baseUrl:'https://example.test/v1',model:'test'});
 const run=vm.runInNewContext('(async()=>{'+javascript+'})',{
  fetch:async()=>({ok:false,json:async()=>({error:{message:'No quota'}})}),console:{log(){}}
 });
 await assert.rejects(run(),/No quota/);
});

test('invalid output limits cannot produce a runnable request example',()=>{
 for(const maxTokens of [0,-1,1.5,NaN,Infinity])assert.throws(()=>samples({baseUrl:'https://example.test',model:'test',maxTokens}),e=>e.name==='RangeError');
});

test('OpenCode configs preserve model IDs and reference credentials without embedding keys',()=>{
 const model='model-"\\\n/strange';const data=samples({baseUrl:'https://quasarapi.xyz/v1/',model,key:'never-embed-this'});
 const v2=JSON.parse(data.opencode),v1=JSON.parse(data.opencodeV1);
 assert.equal(v2.providers.quasarapi.settings.baseURL,'https://quasarapi.xyz/v1');assert.equal(v2.providers.quasarapi.package,'@opencode/ai/providers/openai-compatible');assert.ok(v2.providers.quasarapi.models[model]);assert.equal(v2.model,'quasarapi/'+model);assert.equal(v2.providers.quasarapi.env[0],'OPENAI_API_KEY');
 assert.equal(v1.provider.quasarapi.options.baseURL,'https://quasarapi.xyz/v1');assert.equal(v1.provider.quasarapi.options.apiKey,'{env:OPENAI_API_KEY}');assert.ok(v1.provider.quasarapi.models[model]);assert.ok(!data.opencode.includes('never-embed-this'));assert.ok(!data.opencodeV1.includes('never-embed-this'));
});
test('onboarding goals migrate old URLs and stored preferences to current audiences',()=>{
 const normalize=sandbox.window.QuasarUI.normalizeGoal;
 for(const [input,output] of [['agent','agent'],['service','service'],['bot','bot'],['explore','explore'],['cursor','agent'],['script','service'],['unknown',''],['__proto__',''],[null,'']])assert.equal(normalize(input),output);
});
