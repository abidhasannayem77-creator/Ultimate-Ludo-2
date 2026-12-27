const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const R = require('./rules');
const DB = process.env.DB_FILE || path.join(__dirname, 'stats.json');
const CHAT = ['Good luck!', 'Nice move!', 'Oops!', 'Hurry up!', 'Well played!'];
let stats = {};
try { stats = JSON.parse(fs.readFileSync(DB)); } catch {}
const rooms = new Map();
const CROSS = [0, 2, 1, 3];   // the second player sits diagonally opposite the first

const code = () => { let c; do c = crypto.randomBytes(3).toString('hex').toUpperCase(); while (rooms.has(c)); return c; };
const view = (r, me) => ({
  code: r.code, started: !!r.game, game: r.game, chat: r.chat, me: me.seat, host: r.players[0] === me, quick: r.quick,
  players: r.players.map(p => ({ seat: p.seat, name: p.name, online: !!p.res }))
});
function send(r) {
  r.touched = Date.now();
  for (const p of r.players) if (p.res) p.res.write(`data: ${JSON.stringify(view(r, p))}\n\n`);
}
const current = r => r.players.find(p => p.seat === r.game.turn);
function arm(r) {
  clearTimeout(r.timer);
  if (!r.game || r.game.over) return;
  r.timer = setTimeout(() => {          // idle or disconnected player: server plays for them
    const g = r.game;
    if (g.roll === null) R.roll(g, crypto.randomInt(1, 7)); else R.move(g, g.moves[0]);
    finish(r); arm(r); send(r);
  }, current(r).res ? 30000 : 8000);
}
function finish(r) {
  if (!r.game.over || r.saved) return;
  r.saved = true;
  r.game.done.forEach((seat, place) => {
    const p = r.players.find(x => x.seat === seat);
    const s = (stats[p.key] ||= { name: p.name, played: 0, wins: 0 });
    s.name = p.name; s.played++; if (!place) s.wins++;
  });
  fs.writeFile(DB, JSON.stringify(stats), e => e && console.error(e));
}
function start(r) {
  r.players.forEach((p, i) => (p.seat = CROSS[i]));
  const seats = r.players.map(p => p.seat).sort();
  r.game = R.newGame(seats); r.saved = false; arm(r);
}
function join(r, id, name) {
  let p = r.players.find(x => x.id === id);
  if (p) return p;
  if (r.game || r.players.length >= 4) return null;
  const key = crypto.createHash('sha256').update(id).digest('hex');
  p = { id, key, name, seat: CROSS.find(s => !r.players.some(x => x.seat === s)), res: null, last: 0 };
  r.players.push(p);
  return p;
}

