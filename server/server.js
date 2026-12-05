import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cookieParser from 'cookie-parser';
import { login, logout, requireAdmin } from './auth.js';
import routes from './routes.js';

// The dashboard's API. In production LiteSpeed serves public/ from the subdomain folder
// and only /api reaches this process (registered at resource-manager.qu.acm.org/api).
const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '32kb' }));
app.use(cookieParser());

app.post('/api/auth/login', login);
app.post('/api/auth/logout', logout);
app.get('/api/auth/me', requireAdmin, (req, res) => res.json({ ok: true }));
app.use('/api', requireAdmin, routes);

if (process.env.NODE_ENV !== 'production') {
  app.use(express.static(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public')));
}

// lsnode (cPanel "Setup Node.js App") intercepts listen() and supplies its own socket.
const PORT = process.env.PORT || 3100;
app.listen(PORT, () => console.log(`resource-manager API on ${PORT}`));
