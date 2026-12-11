import { Router } from 'express';
import bcrypt from 'bcrypt';
import mongoose from 'mongoose';
import { Master, User } from './models.js';
import { shifts, masterLists } from './report-fields.js';
import { role, fail, profile, credentials } from './auth.js';
import { masterDefaults } from './master-defaults.js';

const ids = new Set(masterLists.map(([key]) => key));
export async function options(key) {
  if (key === 'shifts') return shifts.map(name => ({ name }));
  if (!ids.has(key)) throw fail(404, 'Master list not found.');
  return (await Master.findById(key).lean())?.options ?? masterDefaults[key].map(name => ({ name }));
}
export const master = Router();
master.get('/:key', async (req, res) => res.json(await options(req.params.key)));
master.put('/:key', role('admin'), async (req, res) => {
  const { key } = req.params;
  if (!ids.has(key)) throw fail(404, 'Master list not found.');
  if (!Array.isArray(req.body) || req.body.length > 2000) throw fail(400, 'Enter up to 2,000 options.');
  const names = new Set(), codes = new Set();
  const list = req.body.map(entry => {
    const name = typeof entry?.name === 'string' ? entry.name.trim() : '';
    const qr = key === 'parts' && typeof entry?.qr === 'string' ? entry.qr.trim() : '';
    if (!name || name.length > 160 || qr.length > 512 || names.has(name) || (qr && codes.has(qr))) {
      throw fail(400, 'Use unique names and QR codes within the allowed lengths.');
    }
    names.add(name);
    if (qr) codes.add(qr);
    return { name, qr };
  });
  await Master.updateOne({ _id: key }, { $set: { options: list } }, { upsert: true, runValidators: true });
  res.json(list);
});
export const employees = Router();
employees.get('/', async (req, res) => {
  res.json((await User.find({ role: 'employee' }).sort({ name: 1 })).map(profile));
});
employees.post('/', async (req, res) => {
  const { email, password } = credentials(req.body);
  if (password.length < 10) throw fail(400, 'Use at least 10 characters in the password.');
  const name = employeeName(req.body);
  const employeeCode = readEmployeeCode(req.body);
  const user = await User.create({ email, name, employeeCode, passwordHash: await bcrypt.hash(password, 12), role: 'employee' });
  res.status(201).json(profile(user));
});
employees.patch('/:id', async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw fail(404, 'Employee not found.');
  const changes = { name: employeeName(req.body) };
  if (req.body.employeeCode !== undefined) changes.employeeCode = readEmployeeCode(req.body);
  const user = await User.findOneAndUpdate(
    { _id: req.params.id, role: 'employee' }, { $set: changes }, { returnDocument: 'after', runValidators: true },
  );
  if (!user) throw fail(404, 'Employee not found.');
  res.json(profile(user));
});
function employeeName(body) {
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 160) throw fail(400, 'Enter an inspector name of up to 160 characters.');
  return name;
}
function readEmployeeCode(body) {
  const value = typeof body?.employeeCode === 'string' ? body.employeeCode.trim() : '';
  if (!value || value.length > 64) throw fail(400, 'Enter an Employee ID of up to 64 characters.');
  return value;
}
