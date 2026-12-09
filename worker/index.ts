import { historyOrderKey, mergeHistoricalOrder, validateHistoricalOrders, type HistoricalOrder } from '../src/lib/historyArchive';
import type { LegacyPrintJob } from '../src/lib/printedOrders';
import type { SharedOrderHistory } from '../src/lib/warehouseCloud';
import { maxSharedHistoryRequestBytes, maxSharedOrdersPerRequest } from '../src/lib/sharedOrderLimits';
import { HttpError, fail } from './httpError';
import { historyWriteGuard, writeHistoryRows } from './historyRows';
import { commitWorksheet, mutateInventory, readInventory } from './inventory';
import { readLastWorksheet, saveLastWorksheet } from './lastWorksheet';
interface Env {DB:D1Database; ASSETS:Fetcher; ADMIN_PASSWORD:string; SESSION_SECRET:string; WAREHOUSE_OPEN_LINK?:string}
type User={username:string;name:string;warehouse:string;role:'admin'|'worker';version:number};
type UserRow={username:string;name:string;warehouse:string;salt:string;hash:string;enabled:number;version:number};
const enc=new TextEncoder();
const json=(data:unknown,status=200,headers:Record<string,string>={})=>Response.json(data,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers}});
const hex=(buf:ArrayBuffer|Uint8Array)=>Array.from(new Uint8Array(buf)).map(x=>x.toString(16).padStart(2,'0')).join('');
async function digest(value:string){return hex(await crypto.subtle.digest('SHA-256',enc.encode(value)));}
async function passwordHash(password:string,salt:string){const key=await crypto.subtle.importKey('raw',enc.encode(password),'PBKDF2',false,['deriveBits']);return hex(await crypto.subtle.deriveBits({name:'PBKDF2',salt:enc.encode(salt),iterations:100000,hash:'SHA-256'},key,256));}
async function hmac(data:string,secret:string){const key=await crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);return hex(await crypto.subtle.sign('HMAC',key,enc.encode(data)));}
const cookie=(request:Request,token:string,age=28800)=>`warehouse_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}${new URL(request.url).protocol==='https:'?'; Secure':''}`;
const sharedLinkUser: User = { username: 'shared-link', name: '共享订单', warehouse: '', role: 'admin', version: 1 };
function linkUser(token: string | null, env: Env): User | null {
 if (!token || !/^[a-zA-Z0-9_-]{43}$/.test(token)) return null;
 return token === env.WAREHOUSE_OPEN_LINK ? sharedLinkUser : null;
}
async function currentUser(request:Request,env:Env):Promise<User|null>{
 if (env.WAREHOUSE_OPEN_LINK) return linkUser(request.headers.get('x-warehouse-link'), env);
 const token=request.headers.get('cookie')?.match(/(?:^|;\s*)warehouse_session=([^;]+)/)?.[1];if(!token)return null;
 const [data,signature]=token.split('.');if(!data||!signature||await hmac(data,env.SESSION_SECRET)!==signature)return null;
 try{const payload=JSON.parse(decodeURIComponent(atob(data))) as {username:string;exp:number;version:number;adminHash?:string};if(payload.exp<Date.now())return null;
 if(payload.username==='admin'&&payload.adminHash===await digest(env.ADMIN_PASSWORD))return {username:'admin',name:'管理员',warehouse:'',role:'admin',version:1};
 const row=await env.DB.prepare('SELECT * FROM warehouse_users WHERE username=?').bind(payload.username).first<UserRow>();
 return row?.enabled&&row.version===payload.version?{username:row.username,name:row.name,warehouse:row.warehouse,version:row.version,role:'worker'}:null;
 }catch{return null;}
}
async function body(request:Request){if(Number(request.headers.get('content-length'))>maxSharedHistoryRequestBytes)fail(413,'内容过大，请拆分批次');const raw=await request.text();if(enc.encode(raw).length>maxSharedHistoryRequestBytes)fail(413,'内容过大，请拆分批次');try{return JSON.parse(raw);}catch{return fail(400,'无法读取请求');}}
async function readHistory(env: Env): Promise<SharedOrderHistory> {
  const [meta, entities] = await env.DB.batch<{ kind: string; data: string; revision: number }>([
    env.DB.prepare('SELECT revision FROM warehouse_meta WHERE id=1'),
    env.DB.prepare("SELECT kind, data FROM warehouse_entities WHERE kind IN ('history', 'job')"),
  ]);
  const orders: HistoricalOrder[] = [];
  const jobs: LegacyPrintJob[] = [];
  for (const row of entities.results) {
    if (row.kind === 'history') {
      orders.push(JSON.parse(row.data));
      continue;
    }
    const job = JSON.parse(row.data) as LegacyPrintJob;
    if (job.printedDate || job.matchedOnPrint) {
      const { date, created, sourceId, printedDate, matchedOnPrint, replacedBy } = job;
      const lines = job.lines.map(({ id, order, seller, type, color, size, sku, product, required, note }) =>
        ({ id, order, seller, type, color, size, sku, product, required, note }));
      jobs.push({ date, created, sourceId, printedDate, matchedOnPrint, replacedBy, lines });
    }
  }
  return { revision: meta.results[0]?.revision ?? 0, jobs, historicalOrders: orders };
}

