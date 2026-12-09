// PICH CAFE worker
// 1. Sends each order to your Telegram chat.
// 2. Keeps customer accounts (name, phone, address) in Cloudflare KV.
//
// Settings (worker > Settings > Variables and Secrets):
//   BOT_TOKEN       the token from @BotFather (add it as a Secret)
//   CHAT_ID         your Telegram chat ID (a number)
//   ALLOWED_ORIGIN  your website address exactly, for example https://yourshop.com (no slash at the end)
//   OWNER_PASSWORD  a password only you know, used to edit menu photos (add it as a Secret)
// Binding (worker > Settings > Bindings > Add > KV namespace):
//   USERS           a KV namespace you create, for example pich-cafe-users
//
// Without the USERS binding, orders still work and accounts are switched off.

const enc = new TextEncoder();
const SESSION_DAYS = 30;
const MAX_FAILS = 5;
const FAIL_WINDOW = 900; // seconds a customer must wait after too many wrong passwords

function toHex(buf) {
  return Array.from(new Uint8Array(buf)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
}
function fromHex(h) {
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.substr(i * 2, 2), 16);
  return out;
}
function randomHex(bytes) {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return toHex(a);
}
async function hashPassword(password, saltHex) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: fromHex(saltHex), iterations: 100000 }, key, 256);
  return toHex(bits);
}
function same(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
// +855 12 345 678, 012 345 678 and 012345678 all become 012345678
function cleanPhone(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.startsWith('855')) d = '0' + d.slice(3);
  return d;
}
function profileOf(u) {
  return { name: u.name, phone: u.phone, address: u.address || '' };
}
async function sha256(text) {
  return toHex(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}

async function accounts(request, env, path, reply) {
  if (!env.USERS) return reply({ error: 'no_storage' }, 503);
  const method = request.method;

  async function readBody() {
    try {
      const b = await request.json();
      return b && typeof b === 'object' ? b : {};
    } catch (e) {
      return null;
    }
  }
  async function session() {
    const h = request.headers.get('Authorization') || '';
    const token = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
    if (!/^[0-9a-f]{64}$/.test(token)) return { token: '', phone: null };
    return { token: token, phone: await env.USERS.get('sess:' + token) };
  }
  async function startSession(phone) {
    const token = randomHex(32);
    await env.USERS.put('sess:' + token, phone, { expirationTtl: SESSION_DAYS * 86400 });
    return token;
  }
  async function loadUser(phone) {
    const raw = await env.USERS.get('user:' + phone);
    return raw ? JSON.parse(raw) : null;
  }

  // Menu photos are public: every customer loads them
  if (path === '/photos' && method === 'GET') {
    const raw = await env.USERS.get('photos');
    return reply({ photos: raw ? JSON.parse(raw) : {} });
  }

  if (path === '/me' && method === 'GET') {
    const s = await session();
    const user = s.phone ? await loadUser(s.phone) : null;
    if (!user) return reply({ error: 'unauthorized' }, 401);
    return reply({ profile: profileOf(user) });
  }
  if (method !== 'POST') return reply({ error: 'method' }, 405);

  const b = await readBody();
  if (b === null) return reply({ error: 'bad_request' }, 400);

  // Owner: sign in with OWNER_PASSWORD, then add or remove menu photos
  if (path === '/owner/login') {
    if (!env.OWNER_PASSWORD) return reply({ error: 'no_owner' }, 503);
    const failKey = 'fail:owner';
    const fails = parseInt((await env.USERS.get(failKey)) || '0', 10) || 0;
    if (fails >= MAX_FAILS) return reply({ error: 'too_many' }, 429);
    const given = await sha256(String(b.password || '').slice(0, 200));
    const real = await sha256(String(env.OWNER_PASSWORD));
    if (!same(given, real)) {
      await env.USERS.put(failKey, String(fails + 1), { expirationTtl: FAIL_WINDOW });
      return reply({ error: 'bad_login' }, 401);
    }
    if (fails) await env.USERS.delete(failKey);
    const ownerToken = randomHex(32);
    await env.USERS.put('owner:' + ownerToken, '1', { expirationTtl: 12 * 3600 });
    return reply({ token: ownerToken });
  }

  if (path === '/photo') {
    const h = request.headers.get('Authorization') || '';
    const t = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
    if (!/^[0-9a-f]{64}$/.test(t) || !(await env.USERS.get('owner:' + t))) return reply({ error: 'unauthorized' }, 401);
    const id = String(b.id || '');
    const data = String(b.data || '');
    if (!/^[a-z]\d{1,3}$/.test(id)) return reply({ error: 'bad_id' }, 400);
    if (data && (data.length > 200000 || !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+\/=]+$/.test(data))) {
      return reply({ error: 'bad_photo' }, 400);
    }
    const raw = await env.USERS.get('photos');
    const photos = raw ? JSON.parse(raw) : {};
    if (data) photos[id] = data; else delete photos[id];
    await env.USERS.put('photos', JSON.stringify(photos));
    return reply({ ok: true });
  }

  if (path === '/register') {
    const phone = cleanPhone(b.phone);
    const name = String(b.name || '').trim();
    const address = String(b.address || '').trim();
    const password = String(b.password || '');
    if (phone.length < 7 || phone.length > 15) return reply({ error: 'bad_phone' }, 400);
    if (name.length < 2 || name.length > 60) return reply({ error: 'bad_name' }, 400);
    if (address.length > 200) return reply({ error: 'bad_address' }, 400);
    if (password.length < 6 || password.length > 100) return reply({ error: 'weak_password' }, 400);
    if (await env.USERS.get('user:' + phone)) return reply({ error: 'phone_exists' }, 409);
    const salt = randomHex(16);
    const user = { name: name, phone: phone, address: address, salt: salt, hash: await hashPassword(password, salt), created: Date.now() };
    await env.USERS.put('user:' + phone, JSON.stringify(user));
    return reply({ token: await startSession(phone), profile: profileOf(user) });
  }

  if (path === '/login') {
    const phone = cleanPhone(b.phone);
    const password = String(b.password || '').slice(0, 100);
    const failKey = 'fail:' + phone;
    const fails = parseInt((await env.USERS.get(failKey)) || '0', 10) || 0;
    if (fails >= MAX_FAILS) return reply({ error: 'too_many' }, 429);
    const user = await loadUser(phone);
    // Hash even when the phone is unknown, so the reply takes the same time
    const hash = await hashPassword(password, user ? user.salt : '00'.repeat(16));
    if (!user || !same(hash, user.hash)) {
      await env.USERS.put(failKey, String(fails + 1), { expirationTtl: FAIL_WINDOW });
      return reply({ error: 'bad_login' }, 401);
    }
    if (fails) await env.USERS.delete(failKey);
    return reply({ token: await startSession(phone), profile: profileOf(user) });
  }

  if (path === '/profile') {
    const s = await session();
    const user = s.phone ? await loadUser(s.phone) : null;
    if (!user) return reply({ error: 'unauthorized' }, 401);
    const name = String(b.name == null ? user.name : b.name).trim();
    const address = String(b.address == null ? (user.address || '') : b.address).trim();
    if (name.length < 2 || name.length > 60) return reply({ error: 'bad_name' }, 400);
    if (address.length > 200) return reply({ error: 'bad_address' }, 400);
    user.name = name;
    user.address = address;
    await env.USERS.put('user:' + user.phone, JSON.stringify(user));
    return reply({ profile: profileOf(user) });
  }

  if (path === '/logout') {
    const s = await session();
    if (s.token) await env.USERS.delete('sess:' + s.token);
    return reply({ ok: true });
  }

  return reply({ error: 'not_found' }, 404);
}

