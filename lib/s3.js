'use strict';
// A small client for any S3-compatible storage (Backblaze B2, Cloudflare R2, Amazon S3, MinIO...): put / get / list / delete, signed with AWS Signature V4 using only node's crypto.
// It is used for the off-site copy of the backups. Settings come from environment variables (see cfg()); nothing here runs unless they are all set.
const crypto = require('crypto'), https = require('https'), http = require('http'), fs = require('fs'), { pipeline } = require('stream/promises');

const hmac = (k, d) => crypto.createHmac('sha256', k).update(d).digest();
const sha = d => crypto.createHash('sha256').update(d).digest('hex');
const enc = s => encodeURIComponent(s).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());   // RFC 3986, as AWS wants it
const encPath = p => p.split('/').map(enc).join('/');
const amz = d => d.toISOString().replace(/[:-]|\.\d{3}/g, '');   // 20130524T000000Z

// env -> { endpoint, bucket, region, key, secret, prefix, style } or null when not (fully) set
function cfg(env = process.env) {
  const bucket = (env.BACKUP_S3_BUCKET || '').trim(), key = (env.BACKUP_S3_KEY || '').trim(), secret = (env.BACKUP_S3_SECRET || '').trim();
  if (!bucket || !key || !secret) return null;
  const region = (env.BACKUP_S3_REGION || 'us-east-1').trim();
  let endpoint = (env.BACKUP_S3_ENDPOINT || '').trim().replace(/\/+$/, ''), style = (env.BACKUP_S3_STYLE || '').trim().toLowerCase();
  if (!endpoint) { endpoint = `https://s3.${region}.amazonaws.com`; style = style || 'virtual'; }
  if (!/^https?:\/\//i.test(endpoint)) endpoint = 'https://' + endpoint;
  return { endpoint, bucket, region, key, secret, prefix: (env.BACKUP_S3_PREFIX || 'topgfleet').trim().replace(/^\/+|\/+$/g, ''), style: style === 'virtual' ? 'virtual' : 'path' };
}

// the signed headers of one request. `date` is a Date (tests give a fixed one). Returns { url, headers, host, path }.
function sign(c, { method, objKey = '', query = {}, headers = {}, payloadHash = 'UNSIGNED-PAYLOAD', date = new Date(), service = 's3' }) {
  const u = new URL(c.endpoint); let host = u.host, path = (u.pathname.replace(/\/+$/, '')) + '/' + (c.style === 'virtual' ? '' : c.bucket + (objKey ? '/' : '')) + encPath(objKey);
  if (c.style === 'virtual') host = c.bucket + '.' + u.host;
  if (c.style === 'path' && !objKey) path = u.pathname.replace(/\/+$/, '') + '/' + c.bucket;
  if (c.style === 'virtual' && !objKey) path = u.pathname.replace(/\/+$/, '') + '/';
  const t = amz(date), day = t.slice(0, 8);
  const h = { host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': t };
  for (const [k, v] of Object.entries(headers)) h[k.toLowerCase()] = String(v).trim().replace(/\s+/g, ' ');
  const names = Object.keys(h).sort(), signed = names.join(';');
  const qs = Object.keys(query).sort().map(k => enc(k) + '=' + enc(String(query[k]))).join('&');
  const canon = [method, path, qs, names.map(k => k + ':' + h[k] + '\n').join(''), signed, payloadHash].join('\n');
  const scope = `${day}/${c.region}/${service}/aws4_request`, sts = ['AWS4-HMAC-SHA256', t, scope, sha(canon)].join('\n');
  const kSign = hmac(hmac(hmac(hmac('AWS4' + c.secret, day), c.region), service), 'aws4_request');
  const signature = crypto.createHmac('sha256', kSign).update(sts).digest('hex');
  h.authorization = `AWS4-HMAC-SHA256 Credential=${c.key}/${scope},SignedHeaders=${signed},Signature=${signature}`;
  return { url: `${u.protocol}//${host}${path}${qs ? '?' + qs : ''}`, headers: h, host, path, canon, signature };
}

function send(c, o, body) {   // body: undefined | Buffer | { file, size }
  return new Promise((resolve, reject) => {
    const s = sign(c, { ...o, payloadHash: o.payloadHash || (body && body.file ? 'UNSIGNED-PAYLOAD' : sha(body || '')) });
    const url = new URL(s.url), lib = url.protocol === 'http:' ? http : https, hd = { ...s.headers };
    if (body && body.file) hd['content-length'] = body.size; else if (body) hd['content-length'] = body.length; else if (o.method === 'PUT' || o.method === 'POST') hd['content-length'] = 0;
    const rq = lib.request({ method: o.method, hostname: url.hostname, port: url.port || undefined, path: url.pathname + url.search, headers: hd, timeout: o.timeout || 120000 }, res => {
      if (o.toFile && res.statusCode === 200) { pipeline(res, fs.createWriteStream(o.toFile, { mode: 0o600 })).then(() => resolve({ status: 200, headers: res.headers, body: '' }), reject); return; }
      const parts = []; res.on('data', d => parts.push(d)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts).toString('utf8') }));
    });
    rq.on('timeout', () => rq.destroy(new Error('timeout'))); rq.on('error', reject);
    if (body && body.file) pipeline(fs.createReadStream(body.file), rq).catch(reject); else rq.end(body);
  });
}
const full = (c, k) => (c.prefix ? c.prefix + '/' : '') + String(k).replace(/^\/+/, '');
const unxml = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const fail = (r, what) => { const m = /<Message>([^<]*)<\/Message>/.exec(r.body || ''); return new Error(`${what}: ${r.status}${m ? ' ' + unxml(m[1]).slice(0, 160) : ''}`); };

