import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import mongoose from 'mongoose';
import ExcelJS from 'exceljs';
import { Report } from './models.js';
import { fail } from './auth.js';
import { options } from './master.js';
import { analytics, criteria, filterOptions, ordering, pageOf, reportEmployee, serialize } from './reporting.js';
import { columns, defects, shifts, reportCell } from './report-fields.js';

export const employeeReports = Router();
const updates = new EventEmitter();
updates.setMaxListeners(0);
employeeReports.get('/my-records', async (req, res) => res.json(await pageOf({
  ...await criteria(req.query), employeeId: req.user._id,
}, req.query)));
employeeReports.post('/', async (req, res) => {
  const { requestId, shift, producedQuantity, startedAt } = req.body ?? {};
  if (typeof requestId !== 'string' || !/^[0-9a-f-]{36}$/i.test(requestId)) throw fail(400, 'A valid submission request ID is required.');
  const identity = { employeeId: req.user._id, requestId };
  const existing = await Report.findOne(identity).lean();
  if (existing) return res.json(serialize(existing, req.user.employeeCode));
  if (!shifts.includes(shift)) throw fail(400, 'Choose a valid shift.');
  if (!validQuantity(producedQuantity)) throw fail(400, 'Produced Quantity must be a non-negative whole number.');
  const start = typeof startedAt === 'string' ? Date.parse(startedAt) : NaN;
  if (startedAt !== undefined && !Number.isFinite(start)) throw fail(400, 'Invalid report start time.');
  const counts = req.body.defects;
  if (!counts || typeof counts !== 'object' || Array.isArray(counts)) throw fail(400, 'Enter valid defect quantities.');
  const quantities = Object.fromEntries(defects.map(([key, label]) => {
    const count = Object.hasOwn(counts, key) ? counts[key] : 0;
    if (!validQuantity(count)) throw fail(400, label + ' must be a non-negative whole number.');
    return [key, count];
  }));
  const choices = await Promise.all([
    ['rejectionArea','rejection-areas','Area of Rejection'],
    ['productionArea','production-areas','Which Area of Production?'],
    ['partName','parts','Part Name'],
  ].map(async ([field, list, label]) => {
    const selected = req.body[field];
    if (!(await options(list)).some(({ name }) => selected === name)) throw fail(400, 'Choose a configured option for ' + label + '.');
    return [field, selected];
  }));
  try {
    const created = await Report.create({
      ...identity, ...Object.fromEntries(choices), inspectorName: req.user.name,
      employeeName: req.user.name, employeeEmail: req.user.email,
      startedAt: Number.isFinite(start) ? new Date(Math.min(start, Date.now())) : undefined,
      shift, producedQuantity, defects: quantities, submissionId: 'REJ-' + randomUUID().toUpperCase(),
    });
    updates.emit('submission');
    res.status(201).json(serialize(created.toObject(), req.user.employeeCode));
  } catch (error) {
    if (error.code !== 11000) throw error;
    const replay = await Report.findOne(identity).lean();
    if (!replay) throw error;
    res.json(serialize(replay, req.user.employeeCode));
  }
});
function validQuantity(value) { return Number.isSafeInteger(value) && value >= 0; }

export const adminReports = Router();
adminReports.get('/events', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  const notify = () => res.write('data: submission\n\n');
  const timer = setInterval(() => res.write(': heartbeat\n\n'), 20000);
  updates.on('submission', notify);
  res.on('close', () => {
    clearInterval(timer);
    updates.off('submission', notify);
  });
});
adminReports.get(['/dashboard', '/analytics'], async (req, res) => res.json(await analytics(await criteria(req.query))));
adminReports.get('/filter-options', async (req, res) => res.json(await filterOptions()));
adminReports.get('/rejections', async (req, res) => res.json(await pageOf(await criteria(req.query), req.query)));
adminReports.get('/rejections/export', async (req, res) => {
  const match = await criteria(req.query);
  const { summary } = await analytics(match);
  res.attachment('rejection-report.xlsx');
  const book = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: res, useStyles: true });
  const sheet = book.addWorksheet('Rejection Reports', { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.columns = columns.map(([key, label]) => ({
    header: label,
    width: key === 'submissionId' ? 46 : key === 'employeeEmail' ? 30 : Math.max(21, label.length + 2),
  }));
  sheet.getRow(1).font = { bold: true };
  const cursor = Report.find(match).sort(ordering(req.query)).populate(reportEmployee).lean().cursor();
  res.once('close', () => { void cursor.close().catch(() => {}); });
  for await (const row of cursor) {
    const record = serialize(row);
    sheet.addRow(columns.map(([key]) => reportCell(record, key))).commit();
  }
  sheet.commit();
  const totals = book.addWorksheet('Summary');
  totals.columns = [{ header: 'Metric', width: 34 }, { header: 'Value', width: 18 }];
  const metrics = [['Total Submissions', summary.submissions], ['Total Produced Quantity', summary.produced],
    ['Total Rejection Quantity', summary.rejected], ['Overall Rejection Percentage', summary.percentage / 100],
    ['Total Employees Reporting', summary.employees]];
  for (const [label, value] of metrics) {
    const row = totals.addRow([label, value]);
    if (label === 'Overall Rejection Percentage') row.getCell(2).numFmt = '0.00%';
    row.commit();
  }
  totals.commit();
  await book.commit();
});
adminReports.get('/rejections/:id', async (req, res) => {
  const { id } = req.params;
  const row = await Report.findOne(mongoose.isValidObjectId(id) ? { _id: id } : { submissionId: id })
    .populate(reportEmployee).lean();
  if (!row) throw fail(404, 'Submission not found.');
  res.json(serialize(row));
});
