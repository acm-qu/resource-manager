import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';

// One admin password, a 12-hour httpOnly session cookie (short, because this tool can
// pause websites), and login rate limiting.
const SECRET = process.env.JWT_SECRET;
if (!SECRET) throw new Error('JWT_SECRET is not set');
const COOKIE = 'rm_session';
const TTL_S = 12 * 60 * 60;

const attempts = new Map();
setInterval(() => attempts.clear(), 15 * 60_000).unref();

const same = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

export function login(req, res) {
  const n = (attempts.get(req.ip) || 0) + 1;
  attempts.set(req.ip, n);
  if (n > 10) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
  if (!process.env.ADMIN_PASSWORD) return res.status(500).json({ error: 'Admin password is not configured' });
  if (!same(req.body?.password || '', process.env.ADMIN_PASSWORD)) return res.status(401).json({ error: 'Wrong password' });
  const token = jwt.sign({ role: 'admin' }, SECRET, { expiresIn: TTL_S });
  res.cookie(COOKIE, token, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict', maxAge: TTL_S * 1000 });
  res.json({ ok: true });
}

export function logout(req, res) {
  res.clearCookie(COOKIE);
  res.json({ ok: true });
}

export function requireAdmin(req, res, next) {
  try {
    jwt.verify(req.cookies?.[COOKIE] || '', SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'Not signed in' });
  }
}
