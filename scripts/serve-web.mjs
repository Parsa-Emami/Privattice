import http from 'node:http';
import { readFile, realpath, stat } from 'node:fs/promises';
import { resolve, relative, extname, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { validateRuntimeConfig } from '../apps/web/src/lib/runtime-config.mjs';

const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const csp = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'";
const MAX_ENGINE_REQUEST_BYTES = 16 * 1024 * 1024; // Keep in sync with internal/contracts.MaxRequestBytes.
const engineRoutes = new Map([
  ['/api/engine/v1/health', '/healthz'],
  ['/api/engine/v1/meta', '/api/v1/meta'],
  ['/api/engine/v1/contracts/validate', '/api/v1/contracts/validate'],
  ['/api/engine/v1/snapshots', '/api/v1/snapshots'],
  ['/api/engine/v1/graph/projection', '/api/v1/graph/projection'],
  ['/api/engine/v1/graph/rebuild', '/api/v1/graph/rebuild'],
  ['/api/engine/v1/graph/paths', '/api/v1/graph/paths'],
  ['/api/engine/v1/inventory/resolve', '/api/v1/inventory/resolve'],
  ['/api/engine/v1/graph/simulate', '/api/v1/graph/simulate'],
  ['/api/engine/v1/inventory/diff', '/api/v1/inventory/diff'],
  ['/api/engine/v1/inventory/history', '/api/v1/inventory/history'],
  ['/api/engine/v1/export/analysis', '/api/v1/export/analysis'],
  ['/api/engine/v1/export/redacted', '/api/v1/export/redacted'],
  ['/api/engine/v1/auth/session', '/api/v1/auth/session'],
]);

function checkedEngineUrl(value) {
  if (!value) return null;
  const url = new URL(value);
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  if (url.protocol !== 'http:' || !['127.0.0.1', '::1'].includes(hostname) || !url.port || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Engine upstream must be an explicit HTTP loopback origin.');
  }
  return url.origin;
}

export function createWebServer({ root, config, projectId, engineUrl = null }) {
  const valid = validateRuntimeConfig(config, projectId);
  const engineBase = checkedEngineUrl(engineUrl);
  const publicRoot = resolve(root);
  const MAX_CONCURRENT_ENGINE_POSTS = 5;
  let activeEnginePosts = 0;
  const within = path => { const diff = relative(publicRoot, path); return diff !== '..' && !diff.startsWith('../') && !isAbsolute(diff); };
  const send = (req, res, status, body, type = 'application/json; charset=utf-8') => {
    const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body);
    res.writeHead(status, { 'Content-Type': type, 'Content-Length': bytes.length });
    res.end(req.method === 'HEAD' ? undefined : bytes);
  };
  const engineRequest = async (req, res, upstreamPath, requestBody = null) => {
    const abort = new AbortController();
    const disconnected = () => { if (!res.writableEnded) abort.abort(); };
    const cancellable = upstreamPath === '/api/v1/graph/paths' || upstreamPath === '/api/v1/inventory/resolve' || upstreamPath === '/api/v1/graph/simulate' || upstreamPath === '/api/v1/inventory/diff' || upstreamPath === '/api/v1/inventory/history' || upstreamPath === '/api/v1/export/analysis' || upstreamPath === '/api/v1/export/redacted';
    if (cancellable) { res.once('close', disconnected); if (res.destroyed) abort.abort(); }
    try {
      const headers = { accept: 'application/json' };
      const authValues=req.rawHeaders.filter((_,i)=>i%2===0&&req.rawHeaders[i].toLowerCase()==='authorization');
      if(authValues.length>1){send(req,res,401,JSON.stringify({error:'PRIVATE_AUTH_REQUIRED'}));return;}
      if(typeof req.headers.authorization==='string')headers.authorization=req.headers.authorization;
      const options = {
        method: req.method,
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        headers,
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(upstreamPath === '/api/v1/snapshots' ? 8000 : 2500)]),
      };
      if (requestBody !== null) {
        headers['content-type'] = 'application/json';
        options.body = requestBody;
      }
      const response = await fetch(engineBase + upstreamPath, options);
      const body = Buffer.from(await response.arrayBuffer());
      if (!res.destroyed) send(req, res, response.status, body);
    } catch {
      if (!res.destroyed) send(req, res, 503, '{"error":"engine_unavailable"}');
    } finally {
      if (cancellable) res.off('close', disconnected);
    }
  };
  return http.createServer({ requestTimeout: 15000, headersTimeout: 10000, keepAliveTimeout: 5000, maxHeaderSize: 16384 }, async (req, res) => {
    res.setHeader('Content-Security-Policy', csp);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Cache-Control', 'no-store');
    const localAuthority = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::([0-9]{1,5}))?$/i.exec(req.headers.host ?? '');
    if (!localAuthority || (localAuthority[1] && (Number(localAuthority[1]) < 1 || Number(localAuthority[1]) > 65535))) { send(req, res, 403, '{"error":"invalid_host"}'); return; }
    let path;
    try {
      path = decodeURIComponent((req.url ?? '/').split('?')[0]);
      if (!path.startsWith('/') || path.includes('\\') || path.includes('\0') || path.split('/').some(part => part.startsWith('.'))) throw new Error();
    } catch { send(req, res, 400, '{"error":"invalid_path"}'); return; }
    const contractValidationRoute = path === '/api/engine/v1/contracts/validate';
    const snapshotCommitRoute = path === '/api/engine/v1/snapshots';
    const projectionRoute = path === '/api/engine/v1/graph/projection' || path === '/api/engine/v1/graph/rebuild' || path === '/api/engine/v1/graph/paths' || path === '/api/engine/v1/inventory/resolve' || path === '/api/engine/v1/graph/simulate' || path === '/api/engine/v1/inventory/diff' || path === '/api/engine/v1/inventory/history' || path === '/api/engine/v1/export/analysis' || path === '/api/engine/v1/export/redacted';
    if ((projectionRoute || contractValidationRoute || snapshotCommitRoute || path === '/api/engine/v1/auth/session') && req.headers.origin !== undefined && req.headers.origin !== 'http://' + req.headers.host) { send(req,res,403,JSON.stringify({error:'GRAPH_ORIGIN_INVALID'})); return; }
    const postEngineRoute = contractValidationRoute || snapshotCommitRoute || projectionRoute;
    if (!['GET', 'HEAD'].includes(req.method ?? '') && !(postEngineRoute && req.method === 'POST')) {
      res.setHeader('Allow', postEngineRoute ? 'GET, HEAD, POST' : 'GET, HEAD');
      send(req, res, 405, '{"error":"method_not_allowed"}');
      return;
    }
    if (path === '/healthz') { send(req, res, 200, '{"status":"ok","scope":"web-shell"}'); return; }
    if (path === '/readyz') {
      try {
        await stat(resolve(publicRoot, 'index.html'));
        if (!engineBase) { send(req, res, 200, '{"status":"ready","scope":"web-shell","engineReady":false}'); return; }
        const response = await fetch(engineBase + '/readyz', { cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(1500) });
        if (!response.ok) { send(req, res, 503, '{"status":"not_ready","scope":"web-and-engine","engineReady":false}'); return; }
        const meta = await response.json();
        if (meta?.schemaVersion !== 1 || meta?.apiVersion !== 'v1' || meta?.service !== 'privattice-engine' || meta?.status !== 'ready' || typeof meta?.version !== 'string' || !Array.isArray(meta?.capabilities) || meta.capabilities.length !== 3 || meta.capabilities[0] !== 'health' || meta.capabilities[1] !== 'contract-validation' || meta.capabilities[2] !== 'snapshot-storage' || meta?.storageReady !== true || meta?.domainReady !== false) {
          send(req, res, 503, '{"status":"not_ready","scope":"web-and-engine","engineReady":false}');
          return;
        }
        send(req, res, 200, JSON.stringify({ status: 'ready', scope: 'web-and-engine', engineReady: true, storageReady: true, engineVersion: meta.version }));
      } catch { send(req, res, 503, '{"status":"not_ready","scope":"web-and-engine","engineReady":false}'); }
      return;
    }
    if (path === '/runtime-config.json') { send(req, res, 200, JSON.stringify(valid)); return; }
    if (engineRoutes.has(path)) {
      if (!engineBase) { send(req, res, 503, '{"error":"engine_not_integrated"}'); return; }
      if (postEngineRoute) {
        if (req.method !== 'POST') {
          res.setHeader('Allow', 'POST');
          send(req, res, 405, JSON.stringify({ error: 'METHOD_NOT_ALLOWED' }));
          return;
        }
        if (activeEnginePosts >= MAX_CONCURRENT_ENGINE_POSTS) {
          req.resume();
          const busy = snapshotCommitRoute
            ? { schema_version: 1, api_version: 'v1', request_id: null, status: 'rejected', result: null, errors: [{ code: 'STORAGE_QUEUE_FULL', path: '', message: 'The bounded storage request limit is full; retry with the same request_id.', retryable: true }] }
            : { error: 'ENGINE_BUSY' };
          send(req, res, 429, JSON.stringify(busy));
          return;
        }
        activeEnginePosts += 1;
        try {
          const mediaType = String(req.headers['content-type'] ?? '').split(';', 1)[0].trim().toLowerCase();
          if (mediaType !== 'application/json') {
            send(req, res, 415, JSON.stringify({ error: 'CONTENT_TYPE_UNSUPPORTED' }));
            return;
          }
          const requestLimit = projectionRoute ? 4096 : MAX_ENGINE_REQUEST_BYTES;
          const declaredLength = Number(req.headers['content-length'] ?? 0);
          if (Number.isFinite(declaredLength) && declaredLength > requestLimit) {
            req.resume();
            send(req, res, 413, JSON.stringify({ error: 'REQUEST_TOO_LARGE' }));
            return;
          }
          const chunks = [];
          let size = 0;
          let tooLarge = false;
          try {
            for await (const chunk of req) {
              size += chunk.length;
              if (size > requestLimit) {
                tooLarge = true;
                chunks.length = 0;
              } else if (!tooLarge) {
                chunks.push(chunk);
              }
            }
          } catch {
            send(req, res, 400, JSON.stringify({ error: 'INVALID_REQUEST_BODY' }));
            return;
          }
          if (tooLarge) {
            send(req, res, 413, JSON.stringify({ error: 'REQUEST_TOO_LARGE' }));
            return;
          }
          await engineRequest(req, res, engineRoutes.get(path), Buffer.concat(chunks));
        } finally {
          activeEnginePosts -= 1;
        }
        return;
      }
      if (!['GET', 'HEAD'].includes(req.method ?? '')) {
        res.setHeader('Allow', 'GET, HEAD');
        send(req, res, 405, '{"error":"method_not_allowed"}');
        return;
      }
      await engineRequest(req, res, engineRoutes.get(path));
      return;
    }
    if (path === '/api' || path.startsWith('/api/')) {
      send(req, res, engineBase ? 404 : 503, engineBase ? '{"error":"route_not_implemented"}' : '{"error":"engine_not_integrated"}');
      return;
    }
    const asset = path.startsWith('/assets/');
    if (!(asset || ['/', '/index.html', '/icon.svg', '/manifest.webmanifest', '/robots.txt'].includes(path))) { send(req, res, 404, '{"error":"not_found"}'); return; }
    try {
      const filename = await realpath(resolve(publicRoot, '.' + (path === '/' ? '/index.html' : path)));
      if (!within(filename) || !(await stat(filename)).isFile()) { send(req, res, 404, '{"error":"not_found"}'); return; }
      const bytes = await readFile(filename);
      res.writeHead(200, { 'Content-Type': types[extname(filename)] ?? 'application/octet-stream', 'Content-Length': bytes.length, 'Cache-Control': asset ? 'public, max-age=31536000, immutable' : 'no-store' });
      res.end(req.method === 'HEAD' ? undefined : bytes);
    } catch { send(req, res, 404, '{"error":"not_found"}'); }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const options = { host: '127.0.0.1', port: '4173', root: 'dist/web', config: 'ops/web/runtime-config.json' };
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i].slice(2);
    if (!args[i].startsWith('--') || !Object.hasOwn(options, key) || !args[i + 1]) throw new Error('Usage: node scripts/serve-web.mjs [--host 127.0.0.1] [--port 4173] [--root dist/web] [--config ops/web/runtime-config.json]');
    options[key] = args[i + 1];
  }
  if (!['127.0.0.1', '::1'].includes(options.host)) throw new Error('Bind to loopback and use the documented TLS proxy.');
  if (!/^\d+$/.test(options.port) || +options.port < 1 || +options.port > 65535) throw new Error('Invalid port.');
  const product = JSON.parse(await readFile(new URL('../ops/web/brand.json', import.meta.url), 'utf8'));
  const config = JSON.parse(await readFile(resolve(options.config), 'utf8'));
  await stat(resolve(options.root, 'index.html'));
  const server = createWebServer({ root: options.root, config, projectId: product.slug });
  server.maxRequestsPerSocket = 1000;
  server.on('error', error => { console.error(error.message); process.exitCode = 1; });
  server.listen(+options.port, options.host, () => console.log(JSON.stringify({ service: product.slug + '-web', host: options.host, port: +options.port, engineReady: false })));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => { server.closeAllConnections(); process.exit(1); }, 10000).unref();
  });
}
