


// UNIV Labs order service: Cloudflare Worker + D1, one file, no build step.

// SAFE DEFAULTS: test mode, public endpoints off, live payments off, labels off.

const CONFIG = {

// PLACEHOLDER: Shippo's public sample address. Replace with your real warehouse address.

shipFrom: { name: 'UNIV Labs', street1: '43 Glenview Ave.', city: 'Northport', state: 'NY', zip: '11768', country: 'US' },

// PLACEHOLDER package, inches and ounces. Replace when packaging is final.

parcel: { l: 6, w: 4, h: 2, baseOz: 4, perItemOz: 1 },

maxRates: 6,

};

const IMG = 'https://zgnpmogdjnnhpwewavnr.supabase.co/storage/v1/object/public/project-images/211daa90-3773-4f86-b878-0c035c9f67e8/';

const P = (name, img, size, price) => ({ name: name, img: img, sizes: { [size]: price } });

// Keep these prices identical to the website. Coming-soon items are left out on purpose.

const PRODUCTS = {

'uv-3rt': P('UV-3RT', 'attach-1794971089166-4d14cd99.png', '10mg', 64.99),

'uv-2-tz': P('UV-2 TZ', 'attach-1794971089030-190177d4.png', '10mg', 42.99),

'bpc-157': P('BPC-157', 'attach-1794938275612-cb6c66c4.png', '10mg', 39.99),

'ghk-cu': P('GHK-Cu', 'attach-1794971089111-3a224d78.png', '50mg', 29.99),

'klow': P('KLOW', 'attach-1795992351107-cd83fd43.png', '80mg', 93.99),

'nad-plus': P('NAD+', 'attach-1794971089071-b23fb1d0.png', '500mg', 58.99),

'cjc-ipamorelin': P('CJC-1295 + Ipamorelin', 'attach-1794938273987-94a6073b.png', '10mg', 54.99),

'tb-500': P('TB-500', 'attach-1794938275212-af16aa45.png', '10mg', 39.99),

'mots-c': P('MOTS-c', 'attach-1794938275646-d64067c5.png', '10mg', 36.99),

'melanotan-ii': P('Melanotan II', 'attach-1794938276040-9680ed52.png', '10mg', 35.99),

'glutathione': P('Glutathione', 'attach-1794971089160-cdb7e15f.png', '1500mg', 56.99),

'adamax': P('Adamax', 'attach-1794938275575-14aa6e4c.png', '10mg', 53.99),

'selank': P('Selank', 'attach-1794938275485-55e169a5.png', '10mg', 29.99),

'univ-h2o': P('UNIV H2O', 'attach-1794968358748-c31f91f8.png', '10ml', 14.99),

};

// ---------- small helpers ----------

class HttpError extends Error {

constructor(status, message) {

super(message);

this.status = status;

}

}

const json = (data, status = 200, headers = {}) =>

new Response(JSON.stringify(data), { status: status, headers: Object.assign({ 'Content-Type': 'application/json' }, headers) });

const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

const flag = (env, name) => String(env[name] === undefined ? '' : env[name]).trim().toLowerCase() === 'true';

const isLive = (env) => false; // Test-only build; live mode intentionally disabled.

const corsHeaders = (env) => ({

'Access-Control-Allow-Origin': env.SITE_ORIGIN || '',

'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',

'Access-Control-Allow-Headers': 'Content-Type',

Vary: 'Origin',

});

const esc = (s) =>

String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const usd = (c) => (c < 0 ? '-' : '') + '$' + (Math.abs(c) / 100).toFixed(2);

const now = () => new Date().toISOString();

const rand = () => crypto.randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase();

const label = (o) => '#' + (o.is_test ? 'T' : '') + String(o.order_seq).padStart(4, '0');

const validEmail = (v) => {

const s = String(v === undefined || v === null ? '' : v);

return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) && s.length <= 120;

};

function safeEqual(a, b) {

const x = new TextEncoder().encode(a);

const y = new TextEncoder().encode(b);

if (x.length !== y.length) return false;

let d = 0;

for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];

return d === 0;

}

function getPath(obj, path) {

return String(path).split('.').reduce((v, k) => (v === null || v === undefined ? undefined : v[k]), obj);

}

// ---------- database helpers ----------

const run = (env, sql, ...args) => env.DB.prepare(sql).bind(...args).run();

const first = (env, sql, ...args) => env.DB.prepare(sql).bind(...args).first();

const all = (env, sql, ...args) => env.DB.prepare(sql).bind(...args).all();

const getOrder = (env, ref) => first(env, 'SELECT * FROM orders WHERE reference = ?', ref);

async function claim(env, sql, ref) {

const r = await run(env, sql, ref);

return r.meta.changes === 1;

}

async function note(env, ref, kind, detail) {

try {

await run(env, 'INSERT INTO events (reference, at, kind, detail) VALUES (?, ?, ?, ?)', ref, now(), kind, String(detail).slice(0, 500));

} catch (e) {

// the log is best effort

}

}

function insertOrder(env, o) {

return run(

env,

'INSERT INTO orders (reference, is_test, status, email, ship_to, items, subtotal_cents, shipping_cents, charge_usd, rate_service, rate_token, label_status, verified_by, brokkr_order_id, checkout_url, created_at, paid_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',

o.reference, o.is_test, o.status, o.email, JSON.stringify(o.ship_to), JSON.stringify(o.items),

o.subtotal_cents, o.shipping_cents, o.charge_usd, o.rate_service || null, o.rate_token || null,

o.label_status || null, o.verified_by || null, o.brokkr_order_id || null, o.checkout_url || null, now(), o.paid_at || null

);

}

// ---------- pricing: the browser is never trusted ----------

function priceCart(env, items) {

if (!Array.isArray(items) || items.length === 0 || items.length > 20) throw new HttpError(400, 'Your cart is empty or too large.');

const pct = Math.max(0, Math.min(100, Number(env.SALE_PERCENT || 0)));

let cents = 0;

let count = 0;

const lines = [];

for (const it of items) {

const known = it && own(PRODUCTS, it.productId);

const p = known ? PRODUCTS[it.productId] : null;

const list = p && own(p.sizes, it.size) ? p.sizes[it.size] : undefined;

const qty = Number(it && it.qty);

if (!list || !Number.isInteger(qty) || qty < 1 || qty > 99) throw new HttpError(400, 'An item in your cart is not available.');

const unit = Math.round(list * (1 - pct / 100) * 100);

cents += unit * qty;

count += qty;

lines.push({ productId: it.productId, name: p.name, size: it.size, qty: qty, unitCents: unit, listCents: Math.round(list * 100), image: IMG + p.img });

}

return { cents: cents, count: count, lines: lines };

}

function cleanAddress(a) {

const f = (k, max) => {

const v = String((a && a[k]) === undefined || (a && a[k]) === null ? '' : a[k]).trim();

if (!v || v.length > max) throw new HttpError(400, 'Please complete the shipping address.');

return v;

};

return { name: f('name', 80), street1: f('street1', 120), city: f('city', 60), state: f('state', 30), zip: f('zip', 12), country: 'US' };

}

// ---------- Shippo (addresses, rates and, only when switched on, labels) ----------

const shippo = (env, path, body) =>

fetch('https://api.goshippo.com' + path, {

method: body ? 'POST' : 'GET',

headers: { Authorization: 'ShippoToken ' + env.SHIPPO_API_KEY, 'Content-Type': 'application/json' },

body: body ? JSON.stringify(body) : undefined,

});

async function checkAddress(env, a) {

const r = await shippo(env, '/addresses/', Object.assign({}, a, { validate: true }));

if (!r.ok) throw new HttpError(502, 'We could not check the address right now.');

const d = await r.json();

const same = (x, y) => String(x === undefined || x === null ? '' : x).trim().toLowerCase() === String(y === undefined || y === null ? '' : y).trim().toLowerCase();

const changed = d.street1 && !(same(d.street1, a.street1) && same(d.city, a.city) && same(d.state, a.state) && String(d.zip).slice(0, 5) === a.zip.slice(0, 5));

const vr = d.validation_results || {};

return {

valid: vr.is_valid === true,

messages: (vr.messages || []).map((m) => m.text).filter(Boolean),

suggestion: changed ? { street1: d.street1, city: d.city, state: d.state, zip: d.zip } : null,

};

}

async function getRates(env, addressTo, count) {

const w = CONFIG.parcel.baseOz + CONFIG.parcel.perItemOz * count;

const parcel = {

length: String(CONFIG.parcel.l), width: String(CONFIG.parcel.w), height: String(CONFIG.parcel.h),

distance_unit: 'in', weight: String(w), mass_unit: 'oz',

};

const r = await shippo(env, '/shipments/', { address_from: CONFIG.shipFrom, address_to: addressTo, parcels: [parcel], async: false });

if (!r.ok) throw new HttpError(502, 'We could not load shipping options right now.');

const d = await r.json();

const rates = (d.rates || [])

.filter((x) => /UPS/i.test(x.provider) && Number(x.amount) > 0 && x.servicelevel && x.servicelevel.token)

.map((x) => ({ id: x.object_id, service: x.provider + ' ' + x.servicelevel.name, token: x.servicelevel.token, amount: Number(x.amount), days: x.estimated_days || null, terms: x.duration_terms || '' }))

.sort((p, q) => p.amount - q.amount)

.slice(0, CONFIG.maxRates);

if (!rates.length) throw new HttpError(422, 'No UPS shipping options are available for this address.');

return rates;

}

