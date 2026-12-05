import http from 'node:http';
import { SOCKET_PATH } from '../governor/config.js';

// Client for the governor's Unix socket (see governor/socket.js).
export function gov(method, path) {
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath: SOCKET_PATH, method, path, timeout: 3000 }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        try {
          const data = JSON.parse(body || '{}');
          res.statusCode < 400 ? resolve(data) : reject(new Error(data.error || `governor ${res.statusCode}`));
        } catch (e) { reject(e); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('governor timeout')));
    req.on('error', reject);
    req.end();
  });
}
