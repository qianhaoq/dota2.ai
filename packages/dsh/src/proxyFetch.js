import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { Readable } from 'node:stream';

const MAX_CONNECT_HEADER_BYTES = 16 * 1024;
const MAX_REDIRECTS = 5;
const BODY_LESS_STATUS = new Set([101, 204, 205, 304]);
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

const stripBrackets = (host) => (host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host);
const sniOption = (host) => (host && !net.isIP(host) ? { servername: host } : {});
const defaultPort = (protocol) => (protocol === 'https:' ? 443 : 80);

function targetPortOf(url) {
  return url.port ? Number(url.port) : defaultPort(url.protocol);
}

/** Match a target URL against a comma-separated NO_PROXY / no_proxy list. */
export function matchesNoProxy(targetUrl, noProxyRaw) {
  const raw = String(noProxyRaw ?? '').trim();
  if (!raw) return false;
  const host = stripBrackets(targetUrl.hostname).toLowerCase();
  const port = String(targetPortOf(targetUrl));
  for (const tokenRaw of raw.split(',')) {
    const token = tokenRaw.trim().toLowerCase();
    if (!token) continue;
    if (token === '*') return true;
    let entryHost = token;
    let entryPort = null;
    if (token.startsWith('[')) {
      const end = token.indexOf(']');
      if (end > 0) {
        entryHost = token.slice(1, end);
        if (token[end + 1] === ':') entryPort = token.slice(end + 2);
      }
    } else {
      const colon = token.lastIndexOf(':');
      if (colon > 0 && /^\d+$/.test(token.slice(colon + 1))) {
        entryHost = token.slice(0, colon);
        entryPort = token.slice(colon + 1);
      }
    }
    if (entryPort && entryPort !== port) continue;
    const suffix = entryHost.startsWith('.') ? entryHost.slice(1) : entryHost;
    if (!suffix) continue;
    if (host === suffix || host.endsWith(`.${suffix}`)) return true;
  }
  return false;
}

/**
 * Resolve which HTTP/HTTPS proxy URL applies to `target`, or `null` when direct fetch should be used.
 * Never returns raw credentials inside diagnostic `reason` strings.
 */
export function resolveProxyForUrl(target, { proxy = '', env = process.env } = {}) {
  let targetUrl;
  try {
    targetUrl = target instanceof URL ? target : new URL(String(target));
  } catch {
    return { proxyUrl: null, reason: null };
  }
  if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') {
    return { proxyUrl: null, reason: null };
  }

  const explicitProxy = String(proxy ?? '').trim();
  if (!explicitProxy && String(env?.NODE_USE_ENV_PROXY ?? '').trim() === '1') {
    return { proxyUrl: null, reason: 'native_env_proxy' };
  }

  const noProxy = (typeof env?.no_proxy === 'string' && env.no_proxy.trim() ? env.no_proxy : env?.NO_PROXY) ?? '';
  if (matchesNoProxy(targetUrl, noProxy)) {
    return { proxyUrl: null, reason: 'no_proxy' };
  }

  const envCandidate = targetUrl.protocol === 'https:'
    ? (env?.https_proxy || env?.HTTPS_PROXY || env?.all_proxy || env?.ALL_PROXY || '')
    : (env?.http_proxy || env?.HTTP_PROXY || env?.all_proxy || env?.ALL_PROXY || '');
  const raw = explicitProxy || String(envCandidate).trim();
  if (!raw) return { proxyUrl: null, reason: null };
  if (/[\r\n]/.test(raw)) return { proxyUrl: null, reason: 'invalid_proxy_url' };

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return { proxyUrl: null, reason: 'invalid_proxy_url' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { proxyUrl: null, reason: 'unsupported_proxy_scheme', scheme: parsed.protocol.replace(/:$/, '') };
  }
  if (!parsed.hostname) return { proxyUrl: null, reason: 'invalid_proxy_url' };
  const port = targetPortOf(parsed);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { proxyUrl: null, reason: 'invalid_proxy_url' };
  }
  return { proxyUrl: parsed, reason: null };
}