async function createLabel(env, o) {

if (!String(env.SHIPPO_API_KEY || '').startsWith('shippo_live_')) throw new Error('Label purchases need a live Shippo key.');

const addr = JSON.parse(o.ship_to);

const count = JSON.parse(o.items).reduce((n, l) => n + l.qty, 0);

const rates = await getRates(env, Object.assign({}, addr, { email: o.email }), count);

const rate = rates.find((x) => x.token === o.rate_token);

if (!rate) throw new Error('The shipping service chosen at checkout is no longer offered.');

const r = await shippo(env, '/transactions/', { rate: rate.id, label_file_type: 'PDF', async: false });

const d = await r.json().catch(() => ({}));

if (!r.ok || d.status !== 'SUCCESS') throw new Error('Shippo: ' + JSON.stringify(d.messages || d).slice(0, 300));

return { tracking_number: d.tracking_number, tracking_url: d.tracking_url_provider, label_url: d.label_url };

}

// ---------- BrokkRPay: only the lookup and link calls your website already uses ----------

const brokkr = (env, path, init) =>

fetch('https://api.brokkrpay.com' + path, Object.assign({}, init || {}, {

headers: { Authorization: 'Bearer ' + env.BROKKRPAY_API_KEY, 'Content-Type': 'application/json' },

}));

async function lookupPayment(env, reference) {

const r = await brokkr(env, '/api/orders?reference=' + encodeURIComponent(reference));

if (!r.ok) throw new Error('BrokkRPay lookup failed: HTTP ' + r.status);

const data = await r.json().catch(() => null);

if (data && Array.isArray(data.orders)) return data.orders;

return Array.isArray(data) ? data : [];

}

const stateOf = (o) => {

const v = o ? (o.state !== undefined ? o.state : o.status) : '';

return String(v === undefined || v === null ? '' : v).toUpperCase();

};

const idOf = (o) => {

const v = o && (o.orderId !== undefined ? o.orderId : o.id);

return typeof v === 'string' && v ? v : null;

};

// Exact amount and currency. Field names come from your settings: they are never guessed.

function verifyPaid(env, order, expectedUsd) {

const af = String(env.PAID_AMOUNT_FIELD || '').trim();

const cf = String(env.PAID_CURRENCY_FIELD || '').trim();

if (!af || !cf) return { ok: false, note: 'PAID_AMOUNT_FIELD and PAID_CURRENCY_FIELD are not set, so the paid amount cannot be verified.' };

const rawAmount = getPath(order, af);

const rawCurrency = getPath(order, cf);

if (rawAmount === undefined || rawAmount === null || rawCurrency === undefined || rawCurrency === null) {

return { ok: false, note: 'BrokkRPay did not return the fields "' + af + '" and "' + cf + '".' };

}

let amount = Number(rawAmount);

if (!Number.isFinite(amount)) return { ok: false, note: 'The paid amount from BrokkRPay is not a number.' };

if (String(env.PAID_AMOUNT_UNIT || 'dollars').trim().toLowerCase() === 'cents') amount = amount / 100;

const currency = String(rawCurrency).trim().toUpperCase();

if (Math.abs(amount - expectedUsd) > 0.0001) return { ok: false, note: 'Paid ' + amount + ' but the order total is ' + expectedUsd + '.' };

if (currency !== 'USD') return { ok: false, note: 'Paid in ' + currency + ', not USD.' };

return { ok: true, amount: amount, currency: currency };

}

// ---------- email (Resend) ----------



