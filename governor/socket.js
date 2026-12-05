import http from 'node:http';
import fs from 'node:fs';
import { SOCKET_PATH } from './config.js';

// Local control channel for the website. A Unix socket readable only by this account,
// accepting a fixed set of commands; the website never touches processes itself.
//   GET  /state            full snapshot incl. process lists
//   GET  /live?app=<key>   last 15 min of per-second samples (account if no app)
//   POST /reload           re-read settings from the database
//   POST /resume?app=      release the app's throttle and resume its processes now
//   POST /restart?app=     graceful restart of the app

export function startSocket(handlers) {
  try { fs.unlinkSync(SOCKET_PATH); } catch {}
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://gov');
    const app = url.searchParams.get('app');
    const route = `${req.method} ${url.pathname}`;
    const reply = (code, body) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    try {
      if (route === 'GET /state') return reply(200, handlers.state());
      if (route === 'GET /live') return reply(200, handlers.live(app));
      if (route === 'POST /reload') return reply(200, await handlers.reload());
      if (route === 'POST /resume' && app) return reply(200, handlers.resume(app));
      if (route === 'POST /restart' && app) return reply(200, handlers.restart(app));
      reply(404, { error: 'unknown command' });
    } catch (e) {
      reply(500, { error: e.message });
    }
  });
  server.listen(SOCKET_PATH, () => fs.chmodSync(SOCKET_PATH, 0o600));
  return server;
}