async function put(c, k, src, mime) {   // src: Buffer | file path
  const body = Buffer.isBuffer(src) ? src : { file: src, size: fs.statSync(src).size };
  const r = await send(c, { method: 'PUT', objKey: full(c, k), headers: { 'content-type': mime || 'application/octet-stream' } }, body);
  if (r.status < 200 || r.status > 299) throw fail(r, 'upload ' + k); return true;
}
async function get(c, k, toFile) {
  const r = await send(c, { method: 'GET', objKey: full(c, k), toFile });
  if (r.status !== 200) throw fail(r, 'download ' + k); return toFile ? true : r.body;
}
async function head(c, k) { const r = await send(c, { method: 'HEAD', objKey: full(c, k) }); return r.status === 200 ? { size: +r.headers['content-length'] || 0 } : null; }
async function del(c, k) { const r = await send(c, { method: 'DELETE', objKey: full(c, k) }); if (r.status !== 204 && r.status !== 200 && r.status !== 404) throw fail(r, 'delete ' + k); return true; }
async function list(c, prefix = '') {   // every object under prefix: [{ key (without the configured prefix), size, at }]
  const out = [], base = full(c, prefix); let token = '';
  for (let page = 0; page < 200; page++) {
    const query = { 'list-type': '2', prefix: base }; if (token) query['continuation-token'] = token;
    const r = await send(c, { method: 'GET', objKey: '', query });
    if (r.status !== 200) throw fail(r, 'list');
    for (const m of r.body.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
      const k = /<Key>([\s\S]*?)<\/Key>/.exec(m[1]), sz = /<Size>(\d+)<\/Size>/.exec(m[1]), lm = /<LastModified>([^<]*)<\/LastModified>/.exec(m[1]);
      if (k) { const key = unxml(k[1]), root = c.prefix ? c.prefix + '/' : ''; out.push({ key: root && key.startsWith(root) ? key.slice(root.length) : key, size: sz ? +sz[1] : 0, at: lm ? lm[1] : '' }); }
    }
    const nx = /<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(r.body);
    if (/<IsTruncated>true<\/IsTruncated>/.test(r.body) && nx) token = unxml(nx[1]); else break;
  }
  return out;
}
module.exports = { cfg, sign, put, get, head, del, list, amz, sha };