async function sendMail(env, m) {
  if (!flag(env, 'EMAILS_ENABLED') || !env.TEST_EMAIL || m.to.toLowerCase() !== env.TEST_EMAIL.toLowerCase()) throw new Error('Only the configured test email is permitted.');
  const payload = {from: env.FROM_EMAIL, to: [m.to], reply_to: env.REPLY_TO, subject: m.subject, html: m.html, text: m.text};
  if (m.html && /^TEST\b/i.test(m.subject)) {
    const logo = '<div style="background-color:#0A0A0A;text-align:center;padding:24px;"><img src="cid:univ-logo" width="160" alt="UNIV Labs" style="display:block;margin:auto;width:160px;height:auto;"></div>';

payload.html = '<html><head><meta name="color-scheme" content="dark"><meta name="supported-color-schemes" content="dark"></head><body style="margin:0;padding:0;background-color:#0A0A0A;"><table width="100%" cellspacing="0" cellpadding="0" bgcolor="#0A0A0A"><tr><td>' + logo + m.html + '</td></tr></table></body></html>';
    payload.attachments = [{filename:'univ-logo.png',content_id:'univ-logo',content:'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+WhraxsnusXEX/+dMYa2tja0t7dj2bJlGBkZQW9vL3p6epDJZCClrMr+wVGYpomBgYE3Dx48eBhAzm87isgiiCIwagKCKHptCABxAO0A5l100UUbr7vuut9KpVJnSSmFL3wTXkPMV7nA/zEATCnFPM9jjuMwwzBYe3s7nz9/PluwYAE6OzthWVbhDmCKEcXa883n8+jv70dPTw96e3vV4OCgdF1XWZalhBDBoCnlv075dqtJ3l/53q83Ojq6//777/+7l1566QUAJwEM+ULskRdMECTABFHOtcEAmACSANoAzBFCzF+3bt1yKWVSKWUopYyAwDKlFAfAlVLCf1hSSgtAXCmVcBynJZ/PJw3DaFu5cuW8Sy65pOvqq6+es3jxYiORSLCgN1vVkwl4vNlsVh05csR59NFHhx599NGeEydO9AMYjsViadM0M4yxLIAc59xmjDmMMZcx5gGQjDEJQGnh9f/mcs4zb7zxxmHP83oBDAIYBpAB4ICmoQmCBJggKrg+OADL94ST/iMOIOaLMw94ywKFZR3T/3vCf6QAtABo6+zsXPD2t7995Q033LD63HPPndfZ2RlnjI0Lgqr5STE2Nq3d19eX27lzZ8+TTz558Mknnzx48uTJHl88RwGkAWT9h+2Lqet7tB4K08vSfz7ve7sZ/xGcgibxJQgSYIIoG+4/tLCaviCb/nMi8HvMF2ctukkArW1tbfNvvPHGs9/1rnedf+65566aN29emxACruvO+MYFhmHAMAw4joNTp04N79mz583HHnvstXvvvfeN0dHRnoAQazHO+WLr+sLrBX7XIq2FWgs0QRAkwARRkQAj5OEaASG2AqLbokUXQOdVV121+sYbb7xo48aN53V1dS2xLIvpfNvp8nYrEeNcLqd6enq6d+7c+cpDDz20+9FHH33Ldd2TRcTYDnnHQQ8ZJMAEQQJMEJVcGyzgAYuAtxsLia5+dFx77bWrr7766os2bdq0acGCBUsTiYQhpYTrunUpupEnzhgMw4AQAplMxunp6Tn68ssvv3Lffffteuihh94C0B8Q4rBn7ODMKWpaAyYIEmCCmPRaYIFHUHRNX3TjIdFt37hx47Lrrrvu/He/+91bFy1atLq1tTWplNI5sY3dKIzBNE0wxpBOp+39+/e/8fzzz++85557Xt65c+cRAAMBIc74YqyFOCjG4fKUJMgEDTrUBARdA5GiWyyYKgmgfd26dYtvueWWDZdffvnG5cuXr21ra2tjjNXFum6t4JzDsix4nofh4eGRI0eOvPHkk0/u3L59+yv79u07ikLwVlCMg16xW0SMSYgJEmCCmIWeLjB+ijkoujFfbLWn29re3j7/U5/61PnveMc7Nq1du/a8jo6OLs75tIuuTifSOcLhcpPTgRACpmnCdV309/f379mz5+UHH3xwx/3337/Xj6QeQWHNWEdF5yPEWJJnTNBgRBCzS3iDnq6eYg4HU7UAaJ07d27XBz/4wXPe8573bDzvvPMunDdv3qJYLFZxucZqiK5t28jlcshms2CMIR6PIx6Pw7KsGRFjwzBgmibS6bQaGBg4/vrrr++5//77n7/33nv3DQ0N9eJ08FY4RSk4Re2REBMkwATRvJ4uC3i6IuDpJnxvV+frzn3/+9+/+sYbb1y/ZcuWS+bOnbukpaVFuK6LapehLEV4pZRwHAeZTAa5XA62bY+VlNSizDmHaZpIJBJIJBJjYjydQhwM3spms96pU6eOPP300zu3b9++8/HHHz+EQvBWUIyDwVtewDNWOB09TYJMkAATRIP166goZu3pBkVXe7tzr7jiiuUf/OAHN1566aUblixZsrKtrS3heR5c1x2b7i1nd6Byj4PVqrToZrNZZDKZMdFljCEWi40JLWMMmUxm7H/0rkTB/zFN8wwxroX9wWMtxpxzjIyMZI8dO3bgueeee+mBBx54+Sc/+cl+FKplhcU4H/KMw1HUJMIECTBB1HE/jqpMpUU3WM0qBaBt1apViz7zmc+sv+KKK7asWLFiXXt7e0pHME+1DnMlnq5t25Giq73bZDKJeDw+TuiAwnaC+XwemUwG2Wx2LAI7LMYz4Rlr7xwAhoaGskePHt33wAMPPPPDH/5w96uvvnrMF+PgFHUwkjocvBX+UkiUCRJggpjB/ssD3m5QdIMlJHUEc9uKFSsWf+QjHzn3yiuv3LhmzZpzOzs7O2cqmCosuvl8/owp5WQyiVgsBiHEOG8z6v2KibHe3tCyLCSTyRkTYx285XkeTp06NbB///49jzzyyAt33nnnq0eOHOlGIXhrskhqiehpaoIgASaIGvdXFvg9HEwVFcGc6urqmn/TTTedfc0112xcv379pjlz5syzLGssmCq8+XwpvwdFr5TX6P9XSo0JZFB0g55uS0sL4vH42NaBwe0GJ/v8sBjncjlkMhmk0+mxc9WecTKZRDKZLBrAVc3zD9uoxdi2bQwMDPS8/PLLu7/73e8++8Mf/vANx3FOBsQ4HLwVVXGLArgIEmCCqLHwhqeYwxHMY8FUyWSy6/rrr1993XXXbbj00ks3dXZ2Lm5paRGO41QsuuUKUNjT1UI4kegahjH2PtX6fABwXXdMjDOZzNg0tfaMW1payhLjqQhw8PV6cwjTNJHJZOTx48cP7tq165UHH3zwpbvuumufL8ZRwVtOyDNWGL/5AwkxQQJMEFXwdqM2RYgMprryyiuXf+pTn9q6adOmixYuXLgylUqZQU+35oaHUoa06OZyOXieB8YYLMtCIpFAKpU6Q3SnwzYtxul0epwYc84Rj8cnFeNa2qeDxkZGRtyenp63duzY8dK//Mu/7HzyyScPoLDHcFCMcxFiHFUCk8SYIAEmiBL6ZLHKVOFgKi26cy666KJlt9566wXvfe97N61atWptW1tbStdgnq5gqihPNyi6pmkimUxOu+iWIsbZbBbpdBrZbHYsmloIMU6MY7HYGR5sLdHr4IwxDA4Opvfv3//6448//tJdd921O1AGM4PoSOrgejFFUhMkwARRoujyCNENr+u2nX322Qs/9rGPrb/yyis3rVmz5vyOjo5Wzjkcx5m2YCq9PmvbNkZHRzE6Oop8Pj/2+TroKZVKIZFIzLjolirGo6OjZ3jGepo8lUrBsqyxc58OgsFbg4ODQ/v373/zsccee+6f/umfXj5y5MhxnK68pcU4H/CMi1XeIjEmSICJWd33whHMAmdGMI9t8zdv3rwFH/nIR9Zdc801GzZv3ryhvb19fiwWGxPd6ZjCDYpuJpPB6OgostksXNcd5+m2traOE1295lvPGzQE05tc1x07P50WBRQqX+np85aWlrF8X31etTw/vV5sGAaklDh+/Hjf7t27dz/44IM7vvvd7+49efJkLwo1qYOecXDbRA8USU2QABOztK8Vq0xlhDxdLbytyWRy3oc+9KHVt95666UbNmw4f+7cuYsSiQTXaUPTtW6q84ODous4zhnTy8lksm493al4xkEx1p6xDiDT521Z1rSet2mauvKW7O/vP75r166X7r777p3f+ta39uLMylvBmtQ6kloGHkEhJkEmSICJpulnEwVTBSOYW1CIYp579dVXr/j0pz+9+eKLL16/aNGilYlEwpzObf60+GhPd2RkJFJ0W1tbm0p0SxXjkZGRSDHW7aHXb6ejTYLbJmazWffw4cMHnnzyyZ333HPPy/fff//BgBhrzziL8WlN4WIfNEVNkAATDd2nJgumCkcwz7nqqqtW3nrrrRdddtllG5cuXbq6tbU1DmCsmMR0lIIMerpaZPTGC0IIpFKpsellPeiXkqfbTMf6nINinE6nx92cRIlxeJq6FvbpzweA4eHh7NGjRw/84he/eP7OO+985YknnjiE05W3ovYwDnvGYSEmUSZIgIm693TDOw4Vi2BuW7FixeLbb7/9gve9730b165de2Fra2sLUCgiIaWs+ZpiWHSHh4fHia5e82xtbUVLS8vYNGsze7uVtJ9t20in00VnCsLT1NPRfkKIsQpiIyMjo6+++uqr991333N33nnn62+99VY3CmlNmYB3HKy85fgiTHsYEyTARN32n2IRzEX31l29evWim2666exrr71263nnnXduR0dHpxACUsppiWDWnpPjOGOioadTtehq0dCiW+8BVPUiyPpmRkeFB29mwtP2Yc+41mLMOYfneRgYGDj52muvvfbII4+8+B//8R+vHDx48ATOLIMZtYcxVd4iSICJuhLeoKdr4MyND1oApJLJ5Lwbb7xx9Sc+8YktF1544UVdXV2LtXdSyyIZ4WnToKerPbWgp5tKpSJTbUh8K2tvvYau27tUMa5lfwhGpp86dar36aef3nXPPffs+v73v/9GJpPpQ/QexvmQENMexgQJMDFtfSVYgzmYNhTe5m+sBjOAudu2bVt7yy23bLj44osvXLBgwYp4PG4AqHkEc3h6OZ1OY3R0dFxN5KjpZZ1SQ4Jb3e9BFykJTlNrMdaVwVpbW5FKpWAYxri19Vrapm8Cc7mc29vbe/i55557efv27bvuuuuuN1EI3krj9BR11LaJOq0p6BlT5yFIgImqCm8wgnnCYKr3v//9K2+66aaL3va2t21cuXLlOsuyDO3V1LIyVbAGcjCQSgcIhUV3JopKkBifFuPR0dFIMW5paRnnGU/HDITe+AIA8vl8/tChQwcfeuihZ7/97W+//Pzzzx9GdPBWsNhHVPAWdSqCBJgou0+EhVeLrl7XjeN0gYwUgLa3ve1ty7dt23bBO9/5zk3r1q07u6WlpSUsurWMytWiG1zT1WUVtei2tbVNOL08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vGs9MFiWBcuyxoJKSHCJZhPloBjrtCYtxqZpjl0DUaUwayHGhmEgk8l4/f39R55//vmd9957786nnnrqEKIrb+lpag/jI6mpJjUJ8Kxq76jKVOG0oeAU89ytW7cuf9/73rfx4osv3rB48eKVqVQq4Xne2HSvvuuuRS1eHSlt2/a4z9N341p0o15LtZDp9c30+nDRD31D6jgOPM8bez/DMGBZFkzTLCrG1bI/FLyV7e7uPvDiiy++9Nhjj73885//fD8KwVvFymBqz5gqb5EAN337hjc+CJaD1EUyxvbWXbp06aJt27at37Jly5alS5eua21tTWkvNFiZqtp31nrvXj246M9jjIFzPlYOUghB08vErPeKgcI0ted5Yzep+vrU4mia5phI1nKaWnviSimMjo5mjx8/vu/xxx9/5qc//enuffv2HcPpSOpMSIyjgrfCEZt0kZMAN1y7BnN1g6JrBURXRzC3LVy4cPF111137qWXXrpx+fLl53Z0dHRyzsdd1LUIOgne0YfXkLXo6rv5cG4kBfHQMR2fRoux9op1EGRwDVcIcYZnXG17tPhLKTE4ODhw+PDhPb/85S9fePDBB1/t7u7uxuliHxNFUlPlLRLghmpHFvg9akP7cARzau7cufOvuuqqsy+//PKNa9eu3dTa2jrPsqwxIawl2tPVAq893eAaU1h0CYIo/frSN7b6plZ7xlogg4GKtUJfy47jYGhoqGffvn2777///mcff/zxNxzHOYnxlbeCwVtuyDPWIkzrxSTAdSe8k+2tOxZMFY/Hu6644orVl1122Yb169dv6ujoWByPx4XneTWNYA4OCvruPHjnrO/M9QBBEER10JkD4SUkfd3pmaZaXnfBazyXy8m+vr6De/fufeWpp5566ZFHHtnn72EcFbzl4MwymLSHMQlwXXi74Y0PgkUyxgVTbdq0afn73//+reecc85FnZ2dK5PJpBkUw2pOQYWnh4uJrr7wg2kU1fp8OqZjOmZFxVjfDM/E9QgApmmCMYZMJuP29/e/9dprr71033337XzhhRcOIHrbxLAYh4O3SIxJgGvaVsUqU4WDqbTozlmzZs2yK6+88oItW7ZsWrx48dqWlpaUvvBqUZlKB1Jpb1c/gl61vsj1BR++yAmCqOFAEsoz1oIc3qdYz0TpazR4bVcTPR3OGMPIyEi6u7v79V27dr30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'}];
  }
  const r = await fetch('https://api.resend.com/emails', {method:'POST',headers:{Authorization:'Bearer '+env.RESEND_API_KEY,'Content-Type':'application/json','Idempotency-Key':m.key},body:JSON.stringify(payload)});
  if (!r.ok) throw new Error('Email provider said HTTP '+r.status+': '+(await r.text()));
}






const H = (t) => '<h2 style="margin:24px 0 8px;font:700 13px Arial,sans-serif;letter-spacing:2px;color:#F5E200">' + t + '</h2>';

function layout(env, inner) {

const logo = env.LOGO_URL

? '<img src="' + esc(env.LOGO_URL) + '" alt="UNIV Labs" width="160" style="display:block;margin:0 auto;border:0">'

: '<div style="font:italic 900 30px Arial,sans-serif;letter-spacing:4px;color:#fff;text-align:center">UNIV</div><div style="font:600 11px Arial,sans-serif;letter-spacing:6px;color:#F5E200;text-align:center">&mdash; LABS &mdash;</div>';

return '<!doctype html><html><body style="margin:0;background:#0A0A0A"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0A0A0A"><tr><td align="center" style="padding:24px 12px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#0D0D0D;border:1px solid #F5E200;font-family:Arial,sans-serif;color:#E5E5E5"><tr><td style="padding:28px 24px 0">' + logo + '<div style="height:1px;background:#F5E200;margin:18px 0 0"></div></td></tr><tr><td style="padding:8px 24px 28px;font-size:15px;line-height:1.6">' + inner + '</td></tr><tr><td style="padding:16px 24px;border-top:1px solid #333;font-size:12px;color:#999;text-align:center">UNIV LABS &middot; All products are intended for laboratory research use only.</td></tr></table></td></tr></table></body></html>';

}