async function saveHistory(request: Request, env: Env, user: User) {
  const input = await body(request);
  if (!input || (input.action?.type !== 'archiveHistory' && input.action?.type !== 'commitWorksheet')
    || typeof input.id !== 'string' || !/^[a-zA-Z0-9-]{16,80}$/.test(input.id)) {
    fail(400, '无效请求');
  }
  let orders;
  try { orders = validateHistoricalOrders(input.action.orders, maxSharedOrdersPerRequest); }
  catch (error) { return fail(400, error instanceof Error ? error.message : '历史备份无效'); }
  if (input.action.type === 'commitWorksheet') return json(await commitWorksheet(env.DB, user.username, input.id, orders));

  const replay = () => env.DB.prepare('SELECT username FROM warehouse_requests WHERE id=?').bind(input.id).first<{ username: string }>();
  const existingRequest = await replay();
  if (existingRequest) {
    if (existingRequest.username !== user.username) fail(403, '请求标识不正确');
    return json({ archiveApplied: true });
  }

  const ids = [...new Set(orders.map(order => historyOrderKey(order.seller, order.order)))];
  if (!ids.length) return json({ archiveApplied: true });
  const [meta, rows] = await env.DB.batch<{ revision: number; id: string; data: string }>([
    env.DB.prepare('SELECT revision FROM warehouse_meta WHERE id=1'),
    env.DB.prepare(`SELECT id,data FROM warehouse_entities WHERE kind='history' AND id IN (${ids.map(() => '?').join(',')})`).bind(...ids),
  ]);
  const prior = new Map<string, HistoricalOrder>(rows.results.map(row => [row.id, JSON.parse(row.data)]));
  const updates = new Map<string, HistoricalOrder>();
  for (const order of orders) {
    const key = historyOrderKey(order.seller, order.order);
    const previous = updates.get(key) ?? prior.get(key);
    const next = mergeHistoricalOrder(previous, order);
    if (next !== previous) updates.set(key, next);
  }
  if (!updates.size) return json({ archiveApplied: true });

  const revision = meta.results[0].revision;
  const nonce = crypto.randomUUID();
  const statements = [env.DB.prepare('UPDATE warehouse_meta SET revision=?,mutation=? WHERE id=1 AND revision=?').bind(revision + 1, nonce, revision)];
  statements.push(...writeHistoryRows(env.DB, updates, revision + 1, nonce));
  statements.push(env.DB.prepare(`INSERT INTO warehouse_requests(id,username,created)
    SELECT ?,?,? WHERE ${historyWriteGuard}`)
    .bind(input.id, user.username, Date.now(), revision + 1, nonce));
  const result = await env.DB.batch(statements);
  if (!result[0].meta.changes && (await replay())?.username !== user.username) fail(409, '其他人刚保存了订单，请重试同步。');
  return json({ archiveApplied: true });
}

