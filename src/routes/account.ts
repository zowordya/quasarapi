import type { FastifyInstance } from "fastify";
import { Accounts, browserWrite, cookie, digest, passwordHash, passwordMatches, random, sessionCookie } from "../accounts.js";
import type { AppConfig } from "../config.js";
import { ApiError } from "../errors.js";
import type { ModelCatalog } from "./models.js";
import type { Router } from "../router.js";
const emailValue=(v:unknown)=>typeof v==="string"?v.trim().toLowerCase():"";
const validEmail=(s:string)=>s.length<=254&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
function quotaDefault(){const n=Number(process.env.QUASAR_SIGNUP_TOKENS??10000);if(!Number.isSafeInteger(n)||n<0)throw new Error("Invalid QUASAR_SIGNUP_TOKENS");return n;}
export function registerAccountRoutes(app:FastifyInstance,cfg:AppConfig,accounts:Accounts,catalog:ModelCatalog,router:Router){
  const google=()=>!!(process.env.GOOGLE_CLIENT_ID&&process.env.GOOGLE_CLIENT_SECRET&&process.env.QUASAR_PUBLIC_URL);
  const available=()=>{catalog.refresh();return catalog.list().filter(m=>router.resolve(m.id).channels.length>0);};
  const modelList=()=>catalog.list().map(m=>{const resolved=router.resolve(m.id);const price=cfg.pricing[resolved.model]??cfg.pricing[m.id]??cfg.pricing[resolved.model.split("/").slice(1).join("/")];return {id:m.id,provider:resolved.model.includes("/")?resolved.model.split("/")[0]:m.owned_by,available:resolved.channels.length>0,pricing:price??null,upstream:resolved.model};});
  app.get('/public/models',async()=>{catalog.refresh();return {data:modelList()};});
  app.get('/account/onboarding',async req=>{
    const u=accounts.require(req,'user').user;
    const success=accounts.store.db.prepare("SELECT COUNT(*) AS count, MIN(u.ts) AS firstAt FROM usage u JOIN user_keys k ON k.key_id=u.key_id WHERE k.user_id=? AND u.status='ok'").get(u.id) as {count:number;firstAt:number|null};
    const active=accounts.store.db.prepare('SELECT COUNT(*) AS count FROM api_keys a JOIN user_keys k ON k.key_id=a.id WHERE k.user_id=? AND a.disabled=0').get(u.id) as {count:number};
    return {accountCreated:true,activeKeys:active.count,hasSuccessfulRequest:success.count>0,firstSuccessfulAt:success.firstAt};
  });
  app.get('/account/config',async req=>{const u=accounts.require(req,'user').user;const row=accounts.store.db.prepare('SELECT settings FROM account_preferences WHERE user_id=?').get(u.id);return row?JSON.parse(String(row.settings)):{model:'',maxTokens:512,temperature:0.7};});
  app.put<{Body:{model?:unknown;maxTokens?:unknown;temperature?:unknown}}>('/account/config',async req=>{const u=accounts.require(req,'user').user,b=req.body;
    if(!b||typeof b.model!=="string"||(b.model!==""&&!available().some(m=>m.id===b.model))||!Number.isSafeInteger(b.maxTokens)||Number(b.maxTokens)<1||Number(b.maxTokens)>8192||typeof b.temperature!=="number"||!Number.isFinite(b.temperature)||b.temperature<0||b.temperature>2)throw ApiError.badRequest("Invalid preferences");
    const settings={model:b.model,maxTokens:b.maxTokens,temperature:b.temperature};accounts.store.db.prepare('INSERT INTO account_preferences VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET settings=excluded.settings').run(u.id,JSON.stringify(settings));return {ok:true};});
  app.get('/account/quota-log',async req=>accounts.store.db.prepare('SELECT delta,reason,ts FROM quota_log WHERE user_id=? ORDER BY id DESC LIMIT 100').all(accounts.require(req,'user').user.id));
  const quotaFields='id, requested_tokens AS requestedTokens, message, status, created_at AS createdAt, updated_at AS updatedAt';
  app.get('/account/quota-requests',async req=>{const u=accounts.require(req,'user').user;return {requests:accounts.store.db.prepare(`SELECT ${quotaFields} FROM quota_requests WHERE user_id=? ORDER BY id DESC LIMIT 20`).all(u.id)};});
  app.post<{Body:{requestedTokens?:unknown;message?:unknown}}>('/account/quota-requests',async(req,reply)=>{
    const u=accounts.require(req,'user').user,b=req.body;
    if(!b||!Number.isSafeInteger(b.requestedTokens)||Number(b.requestedTokens)<1||Number(b.requestedTokens)>1_000_000_000||(b.message!==undefined&&(typeof b.message!=='string'||b.message.length>1000)))throw ApiError.badRequest('Укажите количество от 1 до 1 000 000 000 токенов и сообщение до 1000 символов');
    const result=accounts.transaction(()=>{const existing=accounts.store.db.prepare(`SELECT ${quotaFields} FROM quota_requests WHERE user_id=? AND status='pending'`).get(u.id);if(existing)return {request:existing,created:false};accounts.rate('quota-request:'+u.id,3,3600000);const now=Date.now(),insert=accounts.store.db.prepare('INSERT INTO quota_requests (user_id,requested_tokens,message,created_at,updated_at) VALUES (?,?,?,?,?)').run(u.id,Number(b.requestedTokens),String(b.message??'').trim(),now,now);return {request:accounts.store.db.prepare(`SELECT ${quotaFields} FROM quota_requests WHERE id=?`).get(insert.lastInsertRowid),created:true};});
    reply.header('Cache-Control','no-store');return reply.code(result.created?201:200).send(result);
  });
  app.get('/admin/quota-requests',async()=>({requests:accounts.store.db.prepare(`SELECT q.id,q.user_id AS userId,u.email,q.requested_tokens AS requestedTokens,q.message,q.status,q.created_at AS createdAt,q.updated_at AS updatedAt FROM quota_requests q JOIN users u ON u.id=q.user_id WHERE q.status='pending' ORDER BY q.id LIMIT 200`).all()}));
  app.post<{Body:{email?:unknown;message?:unknown}}>('/auth/access-help',async(req,reply)=>{
    browserWrite(req);accounts.rate('access-help-ip:'+req.ip,3,3600000);const email=emailValue(req.body?.email),message=req.body?.message;
    if(!validEmail(email)||typeof message!=='string'||!message.trim()||message.length>1000)throw ApiError.badRequest('Укажите email и сообщение до 1000 символов');
    accounts.rate('access-help-email:'+digest(email),3,3600000);const now=Date.now();accounts.store.db.prepare("INSERT INTO access_requests (email,message,created_at,updated_at) VALUES (?,?,?,?) ON CONFLICT(email) WHERE status='pending' DO NOTHING").run(email,message.trim(),now,now);
    reply.header('Cache-Control','no-store');return {ok:true};
  });
  app.get('/admin/access-requests',async()=>({requests:accounts.store.db.prepare("SELECT id,email,message,status,created_at AS createdAt,updated_at AS updatedAt FROM access_requests WHERE status='pending' ORDER BY id LIMIT 200").all()}));
  for(const kind of ['quota','access'] as const){
    app.patch<{Params:{id:string};Body:{status?:unknown}}>(`/admin/${kind}-requests/:id`,async req=>{const id=Number(req.params.id),status=req.body?.status;if(!Number.isSafeInteger(id)||id<1||(status!=='resolved'&&status!=='declined'))throw ApiError.badRequest('Выберите результат рассмотрения запроса');const result=accounts.store.db.prepare(`UPDATE ${kind}_requests SET status=?,updated_at=? WHERE id=? AND status='pending'`).run(status,Date.now(),id);if(!result.changes)throw ApiError.notFound('Запрос уже рассмотрен или не найден');return {ok:true};});
  }
  app.get<{Querystring:{days?:string}}>('/account/analytics',async req=>{const u=accounts.require(req,'user').user;const days=Number(req.query.days??7);if(![1,7,30].includes(days))throw ApiError.badRequest("Invalid period");const since=Date.now()-days*86400000;
    const from=' FROM usage u JOIN user_keys k ON k.key_id=u.key_id WHERE k.user_id=? AND u.ts>=?';
    const totals=accounts.store.db.prepare("SELECT COUNT(*) AS requests, COALESCE(SUM(CASE WHEN u.status='error' THEN 1 ELSE 0 END),0) AS errors, COALESCE(SUM(u.prompt_tokens),0) AS promptTokens, COALESCE(SUM(u.completion_tokens),0) AS completionTokens, COALESCE(SUM(u.cost_usd),0) AS costUsd, COALESCE(AVG(u.latency_ms),0) AS avgLatency"+from).get(u.id,since);
    const daily=accounts.store.db.prepare("SELECT strftime('%Y-%m-%d',u.ts/1000,'unixepoch') AS day,COUNT(*) AS requests,SUM(u.prompt_tokens+u.completion_tokens) AS tokens"+from+" GROUP BY day ORDER BY day").all(u.id,since);
    const byModel=accounts.store.db.prepare('SELECT u.model,COUNT(*) AS requests,SUM(u.prompt_tokens) AS promptTokens,SUM(u.completion_tokens) AS completionTokens,SUM(u.cost_usd) AS costUsd'+from+' GROUP BY u.model ORDER BY requests DESC').all(u.id,since);
    const byKey=accounts.store.db.prepare('SELECT u.key_id,u.key_name,COUNT(*) AS requests,SUM(u.prompt_tokens+u.completion_tokens) AS tokens'+from+' GROUP BY u.key_id ORDER BY requests DESC').all(u.id,since);return {days,since,...totals,daily,byModel,byKey};});
  app.get('/auth/options',async()=>({google:google(),signupTokens:quotaDefault()}));
  app.post<{Body:{email?:unknown;password?:unknown}}>('/auth/register',async(req,reply)=>{
    browserWrite(req);accounts.rate('signup:'+req.ip,5,3600000);const email=emailValue(req.body?.email),password=req.body?.password;
    if(!validEmail(email)||typeof password!=="string"||password.length<8||password.length>128)throw ApiError.badRequest("Укажите email и пароль длиной от 8 до 128 символов");
    const hash=await passwordHash(password);if(accounts.byEmail(email))throw new ApiError(409,"Этот email уже зарегистрирован","email_exists");
    let user;try{user=accounts.create(email,hash,quotaDefault());}catch(e){if(accounts.byEmail(email))throw new ApiError(409,"Этот email уже зарегистрирован","email_exists");throw e;}
    const session=accounts.newSession(user.id);sessionCookie(reply,session.token);return reply.code(201).send({user:accounts.publicUser(user),csrf:session.csrf});
  });
  for(const [url,role] of [['/auth/login','user'],['/auth/admin/login','admin']] as const){
    app.post<{Body:{email?:unknown;password?:unknown}}>(url,async(req,reply)=>{browserWrite(req);accounts.rate('login:'+req.ip,20,900000);const email=emailValue(req.body?.email);accounts.rate('login-account:'+digest(email),20,900000);const password=req.body?.password;if(typeof password!=="string"||password.length>128)throw ApiError.badRequest("Неверные данные входа");const u=accounts.byEmail(email);const valid=await passwordMatches(password,u?.password_hash??null);if(!u||!valid||u.disabled||u.role!==role)throw ApiError.unauthorized("Неверный логин или пароль");accounts.logout(req);const session=accounts.newSession(u.id);sessionCookie(reply,session.token);return {user:accounts.publicUser(u),csrf:session.csrf};});
  }
  app.get('/auth/session',async(req,reply)=>{reply.header('Cache-Control','no-store');const s=accounts.session(req);if(!s)throw ApiError.unauthorized();return {user:accounts.publicUser(s.user),csrf:s.csrf};});
  app.post('/auth/logout',async(req,reply)=>{accounts.require(req);accounts.logout(req);sessionCookie(reply,'',0);return {ok:true};});
  app.get('/account/me',async req=>accounts.publicUser(accounts.require(req,'user').user));
  app.get('/account/models',async req=>{accounts.require(req,'user');return {data:modelList().filter(m=>m.available)};});
  app.get('/account/keys',async req=>({keys:accounts.keys(accounts.require(req,'user').user.id)}));
  app.post<{Body:{name?:unknown;models?:unknown}}>('/account/keys',async(req,reply)=>{const s=accounts.require(req,'user');const b=req.body;const models=b?.models;
    if(typeof b?.name!=="string"||!b.name.trim()||b.name.length>100||!Array.isArray(models)||!models.length||models.length>100||models.some(m=>typeof m!=="string"||!available().some(x=>x.id===m)))throw ApiError.badRequest("Укажите название и доступные модели");
    const created=accounts.createKey(s.user.id,b.name.trim(),[...new Set(models)] as string[]);reply.header('Cache-Control','no-store');return reply.code(201).send({...created,baseUrl:cfg.server.prefix});});
  app.delete<{Params:{id:string}}>('/account/keys/:id',async req=>{const s=accounts.require(req,'user'),id=Number(req.params.id);if(accounts.keyOwner(id)?.user_id!==s.user.id)throw ApiError.notFound("Key not found");accounts.store.setKeyDisabled(id,true);return {ok:true};});
  app.get('/account/usage',async req=>accounts.usage(accounts.require(req,'user').user.id));
  app.get('/admin/users',async()=>({users:accounts.list()}));
  app.patch<{Params:{id:string};Body:{quota?:unknown;disabled?:unknown}}>('/admin/users/:id',async req=>{const b=req.body;if(!b||typeof b!=="object"||(b.quota!==undefined&&(!Number.isSafeInteger(b.quota)||Number(b.quota)<0))||(b.disabled!==undefined&&typeof b.disabled!=="boolean"))throw ApiError.badRequest("Invalid user settings");accounts.updateUser(Number(req.params.id),b.quota as number|undefined,b.disabled as boolean|undefined);return {ok:true};});
  app.get<{Params:{id:string}}>('/admin/users/:id/quota-log',async req=>accounts.store.db.prepare('SELECT * FROM quota_log WHERE user_id=? ORDER BY id DESC LIMIT 100').all(Number(req.params.id)));
  app.get('/auth/google/start',async(req,reply)=>{if(!google())throw ApiError.badRequest("Google OAuth не настроен");accounts.rate('google:'+req.ip,20,900000);const state=random(),browser=random(),verifier=random();const s=accounts.session(req);
    accounts.store.db.prepare('DELETE FROM oauth_states WHERE expires<?').run(Date.now());accounts.store.db.prepare('INSERT INTO oauth_states VALUES (?,?,?,?,?)').run(digest(state),digest(browser),verifier,s?.user.role==='user'?s.user.id:null,Date.now()+600000);
    const secure=process.env.QUASAR_PUBLIC_URL!.startsWith('https:');reply.header('Set-Cookie',`quasar_oauth=${browser}; Path=/auth/google; HttpOnly; SameSite=Lax; Max-Age=600${secure?'; Secure':''}`);
    const params=new URLSearchParams({client_id:process.env.GOOGLE_CLIENT_ID!,redirect_uri:new URL('/auth/google/callback',process.env.QUASAR_PUBLIC_URL!).href,response_type:'code',scope:'openid email profile',state,code_challenge:digestBase64(verifier),code_challenge_method:'S256',prompt:'select_account'});return reply.redirect('https://accounts.google.com/o/oauth2/v2/auth?'+params);
  });
  app.get<{Querystring:{code?:string;state?:string;error?:string}}>('/auth/google/callback',async(req,reply)=>{
    reply.header('Cache-Control','no-store');reply.header('Referrer-Policy','no-referrer');if(!google())throw ApiError.badRequest("Google OAuth не настроен");
    const state=req.query.state;const row=typeof state==='string'?accounts.store.db.prepare('SELECT * FROM oauth_states WHERE id=? AND expires>?').get(digest(state),Date.now()):undefined;
    if(!row||row.browser_hash!==digest(cookie(req,'quasar_oauth')))throw ApiError.badRequest("Недействительный OAuth state");accounts.store.db.prepare('DELETE FROM oauth_states WHERE id=?').run(row.id);reply.header('Set-Cookie','quasar_oauth=; Path=/auth/google; HttpOnly; SameSite=Lax; Max-Age=0');
    if(req.query.error||typeof req.query.code!=="string")return reply.redirect('/app?oauth=cancelled');
    try{
      const tokenRes=await fetch('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({code:req.query.code,client_id:process.env.GOOGLE_CLIENT_ID!,client_secret:process.env.GOOGLE_CLIENT_SECRET!,redirect_uri:new URL('/auth/google/callback',process.env.QUASAR_PUBLIC_URL!).href,grant_type:'authorization_code',code_verifier:String(row.verifier)}),signal:AbortSignal.timeout(15000)});if(!tokenRes.ok)throw Error('token exchange');const token=await tokenRes.json() as {access_token?:string};if(!token.access_token)throw Error('missing access token');
      const infoRes=await fetch('https://openidconnect.googleapis.com/v1/userinfo',{headers:{Authorization:'Bearer '+token.access_token},signal:AbortSignal.timeout(15000)});if(!infoRes.ok)throw Error('userinfo');const info=await infoRes.json() as {sub?:unknown;email?:unknown;email_verified?:unknown};const email=emailValue(info.email);if(typeof info.sub!=="string"||info.email_verified!==true||!validEmail(email))throw Error('unverified identity');
      let user=accounts.byGoogle(info.sub);
      if(row.user_id!==null){const session=accounts.session(req);if(!session||session.user.id!==row.user_id)throw Error('link session expired');if(user&&user.id!==session.user.id)throw Error('identity already linked');accounts.store.db.prepare('UPDATE users SET google_sub=? WHERE id=?').run(info.sub,session.user.id);return reply.redirect('/app?oauth=linked');}
      if(!user){if(accounts.byEmail(email))return reply.redirect('/app?oauth=link_required');accounts.rate('signup:'+req.ip,5,3600000);user=accounts.create(email,null,quotaDefault(),'user',info.sub);}
      if(user.disabled||user.role!=='user')throw Error('account unavailable');accounts.logout(req);const session=accounts.newSession(user.id);sessionCookie(reply,session.token);return reply.redirect('/app');
    }catch{return reply.redirect('/app?oauth=failed');}
  });
}
import crypto from 'node:crypto';
function digestBase64(s:string){return crypto.createHash('sha256').update(s).digest('base64url');}