function totals(o) {

const items = JSON.parse(o.items);

const list = items.reduce((s, l) => s + l.listCents * l.qty, 0);

const total = o.subtotal_cents + o.shipping_cents;

const charged = o.charge_usd * 100;

const rows = [['Subtotal', list]];

if (list > o.subtotal_cents) rows.push(['Discount', -(list - o.subtotal_cents)]);

rows.push(['Shipping', o.shipping_cents]);

rows.push(['Taxes', 0]);

if (total > charged) rows.push(['Whole-dollar rounding', -(total - charged)]);

rows.push(['Total paid', charged]);

return rows;

}

function confirmation(env, o) {

const ship = JSON.parse(o.ship_to);

const items = JSON.parse(o.items);

const n = label(o);

const rows = items.map((l) =>

'<tr><td width="64" style="padding:8px 0"><img src="' + esc(l.image) + '" width="56" height="56" alt="" style="display:block;border:0"></td><td style="padding:8px 12px;color:#fff">' + esc(l.name) + '<br><span style="color:#999;font-size:13px">' + esc(l.size) + ' &middot; Qty ' + l.qty + ' &middot; ' + usd(l.unitCents) + ' each</span></td><td align="right" style="padding:8px 0;color:#F5E200;white-space:nowrap">' + usd(l.unitCents * l.qty) + '</td></tr>'

).join('');

const t = totals(o);

const sums = t.map((row, i) => {

const last = i === t.length - 1;

return '<tr><td style="padding:3px 0;color:#bbb">' + row[0] + '</td><td align="right" style="padding:3px 0;color:' + (last ? '#F5E200' : '#fff') + ';font-weight:' + (last ? 700 : 400) + '">' + usd(row[1]) + '</td></tr>';

}).join('');

const inner =

'<h1 style="margin:16px 0 8px;font:800 22px Arial,sans-serif;letter-spacing:2px;color:#F5E200">THANK YOU FOR YOUR ORDER</h1>' +

'<p>Your order has been successfully placed. Thank you for choosing UNIV Labs.</p>' +

H('ORDER ' + n) +

'<p>We&rsquo;ve received your order and will begin preparing it for shipment. You will receive a separate email with tracking information once your order has shipped.</p>' +

H('ORDER SUMMARY') +

'<table role="presentation" width="100%" cellpadding="0" cellspacing="0">' + rows + '</table>' +

'<div style="height:1px;background:#F5E20066;margin:12px 0"></div>' +

'<table role="presentation" width="100%" cellpadding="0" cellspacing="0">' + sums + '</table>' +

H('SHIPPING DETAILS') +

'<p style="margin:0">' + esc(ship.name) + '<br>' + esc(ship.street1) + '<br>' + esc(ship.city) + ', ' + esc(ship.state) + ' ' + esc(ship.zip) + '</p>' +

H('NEED ASSISTANCE?') +

'<p style="margin:0">Contact <a href="mailto:shipping.univ@gmail.com" style="color:#F5E200">shipping.univ@gmail.com</a>. Our support team will get back to you by the next business day.</p>';

const text = 'THANK YOU FOR YOUR ORDER\n\nORDER ' + n + '\n\n' +

items.map((l) => l.name + ' (' + l.size + ') x ' + l.qty + ' ' + usd(l.unitCents * l.qty)).join('\n') + '\n\n' +

t.map((row) => row[0] + ': ' + usd(row[1])).join('\n') + '\n\nShip to: ' + ship.name + ', ' + ship.street1 + ', ' + ship.city + ', ' + ship.state + ' ' + ship.zip +

'\n\nYou will receive a separate email with tracking information once your order has shipped.\nQuestions: shipping.univ@gmail.com';

return { subject: 'UNIV Labs | Order ' + n + ' Confirmed', html: layout(env, inner), text: text };

}

function trackingEmail(env, o) {
  const n = label(o);
  const ship = JSON.parse(o.ship_to);

  const trackButton = o.tracking_url
    ? `<a href="${esc(o.tracking_url)}"
       style="display:inline-block;background:#F5E200;color:#000000;padding:16px 32px;border-radius:8px;font-weight:bold;text-decoration:none;">
       Track Package</a>`
    : '';

  const inner = `
  <div style="background:#0A0A0A;color:#FFFFFF;padding:24px 16px;font-family:Arial,sans-serif;text-align:center;">

    <div style="display:inline-block;background:#F5E200;color:#000000;border-radius:30px;padding:12px 24px;font-weight:bold;letter-spacing:2px;">
      SHIPPED
    </div>

    <h1 style="font-size:26px;color:#FFFFFF;margin:24px 0 12px;">
      Your shipment is on its way.
    </h1>

    <p style="color:#999999;font-size:15px;margin-bottom:28px;">
      Track your package with the details below.
    </p>

    <div style="background:#121212;border:1px solid #333333;border-radius:12px;padding:24px 16px;margin-bottom:16px;">

      <p style="color:#999999;font-size:13px;letter-spacing:2px;">
        ${esc(o.rate_service || 'Shipping')}
      </p>

      <p style="color:#999999;font-size:12px;">
        TRACKING NUMBER
      </p>

      <h2 style="color:#FFFFFF;font-size:22px;">
        ${esc(o.tracking_number || '')}
      </h2>

      ${trackButton}

    </div>

    <div style="background:#121212;border:1px solid #333333;border-radius:12px;padding:22px;margin-bottom:16px;text-align:left;">

      <p style="color:#999999;font-size:12px;">
        ORDER NUMBER
      </p>

      <h2 style="color:#FFFFFF;margin:0;">
        ${esc(n)}
      </h2>

      <p style="font-size:13px;margin-top:24px;">
        <a href="mailto:shipping.univ@gmail.com" style="color:#999999;">
          Need help with your order?
        </a>
      </p>

    </div>

    <div style="background:#121212;border:1px solid #333333;border-radius:12px;padding:24px;text-align:left;">

      <p style="color:#999999;font-size:12px;letter-spacing:1px;">
        DELIVERING TO
      </p>

      <p style="color:#FFFFFF;font-weight:bold;">
        ${esc(ship.name)}
      </p>

      <p style="color:#999999;line-height:1.6;">
        ${esc(ship.street1)}<br>
        ${esc(ship.city)}, ${esc(ship.state)} ${esc(ship.zip)}
      </p>

    </div>

    <p style="color:#999999;font-size:14px;margin-top:30px;">
      Questions?
      <a href="mailto:shipping.univ@gmail.com" style="color:#F5E200;font-weight:bold;">
        Contact us
      </a>
    </p>

    <p style="color:#999999;font-size:12px;">
      &copy; 2026 UNIV Labs. All rights reserved.
    </p>

    ${o.is_test ? '<p style="color:#777777;font-size:11px;">Test preview only.</p>' : ''}

  </div>`;

  return {
    subject: (o.is_test ? 'TEST — ' : '') +
      'UNIV Labs | Order ' + n + ' Has Shipped',
    html: inner,
    text: 'YOUR ORDER HAS SHIPPED\nOrder ' + n +
      '\nTracking: ' + (o.tracking_number || '') +
      '\n' + (o.tracking_url || '') +
      '\nQuestions: shipping.univ@gmail.com'
  };
}

async function deliver(env, o, kind, key) {

const col = kind === 'confirmation' ? 'email' : kind === 'delivered' ? 'delivered_email' : 'ship_email';
try {

const msg = kind === 'confirmation'
  ? confirmation(env, o)
  : kind === 'delivered'
    ? deliveredEmail(env, o)
    : trackingEmail(env, o);
await sendMail(env, { to: o.email, subject: msg.subject, html: msg.html, text: msg.text, key: key });

await run(env, 'UPDATE orders SET ' + col + "_status = 'sent', " + col + '_error = NULL WHERE reference = ?', o.reference);

await note(env, o.reference, kind + '_sent', o.email);

} catch (e) {

await run(env, 'UPDATE orders SET ' + col + "_status = 'failed', " + col + '_error = ? WHERE reference = ?', String(e.message).slice(0, 300), o.reference);

await note(env, o.reference, kind + '_failed', e.message);

}

}

// ---------- labels: buying a label is NOT the same as shipping ----------

async function makeLabel(env, ref) {

if (!flag(env, 'LABELS_ENABLED') || !isLive(env)) throw new HttpError(403, 'Label purchases are switched off.');

const o = await getOrder(env, ref);

if (!o || o.status !== 'paid' || o.is_test) throw new HttpError(400, 'Only paid real orders can get a label.');

const got = await claim(env, "UPDATE orders SET label_status = 'creating' WHERE reference = ? AND (label_status IS NULL OR label_status = 'failed')", ref);

if (!got) return o;

try {

const l = await createLabel(env, o);

await run(env, "UPDATE orders SET label_status = 'created', tracking_number = ?, tracking_url = ?, label_url = ?, label_error = NULL WHERE reference = ?", l.tracking_number || null, l.tracking_url || null, l.label_url || null, ref);

await note(env, ref, 'label_created', l.tracking_number || '');

} catch (e) {

await run(env, "UPDATE orders SET label_status = 'failed', label_error = ? WHERE reference = ?", String(e.message).slice(0, 300), ref);

await note(env, ref, 'label_failed', e.message);

}

return getOrder(env, ref);

}

// ---------- the order pipeline: safe to run any number of times ----------

async function sendToReview(env, ref, why) {

await run(env, "UPDATE orders SET status = 'needs_review', review_note = ? WHERE reference = ? AND status = 'awaiting_payment'", String(why).slice(0, 300), ref);

await note(env, ref, 'needs_review', why);

return getOrder(env, ref);

}

async function ensureSeq(env, ref, isTest) {

const name = isTest ? 'test' : 'real';

// One transaction: the counter only moves when this order is about to receive the number.

await env.DB.batch([

env.DB.prepare("UPDATE counters SET value = value + 1 WHERE name = ?1 AND EXISTS (SELECT 1 FROM orders WHERE reference = ?2 AND status = 'paid' AND order_seq IS NULL)").bind(name, ref),

env.DB.prepare("UPDATE orders SET order_seq = (SELECT value FROM counters WHERE name = ?1) WHERE reference = ?2 AND status = 'paid' AND order_seq IS NULL").bind(name, ref),

]);

}

