import { randomUUID } from "node:crypto";
import { fetchWithTimeout, readBodyText } from '../http.js';
import { encodeSSE, readSSE, SSE_DONE } from '../sse.js';
import { makeErrorBody, extractErrorMessage, type ChatCompletionRequest, type ProviderRequest, type ProviderResult, type Usage } from './types.js';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => v && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {};
const count = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.ceil(v) : 0;

/** Include hidden thinking in the billed output; cached tokens already belong to input. */
export function interactionUsage(value: unknown): Usage | undefined {
  const u = obj(value);
  if (!Object.keys(u).length) return undefined;
  const prompt = count(u.total_input_tokens);
  const completion = Math.max(count(u.total_output_tokens) + count(u.total_thought_tokens), count(u.total_tokens) - prompt);
  return {prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion};
}

export function toInteraction(body: ChatCompletionRequest, model: string): Obj {
  if (body.tools?.length || body.tool_choice !== undefined || body.messages.some(m => m.role === 'tool' || m.tool_calls?.length)) throw Error('Gemini Interactions currently supports text conversations. Use generateContent mode for tools.');
  if (body.response_format !== undefined || (body.n !== undefined && body.n !== 1)) throw Error('Use generateContent mode for structured output or multiple candidates.');
  const system: string[] = [], steps: Obj[] = [];
  for (const m of body.messages) {
    let text = '';
    if (typeof m.content === 'string') text = m.content;
    else if (Array.isArray(m.content) && m.content.every(p => obj(p).type === 'text' && typeof obj(p).text === 'string')) text = m.content.map(p => String(obj(p).text)).join('');
    else if (m.content !== null && m.content !== undefined) throw Error('Use generateContent mode for images and other multimodal input.');
    if (m.role === 'system' || m.role === 'developer') { if (text) system.push(text); continue; }
    if (m.role !== 'assistant' && m.role !== 'user') throw Error('Unsupported message role');
    steps.push({type: m.role === 'assistant' ? 'model_output' : 'user_input', content: [{type: 'text', text}]});
  }
  if (!steps.length) throw Error('At least one user message is required');
  const config: Obj = {};
  const max = body.max_completion_tokens ?? body.max_tokens;
  if (max !== undefined) config.max_output_tokens = max;
  if (body.temperature !== undefined) config.temperature = body.temperature;
  if (body.top_p !== undefined) config.top_p = body.top_p;
  if (body.stop !== undefined) config.stop_sequences = Array.isArray(body.stop) ? body.stop : [body.stop];
  const payload: Obj = {model, store: false, stream: body.stream === true, input: steps};
  if (system.length) payload.system_instruction = system.join('\n\n');
  if (Object.keys(config).length) payload.generation_config = config;
  return payload;
}

function finish(status: unknown) { return status === 'incomplete' || status === 'requires_continuation' ? 'length' : 'stop'; }
function failure(json: Obj): string | undefined {
  if (['failed','cancelled','in_progress','requires_action'].includes(String(json.status))) return String(obj(json.error).message ?? `Gemini interaction ended with status ${json.status}`);
  return undefined;
}
export function fromInteraction(json: Obj, model: string): {json: Obj; usage?: Usage} {
  if (!['completed','incomplete','requires_continuation'].includes(String(json.status))) throw Error('Unexpected Gemini interaction status');
  const steps = Array.isArray(json.steps) ? json.steps.map(obj) : [];
  const content = steps.filter(s => s.type === 'model_output').flatMap(s => Array.isArray(s.content) ? s.content.map(obj) : []).filter(p => p.type === 'text').map(p => String(p.text ?? '')).join('');
  const usage = interactionUsage(json.usage);
  return {json:{id:`chatcmpl-${String(json.id ?? randomUUID())}`,object:'chat.completion',created:Math.floor((Date.parse(String(json.created))||Date.now())/1000),model,choices:[{index:0,message:{role:'assistant',content},finish_reason:finish(json.status)}],...(usage?{usage}:{})},usage};
}

async function* interactionStream(body: ReadableStream<Uint8Array>, model: string): AsyncGenerator<Uint8Array> {
  const id = 'chatcmpl-' + randomUUID(), created = Math.floor(Date.now()/1000);
  const chunk = (delta: Obj, reason: string|null = null) => encodeSSE({id,object:'chat.completion.chunk',created,model,choices:[{index:0,delta,finish_reason:reason}]});
  yield chunk({role:'assistant',content:''});
  const stepTypes = new Map<number,string>();
  for await (const event of readSSE(body)) {
    let data: Obj; try {data = obj(JSON.parse(event.data));} catch {continue;}
    const kind = String(data.event_type ?? event.event);
    if (kind === 'step.start') stepTypes.set(Number(data.index),String(obj(data.step).type));
    if (kind === 'step.delta' && stepTypes.get(Number(data.index)) === 'model_output') {
      const delta = obj(data.delta);
      if (delta.type === 'text' && typeof delta.text === 'string') yield chunk({content:delta.text});
    }
    if (kind === 'interaction.completed' || kind === 'interaction.failed' || kind === 'interaction.cancelled') {
      const result = obj(data.interaction), usage = interactionUsage(result.usage);
      if (usage) yield encodeSSE({id,object:'chat.completion.chunk',created,model,choices:[],usage});
      const error = failure(result);
      if (error || kind !== 'interaction.completed') yield encodeSSE(makeErrorBody(502,error ?? 'Gemini interaction failed'));
      else if (!['completed','incomplete','requires_continuation'].includes(String(result.status))) yield encodeSSE(makeErrorBody(502,'Unexpected Gemini interaction status'));
      else yield chunk({},finish(result.status));
      yield SSE_DONE;
      return;
    }
    if (kind === 'error') {yield encodeSSE(makeErrorBody(502,extractErrorMessage(502,data,'')));yield SSE_DONE;return;}
  }
  throw Error('Gemini stream ended without interaction.completed');
}

export async function chatInteractions({channel,model,body,signal,timeoutMs}: ProviderRequest): Promise<ProviderResult> {
  let payload: Obj;
  try { payload = toInteraction(body,model); } catch (e) {return {ok:false,status:400,error:makeErrorBody(400,e instanceof Error?e.message:'Unsupported Interactions request')};}
  const base = channel.baseUrl.replace(/\/+$/,'');
  const versioned = /\/v\d+(?:beta\d*)?$/.test(base) ? base : base + '/v1beta';
  const res = await fetchWithTimeout(versioned+'/interactions',{method:'POST',headers:{'x-goog-api-key':channel.apiKey,'Content-Type':'application/json','Api-Revision':'2026-05-20',...channel.headers},body:JSON.stringify(payload),signal},timeoutMs);
  if (!res.ok) {const text=await readBodyText(res);let json:unknown;try{json=JSON.parse(text)}catch{}return {ok:false,status:res.status,error:makeErrorBody(res.status,extractErrorMessage(res.status,json,text))};}
  if (body.stream === true && res.headers.get('content-type')?.includes('text/event-stream') && res.body) {
    const generator=interactionStream(res.body,model);
    const stream=new ReadableStream<Uint8Array>({async pull(controller){try{const next=await generator.next();if(next.done)controller.close();else controller.enqueue(next.value)}catch(e){controller.error(e)}},async cancel(reason){await generator.return(reason)}});
    return {ok:true,status:res.status,stream,contentType:'text/event-stream'};
  }
  const json=obj(await res.json());const error=failure(json);
  if(error)return {ok:false,status:502,error:makeErrorBody(502,error),usage:interactionUsage(json.usage)};
  const converted=fromInteraction(json,model);return {ok:true,status:res.status,...converted};
}
