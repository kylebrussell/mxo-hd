import { defineConfig, loadEnv, Plugin } from 'vite';
import { copyFileSync, createReadStream, existsSync, statSync, writeFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';

/**
 * Dev-only, read-only route that streams the user's local MxO install at /install/ (with Range support), so the
 * page can load assets at runtime without a directory picker. Set MXO_INSTALL to the MxO folder. Nothing is copied
 * or bundled; `vite build` output never contains install files. Bound to localhost only (server.host below).
 */
function installRoute(dir?: string): Plugin {
  const root = dir ? resolve(dir) : undefined;
  // docs/PERF.md: the same route on `vite preview` (the production build the perf runs measure), also localhost only.
  const mount = (server: { middlewares: { use: (p: string, f: (req: any, res: any) => void) => void } }) => {
      if (!root) return;
      server.middlewares.use('/install/', (req, res) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') { res.statusCode = 405; return res.end(); }
        let rel: string;
        try { rel = decodeURIComponent((req.url ?? '/').split('?')[0]); } catch { res.statusCode = 400; return res.end(); }
        const full = resolve(root, '.' + rel);
        if (full !== root && !full.startsWith(root + sep)) { res.statusCode = 403; return res.end(); }
        let size: number;
        try { const st = statSync(full); if (!st.isFile()) throw new Error(); size = st.size; } catch { res.statusCode = 404; return res.end(); }
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Content-Type', 'application/octet-stream');
        const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
        if (m) {
          const start = Number(m[1]);
          const end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
          if (start > end || start >= size) { res.statusCode = 416; return res.end(); }
          res.statusCode = 206;
          res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
          res.setHeader('Content-Length', String(end - start + 1));
          if (req.method === 'HEAD') return res.end();
          createReadStream(full, { start, end }).pipe(res);
        } else {
          res.setHeader('Content-Length', String(size));
          if (req.method === 'HEAD') return res.end();
          createReadStream(full).pipe(res);
        }
      });
  };
  return { name: 'mxo-install-route', configureServer: mount, configurePreviewServer: mount };
}

/**
 * Dev-only evidence sink: POST /__evidence/<name>.jpg (or .png) writes the body to MXO_EVIDENCE_DIR (a notes folder outside the
 * repo: screenshots show game textures and never go in the repo). Off unless the variable is set.
 */
function evidenceRoute(dir?: string): Plugin {
  return {
    name: 'mxo-evidence-route',
    configureServer(server) {
      if (!dir) return;
      server.middlewares.use('/__evidence/', (req, res) => {
        const name = (req.url ?? '').split('?')[0].replace(/^\//, '');
        if (req.method !== 'POST' || !/^[\w.-]+\.(jpg|png)$/.test(name)) { res.statusCode = 400; return res.end(); }
        const parts: Buffer[] = [];
        req.on('data', (c: Buffer) => parts.push(c));
        req.on('end', () => { writeFileSync(resolve(dir, name), Buffer.concat(parts)); res.end('ok'); });
      });
    },
  };
}

/**
 * docs/HOSTING.md "Front door": `MXO_WEB_ENV=production npm run build` makes the player-facing build. The pages read it as
 * __MXO_WEB_ENV__ (src/frontdoor/mode.ts); only the landing page and the game are built, and the landing page is also
 * written as index.html so it's the site's root. Every other build (QA pairs, perf runs) is the dev build, as before.
 */
const production = process.env.MXO_WEB_ENV === 'production';
function landingIndex(): Plugin {
  let outDir = '';
  return {
    name: 'mxo-landing-index', apply: 'build',
    configResolved(c) { outDir = resolve(c.root, c.build.outDir); },
    closeBundle() { const from = resolve(outDir, 'welcome.html'); if (existsSync(from)) copyFileSync(from, resolve(outDir, 'index.html')); },
  };
}
/** The account API (hds SignupHost, MXO_SIGNUP_HTTP=1) behind the same origin at /api, as a hosted site routes it. */
const accountApi = { target: `http://127.0.0.1:${process.env.MXO_SIGNUP_PORT ?? 11080}`, changeOrigin: false };

export default defineConfig(({ mode }) => ({
  define: { __MXO_WEB_ENV__: JSON.stringify(production ? 'production' : 'dev') },
  // MXO_INSTALL from the environment or a gitignored .env.local
  plugins: [installRoute(process.env.MXO_INSTALL ?? loadEnv(mode, process.cwd(), 'MXO_').MXO_INSTALL), evidenceRoute(process.env.MXO_EVIDENCE_DIR), ...(production ? [landingIndex()] : [])],
  server: {
    host: '127.0.0.1', port: Number(process.env.MXO_VITE_PORT ?? 5174), strictPort: true,
    // docs/PERF.md: lets ?e2e=perf run Chrome's in-page sampling profiler (JS Self-Profiling API). Dev server only.
    headers: { 'Document-Policy': 'js-profiling' },
    // The game proxy (proxy/, `npm run proxy`) behind the same origin: /proxy/ws and its dev-only /proxy/dev/* evidence routes.
    proxy: { '/proxy': { target: `http://127.0.0.1:${process.env.MXO_PROXY_PORT ?? 5175}`, ws: true, rewrite: (p: string) => p.replace(/^\/proxy/, '') },
      '/api': accountApi },
  },
  // `vite preview` of the production build for docs/PERF.md runs: same proxy and profiling header as the dev server.
  preview: {
    host: '127.0.0.1', port: Number(process.env.MXO_VITE_PORT ?? 5174), strictPort: true,
    headers: { 'Document-Policy': 'js-profiling' },
    proxy: { '/proxy': { target: `http://127.0.0.1:${process.env.MXO_PROXY_PORT ?? 5175}`, ws: true, rewrite: (p: string) => p.replace(/^\/proxy/, '') },
      '/api': accountApi },
  },
  // docs/PERF.md: ES2022 keeps native class fields; the default es2020 lowered every field to a defineProperty helper
  // call (__publicField), a top self time in the parsers. Every WebGPU browser runs ES2022.
  build: { target: 'es2022', rollupOptions: { input: production
    ? { welcome: resolve(__dirname, 'welcome.html'), play: resolve(__dirname, 'play.html') }
    : { main: resolve(__dirname, 'index.html'), play: resolve(__dirname, 'play.html'), chars: resolve(__dirname, 'chars.html'), welcome: resolve(__dirname, 'welcome.html') } } },
  test: { include: ['tests/**/*.test.ts'] },
}) as any);