async function advance(env, ref) {

let o = await getOrder(env, ref);

if (!o) return null;

if (o.status === 'awaiting_payment') {

const list = await lookupPayment(env, ref);

const paid = list.filter((x) => stateOf(x) === 'SUCCESS');

if (paid.length === 0) {

const bad = ['FAILED', 'CANCELLED'];

if (list.length > 0 && list.every((x) => bad.indexOf(stateOf(x)) !== -1)) {

await run(env, "UPDATE orders SET status = 'payment_failed' WHERE reference = ? AND status = 'awaiting_payment'", ref);

o = await getOrder(env, ref);

}

return o;

}

if (paid.length > 1) return sendToReview(env, ref, 'More than one paid BrokkRPay order has this reference.');

const p = paid[0];

const pid = idOf(p);

if (o.brokkr_order_id && pid && pid !== o.brokkr_order_id) return sendToReview(env, ref, 'The paid order id does not match the payment link we created.');

const v = verifyPaid(env, p, o.charge_usd);

if (!v.ok) return sendToReview(env, ref, v.note);

await run(env, "UPDATE orders SET status = 'paid', paid_at = ?, verified_by = 'api', paid_amount = ?, paid_currency = ? WHERE reference = ? AND status = 'awaiting_payment'", now(), String(v.amount), v.currency, ref);

await note(env, ref, 'paid_verified', v.amount + ' ' + v.currency);

o = await getOrder(env, ref);

}

if (o.status !== 'paid') return o;

if (o.order_seq === null || o.order_seq === undefined) {

await ensureSeq(env, ref, o.is_test === 1);

o = await getOrder(env, ref);

if (o.order_seq === null || o.order_seq === undefined) throw new Error('Order number could not be assigned.');

}

const emailsOn = flag(env, 'EMAILS_ENABLED');

if (emailsOn && o.email_status === 'pending' && (await claim(env, "UPDATE orders SET email_status = 'sending' WHERE reference = ? AND email_status = 'pending'", ref))) {

await deliver(env, o, 'confirmation', 'order-confirm-' + ref);

o = await getOrder(env, ref);

}

if (flag(env, 'LABELS_ENABLED') && flag(env, 'LABELS_AUTO') && isLive(env) && o.is_test === 0 && o.label_status === null) {

o = await makeLabel(env, ref);

}

// The shipped email goes out only after YOU confirm the parcel has shipped.

if (emailsOn && o.shipment_status === 'shipped' && o.tracking_number && o.ship_email_status === 'pending' &&

(await claim(env, "UPDATE orders SET ship_email_status = 'sending' WHERE reference = ? AND ship_email_status = 'pending'", ref))) {

await deliver(env, o, 'tracking', 'order-ship-' + ref);

o = await getOrder(env, ref);

}
if (
  emailsOn &&
(o.is_test === 1 || isLive(env)) &&
  o.delivered_at &&
  o.email_status === 'sent' &&
  o.ship_email_status === 'sent' &&
  o.delivered_email_status === 'pending' &&
  (await claim(env,
    "UPDATE orders SET delivered_email_status = 'sending' WHERE reference = ? AND delivered_email_status = 'pending'",
    ref))
) {
  await deliver(env, o, 'delivered', 'order-delivered-' + ref);
  o = await getOrder(env, ref);
}
return o;

}
async function applyCarrierStatus(env, o, status) {
  if (!o || o.status !== 'paid') return;

  if (!o.is_test && !isLive(env)) return;

  if (status === 'TRANSIT' || status === 'DELIVERED') {
    await run(env,
      `UPDATE orders
       SET shipment_status = 'shipped',
       shipped_at = COALESCE(shipped_at, ?)
       WHERE reference = ?
       AND shipment_status = 'not_shipped'`,
      now(), o.reference
    );
  }

  if (status === 'DELIVERED') {
    await run(env,
      `UPDATE orders
       SET delivered_at = COALESCE(delivered_at, ?)
       WHERE reference = ?`,
      now(), o.reference
    );
  }

  await advance(env, o.reference);
}

async function checkCarrierTracking(env) {
  if (!isLive(env)) return;

  if (!String(env.SHIPPO_API_KEY || '')
    .startsWith('shippo_live_')) return;

  const result = await all(env,
    `SELECT * FROM orders
     WHERE is_test = 0
     AND status = 'paid'
     AND label_status = 'created'
     AND tracking_number IS NOT NULL
     AND delivered_at IS NULL
     LIMIT 25`
  );

  for (const o of result.results) {
    try {
      const response = await shippo(
        env,
        '/tracks/ups/' +
        encodeURIComponent(o.tracking_number) + '/'
      );

      if (!response.ok) {
        console.error('Tracking HTTP', response.status);
        continue;
      }

      const tracking = await response.json();
      const status = tracking.tracking_status?.status;

      await applyCarrierStatus(env, o, status);

    } catch (error) {
      console.error(
        'Carrier tracking failed',
        o.reference,
        error.message
      );
    }
  }
}

async function sweep(env) {

await run(env, "UPDATE orders SET status = 'expired' WHERE status = 'awaiting_payment' AND created_at < ?", new Date(Date.now() - 24 * 3600 * 1000).toISOString());

const work = ['order_seq IS NULL'];

if (flag(env, 'EMAILS_ENABLED')) {

work.push("email_status = 'pending'");

work.push("(shipment_status = 'shipped' AND ship_email_status = 'pending')");
work.push("(delivered_at IS NOT NULL AND email_status = 'sent' AND ship_email_status = 'sent' AND delivered_email_status = 'pending')");
}

if (flag(env, 'LABELS_ENABLED') && flag(env, 'LABELS_AUTO') && isLive(env)) work.push('(label_status IS NULL AND is_test = 0)');

const sql = "SELECT reference FROM orders WHERE status = 'awaiting_payment' OR (status = 'paid' AND (" + work.join(' OR ') + ')) ORDER BY created_at LIMIT 25';

const res = await all(env, sql);

for (const row of res.results) {

try {

await advance(env, row.reference);

} catch (e) {

console.error('advance failed', row.reference, e.message);

}

}

}

// ---------- public endpoints (off unless PUBLIC_API_ENABLED is true) ----------

function requirePublic(env) {
  if (!flag(env, 'PUBLIC_API_ENABLED')) {
    throw new HttpError(503, 'This endpoint is not switched on yet.');
  }
}
async function quote(req, env) {

requirePublic(env);

const b = await req.json().catch(() => ({}));

const cart = priceCart(env, b.items);

const addr = cleanAddress(b.address);

const check = await checkAddress(env, addr);

const rates = (await getRates(env, addr, cart.count)).map((r) => ({

token: r.token, service: r.service, amount: r.amount, shippingUsd: Math.ceil(Math.round(r.amount * 100) / 100), days: r.days, terms: r.terms,

}));

return { subtotalCents: cart.cents, check: check, rates: rates };

}

