// A minimal TLS front for soak runs (docs/HOSTING.md "Soak test"; stands in for Caddy/nginx): terminates https/wss
// with a test certificate and forwards to the proxy, setting X-Forwarded-For to the address it saw, as Caddy does.
// Soak clients all come from loopback, so a request may name the address to report in X-Soak-Client (test only:
// it lets the proxy's per-address caps see one address per simulated player).
//   node web/tools/tls-front.mjs --listen 5593 --to 127.0.0.1:5591 --key key.pem --cert cert.pem
import { createServer } from 'node:https';
import { connect } from 'node:net';
import { readFileSync } from 'node:fs';
const a = Object.fromEntries(process.argv.slice(2).reduce((acc, v, i, all) => { if (v.startsWith('--')) acc.push([v.slice(2), all[i + 1]]); return acc; }, []));
const [toHost, toPort] = a.to.split(':');
let open = 0, total = 0;
const server = createServer({ key: readFileSync(a.key), cert: readFileSync(a.cert) }, (req, res) => {
  // Plain requests (health): forward one at a time.
  const up = connect(+toPort, toHost, () => {
    up.write(`${req.method} ${req.url} HTTP/1.1\r\nHost: ${req.headers.host}\r\nConnection: close\r\n\r\n`);
    up.pipe(res.socket);
  });
  up.on('error', () => res.destroy());
});
server.on('upgrade', (req, socket, head) => {
  total++; open++;
  const { 'x-soak-client': soakClient, ...rest } = req.headers;
  const headers = { ...rest, 'x-forwarded-for': soakClient ?? socket.remoteAddress.replace('::ffff:', '') };
  const up = connect(+toPort, toHost, () => {
    up.write(`${req.method} ${req.url} HTTP/1.1\r\n` + Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join('\r\n') + '\r\n\r\n');
    if (head?.length) up.write(head);
    up.pipe(socket); socket.pipe(up);
  });
  const done = () => { if (!up.destroyed) up.destroy(); if (!socket.destroyed) socket.destroy(); };
  let counted = true; const close = () => { if (counted) { counted = false; open--; } done(); };
  up.on('error', close); socket.on('error', close); up.on('close', close); socket.on('close', close);
});
server.listen(+a.listen, '127.0.0.1', () => console.log(`tls-front https/wss 127.0.0.1:${a.listen} -> ${a.to}`));
setInterval(() => console.log(`tls-front open ${open} total ${total}`), 60000).unref();