async function order(request, env, cors) {
  let text = '';
  try {
    const body = await request.json();
    text = String(body.text || '').trim();
  } catch (e) {
    return new Response('Bad request', { status: 400, headers: cors });
  }

  // Only accept messages that look like an order, and keep them short.
  if (!text.startsWith('PICH CAFE order') || text.length > 1500) {
    return new Response('Bad request', { status: 400, headers: cors });
  }

  const telegram = await fetch('https://api.telegram.org/bot' + env.BOT_TOKEN + '/sendMessage', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: env.CHAT_ID, text: text }),
  });

  if (!telegram.ok) {
    return new Response('Telegram error', { status: 502, headers: cors });
  }
  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: Object.assign({ 'Content-Type': 'application/json' }, cors),
  });
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const cors = {
      'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Vary': 'Origin',
    };
    const reply = function (obj, status) {
      return new Response(JSON.stringify(obj), {
        status: status || 200,
        headers: Object.assign({ 'Content-Type': 'application/json' }, cors),
      });
    };

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }
    if (origin !== env.ALLOWED_ORIGIN) {
      return new Response('Forbidden', { status: 403, headers: cors });
    }

    const path = new URL(request.url).pathname;
    if (['/register', '/login', '/me', '/profile', '/logout', '/owner/login', '/photos', '/photo'].indexOf(path) !== -1) {
      return accounts(request, env, path, reply);
    }
    if (request.method !== 'POST') {
      return new Response('Method not allowed', { status: 405, headers: cors });
    }
    return order(request, env, cors);
  },
};
