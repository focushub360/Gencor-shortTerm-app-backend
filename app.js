import express from 'express';
import { auth, authenticate, role } from './auth.js';
import { adminReports, employeeReports } from './rejections.js';
import { employees, master } from './master.js';

export const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '2mb' }));
app.get('/api/health', (req, res) => res.json({ status: 'ok' }));
app.use('/api/auth', auth);
app.use('/api/master-data', authenticate, master);
app.use('/api/rejections', authenticate, role('employee'), employeeReports);
app.use('/api/admin/employees', authenticate, role('admin'), employees);
app.use('/api/admin', authenticate, role('admin'), adminReports);
app.use('/api', (req, res) => res.status(404).json({ message: 'API route not found.' }));
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error.code === 11000 && error.keyPattern?.employeeCode) {
    return res.status(409).json({ message: 'This Employee ID is already assigned.' });
  }
  const status = error.code === 11000 ? 409 : error.name === 'ValidationError' ? 400 : (error.status || 500);
  if (status >= 500) console.error(error);
  res.status(status).json({ message: status >= 500 ? 'Unexpected server error.' :
    status === 409 ? 'A record with that value already exists.' : error.message });
});