async function checkout(req, env) {

requirePublic(env);

if (isLive(env)) {

if (!flag(env, 'LIVE_PAYMENTS_APPROVED')) throw new HttpError(403, 'Live payments are not approved.');

} else if (!flag(env, 'BROKKR_KEY_IS_TEST')) {

throw new HttpError(403, 'Payments are off in test mode until BROKKR_KEY_IS_TEST is set to true for a test key.');

}

const b = await req.json().catch(() => ({}));

const cart = priceCart(env, b.items);

const addr = cleanAddress(b.address);

if (!validEmail(b.email)) throw new HttpError(400, 'Please enter a valid email address.');

const phone = String(b.phone || '').trim().slice(0, 30);

const rate = (await getRates(env, addr, cart.count)).find((r) => r.token === b.serviceToken);

if (!rate) throw new HttpError(400, 'Please choose a shipping option again.');

const shippingCents = Math.ceil(Math.round(rate.amount * 100) / 100) * 100;

const total = cart.cents + shippingCents;

const charge = Math.floor(total / 100);

if (charge < 1) throw new HttpError(400, 'The order total is too small.');

const reference = 'UNIV-' + rand();

const r = await brokkr(env, '/api/payment-links', {

method: 'POST',

body: JSON.stringify({ amount: charge, currency: 'USD', reference: reference, returnUrl: env.SITE_ORIGIN + '/#/checkout/complete/' + reference }),

});

const d = await r.json().catch(() => ({}));

if (!r.ok || !/^https:\/\//.test(String(d.checkoutUrl || ''))) throw new HttpError(502, 'The payment service could not create a checkout.');

await insertOrder(env, {

reference: reference, is_test: isLive(env) ? 0 : 1, status: 'awaiting_payment', email: String(b.email).trim(),

ship_to: Object.assign({}, addr, { phone: phone }), items: cart.lines, subtotal_cents: cart.cents, shipping_cents: shippingCents,

charge_usd: charge, rate_service: rate.service, rate_token: rate.token, brokkr_order_id: d.orderId || null, checkout_url: d.checkoutUrl,

label_status: isLive(env) ? null : 'skipped',

});

return { reference: reference, checkoutUrl: d.checkoutUrl, chargeUsd: charge, shippingUsd: shippingCents / 100 };

}

async function status(url, env) {

requirePublic(env);

const ref = url.searchParams.get('ref') || '';

if (!/^UNIV-[A-Z0-9]{12}$/.test(ref)) throw new HttpError(400, 'Bad reference.');

const o = await advance(env, ref);

if (!o) throw new HttpError(404, 'Order not found.');

return { status: o.status, orderNumber: o.order_seq !== null && o.order_seq !== undefined ? label(o) : null };

}

// ---------- admin ----------

function requireAdmin(req, env) {

const got = (req.headers.get('Authorization') || '').replace(/^Bearer /, '');

if (!env.ADMIN_TOKEN || env.ADMIN_TOKEN.length < 24 || !safeEqual(got, env.ADMIN_TOKEN)) throw new HttpError(401, 'Unauthorized');

}


async function testOrder(env, email) {
  email = String(email || '').trim();

  if (!env.TEST_EMAIL ||
      email.toLowerCase() !== env.TEST_EMAIL.toLowerCase()) {
    throw new HttpError(403, 'Only the configured test email is allowed.');
  }

  const key = String(env.SHIPPO_TEST_API_KEY || '');

  if (!key.startsWith('shippo_test_')) {
    throw new HttpError(403, 'Shippo sandbox key required.');
  }

  const reference = 'TEST-' + rand();

  await insertOrder(env, {
    reference,
    is_test: 1,
    status: 'paid',
    email,
    ship_to: {
      name: 'Sandbox Receiver',
      street1: '100 Market Street',
      city: 'San Francisco',
      state: 'CA',
      zip: '94105',
      country: 'US'
    },
    items: [{
      name: 'Sample Empty Package',
      size: 'Sample',
      qty: 1,
      unitCents: 0,
      listCents: 0
    }],
    subtotal_cents: 0,
    shipping_cents: 0,
    charge_usd: 0,
    rate_service: 'Sandbox shipping',
    label_status: 'pending',
    verified_by: 'admin-test',
    paid_at: now()
  });

  await ensureSeq(env, reference, true);

  const order = await getOrder(env, reference);

  await sendMail(env, {
    to: email,
    key: reference + '-confirmation',
subject: 'TEST — ' + confirmation(env, order).subject,
html: confirmation(env, order).html,
text: confirmation(env, order).text
  });

  await run(env,
    "UPDATE orders SET email_status = 'sent' WHERE reference = ?",
    reference
);

  async function sandbox(path, body) {
    const response = await fetch(
      'https://api.goshippo.com' + path,
      {
        method: 'POST',
        headers: {
          Authorization: 'ShippoToken ' + key,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(body)
      }
    );

    if (!response.ok) {
      throw new Error('Shippo sandbox request failed');
    }

    return response.json();
  }

  try {
    const shipment = await sandbox('/shipments/', {
      address_from: {
        name: 'Sandbox Sender',
        street1: '350 5th Avenue',
        city: 'New York',
        state: 'NY',
        zip: '10118',
        country: 'US'
      },
      address_to: {
        name: 'Sandbox Receiver',
        street1: '100 Market Street',
        city: 'San Francisco',
        state: 'CA',
        zip: '94105',
        country: 'US'
      },
      parcels: [{
        length: '6',
        width: '4',
        height: '2',
        distance_unit: 'in',
        weight: '4',
        mass_unit: 'oz'
      }],
      async: false
    });

    const rate = (shipment.rates || []).find(
      r => r.object_id
    );

    if (!rate) {
      throw new Error('No sandbox shipping rate available');
    }

    const transaction = await sandbox('/transactions/', {
      rate: rate.object_id,
      label_file_type: 'PDF',
      async: false
    });

    if (transaction.status !== 'SUCCESS' ||
        transaction.test !== true ||
        !transaction.label_url) {
      throw new Error('Sandbox label not confirmed');
    }

    await run(env,
      "UPDATE orders SET label_status = 'created', tracking_number = ?, label_url = ? WHERE reference = ?",
      transaction.tracking_number || null,
      transaction.label_url,
      reference
    );

    await sendMail(env, {
      to: email,
      key: reference + '-label',
      subject: 'TEST Shipping Label ' + label(order),
      

html: `
<div style="background:#0A0A0A;color:#FFFFFF;padding:24px 16px;font-family:Inter,Arial,sans-serif;text-align:center;">

  <div style="display:inline-block;background:#F5E200;color:#000000;border-radius:30px;padding:12px 24px;font-weight:bold;letter-spacing:2px;">
    SHIPPED
  </div>

  <h1 style="font-family:Orbitron,Arial,sans-serif;font-size:26px;color:#FFFFFF;margin:24px 0 12px;">
    Your shipment is on its way.
  </h1>

  <p style="color:#999999;font-size:15px;margin-bottom:28px;">
    Track your package with the details below.
  </p>

  <div style="background:#121212;border:1px solid #333333;border-radius:12px;padding:24px 16px;margin-bottom:16px;">

    <p style="color:#999999;font-size:13px;letter-spacing:2px;">
      SAMPLE CARRIER
    </p>

    <p style="color:#999999;font-size:12px;">
      TRACKING NUMBER
    </p>

    <h2 style="color:#FFFFFF;font-size:22px;">
${transaction.tracking_number || 'Unavailable'}
    </h2>

    <span style="display:inline-block;background:#F5E200;color:#000000;padding:16px 32px;border-radius:8px;font-weight:bold;">
      Track Package
    </span>

  </div>

  <div style="background:#121212;border:1px solid #333333;border-radius:12px;padding:22px;margin-bottom:16px;">

    <table width="100%" cellpadding="0" cellspacing="0">
      <tr>
        <td align="left">
          <p style="color:#999999;font-size:12px;">
            INVOICE
          </p>
          <h2 style="color:#FFFFFF;margin:0;">
            ${label(order)}
          </h2>
        </td>
        <td align="right">
          <span style="display:inline-block;border:1px solid #666666;border-radius:8px;padding:12px;color:#FFFFFF;font-weight:bold;">
            View Invoice
          </span>
        </td>
      </tr>
    </table>

    <p style="color:#999999;font-size:13px;margin-top:24px;text-decoration:underline;">
      Need to request a refund? Click here
    </p>

  </div>

  <div style="background:#121212;border:1px solid #333333;border-radius:12px;padding:24px;text-align:left;">

    <p style="color:#999999;font-size:12px;letter-spacing:1px;">
      DELIVERING TO
    </p>

    <p style="color:#FFFFFF;font-weight:bold;">
      Sample Customer
    </p>

    <p style="color:#999999;line-height:1.6;">
      123 Sample Street<br>
      Sample City, NY 00000
    </p>

  </div>

  <p style="color:#999999;font-size:14px;margin-top:30px;">
    Questions? <strong style="color:#F5E200;">Contact us</strong>
  </p>

  <p style="color:#999999;font-size:12px;">
    &copy; 2026 UNIV Labs. All rights reserved.
  </p>

  <p style="color:#777777;font-size:11px;margin-top:20px;">
    Sandbox preview. No actual shipment.
  </p>

</div>
`,

text: 'Sandbox label only. Do not ship. ' +
        transaction.label_url
    });

    await run(env,
      "UPDATE orders SET ship_email_status = 'sent' WHERE reference = ?",
      reference
    );
await sendMail(env, {
  to: env.TEST_EMAIL,
  key: reference + '-delivery-preview',
  subject: 'TEST Delivered Email Preview',
  html: deliveredEmailPreview(),
  text: 'Sample delivery email. No actual delivery.'
});
  } catch (error) {
    await run(env,
      "UPDATE orders SET label_error = ? WHERE reference = ?",
      String(error.message),
      reference
    );
    throw error;
  }

  return getOrder(env, reference);
}

async function admin(req, env, url) {

const p = url.pathname.slice('/admin/api'.length);
if (p === '/sandbox-pass' && req.method === 'POST') {
  return json(await createSandboxPass(env));
}
if (p === '/test-carrier-emails' && req.method === 'GET') {
  if (isLive(env)) {
    throw new HttpError(403, 'Test mode required.');
  }

  if (!flag(env, 'EMAILS_ENABLED') || !env.TEST_EMAIL) {
    throw new HttpError(403, 'Test email required.');
  }

  const key = String(env.SHIPPO_TEST_API_KEY || '');

  if (!key.startsWith('shippo_test_')) {
    throw new HttpError(403, 'Sandbox key required.');
  }

  const order = await testOrder(env, env.TEST_EMAIL);

  await run(env,
    `UPDATE orders
     SET simulation_started_at = NULL,
         tracking_number = 'TEST123456789'
     WHERE reference = ?
     AND is_test = 1`,
    order.reference
  );

  const results = [];

  for (const expected of [
    'PRE_TRANSIT',
    'TRANSIT',
    'DELIVERED',
    'DELIVERED'
  ]) {
    const response = await fetch(
      'https://api.goshippo.com/tracks/shippo/SHIPPO_' +
      expected + '/',
      {
        headers: {
          Authorization: 'ShippoToken ' + key
        }
      }
    );

    if (!response.ok) {
      throw new HttpError(502, 'Tracking test failed.');
    }

    const data = await response.json();
    const actual = data.tracking_status?.status;

    if (actual !== expected) {
      throw new HttpError(502, 'Unexpected tracking status.');
    }

    const current = await getOrder(env, order.reference);

    await applyCarrierStatus(env, current, actual);

    const updated = await getOrder(env, order.reference);

    results.push({
      carrierStatus: actual,
      shipment: updated.shipment_status,
      shippingEmail: updated.ship_email_status,
      deliveryEmail: updated.delivered_email_status
    });
  }

  return json({
    order: label(order),
    results
  });
}
if (p === '/test-tracking' && req.method === 'GET') {
  const key = String(env.SHIPPO_TEST_API_KEY || '');

  if (!key.startsWith('shippo_test_')) {
    throw new HttpError(403, 'Test key required.');
  }

  const results = [];

  for (const expected of [
    'PRE_TRANSIT',
    'TRANSIT',
    'DELIVERED'
  ]) {
    const response = await fetch(
      'https://api.goshippo.com/tracks/shippo/SHIPPO_' +
      expected + '/',
      {
        headers: {
          Authorization: 'ShippoToken ' + key
        }
      }
    );

    const data = await response.json();
    const actual = data.tracking_status?.status;

    results.push({
      expected,
      actual: actual || null,
      http: response.status,
      passed: response.ok && actual === expected
    });
  }

  return json({ results });
}
if (p === '/config' && req.method === 'GET') {

return json({

mode: isLive(env) ? 'live' : 'test',

publicApiEnabled: flag(env, 'PUBLIC_API_ENABLED'),

emailsEnabled: flag(env, 'EMAILS_ENABLED'),

labelsEnabled: flag(env, 'LABELS_ENABLED'),

labelsAuto: flag(env, 'LABELS_AUTO'),

brokkrKeyIsTest: flag(env, 'BROKKR_KEY_IS_TEST'),

livePaymentsApproved: flag(env, 'LIVE_PAYMENTS_APPROVED'),

amountCheckConfigured: Boolean(String(env.PAID_AMOUNT_FIELD || '').trim() && String(env.PAID_CURRENCY_FIELD || '').trim()),

});

}

if (p === '/orders' && req.method === 'GET') {

const res = await all(env, 'SELECT reference,is_test,status,order_seq,email,charge_usd,rate_service,review_note,verified_by,label_status,label_error,tracking_number,shipment_status,email_status,email_error,ship_email_status,ship_email_error,created_at,paid_at FROM orders ORDER BY created_at DESC LIMIT 100');

return json({ orders: res.results });

}

if (p === '/inspect' && req.method === 'GET') {
 throw new HttpError(403, 'Payment inspection disabled in test build.');

const ref = url.searchParams.get('ref') || '';

if (!/^[A-Za-z0-9_-]{4,100}$/.test(ref)) throw new HttpError(400, 'Bad reference.');

const list = await lookupPayment(env, ref);

return json({ raw: JSON.stringify(list, null, 2).slice(0, 4000) });

}

if (req.method !== 'POST') throw new HttpError(404, 'Not found');

const b = await req.json().catch(() => ({}));

if (p === '/test-order') {

const o = await testOrder(env, String(b.email || '').trim());

return json({ order: label(o), confirmation: o.email_status });

}

const ref = String(b.reference || '');

const o = await getOrder(env, ref);

if (!o || !o.is_test) throw new HttpError(404, 'Test order not found.');

if (p === '/check') {

await advance(env, ref);

return json({ ok: true });

}

if (p === '/recheck') {

await run(env, "UPDATE orders SET status = 'awaiting_payment', review_note = NULL WHERE reference = ? AND status = 'needs_review'", ref);

await advance(env, ref);

return json({ ok: true });

}

if (p === '/approve') {

if (o.status !== 'needs_review') throw new HttpError(400, 'Only orders waiting for review can be approved.');

await run(env, "UPDATE orders SET status = 'paid', paid_at = ?, verified_by = 'admin-manual' WHERE reference = ? AND status = 'needs_review'", now(), ref);

await note(env, ref, 'approved_manually', 'admin');

await advance(env, ref);

return json({ ok: true });

}

if (p === '/resend') {

if (o.status !== 'paid' || o.order_seq === null || o.order_seq === undefined) throw new HttpError(400, 'That order is not paid yet.');

const kind = b.kind === 'tracking' ? 'tracking' : 'confirmation';

if (kind === 'tracking' && (o.shipment_status !== 'shipped' || !o.tracking_number)) throw new HttpError(400, 'Confirm the shipment first.');

await deliver(env, o, kind, kind + '-' + ref + '-' + Date.now());

return json({ ok: true });

}

if (p === '/create-label') {

await makeLabel(env, ref);

return json({ ok: true });

}

if (p === '/confirm-shipped') {

if (o.status !== 'paid' || o.order_seq === null || o.order_seq === undefined) throw new HttpError(400, 'That order is not paid yet.');

const tn = String(b.trackingNumber || o.tracking_number || '').trim().replace(/\s+/g, '');

if (!/^[A-Za-z0-9_-]{4,60}$/.test(tn)) throw new HttpError(400, 'Enter a tracking number of 4 to 60 letters, numbers or dashes.');

await run(env, "UPDATE orders SET shipment_status = 'shipped', shipped_at = ?, tracking_number = ? WHERE reference = ? AND shipment_status = 'not_shipped'", now(), tn, ref);

await note(env, ref, 'shipment_confirmed', tn);

await advance(env, ref);

return json({ ok: true });

}

throw new HttpError(404, 'Not found');

}

const ADMIN_HTML = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>UNIV Labs orders</title><style>body{font:14px Arial,sans-serif;background:#0A0A0A;color:#eee;margin:0;padding:12px}h1{color:#F5E200;font-size:18px}input,button{font:inherit;padding:8px;margin:2px}button{background:#F5E200;border:0;cursor:pointer}table{border-collapse:collapse;width:100%;margin-top:12px}td,th{border-bottom:1px solid #333;padding:6px;text-align:left;font-size:12px;vertical-align:top}#msg{color:#F5E200;margin:8px 0}#cfg{font-size:12px;color:#bbb;margin:6px 0}pre{white-space:pre-wrap;word-break:break-all;font-size:11px;background:#111;padding:8px}</style></head><body><h1>UNIV Labs orders</h1><div id="cfg"></div><div><input id="email" type="email" placeholder="Send a test order to..."><button id="test">Send test order</button><button id="reload">Refresh</button></div><div><input id="ref" placeholder="Reference to inspect"><button id="inspect">Inspect BrokkRPay reply</button></div><div id="msg"></div><pre id="raw" hidden></pre><div style="overflow-x:auto"><table id="t"></table></div><script>' +

'var token = sessionStorage.getItem("t") || prompt("Admin token") || ""; sessionStorage.setItem("t", token);' +

'function $(id) { return document.getElementById(id); }' +

'function api(path, body) { return fetch("/admin/api" + path, { method: body ? "POST" : "GET", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined }).then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { if (r.status === 401) sessionStorage.removeItem("t"); if (!r.ok) throw new Error(d.error || ("HTTP " + r.status)); return d; }); }); }' +

'function cell(tr, text) { var td = tr.insertCell(); td.textContent = text === null || text === undefined ? "" : text; }' +

'function btn(td, name, fn) { var b = document.createElement("button"); b.textContent = name; b.onclick = function () { $("msg").textContent = "Working..."; Promise.resolve(fn()).then(function () { $("msg").textContent = "Done."; load(); }).catch(function (e) { $("msg").textContent = e.message; }); }; td.appendChild(b); }' +

'function show(res) { var o = res.orders; var t = $("t"); t.textContent = ""; var h = t.insertRow(); ["Order","Type","Payment","Email","Total","Confirmation","Label","Shipment","Actions"].forEach(function (x) { var th = document.createElement("th"); th.textContent = x; h.appendChild(th); });' +

'o.forEach(function (x) { var tr = t.insertRow(); var num = x.order_seq === null ? x.reference : "#" + (x.is_test ? "T" : "") + String(x.order_seq).padStart(4, "0"); cell(tr, num); cell(tr, x.is_test ? "Test" : "Real"); cell(tr, x.status + (x.review_note ? ": " + x.review_note : "") + (x.verified_by ? " (" + x.verified_by + ")" : "")); cell(tr, x.email); cell(tr, "$" + x.charge_usd); cell(tr, x.email_status + (x.email_error ? ": " + x.email_error : "")); cell(tr, (x.label_status || "-") + (x.tracking_number ? " " + x.tracking_number : "") + (x.label_error ? ": " + x.label_error : "")); cell(tr, x.shipment_status + " / tracking email " + x.ship_email_status + (x.ship_email_error ? ": " + x.ship_email_error : ""));' +

'var a = tr.insertCell();' +

'if (x.status === "awaiting_payment") btn(a, "Check payment now", function () { return api("/check", { reference: x.reference }); });' +

'if (x.status === "needs_review") { btn(a, "Recheck", function () { return api("/recheck", { reference: x.reference }); }); btn(a, "Approve after manual check", function () { if (!confirm("Approve only after you confirmed this exact payment, amount and USD, in your BrokkRPay dashboard.")) return null; return api("/approve", { reference: x.reference }); }); }' +

'if (x.status === "paid") { btn(a, "Resend confirmation", function () { return api("/resend", { reference: x.reference, kind: "confirmation" }); }); if (!x.is_test && (!x.label_status || x.label_status === "failed")) btn(a, "Create label", function () { return api("/create-label", { reference: x.reference }); }); if (x.shipment_status !== "shipped") btn(a, "Confirm shipped", function () { var tn = prompt("Tracking number", x.tracking_number || ""); if (!tn) return null; return api("/confirm-shipped", { reference: x.reference, trackingNumber: tn }); }); else btn(a, "Resend tracking email", function () { return api("/resend", { reference: x.reference, kind: "tracking" }); }); } }); }' +

'function load() { api("/config").then(function (c) { $("cfg").textContent = "Mode: " + c.mode + " | public endpoints: " + c.publicApiEnabled + " | emails: " + c.emailsEnabled + " | labels: " + c.labelsEnabled + " (auto: " + c.labelsAuto + ") | amount check set up: " + c.amountCheckConfigured + " | test key confirmed: " + c.brokkrKeyIsTest + " | live payments approved: " + c.livePaymentsApproved; }).catch(function () {}); api("/orders").then(show).catch(function (e) { $("msg").textContent = e.message; }); }' +

'$("reload").onclick = load;' +
'var passBtn = document.createElement("button");' +
'passBtn.textContent = "Generate Test Pass";' +
'$("reload").after(passBtn);' +
'passBtn.onclick = function () {' +
'passBtn.disabled = true;' +
'api("/sandbox-pass", {}).then(function(d) {' +
'prompt("Test pass - expires in 15 minutes", d.pass);' +
'}).catch(function(e) {' +
'$("msg").textContent = e.message;' +
'}).finally(function() {' +
'passBtn.disabled = false;' +
'});' +
'};' +
'var carrierEmailBtn = document.createElement("button");' +
'carrierEmailBtn.textContent = "Test Carrier Emails";' +
'$("reload").after(carrierEmailBtn);' +
'carrierEmailBtn.onclick = function () {' +
'carrierEmailBtn.disabled = true;' +
'$("msg").textContent = "Testing carrier emails...";' +
'api("/test-carrier-emails").then(function(d) {' +
'$("raw").hidden = false;' +
'$("raw").textContent = JSON.stringify(d,null,2);' +
'$("msg").textContent = "Carrier email test completed. Review results.";' +
'load();' +
'}).catch(function(e){$("msg").textContent = e.message;})' +
'.finally(function(){carrierEmailBtn.disabled = false;});' +
'};' +

'var trackingBtn = document.createElement("button");' +
'trackingBtn.textContent = "Test Carrier Tracking";' +
'$("reload").after(trackingBtn);' +
'trackingBtn.onclick = function () {' +
'$("msg").textContent = "Testing carrier tracking...";' +
'api("/test-tracking").then(function (d) {' +
'$("raw").hidden = false;' +
'$("raw").textContent = JSON.stringify(d, null, 2);' +
'$("msg").textContent = d.results.every(function(r){return r.passed;}) ? "All tracking tests passed." : "Tracking test failed.";' +
'}).catch(function(e){$("msg").textContent = e.message;});' +
'};' +
'$("test").onclick = function () { $("msg").textContent = "Sending..."; api("/test-order", { email: $("email").value }).then(function (d) { $("msg").textContent = "Test order " + d.order + ": confirmation " + d.confirmation; load(); }).catch(function (e) { $("msg").textContent = e.message; }); };' +

'$("inspect").onclick = function () { api("/inspect?ref=" + encodeURIComponent($("ref").value.trim())).then(function (d) { $("raw").hidden = false; $("raw").textContent = d.raw; }).catch(function (e) { $("msg").textContent = e.message; }); };' +

'load();' +

'</' + 'script></body></html>';

// ---------- router ----------
async function sandboxPassHash(value) {
  const bytes = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

async function createSandboxPass(env) {
  if (!flag(env, 'SANDBOX_ENABLED')) {
    throw new HttpError(403, 'Sandbox is disabled.');
  }

  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const pass = 'TP-' + Array.from(bytes)
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');

  const expiresAt = new Date(
    Date.now() + 15 * 60 * 1000
  ).toISOString();

  await run(
    env,
    'INSERT INTO test_passes (hash, created_at, expires_at) VALUES (?, ?, ?)',
    await sandboxPassHash(pass),
    now(),
    expiresAt
  );

  return { pass, expiresAt };
}
async function consumeSandboxPass(env, pass) {
  if (!flag(env, 'SANDBOX_ENABLED') || isLive(env)) {
    throw new HttpError(403, 'Sandbox is disabled.');
  }

  if (!/^TP-[a-f0-9]{48}$/.test(String(pass || ''))) {
    throw new HttpError(403, 'Invalid test pass.');
  }

  const hash = await sandboxPassHash(pass);
  const time = now();

  const result = await run(
    env,
    `UPDATE test_passes SET used_at = ?
     WHERE hash = ?
     AND used_at IS NULL
     AND expires_at > ?`,
    time, hash, time
  );

  if (result.meta.changes !== 1) {
    throw new HttpError(403, 'Pass expired or already used.');
  }
}
async function sandboxCheckout(req, env) {
  if (!flag(env, 'SANDBOX_ENABLED') || isLive(env)) {
    throw new HttpError(403, 'Sandbox disabled.');
  }

  const b = await req.json();
  const email = String(b.email || '').trim();

  if (!env.TEST_EMAIL ||
      email.toLowerCase() !== env.TEST_EMAIL.toLowerCase()) {
    throw new HttpError(403, 'Only the test email is permitted.');
  }

  const address = cleanAddress(b.address);

  await consumeSandboxPass(env, b.pass);

  const reference = 'TEST-' + rand();

  await insertOrder(env, {
    reference,
    is_test: 1,
    status: 'paid',
    email,
    ship_to: address,
    items: [{
      name: 'Sample Empty Package',
      size: 'Sample',
      qty: 1,
      unitCents: 0,
      listCents: 0
    }],
    subtotal_cents: 0,
    shipping_cents: 0,
    charge_usd: 0,
    label_status: 'pending',
    verified_by: 'sandbox-test',
    paid_at: now()
  });

  const order = await advance(env, reference);

  return {
    reference,
    orderNumber: label(order),
    emailStatus: order.email_status,
    isTest: true
  };
}
export default {

async fetch(req, env) {

const url = new URL(req.url);

const c = corsHeaders(env);

try {

if (!env.DB) throw new HttpError(500, 'The database is not connected. Add the D1 binding named DB.');

if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: c });

if (url.pathname === '/admin' && req.method === 'GET') {

return new Response(ADMIN_HTML, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' } });

}

if (url.pathname.indexOf('/admin/api/') === 0) {

requireAdmin(req, env);

return await admin(req, env, url);

}

if (url.pathname === '/api/quote' && req.method === 'POST') return json(await quote(req, env), 200, c);
if (url.pathname === '/api/sandbox-checkout' &&
    req.method === 'POST') {
  return json(await sandboxCheckout(req, env), 200, c);
}
if (url.pathname === '/api/checkout' && req.method === 'POST') return json(await checkout(req, env), 200, c);

if (url.pathname === '/api/status' && req.method === 'GET') return json(await status(url, env), 200, c);

return json({ error: 'Not found' }, 404, c);

} catch (e) {

const known = e instanceof HttpError;

if (!known) console.error(e);

return json({ error: known ? e.message : 'Something went wrong. Please try again.' }, known ? e.status : 500, c);

}

},

async scheduled(event, env, ctx) {
  if (isLive(env)) {
    await checkCarrierTracking(env);
    await sweep(env);
    return;
  }
  if (!flag(env, 'EMAILS_ENABLED') || !env.TEST_EMAIL) return;

  const res = await all(env,
    "SELECT * FROM orders WHERE is_test = 1 AND status = 'paid' AND LOWER(email) = LOWER(?) AND simulation_started_at IS NOT NULL AND email_status = 'sent' AND delivered_email_status = 'pending'",
    env.TEST_EMAIL
  );

  for (const row of res.results) {
    try {
      const elapsed = Date.now() - Date.parse(row.simulation_started_at);

      if (elapsed >= 60000 && row.ship_email_status === 'pending') {
        await run(env,
          "UPDATE orders SET shipment_status = 'shipped', tracking_number = 'TEST123456789' WHERE reference = ? AND is_test = 1 AND ship_email_status = 'pending'",
          row.reference
        );

        await advance(env, row.reference);

      } else if (elapsed >= 120000 && row.ship_email_status === 'sent') {
        await run(env,
          "UPDATE orders SET delivered_at = ? WHERE reference = ? AND is_test = 1 AND delivered_at IS NULL",
          new Date().toISOString(),
          row.reference
        );

        await advance(env, row.reference);
      }
    } catch (e) {
      console.error('Simulation failed', row.reference, e.message);
    }
  }
},

};


function deliveredEmail(env, o) {
  const n = label(o);

  return {
    subject: (o.is_test ? 'TEST — ' : '') +
      'UNIV Labs | Order ' + n + ' Delivered',
    html: deliveredEmailPreview(o),
    text: 'Your order ' + n + ' has been delivered.\nQuestions: shipping.univ@gmail.com'
  };
}

function deliveredEmailPreview(o = null) {
  const n = o ? label(o) : '#T0013';
  const tracking = o ? o.tracking_number || '' : 'TEST123456789';

  const button = o && o.tracking_url
    ? `<a href="${esc(o.tracking_url)}" style="display:inline-block;background:#F5E200;color:#000000;padding:16px 28px;border-radius:8px;font-weight:bold;text-decoration:none;">
        View Delivery Status
       </a>`
    : '';

  return `
  <div style="background:#0A0A0A;color:#FFFFFF;padding:24px 16px;font-family:Arial,sans-serif;text-align:center;">

    <div style="background:#121212;border:1px solid #333333;border-radius:16px;padding:30px 20px;">

      <div style="background:#F5E200;color:#000000;border-radius:50%;width:58px;height:58px;line-height:58px;font-size:32px;margin:0 auto;">
        &#10003;
      </div>

      <h1 style="color:#FFFFFF;font-size:26px;margin:24px 0 12px;">
        Your shipment has arrived.
      </h1>

      <p style="color:#999999;font-size:15px;">
        Your UNIV Labs order has been successfully delivered.
      </p>

      <div style="background:#0D0D0D;border:1px solid #333333;border-radius:12px;padding:22px;margin:24px 0;">

        <p style="color:#999999;font-size:12px;letter-spacing:2px;">
          ORDER NUMBER
        </p>

        <h2 style="color:#FFFFFF;">
          ${esc(n)}
        </h2>

        <p style="color:#999999;font-size:12px;">
          TRACKING NUMBER
        </p>

        <h3 style="color:#FFFFFF;">
          ${esc(tracking)}
        </h3>

        ${button}

      </div>

      <div style="background:#0D0D0D;border:1px solid #333333;border-radius:12px;padding:20px;margin-top:28px;text-align:left;">

        <h3 style="color:#FFFFFF;">
          Something not right?
        </h3>

        <p style="color:#999999;line-height:1.6;">
          If you have any questions regarding your delivery, our support team is here to help.
        </p>

        <a href="mailto:shipping.univ@gmail.com" style="color:#F5E200;font-weight:bold;text-decoration:none;">
          Contact Customer Support
        </a>

      </div>

    </div>

    <p style="color:#999999;font-size:12px;margin-top:30px;">
      &copy; 2026 UNIV Labs. All rights reserved.
    </p>

    ${!o || o.is_test ? '<p style="color:#777777;font-size:11px;">Test preview only.</p>' : ''}

  </div>`;
}