function act(body) {
  const { type, id } = body;
  const name = String(body.name || 'Player').replace(/[<>&"']/g, '').trim().slice(0, 12) || 'Player';
  if (typeof id !== 'string' || id.length < 16 || id.length > 64) return { error: 'Bad player id.' };
  if (type === 'create' || type === 'quick') {
    let r = type === 'quick' && [...rooms.values()].find(x => x.quick && !x.game && x.players.length < 4);
    if (!r) { r = { code: code(), players: [], chat: [], quick: type === 'quick' }; rooms.set(r.code, r); }
    join(r, id, name);
    if (r.quick && r.players.length === 4) start(r);
    send(r);
    return { code: r.code };
  }
  const r = rooms.get(String(body.code || '').toUpperCase());
  if (!r) return { error: 'No room with that code.' };
  if (type === 'join') {
    if (!join(r, id, name)) return { error: 'That room is full or already playing.' };
    send(r);
    return { code: r.code };
  }
  const p = r.players.find(x => x.id === id);
  if (!p) return { error: 'You are not in this room.' };
  if (type === 'start') {
    if (r.game && !r.game.over) return { error: 'Game already running.' };
    if (r.players[0] !== p && !r.quick) return { error: 'Only the host can start.' };
    if (r.players.length < 2) return { error: 'Waiting for another player.' };
    start(r);
  } else if (type === 'chat') {
    if (!CHAT[body.n] || Date.now() - p.last < 1500) return { error: 'Wait a moment.' };
    p.last = Date.now();
    r.chat = [...r.chat.slice(-3), `${p.name}: ${CHAT[body.n]}`];
  } else if (type === 'roll' || type === 'move') {
    if (!r.game || r.game.turn !== p.seat) return { error: 'Not your turn.' };
    const ok = type === 'roll' ? R.roll(r.game, crypto.randomInt(1, 7)) : R.move(r.game, body.token);
    if (!ok) return { error: 'That move is not allowed.' };
    finish(r); arm(r);
  } else return { error: 'Unknown action.' };
  send(r);
  return { code: r.code };
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  res.setHeader('Access-Control-Allow-Origin', '*');   // the Android app calls the server from its own origin (no cookies used)
  const json = (o, s = 200) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  const GOOGLE = process.env.GOOGLE_CLIENT_ID || '';
  if (url.pathname === '/config') return json({ google: GOOGLE });
  if (req.method === 'POST' && url.pathname === '/auth') {
    let raw = '';
    req.on('data', d => { raw += d; if (raw.length > 5000) req.destroy(); });
    req.on('end', async () => {
      try {      // Google checks the signature and expiry; we check the token was issued for this game
        const token = encodeURIComponent(JSON.parse(raw).credential);
        const info = await (await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + token)).json();
        if (!GOOGLE || info.aud !== GOOGLE || !info.sub) return json({ error: 'Sign-in rejected.' }, 401);
        json({ sub: info.sub, name: info.name, email: info.email, picture: info.picture });
      } catch { json({ error: 'Sign-in failed.' }, 400); }
    });
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api') {
    let raw = '';
    req.on('data', d => { raw += d; if (raw.length > 1000) req.destroy(); });
    req.on('end', () => {
      try { const out = act(JSON.parse(raw)); json(out, out.error ? 400 : 200); }
      catch { json({ error: 'Bad request.' }, 400); }
    });
  } else if (url.pathname === '/events') {
    const r = rooms.get(url.searchParams.get('code'));
    const p = r && r.players.find(x => x.id === url.searchParams.get('id'));
    if (!p) return json({ error: 'Room not found.' }, 404);
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
    p.res = res; arm(r); send(r);
    const ping = setInterval(() => res.write(': ping\n\n'), 20000);
    req.on('close', () => { clearInterval(ping); if (p.res === res) { p.res = null; arm(r); send(r); } });
  } else if (url.pathname === '/leaderboard') {
    json(Object.values(stats).sort((a, b) => b.wins - a.wins).slice(0, 20));
  } else if (['/manifest.json', '/icon-192.png', '/icon-512.png'].includes(url.pathname)) {
    res.writeHead(200, { 'Content-Type': url.pathname.endsWith('png') ? 'image/png' : 'application/manifest+json' });
    fs.createReadStream(path.join(__dirname, url.pathname.slice(1))).on('error', () => res.end()).pipe(res);
  } else if (url.pathname === '/sw.js') {
    res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-cache' });
    res.end(`const C='ludo-2',FILES=['/','/manifest.json','/icon-192.png','/icon-512.png'];
self.addEventListener('install',e=>{self.skipWaiting();e.waitUntil(caches.open(C).then(x=>Promise.all(FILES.map(f=>x.add(f).catch(()=>{})))))});
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('fetch',e=>{const u=new URL(e.request.url);if(e.request.method!=='GET'||u.origin!==location.origin||!FILES.includes(u.pathname))return;
 const net=fetch(e.request).then(async r=>{if(!r.ok)throw r;await(await caches.open(C)).put(u.pathname,r.clone());return r});
 e.waitUntil(net.catch(()=>{}));
 e.respondWith(caches.match(u.pathname).then(saved=>{if(!saved)return net.catch(x=>x instanceof Response?x:Response.error());
  return Promise.race([net,new Promise((_,no)=>setTimeout(no,4000))]).catch(()=>saved)}))});`);
  } else if (url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    fs.readFile(path.join(__dirname, 'index.html'), 'utf8', (e, page) =>
      res.end(e ? 'Game file missing.' : page.replace('<title>', () => '<link rel="manifest" href="/manifest.json"><link rel="icon" href="/icon-192.png"><link rel="apple-touch-icon" href="/icon-192.png"><meta name="theme-color" content="#0a3fa8"><title>')));
  } else json({ error: 'Not found.' }, 404);
});
setInterval(() => {          // drop abandoned rooms
  for (const [c, r] of rooms) if (!r.players.some(p => p.res) && Date.now() - r.touched > 600000) { clearTimeout(r.timer); rooms.delete(c); }
}, 60000).unref();
// Render's proxy reuses connections; Node must keep them open longer than the proxy, or some requests get a 502
server.keepAliveTimeout = 120000;
server.headersTimeout = 121000;
server.listen(process.env.PORT || 3000, () => console.log('Ludo server on port ' + (process.env.PORT || 3000)));
