import dns from 'node:dns';

dns.setServers(['8.8.8.8', '1.1.1.1']);

import './load-env.js';
import mongoose from 'mongoose';
import { app } from './app.js';
import { Report, User } from './models.js';

if (!process.env.MONGODB_URI || (process.env.JWT_SECRET?.length ?? 0) < 32) {
  throw new Error('Set MONGODB_URI and a JWT_SECRET of at least 32 characters in backend/.env.');
}
await mongoose.connect(process.env.MONGODB_URI);
await Promise.all([Report.init(), User.init()]);
const port = Number(process.env.PORT || 4000);
app.listen(port, () => console.log('Rejection Tracker listening on port ' + port));