function normalizeHeaders(headersInit) {
  const out = {};
  if (!headersInit) return out;
  if (headersInit instanceof Headers) {
    headersInit.forEach((v, k) => { out[k] = v; });
    return out;
  }
  if (Array.isArray(headersInit)) {
    for (const pair of headersInit) {
      if (Array.isArray(pair) && pair.length >= 2) out[String(pair[0])] = String(pair[1]);
    }
    return out;
  }
  if (typeof headersInit === 'object') {
    for (const [k, v] of Object.entries(headersInit)) {
      if (v !== undefined) out[k] = String(v);
    }
  }
  return out;
}

function safeDecodeComponent(str) {
  try {
    return decodeURIComponent(str);
  } catch {
    return str;
  }
}

function proxyAuthHeader(proxyUrl) {
  if (!proxyUrl.username && !proxyUrl.password) return null;
  const user = safeDecodeComponent(proxyUrl.username);
  const pass = safeDecodeComponent(proxyUrl.password);
  return `Basic ${Buffer.from(`${user}:${pass}`, 'utf8').toString('base64')}`;
}

function normalizeBody(body) {
  if (body == null) return null;
  if (Buffer.isBuffer(body)) return body;
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (body instanceof Uint8Array) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  return Buffer.from(String(body), 'utf8');
}

function abortError(signal) {
  return signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError');
}

/** Establish an HTTP CONNECT tunnel socket through `proxyUrl` to `targetUrl`. */
function openConnectTunnel(proxyUrl, targetUrl, { signal, proxyTlsOptions } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(abortError(signal)); return; }
    const proxyHost = stripBrackets(proxyUrl.hostname);
    const proxyPort = targetPortOf(proxyUrl);
    const targetAuthority = `${targetUrl.hostname}:${targetPortOf(targetUrl)}`;
    const auth = proxyAuthHeader(proxyUrl);

    const socket = proxyUrl.protocol === 'https:'
      ? tls.connect({ host: proxyHost, port: proxyPort, ...sniOption(proxyHost), ...(proxyTlsOptions ?? {}) })
      : net.connect({ host: proxyHost, port: proxyPort });

    let settled = false;
    let buf = Buffer.alloc(0);
    const cleanup = () => {
      socket.removeListener('connect', onConnect);
      socket.removeListener('secureConnect', onConnect);
      socket.removeListener('data', onData);
      socket.removeListener('error', onError);
      socket.removeListener('end', onEnd);
      socket.removeListener('close', onClose);
      signal?.removeEventListener('abort', onAbort);
    };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      socket.destroy();
      reject(err);
    };
    const onAbort = () => fail(abortError(signal));
    const onError = (err) => fail(err);
    const onEnd = () => fail(new Error('Proxy closed connection before CONNECT completed'));
    const onClose = () => fail(new Error('Proxy connection closed during CONNECT'));
    const onConnect = () => {
      const lines = [
        `CONNECT ${targetAuthority} HTTP/1.1`,
        `Host: ${targetAuthority}`,
        'Proxy-Connection: Keep-Alive',
        ...(auth ? [`Proxy-Authorization: ${auth}`] : []),
        '',
        '',
      ];
      socket.write(lines.join('\r\n'));
    };
    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const endIdx = buf.indexOf('\r\n\r\n');
      if (endIdx < 0) {
        if (buf.length > MAX_CONNECT_HEADER_BYTES) fail(new Error('Proxy CONNECT response header too large'));
        return;
      }
      const head = buf.subarray(0, endIdx).toString('latin1');
      const statusLine = head.split('\r\n', 1)[0] ?? '';
      const m = /^HTTP\/1\.[01]\s+(\d{3})\b/.exec(statusLine);
      if (!m || Number(m[1]) !== 200) {
        fail(new Error(`Proxy CONNECT failed: ${statusLine || 'invalid response'}`));
        return;
      }
      settled = true;
      cleanup();
      const rest = buf.subarray(endIdx + 4);
      if (rest.length > 0) socket.unshift(rest);
      resolve(socket);
    };

    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    socket.on(proxyUrl.protocol === 'https:' ? 'secureConnect' : 'connect', onConnect);
    socket.on('data', onData);
    socket.on('error', onError);
    socket.on('end', onEnd);
    socket.on('close', onClose);
  });
}

