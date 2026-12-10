import { describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProxyFetch, matchesNoProxy, resolveProxyForUrl } from '../src/proxyFetch.js';

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve(typeof addr === 'object' && addr ? addr.port : 0);
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections?.();
  });
}

function ephemeralLocalhostCert() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-proxy-tls-'));
  try {
    const keyPath = join(dir, 'key.pem');
    const certPath = join(dir, 'cert.pem');
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
      '-keyout', keyPath, '-out', certPath,
      '-days', '1', '-subj', '/CN=127.0.0.1',
      '-addext', 'basicConstraints=critical,CA:TRUE',
      '-addext', 'keyUsage=critical,digitalSignature,keyEncipherment,keyCertSign',
      '-addext', 'subjectAltName=IP:127.0.0.1',
    ], { stdio: 'ignore' });
    return { key: readFileSync(keyPath), cert: readFileSync(certPath) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('DSH proxyFetch resolution & NO_PROXY', () => {
  it('matches NO_PROXY exact hosts, suffixes, ports, wildcards, and IPv6 literals', () => {
    expect(matchesNoProxy(new URL('https://dota2.ai/x'), 'dota2.ai')).toBe(true);
    expect(matchesNoProxy(new URL('https://api.dota2.ai/x'), '.dota2.ai')).toBe(true);
    expect(matchesNoProxy(new URL('https://api.dota2.ai/x'), 'dota2.ai')).toBe(true);
    expect(matchesNoProxy(new URL('https://notdota2.ai/x'), 'dota2.ai')).toBe(false);
    expect(matchesNoProxy(new URL('http://127.0.0.1:8080/x'), '127.0.0.1:8080')).toBe(true);
    expect(matchesNoProxy(new URL('http://127.0.0.1:9090/x'), '127.0.0.1:8080')).toBe(false);
    expect(matchesNoProxy(new URL('http://[::1]:8080/x'), '[::1]:8080')).toBe(true);
    expect(matchesNoProxy(new URL('https://anything.example/x'), 'localhost, *')).toBe(true);
  });

  it('resolves explicit proxy, HTTPS_PROXY / HTTP_PROXY / ALL_PROXY, NO_PROXY, and NODE_USE_ENV_PROXY', () => {
    const env = {
      HTTP_PROXY: 'http://127.0.0.1:7890',
      HTTPS_PROXY: 'http://127.0.0.1:7891',
      NO_PROXY: 'localhost,127.0.0.1,.internal.local',
    };
    expect(resolveProxyForUrl('https://dota2.ai/api', { env }).proxyUrl?.href).toBe('http://127.0.0.1:7891/');
    expect(resolveProxyForUrl('http://dota2.ai/api', { env }).proxyUrl?.href).toBe('http://127.0.0.1:7890/');
    expect(resolveProxyForUrl('https://dota2.ai/api', { proxy: 'http://10.0.0.2:8080', env }).proxyUrl?.href).toBe('http://10.0.0.2:8080/');
    expect(resolveProxyForUrl('https://svc.internal.local/api', { env })).toEqual({ proxyUrl: null, reason: 'no_proxy' });
    expect(resolveProxyForUrl('https://dota2.ai/api', { env: { ...env, NODE_USE_ENV_PROXY: '1' } })).toEqual({ proxyUrl: null, reason: 'native_env_proxy' });
    // Explicit plugin config.proxy still takes effect even when NODE_USE_ENV_PROXY=1.
    expect(resolveProxyForUrl('https://dota2.ai/api', { proxy: 'http://10.0.0.2:8080', env: { NODE_USE_ENV_PROXY: '1' } }).proxyUrl?.href)
      .toBe('http://10.0.0.2:8080/');
  });

  it('warns once without leaking credentials on unsupported or invalid proxy URLs and falls back to baseFetch', async () => {
    const logs = [];
    const baseFetch = vi.fn(async () => new Response('direct-ok', { status: 200 }));
    const pf = createProxyFetch({
      env: { HTTPS_PROXY: 'socks5://alice:supersecret@127.0.0.1:1080' },
      baseFetch,
      log: (m) => logs.push(m),
    });
    const r1 = await pf('https://dota2.ai/api/agent/1/scoreboard');
    const r2 = await pf('https://dota2.ai/api/agent/2/scoreboard');
    expect(await r1.text()).toBe('direct-ok');
    expect(await r2.text()).toBe('direct-ok');
    expect(baseFetch).toHaveBeenCalledTimes(2);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('socks5://');
    expect(logs[0]).not.toContain('alice');
    expect(logs[0]).not.toContain('supersecret');

    const badLogs = [];
    const pfBad = createProxyFetch({
      proxy: 'http://127.0.0.1:7890\r\nX-Injected: 1',
      baseFetch,
      log: (m) => badLogs.push(m),
    });
    await pfBad('https://dota2.ai/api');
    expect(badLogs).toEqual(['dsh proxy URL is invalid; falling back to direct fetch']);
  });
});

describe('DSH proxyFetch live HTTP proxy & HTTPS CONNECT tunnel', () => {
  it('forwards HTTP GET/POST, sends Proxy-Authorization, follows redirects, and honors AbortSignal', async () => {
    const seen = [];
    const proxyServer = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        seen.push({
          method: req.method,
          url: req.url,
          proxyAuth: req.headers['proxy-authorization'],
          auth: req.headers.authorization,
          body: Buffer.concat(chunks).toString('utf8'),
        });
        if (req.url === 'http://origin-a.test/redir') {
          res.writeHead(302, { Location: 'http://origin-b.test/final' });
          res.end();
          return;
        }
        if (req.url === 'http://origin-a.test/slow') {
          // Intentionally keep open until aborted.
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ echoed: Buffer.concat(chunks).toString('utf8'), url: req.url }));
      });
    });

    const proxyPort = await listen(proxyServer);
    try {
      const pf = createProxyFetch({
        proxy: `http://user:p%40ss@127.0.0.1:${proxyPort}`,
        env: {},
      });

      const postRes = await pf('http://origin-a.test/api/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hello: 'dota' }),
      });
      expect(postRes.status).toBe(200);
      expect(await postRes.json()).toEqual({ echoed: '{"hello":"dota"}', url: 'http://origin-a.test/api/test' });
      expect(seen[0].proxyAuth).toBe(`Basic ${Buffer.from('user:p@ss').toString('base64')}`);

      // Cross-origin redirect strips Authorization header.
      const redirRes = await pf('http://origin-a.test/redir', {
        headers: { Authorization: 'Bearer secret-token' },
      });
      expect(redirRes.status).toBe(200);
      expect(seen[1].auth).toBe('Bearer secret-token');
      expect(seen[2].url).toBe('http://origin-b.test/final');
      expect(seen[2].auth).toBeUndefined();

      // AbortSignal cancels an in-flight proxied request cleanly.
      const ac = new AbortController();
      setTimeout(() => ac.abort(), 40);
      await expect(pf('http://origin-a.test/slow', { signal: ac.signal })).rejects.toMatchObject({ name: 'AbortError' });
    } finally {
      await closeServer(proxyServer);
    }
  });

  it('tunnels HTTPS traffic via HTTP CONNECT (including Proxy-Authorization) and surfaces non-200 CONNECT failures', async () => {
    const tlsCreds = ephemeralLocalhostCert();
    const targetServer = https.createServer(tlsCreds, (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, path: req.url }));
    });
    const targetPort = await listen(targetServer);

    let connectCalls = 0;
    let lastConnectAuth = null;
    let rejectNext = false;
    const proxyServer = http.createServer((_req, res) => {
      res.writeHead(405);
      res.end();
    });
    const openSockets = new Set();
    const trackSocket = (s) => {
      openSockets.add(s);
      s.once('close', () => openSockets.delete(s));
    };
    proxyServer.on('connect', (req, clientSocket, head) => {
      trackSocket(clientSocket);
      connectCalls += 1;
      lastConnectAuth = req.headers['proxy-authorization'] ?? null;
      if (rejectNext) {
        clientSocket.write('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
        clientSocket.destroy();
        return;
      }
      const [host, portStr] = req.url.split(':');
      const upstream = net.connect(Number(portStr), host, () => {
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length > 0) upstream.write(head);
        upstream.pipe(clientSocket);
        clientSocket.pipe(upstream);
      });
      trackSocket(upstream);
      upstream.on('error', () => clientSocket.destroy());
      clientSocket.on('error', () => upstream.destroy());
    });
    const proxyPort = await listen(proxyServer);

    try {
      const pf = createProxyFetch({
        env: { HTTPS_PROXY: `http://proxyuser:proxypass@127.0.0.1:${proxyPort}` },
        targetTlsOptions: { ca: tlsCreds.cert },
      });

      const res = await pf(`https://127.0.0.1:${targetPort}/api/agent/9100904020/scoreboard`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, path: '/api/agent/9100904020/scoreboard' });
      expect(connectCalls).toBe(1);
      expect(lastConnectAuth).toBe(`Basic ${Buffer.from('proxyuser:proxypass').toString('base64')}`);

      rejectNext = true;
      await expect(pf(`https://127.0.0.1:${targetPort}/api/agent/9100904020/scoreboard`))
        .rejects.toThrow(/Proxy CONNECT failed: HTTP\/1\.1 407/);
    } finally {
      for (const s of openSockets) s.destroy();
      await closeServer(proxyServer);
      await closeServer(targetServer);
    }
  });

  it('strips X-Dota2ai-Anon and X-Dota2ai-Client headers on cross-origin redirects', async () => {
    let secondHeaders = null;
    const secondServer = http.createServer((req, res) => {
      secondHeaders = req.headers;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
    const secondPort = await listen(secondServer);

    const firstServer = http.createServer((_req, res) => {
      res.writeHead(302, { location: `http://127.0.0.1:${secondPort}/landed` });
      res.end();
    });
    const firstPort = await listen(firstServer);

    const proxyServer = http.createServer((req, res) => {
      const u = new URL(req.url);
      const upstream = http.request({
        hostname: u.hostname,
        port: Number(u.port),
        path: u.pathname + u.search,
        method: req.method,
        headers: req.headers,
      }, (upRes) => {
        res.writeHead(upRes.statusCode ?? 502, upRes.headers);
        upRes.pipe(res);
      });
      upstream.on('error', () => {
        res.writeHead(502);
        res.end();
      });
      req.pipe(upstream);
    });
    const proxyPort = await listen(proxyServer);

    try {
      const pf = createProxyFetch({
        env: { HTTP_PROXY: `http://127.0.0.1:${proxyPort}` },
      });
      const res = await pf(`http://127.0.0.1:${firstPort}/start`, {
        headers: {
          'X-Dota2ai-Anon': 'anon-local-id',
          'X-Dota2ai-Client': 'dsh',
          'X-Dota2ai-Internal': '1',
          Authorization: 'Bearer secret-token',
          'X-Keep-Me': 'ok',
        },
      });
      expect(res.status).toBe(200);
      expect(secondHeaders).not.toBeNull();
      expect(secondHeaders['x-dota2ai-anon']).toBeUndefined();
      expect(secondHeaders['x-dota2ai-client']).toBeUndefined();
      expect(secondHeaders['x-dota2ai-internal']).toBeUndefined();
      expect(secondHeaders.authorization).toBeUndefined();
      expect(secondHeaders['x-keep-me']).toBe('ok');
    } finally {
      await closeServer(proxyServer);
      await closeServer(firstServer);
      await closeServer(secondServer);
    }
  });
});
