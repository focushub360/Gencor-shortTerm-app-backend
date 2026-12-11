import { Router } from 'express';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { User } from './models.js';

export const fail = (status, message) => Object.assign(new Error(message), { status });
export const profile = ({ _id, email, name, role, employeeCode }) => ({ id: _id, email, name, role, employeeCode });
export function credentials(body = {}) {
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      typeof body.password !== 'string' || !body.password || Buffer.byteLength(body.password) > 72) {
    throw fail(400, 'Enter a valid email and password of at most 72 bytes.');
  }
  return { email, password: body.password };
}
export async function authenticate(req, res, next) {
  const token = req.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];
  let claims;
  try { claims = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] }); }
  catch { throw fail(401, 'Sign in to continue.'); }
  req.user = await User.findById(claims.sub);
  if (!req.user) throw fail(401, 'Sign in to continue.');
  next();
}
export const role = (name) => (req, res, next) => {
  if (req.user.role !== name) throw fail(403, 'This portal is restricted.');
  next();
};
export const auth = Router();
auth.post('/login', async (req, res) => {
  const { email, password } = credentials(req.body);
  const user = await User.findOne({ email }).select('+passwordHash');
  if (!user || !(await bcrypt.compare(password, user.passwordHash))) throw fail(401, 'Incorrect email or password.');
  res.json({ token: jwt.sign({ sub: user.id }, process.env.JWT_SECRET, { expiresIn: '8h', algorithm: 'HS256' }), user: profile(user) });
});
auth.get('/me', authenticate, (req, res) => res.json(profile(req.user)));
