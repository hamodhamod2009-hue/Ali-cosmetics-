const http = require('http');
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

pool.query('SELECT 1').then(() => console.log('Postgres connected')).catch(err => console.error('Postgres connection error:', err.message));
pool.query(`CREATE TABLE IF NOT EXISTS app_data (id INTEGER PRIMARY KEY, data JSONB NOT NULL DEFAULT '{}'::jsonb)`).then(() => console.log('app_data table ready')).catch(err => console.error('Table create error:', err.message));
function readJson(req){return new Promise((resolve,reject)=>{let body='';req.on('data',c=>body+=c);req.on('end',()=>{try{resolve(body?JSON.parse(body):{});}catch(e){reject(e);}});req.on('error',reject);});}
async function getAppData(){const r=await pool.query('SELECT data FROM app_data WHERE id=1');return r.rows[0]?.data||null;}
async function saveAppData(data){await pool.query('INSERT INTO app_data (id,data) VALUES (1,$1::jsonb) ON CONFLICT (id) DO UPDATE SET data=EXCLUDED.data',[JSON.stringify(data)]);}
const PORT = Number(process.env.PORT) || 3000;
const ROOT = __dirname;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function send(res, status, body, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, {
    'Content-Type': type,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
'Referrer-Policy': 'same-origin',

'Access-Control-Allow-Origin': 'https://ali-cosmetics.com',

'Access-Control-Allow-Headers': 'Content-Type, X-Sync-Secret',

'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
  });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
if (req.method === 'OPTIONS') return send(res, 204, '');
  if (url.pathname === '/health') {
    return send(res, 200, JSON.stringify({ ok: true, app: 'Ali Cosmetics' }), 'application/json; charset=utf-8');
  }
if (url.pathname === '/api/data' && req.method === 'GET') { if (!process.env.SYNC_SECRET || req.headers['x-sync-secret'] !== process.env.SYNC_SECRET) return send(res, 403, 'Forbidden'); const data = await getAppData(); return send(res, 200, JSON.stringify(data || {}), 'application/json; charset=utf-8'); }
if (url.pathname === '/api/data' && req.method === 'POST') { if (!process.env.SYNC_SECRET || req.headers['x-sync-secret'] !== process.env.SYNC_SECRET) return send(res, 403, 'Forbidden'); const current = await getAppData(); if (current && Object.keys(current).length) return send(res, 409, 'Cloud data already exists'); const data = await readJson(req); if (!data || !Array.isArray(data.products) || !Array.isArray(data.sales) || !data.products.length || !data.sales.length) return send(res, 400, 'Invalid or empty store data'); await saveAppData(data); return send(res, 200, JSON.stringify({ok:true,products:data.products.length,sales:data.sales.length}), 'application/json; charset=utf-8'); }
 if (url.pathname === '/api/sync' && req.method === 'GET') {

  if (!process.env.SYNC_SECRET || req.headers['x-sync-secret'] !== process.env.SYNC_SECRET) return send(res, 403, 'Forbidden');

  try {

    const r = await pool.query("SELECT data, md5(data::text) AS revision FROM app_data WHERE id=1");

    if (!r.rows.length) return send(res, 404, 'No cloud data');

    return send(res, 200, JSON.stringify(r.rows[0]), 'application/json; charset=utf-8');

  } catch (e) {

    return send(res, 500, 'Sync read failed');

  }

}
if (url.pathname === '/api/sync' && req.method === 'POST') {

  if (!process.env.SYNC_SECRET || req.headers['x-sync-secret'] !== process.env.SYNC_SECRET) return send(res, 403, 'Forbidden');

  try {

    const {data, revision} = await readJson(req);

    const keys = ['products','sales','purchases','payments','supplierDebts','supplierPayments','expenses','users'];

    if (!data || !keys.every(k => Array.isArray(data[k])) || !data.products.length || !data.sales.length || typeof revision !== 'string') return send(res, 400, 'Invalid data');

    await pool.query("CREATE TABLE IF NOT EXISTS app_data_history (id BIGSERIAL PRIMARY KEY, saved_at TIMESTAMPTZ DEFAULT NOW(), data JSONB NOT NULL)");

    const client = await pool.connect();

    try {

      await client.query('BEGIN');

      const old = await client.query("SELECT data, md5(data::text) AS revision FROM app_data WHERE id=1 FOR UPDATE");

      if (!old.rows.length || old.rows[0].revision !== revision) {

        await client.query('ROLLBACK');

        return send(res, 409, 'Revision conflict');

      }

      await client.query('INSERT INTO app_data_history(data) VALUES ($1::jsonb)', [JSON.stringify(old.rows[0].data)]);

      const result = await client.query("UPDATE app_data SET data=$1::jsonb WHERE id=1 RETURNING md5(data::text) AS revision", [JSON.stringify(data)]);

      await client.query('COMMIT');

      return send(res, 200, JSON.stringify({ok:true,revision:result.rows[0].revision}), 'application/json; charset=utf-8');

    } catch(e) {

      await client.query('ROLLBACK');

      throw e;

    } finally {

      client.release();

    }

  } catch(e) {

    return send(res, 500, 'Sync write failed');

  }

}

let pathname;
  try { pathname = decodeURIComponent(url.pathname); }
  catch { return send(res, 400, 'Bad request'); }

  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const requested = path.resolve(ROOT, relative);
  if (!requested.startsWith(path.resolve(ROOT) + path.sep)) return send(res, 403, 'Forbidden');

  fs.stat(requested, (err, stat) => {
    let file = requested;
    if (!err && stat.isDirectory()) file = path.join(requested, 'index.html');

    fs.readFile(file, (readErr, data) => {
      if (readErr) {
        // Single-page fallback.
        return fs.readFile(path.join(ROOT, 'index.html'), (fallbackErr, html) => {
          if (fallbackErr) return send(res, 404, 'Not found');
          send(res, 200, html, MIME['.html']);
        });
      }
      send(res, 200, data, MIME[path.extname(file).toLowerCase()] || 'application/octet-stream');
    });
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Ali Cosmetics running at http://localhost:${PORT}`);
});