async function api(request:Request,env:Env):Promise<Response>{
 if(!env.WAREHOUSE_OPEN_LINK && (!env.ADMIN_PASSWORD||env.ADMIN_PASSWORD.length<8||!env.SESSION_SECRET||env.SESSION_SECRET.length<32))fail(503,'管理员尚未完成安全配置');
 const url=new URL(request.url);const path=url.pathname;
 if(env.WAREHOUSE_OPEN_LINK && ['/api/login','/api/logout','/api/users'].includes(path))fail(404,'此网站使用共享订单链接');
 if(request.method!=='GET'&&(request.headers.get('x-warehouse-request')!=='1'||(request.headers.get('origin')&&request.headers.get('origin')!==url.origin)))fail(403,'请求来源不正确');
 if(path==='/api/login'&&request.method==='POST'){
  const input=await body(request);const username=String(input.username||'').trim().toLowerCase();const password=String(input.password||'');
  const bucket=`${request.headers.get('cf-connecting-ip')||'local'}:${Math.floor(Date.now()/600000)}`;
  const attempt=await env.DB.prepare('INSERT INTO login_attempts(bucket,count,expires) VALUES(?,1,?) ON CONFLICT(bucket) DO UPDATE SET count=count+1 RETURNING count').bind(bucket,Date.now()+600000).first<{count:number}>();
  if((attempt?.count??100)>20)fail(429,'登录尝试过多，请 10 分钟后再试');
  let user:User|null=null;
  if(username==='admin'&&await digest(password)===await digest(env.ADMIN_PASSWORD))user={username,name:'管理员',warehouse:'',role:'admin',version:1};
  else if(username!=='admin'){const row=await env.DB.prepare('SELECT * FROM warehouse_users WHERE username=?').bind(username).first<UserRow>();if(row?.enabled&&await passwordHash(password,row.salt)===row.hash)user={username,name:row.name,warehouse:row.warehouse,role:'worker',version:row.version};}
  if(!user)fail(401,'账号或密码不正确');
  const data=btoa(encodeURIComponent(JSON.stringify({username:user.username,version:user.version,adminHash:user.role==='admin'?await digest(env.ADMIN_PASSWORD):undefined,exp:Date.now()+28800000})));
  await env.DB.prepare('DELETE FROM login_attempts WHERE expires<?').bind(Date.now()).run();
  return json({user},200,{'Set-Cookie':cookie(request,`${data}.${await hmac(data,env.SESSION_SECRET)}`)});
 }
 const user=await currentUser(request,env);if(!user)fail(401,env.WAREHOUSE_OPEN_LINK?'请打开有效的共享订单链接。':'请先登录');
 if(path==='/api/session'&&request.method==='GET')return json({user});
 if(path==='/api/logout'&&request.method==='POST')return json({ok:true},200,{'Set-Cookie':cookie(request,'',0)});
 if (path === '/api/inventory') {
  if (request.method === 'GET') return json(await readInventory(env.DB));
  if (request.method === 'POST') return json(await mutateInventory(env.DB, user.username, await body(request)));
 }
 if (path === '/api/last-worksheet') {
  if (request.method === 'GET') return json({ worksheet: await readLastWorksheet(env.DB, () => readHistory(env)) });
  if (request.method === 'POST') return json(await saveLastWorksheet(env.DB, await body(request)));
 }
 if (path === '/api/order-history') {
  if (request.method === 'GET') {
   const revision = url.searchParams.get('revision');
   if (revision !== null) {
    const meta = await env.DB.prepare('SELECT revision FROM warehouse_meta WHERE id=1').first<{ revision: number }>();
    if (revision === String(meta?.revision)) return json({ unchanged: true });
   }
   return json({ state: await readHistory(env) });
  }
  if (request.method === 'POST') return saveHistory(request, env, user);
 }
 return json({error:'接口不存在'},404);
}
export default {async fetch(request:Request,env:Env){
 const url=new URL(request.url);
 if(url.protocol==='http:'&&!['localhost','127.0.0.1'].includes(url.hostname)){url.protocol='https:';return Response.redirect(url.toString(),308);}
 if (env.WAREHOUSE_OPEN_LINK && (url.pathname === '/' || url.pathname.startsWith('/open/'))) {
  const match = /^\/open\/([a-zA-Z0-9_-]{43})(\/manifest\.webmanifest|\/)?$/.exec(url.pathname);
  const access = match && linkUser(match[1], env);
  const privateHeaders = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow' };
  if (access && !match[2]) {
   return new Response(null, { status: 308, headers: { ...privateHeaders, Location: url.pathname + '/' } });
  }
  if (access && match[2] === '/manifest.webmanifest') {
   const manifestUrl = new URL('/manifest.webmanifest', url);
   const manifest = await (await env.ASSETS.fetch(manifestUrl)).json() as Record<string, unknown>;
   const name = '订单工作台';
   return json({ ...manifest, id: '/warehouse-manager', name, short_name: name, start_url: `/open/${match[1]}/` }, 200, { ...privateHeaders, 'Content-Type': 'application/manifest+json' });
  }
  const page = await env.ASSETS.fetch(new URL('/', url));
  const response = new Response(page.body, page);
  for (const [key, value] of Object.entries(privateHeaders)) response.headers.set(key, value);
  response.headers.delete('etag');
  return new HTMLRewriter().on('head', { element(element) { element.append('<meta name="warehouse-link-access" content="1">', { html: true }); } })
   .on('link[rel="manifest"]', { element(element) { if (access) element.setAttribute('href', './manifest.webmanifest'); else element.remove(); } })
   .transform(response);
 }
 if(!url.pathname.startsWith('/api/'))return env.ASSETS.fetch(request);
 try{return await api(request,env);}catch(e){return json({error:e instanceof HttpError?e.message:'服务暂时无法保存，请稍后刷新确认'},e instanceof HttpError?e.status:500);}
}};