function toWebResponse(res, method, signal) {
  const headers = new Headers();
  for (const [k, v] of Object.entries(res.headers)) {
    if (v == null) continue;
    if (Array.isArray(v)) {
      for (const item of v) headers.append(k, item);
    } else {
      headers.set(k, String(v));
    }
  }
  const status = res.statusCode ?? 502;
  const statusText = res.statusMessage ?? '';
  if (method === 'HEAD' || BODY_LESS_STATUS.has(status)) {
    res.resume();
    return new Response(null, { status, statusText, headers });
  }
  if (signal) {
    const onAbort = () => res.destroy(abortError(signal));
    if (signal.aborted) {
      onAbort();
    } else {
      signal.addEventListener('abort', onAbort, { once: true });
      const detach = () => signal.removeEventListener('abort', onAbort);
      res.once('end', detach);
      res.once('close', detach);
      res.once('error', detach);
    }
  }
  return new Response(Readable.toWeb(res), { status, statusText, headers });
}

async function singleProxiedRequest(targetUrl, proxyUrl, init = {}, opts = {}) {
  const signal = init.signal;
  if (signal?.aborted) throw abortError(signal);
  const method = String(init.method ?? 'GET').toUpperCase();
  const headers = normalizeHeaders(init.headers);
  const bodyBuf = normalizeBody(init.body);
  if (bodyBuf && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-length')) {
    headers['Content-Length'] = String(bodyBuf.length);
  }

  if (!Object.keys(headers).some((k) => k.toLowerCase() === 'connection')) {
    headers.Connection = 'close';
  }

  if (targetUrl.protocol === 'http:') {
    const auth = proxyAuthHeader(proxyUrl);
    if (auth && !Object.keys(headers).some((k) => k.toLowerCase() === 'proxy-authorization')) {
      headers['Proxy-Authorization'] = auth;
    }
    if (!Object.keys(headers).some((k) => k.toLowerCase() === 'host')) {
      headers.Host = targetUrl.host;
    }
    const transport = proxyUrl.protocol === 'https:' ? https : http;
    return await new Promise((resolve, reject) => {
      const req = transport.request({
        host: stripBrackets(proxyUrl.hostname),
        port: targetPortOf(proxyUrl),
        method,
        path: targetUrl.toString(),
        headers,
        agent: false,
        ...(proxyUrl.protocol === 'https:' ? { ...sniOption(stripBrackets(proxyUrl.hostname)), ...(opts.proxyTlsOptions ?? {}) } : {}),
      }, (res) => {
        signal?.removeEventListener('abort', onAbort);
        resolve(toWebResponse(res, method, signal));
      });
      const onAbort = () => {
        const err = abortError(signal);
        req.destroy(err);
        reject(err);
      };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      req.on('error', (err) => {
        signal?.removeEventListener('abort', onAbort);
        reject(err);
      });
      if (bodyBuf) req.end(bodyBuf);
      else req.end();
    });
  }

  const tunnel = await openConnectTunnel(proxyUrl, targetUrl, { signal, proxyTlsOptions: opts.proxyTlsOptions });
  const targetHost = stripBrackets(targetUrl.hostname);
  const tlsSocket = await new Promise((resolve, reject) => {
    if (signal?.aborted) { tunnel.destroy(); reject(abortError(signal)); return; }
    const sock = tls.connect({
      socket: tunnel,
      host: targetHost,
      ...sniOption(targetHost),
      ...(opts.targetTlsOptions ?? {}),
    });
    const onAbort = () => { sock.destroy(); tunnel.destroy(); reject(abortError(signal)); };
    const cleanup = () => {
      sock.removeListener('secureConnect', onSecure);
      sock.removeListener('error', onErr);
      signal?.removeEventListener('abort', onAbort);
    };
    const onSecure = () => { cleanup(); resolve(sock); };
    const onErr = (err) => { cleanup(); sock.destroy(); tunnel.destroy(); reject(err); };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    sock.once('secureConnect', onSecure);
    sock.once('error', onErr);
  });

  if (!Object.keys(headers).some((k) => k.toLowerCase() === 'host')) {
    headers.Host = targetUrl.host;
  }

  return await new Promise((resolve, reject) => {
    if (signal?.aborted) { tlsSocket.destroy(); tunnel.destroy(); reject(abortError(signal)); return; }
    // `tlsSocket` already completed the TLS handshake over the CONNECT tunnel.
    // A one-shot Agent with custom `createConnection` guarantees Node's ClientRequest
    // writes straight to `tlsSocket` instead of opening a fresh direct TCP/TLS socket.
    const agent = new http.Agent({ keepAlive: false });
    agent.createConnection = () => tlsSocket;
    const closeTunnel = () => { tlsSocket.destroy(); tunnel.destroy(); agent.destroy(); };
    const req = http.request({
      host: targetHost,
      port: targetPortOf(targetUrl),
      method,
      path: `${targetUrl.pathname}${targetUrl.search}`,
      headers,
      agent,
    }, (res) => {
      signal?.removeEventListener('abort', onAbort);
      res.once('end', closeTunnel);
      res.once('close', closeTunnel);
      resolve(toWebResponse(res, method, signal));
    });
    const onAbort = () => {
      const err = abortError(signal);
      req.destroy(err);
      closeTunnel();
      reject(err);
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    req.on('error', (err) => {
      signal?.removeEventListener('abort', onAbort);
      closeTunnel();
      reject(err);
    });
    if (bodyBuf) req.end(bodyBuf);
    else req.end();
  });
}

/**
 * Create a Fetch-compatible function that honors `proxy` / `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY`
 * using only Node built-in modules, delegating straight to `baseFetch` when no proxy applies.
 */
export function createProxyFetch({
  proxy = '',
  env = process.env,
  baseFetch = globalThis.fetch,
  log = () => {},
  proxyTlsOptions,
  targetTlsOptions,
} = {}) {
  const warned = new Set();
  const warnOnce = (key, msg) => {
    if (warned.has(key)) return;
    warned.add(key);
    log(msg);
  };

  async function proxyFetch(input, init = {}) {
    let currentUrl = input instanceof URL
      ? input.toString()
      : (typeof input === 'object' && input !== null && 'url' in input ? String(input.url) : String(input));
    let currentInit = { ...init };
    const redirectMode = init?.redirect ?? 'follow';

    for (let hops = 0; hops <= MAX_REDIRECTS; hops += 1) {
      const resolved = resolveProxyForUrl(currentUrl, { proxy, env });
      if (!resolved.proxyUrl) {
        if (resolved.reason === 'unsupported_proxy_scheme') {
          warnOnce(
            `scheme:${resolved.scheme}`,
            `dsh proxy scheme "${resolved.scheme}://" is unsupported (use http:// or https:// in HTTPS_PROXY or plugin config.proxy); falling back to direct fetch`,
          );
        } else if (resolved.reason === 'invalid_proxy_url') {
          warnOnce('invalid', 'dsh proxy URL is invalid; falling back to direct fetch');
        }
        return baseFetch(currentUrl, currentInit);
      }

      const targetUrl = new URL(currentUrl);
      const res = await singleProxiedRequest(targetUrl, resolved.proxyUrl, currentInit, { proxyTlsOptions, targetTlsOptions });
      if (!REDIRECT_STATUS.has(res.status)) return res;

      const location = res.headers.get('location');
      if (!location || redirectMode === 'manual') return res;
      if (redirectMode === 'error') {
        res.body?.cancel?.().catch(() => {});
        throw new TypeError(`Redirect encountered with redirect="error": ${res.status}`);
      }
      if (hops === MAX_REDIRECTS) {
        res.body?.cancel?.().catch(() => {});
        throw new TypeError('Too many redirects');
      }

      res.body?.cancel?.().catch(() => {});
      const nextUrl = new URL(location, targetUrl);
      const nextHeaders = normalizeHeaders(currentInit.headers);
      if (nextUrl.origin !== targetUrl.origin) {
        const stripCrossOrigin = new Set(['authorization', 'proxy-authorization', 'cookie', 'x-dota2ai-internal', 'x-dota2ai-anon', 'x-dota2ai-client']);
        for (const k of Object.keys(nextHeaders)) {
          if (stripCrossOrigin.has(k.toLowerCase())) delete nextHeaders[k];
        }
      }
      let nextMethod = String(currentInit.method ?? 'GET').toUpperCase();
      let nextBody = currentInit.body;
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && nextMethod === 'POST')) {
        nextMethod = 'GET';
        nextBody = undefined;
        const stripBodyHeaders = new Set(['content-length', 'content-type', 'transfer-encoding', 'content-encoding']);
        for (const k of Object.keys(nextHeaders)) {
          if (stripBodyHeaders.has(k.toLowerCase())) delete nextHeaders[k];
        }
      }
      currentUrl = nextUrl.toString();
      currentInit = { ...currentInit, method: nextMethod, body: nextBody, headers: nextHeaders };
    }
    throw new TypeError('Too many redirects');
  }

  return proxyFetch;
}
