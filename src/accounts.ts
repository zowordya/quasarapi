import crypto from "node:crypto";
import { promisify } from "node:util";
import type { FastifyRequest, FastifyReply } from "fastify";
import type { Store } from "./db.js";
import { ApiError } from "./errors.js";
const scrypt = promisify(crypto.scrypt);
export interface User {id:number; email:string; password_hash:string|null; role:string; disabled:number; quota:number; spent:number; reserved:number; google_sub:string|null; created_at:number;}
export interface Session {user:User; csrf:string; id:string;}
export const digest = (s:string) => crypto.createHash("sha256").update(s).digest("hex");
export const random = () => crypto.randomBytes(32).toString("base64url");
export async function passwordHash(password:string):Promise<string> { const salt=random(); const result=await scrypt(password,salt,64) as Buffer; return salt+":"+result.toString("hex"); }
export async function passwordMatches(password:string,hash:string|null):Promise<boolean> { const [salt,hex]=(hash??"dummy:"+"0".repeat(128)).split(":"); const actual=await scrypt(password,salt,64) as Buffer;const expected=Buffer.from(hex,"hex");return actual.length===expected.length&&crypto.timingSafeEqual(actual,expected); }
export function cookie(req:FastifyRequest,name:string):string {return (req.headers.cookie??"").split(";").map(x=>x.trim()).find(x=>x.startsWith(name+"="))?.slice(name.length+1)??"";}
export function browserWrite(req:FastifyRequest):void {
  const expected=process.env.QUASAR_PUBLIC_URL ? new URL(process.env.QUASAR_PUBLIC_URL).origin : `${req.protocol}://${req.headers.host}`;
  if ((req.headers.origin && req.headers.origin!==expected) || req.headers["sec-fetch-site"]==="cross-site" || req.headers["x-quasar-client"]!=="1") throw new ApiError(403,"Cross-site request rejected","csrf_error");
}
export function sessionCookie(reply:FastifyReply,value:string,maxAge=604800):void {const secure=process.env.QUASAR_PUBLIC_URL?.startsWith("https:")||process.env.NODE_ENV==="production";reply.header("Set-Cookie",`quasar_session=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure?"; Secure":""}`);reply.header("Cache-Control","no-store");}
export class Accounts {
  constructor(readonly store:Store) {
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE, password_hash TEXT, role TEXT NOT NULL DEFAULT 'user', disabled INTEGER NOT NULL DEFAULT 0, quota INTEGER NOT NULL, spent INTEGER NOT NULL DEFAULT 0, reserved INTEGER NOT NULL DEFAULT 0, google_sub TEXT UNIQUE, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, csrf TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS user_keys (key_id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, models TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS user_keys_owner ON user_keys(user_id);
      CREATE TABLE IF NOT EXISTS quota_log (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, delta INTEGER NOT NULL, reason TEXT NOT NULL, ts INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS reservations (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, amount INTEGER NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS auth_limits (id TEXT PRIMARY KEY, count INTEGER NOT NULL, until INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS account_preferences (user_id INTEGER PRIMARY KEY, settings TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS oauth_states (id TEXT PRIMARY KEY, browser_hash TEXT NOT NULL, verifier TEXT NOT NULL, user_id INTEGER, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS quota_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, requested_tokens INTEGER NOT NULL, message TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS quota_request_pending ON quota_requests(user_id) WHERE status='pending';
      CREATE TABLE IF NOT EXISTS access_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL, message TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS access_request_pending ON access_requests(email) WHERE status='pending';
    `);
    this.expireReservations();
  }
  user(id:number):User|undefined {return this.store.db.prepare("SELECT * FROM users WHERE id=?").get(id) as unknown as User|undefined;}
  byEmail(email:string):User|undefined {return this.store.db.prepare("SELECT * FROM users WHERE email=?").get(email) as unknown as User|undefined;}
  byGoogle(sub:string):User|undefined {return this.store.db.prepare("SELECT * FROM users WHERE google_sub=?").get(sub) as unknown as User|undefined;}
  list(){return (this.store.db.prepare("SELECT * FROM users ORDER BY id DESC").all() as unknown as User[]).map(u=>this.publicUser(u));}
  publicUser(u:User){return {id:u.id,email:u.email,role:u.role,disabled:!!u.disabled,quota:u.quota,spent:u.spent,reserved:u.reserved,remaining:Math.max(0,u.quota-u.spent-u.reserved),googleLinked:!!u.google_sub,createdAt:u.created_at};}
  transaction<T>(fn:()=>T):T {this.store.db.exec("BEGIN IMMEDIATE");try{const result=fn();this.store.db.exec("COMMIT");return result;}catch(e){this.store.db.exec("ROLLBACK");throw e;}}
  create(email:string,hash:string|null,quota:number,role="user",googleSub:string|null=null):User {
    return this.transaction(()=>{const r=this.store.db.prepare("INSERT INTO users (email,password_hash,role,quota,google_sub,created_at) VALUES (?,?,?,?,?,?)").run(email,hash,role,quota,googleSub,Date.now());const id=Number(r.lastInsertRowid);this.log(id,quota,"signup");return this.user(id)!;});
  }
  log(id:number,delta:number,reason:string){this.store.db.prepare("INSERT INTO quota_log (user_id,delta,reason,ts) VALUES (?,?,?,?)").run(id,delta,reason,Date.now());}
  async seedAdmin(){if(!this.store.db.prepare("SELECT id FROM users WHERE role='admin' LIMIT 1").get()){const hash=await passwordHash(process.env.QUASAR_ADMIN_PASSWORD??"admin");if(!this.store.db.prepare("SELECT id FROM users WHERE role='admin' LIMIT 1").get())this.create(process.env.QUASAR_ADMIN_LOGIN??"admin",hash,0,"admin");}}
  rate(id:string,max:number,windowMs:number){const now=Date.now();this.store.db.prepare("DELETE FROM auth_limits WHERE until < ?").run(now);this.store.db.prepare("INSERT INTO auth_limits (id,count,until) VALUES (?,1,?) ON CONFLICT(id) DO UPDATE SET count=count+1").run(id,now+windowMs);const row=this.store.db.prepare("SELECT count FROM auth_limits WHERE id=?").get(id) as {count:number};if(row.count>max)throw new ApiError(429,"Слишком много попыток. Попробуйте позже.","rate_limit_exceeded");}
  newSession(userId:number){const token=random(),csrf=random();this.store.db.prepare("DELETE FROM sessions WHERE expires < ?").run(Date.now());this.store.db.prepare("INSERT INTO sessions VALUES (?,?,?,?)").run(digest(token),userId,csrf,Date.now()+604800000);return {token,csrf};}
  session(req:FastifyRequest):Session|undefined {const id=digest(cookie(req,"quasar_session"));const row=this.store.db.prepare("SELECT user_id,csrf FROM sessions WHERE id=? AND expires>?").get(id,Date.now()) as {user_id:number;csrf:string}|undefined;const user=row?this.user(row.user_id):undefined;return row&&user&&!user.disabled?{id,user,csrf:row.csrf}:undefined;}
  require(req:FastifyRequest,role?:string):Session {const s=this.session(req);if(!s)throw ApiError.unauthorized("Войдите в аккаунт");if(role&&s.user.role!==role)throw new ApiError(403,"Недостаточно прав","forbidden");if(!["GET","HEAD","OPTIONS"].includes(req.method)){browserWrite(req);if(req.headers["x-csrf-token"]!==s.csrf)throw new ApiError(403,"Invalid CSRF token","csrf_error");}return s;}
  logout(req:FastifyRequest){this.store.db.prepare("DELETE FROM sessions WHERE id=?").run(digest(cookie(req,"quasar_session")));}
  keyOwner(keyId:number):{user_id:number;models:string[]}|undefined {const row=this.store.db.prepare("SELECT user_id,models FROM user_keys WHERE key_id=?").get(keyId) as {user_id:number;models:string}|undefined;return row?{user_id:row.user_id,models:JSON.parse(row.models) as string[]}:undefined;}
  keys(id:number){return this.store.db.prepare("SELECT k.id,k.name,k.key_prefix AS prefix,k.disabled,k.created_at AS createdAt,u.models FROM api_keys k JOIN user_keys u ON u.key_id=k.id WHERE u.user_id=? ORDER BY k.id DESC").all(id).map(k=>({...k,models:JSON.parse(k.models as string) as string[]}));}
  createKey(id:number,name:string,models:string[]){return this.transaction(()=>{const count=this.store.db.prepare("SELECT COUNT(*) AS n FROM user_keys WHERE user_id=?").get(id) as {n:number};if(count.n>=50)throw ApiError.badRequest("Не более 50 ключей на аккаунт");const key=this.store.createKey(name,null);this.store.db.prepare("INSERT INTO user_keys VALUES (?,?,?)").run(key.id,id,JSON.stringify(models));return key;});}
  usage(id:number){return this.store.db.prepare("SELECT u.* FROM usage u JOIN user_keys k ON k.key_id=u.key_id WHERE k.user_id=? ORDER BY u.id DESC LIMIT 100").all(id);}
  updateUser(id:number,quota:number|undefined,disabled:boolean|undefined){this.transaction(()=>{const u=this.user(id);if(!u||u.role==="admin")throw ApiError.notFound("User not found");if(quota!==undefined){this.store.db.prepare("UPDATE users SET quota=? WHERE id=?").run(quota,id);this.log(id,quota-u.quota,"admin_adjustment");}if(disabled!==undefined){this.store.db.prepare("UPDATE users SET disabled=? WHERE id=?").run(disabled?1:0,id);if(disabled)this.store.db.prepare("DELETE FROM sessions WHERE user_id=?").run(id);}});}
  expireReservations(){this.transaction(()=>{for(const r of this.store.db.prepare("SELECT * FROM reservations WHERE expires<?").all(Date.now())){this.store.db.prepare("UPDATE users SET reserved=MAX(0,reserved-?),spent=spent+? WHERE id=?").run(r.amount,r.amount,r.user_id);this.log(Number(r.user_id),-Number(r.amount),"interrupted_request_estimate");this.store.db.prepare("DELETE FROM reservations WHERE id=?").run(r.id);}});}
  reserve(userId:number,amount:number,ttl:number):string {this.expireReservations();return this.transaction(()=>{const r=this.store.db.prepare("UPDATE users SET reserved=reserved+? WHERE id=? AND disabled=0 AND quota-spent-reserved>=?").run(amount,userId,amount);if(!r.changes)throw ApiError.insufficientQuota("Недостаточно токенов для запроса и выбранной длины ответа");const id=random();this.store.db.prepare("INSERT INTO reservations VALUES (?,?,?,?)").run(id,userId,amount,Date.now()+ttl);return id;});}
  settle(id:string,actual:number){this.transaction(()=>{const r=this.store.db.prepare("SELECT * FROM reservations WHERE id=?").get(id);if(!r)return;this.store.db.prepare("UPDATE users SET reserved=MAX(0,reserved-?),spent=spent+? WHERE id=?").run(r.amount,actual,r.user_id);this.log(Number(r.user_id),-actual,"request_usage");this.store.db.prepare("DELETE FROM reservations WHERE id=?").run(id);});}
}
