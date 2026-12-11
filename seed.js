import dns from 'node:dns';

dns.setServers(['8.8.8.8', '1.1.1.1']);

import './load-env.js';
import mongoose from 'mongoose';
import bcrypt from 'bcrypt';
import { Master, User } from './models.js';
import { credentials } from './auth.js';
import { masterDefaults } from './master-defaults.js';

const accounts = ['admin', 'employee'].map(role => {
  const prefix = role.toUpperCase();
  const account = credentials({ email: process.env[prefix + '_EMAIL'], password: process.env[prefix + '_PASSWORD'] });
  if (account.password.length < 10) throw new Error(prefix + '_PASSWORD must be at least 10 characters.');
  return { ...account, role, name: role === 'admin' ? 'Administrator' : (process.env.EMPLOYEE_NAME || 'Sample Inspector') };
});
if (accounts[0].email === accounts[1].email) throw new Error('Use different emails for the sample accounts.');
if (!process.env.MONGODB_URI) throw new Error('Set MONGODB_URI in backend/.env.');
try {
  await mongoose.connect(process.env.MONGODB_URI);
  await User.init();
  for (const { email, password, name, role } of accounts) {
    const existing = await User.findOne({ email });
    if (existing && existing.role !== role) throw new Error(email + ' already belongs to a different role.');
    if (!existing) await User.create({ email, name, role, passwordHash: await bcrypt.hash(password, 12) });
  }
  for (const [id, names] of Object.entries(masterDefaults)) {
    await Master.updateOne({ _id: id }, { $setOnInsert: { options: names.map(name => ({ name })) } }, { upsert: true });
  }
  await Master.updateOne({
    _id: 'production-areas', 'options.name': { $all: ['CNC', 'VMC'] }, options: { $size: 2 },
  }, { $set: { options: masterDefaults['production-areas'].map(name => ({ name })) } });
  console.log('Sample accounts and workbook dropdown defaults are ready.');
} finally { await mongoose.disconnect(); }
