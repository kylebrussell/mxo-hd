import { describe, expect, it } from 'vitest';
import { devProxyUrl, isDevHost, productionProxyUrl, proxyHttpBase, resolveProxyUrl } from '../src/net/proxy-url';

const loc = (url: string) => { const u = new URL(url); return { protocol: u.protocol, host: u.host, hostname: u.hostname }; };

describe('proxy URL (docs/HOSTING.md)', () => {
  it('knows dev pages from hosted ones', () => {
    for (const h of ['localhost', '127.0.0.1', '127.1.2.3', '[::1]', '::1', 'mxo.localhost']) expect(isDevHost(h)).toBe(true);
    for (const h of ['play.example.org', '192.168.1.20', '10.0.0.5', 'localhost.example.org', '127.0.0.1.example.org']) expect(isDevHost(h)).toBe(false);
  });

  it('a hosted page always uses its own origin over wss', () => {
    const page = loc('https://play.example.org/play.html');
    expect(resolveProxyUrl(page, new URLSearchParams())).toBe('wss://play.example.org/proxy/ws');
    // ?proxy= and the URL box can't send the password elsewhere, or in the clear.
    expect(resolveProxyUrl(page, new URLSearchParams('proxy=wss://evil.example/ws'), 'ws://evil.example/ws')).toBe('wss://play.example.org/proxy/ws');
    expect(resolveProxyUrl(loc('https://play.example.org:8443/'), new URLSearchParams())).toBe('wss://play.example.org:8443/proxy/ws');
    // Even a plain-http hosted page (no WebGPU there anyway) never logs in over ws.
    expect(resolveProxyUrl(loc('http://play.example.org/'), new URLSearchParams())).toBe('wss://play.example.org/proxy/ws');
    expect(productionProxyUrl(page)).toBe('wss://play.example.org/proxy/ws');
  });

  it('a dev page keeps the overrides', () => {
    const page = loc('http://127.0.0.1:5440/play.html?e2e=base');
    expect(resolveProxyUrl(page, new URLSearchParams())).toBe('ws://127.0.0.1:5440/proxy/ws');
    expect(resolveProxyUrl(page, new URLSearchParams('proxy=ws://127.0.0.1:5439/ws'))).toBe('ws://127.0.0.1:5439/ws');
    expect(resolveProxyUrl(page, new URLSearchParams('proxy=ws://127.0.0.1:5439/ws'), ' ws://127.0.0.1:5175/ws ')).toBe('ws://127.0.0.1:5175/ws');
    expect(resolveProxyUrl(page, new URLSearchParams(), '')).toBe('ws://127.0.0.1:5440/proxy/ws');
    expect(devProxyUrl(loc('https://localhost:5173/'))).toBe('wss://localhost:5173/proxy/ws');
  });

  it('derives the dev HTTP base', () => {
    expect(proxyHttpBase('ws://127.0.0.1:5440/proxy/ws')).toBe('http://127.0.0.1:5440/proxy');
    expect(proxyHttpBase('wss://play.example.org/proxy/ws')).toBe('https://play.example.org/proxy');
  });
});
