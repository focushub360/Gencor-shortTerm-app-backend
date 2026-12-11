import mongoose from 'mongoose';
import { Report, User } from './models.js';
import { defects } from './report-fields.js';
import { fail } from './auth.js';

const zone = process.env.REPORT_TIME_ZONE || 'Asia/Kolkata';
const formatter = new Intl.DateTimeFormat('en-GB', { timeZone: zone, year: 'numeric', month: '2-digit',
  day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
export const reportEmployee = {
  path: 'employeeId',
  select: 'employeeCode',
  transform: (employee, id) => employee ?? id,
};

export function serialize(row, employeeCode = row.employeeId?.employeeCode) {
  const { requestId, __v, ...record } = row;
  const completionTime = reportTimestamp(row.submittedAt);
  const [date, time] = completionTime.split(' ');
  return {
    ...record, date, time, completionTime,
    employeeId: row.employeeId?._id ?? row.employeeId,
    employeeCode: employeeCode ?? '',
    startTime: row.startedAt ? reportTimestamp(row.startedAt) : '',
    lastModifiedTime: row.updatedAt > row.submittedAt ? reportTimestamp(row.updatedAt) : '',
    employeeName: row.employeeName ?? row.inspectorName,
  };
}
function reportTimestamp(value) {
  const { year, month, day, hour, minute, second } = Object.fromEntries(
    formatter.formatToParts(value).map(({ type, value }) => [type, value])
  );
  return `${year}-${month}-${day} ${hour}:${minute}:${second}`;
}
function midnight(day) {
  const stamp = Date.parse(day + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(stamp) || new Date(stamp).toISOString().slice(0,10) !== day) {
    throw fail(400, 'Enter valid dates.');
  }
  return stamp;
}
function localMidnight(stamp) {
  let guess = stamp;
  for (let i = 0; i < 3; i++) {
    const { date, time } = serialize({ submittedAt: new Date(guess) });
    guess += stamp - Date.parse(date + 'T' + time + 'Z');
  }
  return new Date(guess);
}
export async function criteria(query) {
  const match = {};
  for (const field of ['inspectorName','shift','rejectionArea','productionArea','partName']) {
    if (typeof query[field] === 'string' && query[field]) match[field] = query[field];
  }
  if (query.employeeId) {
    if (typeof query.employeeId !== 'string' || !mongoose.isValidObjectId(query.employeeId)) throw fail(400, 'Invalid employee.');
    match.employeeId = new mongoose.Types.ObjectId(query.employeeId);
  }
  if (query.from || query.to) {
    const from = query.from ? midnight(query.from) : null;
    const to = query.to ? midnight(query.to) : null;
    if (from !== null && to !== null && from > to) throw fail(400, 'From Date must be on or before To Date.');
    match.submittedAt = {
      ...(from !== null ? { $gte: localMidnight(from) } : {}),
      ...(to !== null ? { $lt: localMidnight(to + 86400000) } : {}),
    };
  }
  if (typeof query.search === 'string' && query.search.trim()) {
    const escaped = query.search.trim().slice(0,160).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const text = { $regex: escaped, $options: 'i' };
    match.$or = ['submissionId', 'inspectorName', 'employeeName', 'employeeEmail',
      'productionArea', 'rejectionArea', 'shift', 'partName'].map(key => ({ [key]: text }));
    const employeeIds = await User.distinct('_id', {
      role: 'employee', $or: [{ employeeCode: text }, { name: text }, { email: text }],
    });
    if (employeeIds.length) match.$or.push({ employeeId: { $in: employeeIds } });
  }
  return match;
}
export function ordering(query) {
  const direction = query.direction === 'asc' ? 1 : -1;
  return { [query.sort === 'submissionId' ? 'submissionId' : 'submittedAt']: direction, _id: direction };
}
export async function pageOf(match, query) {
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 15));
  const total = await Report.countDocuments(match);
  const pages = Math.max(1, Math.ceil(total / limit));
  const page = Math.min(pages, Math.max(1, parseInt(query.page, 10) || 1));
  const rows = await Report.find(match).sort(ordering(query)).skip((page - 1) * limit).limit(limit)
    .populate(reportEmployee).lean();
  return { records: rows.map(row => serialize(row)), total, page, pages };
}
const rejectionSum = { $sum: '$totalRejectionQuantity' };
const series = (key, sort) => [
  { $group: { _id: key, value: rejectionSum } }, { $sort: sort },
  { $project: { _id: 0, name: '$_id', value: 1 } },
];
export async function analytics(match) {
  const [data] = await Report.aggregate([{ $match: match }, { $facet: {
    totals: [{ $group: { _id: null, submissions: { $sum: 1 }, produced: { $sum: '$producedQuantity' }, rejected: rejectionSum, employees: { $addToSet: '$employeeId' } } }],
    trend: series({ $dateToString: { date: '$submittedAt', format: '%Y-%m-%d', timezone: zone } }, { _id: 1 }),
    shifts: series('$shift', { value: -1, _id: 1 }),
    machines: series('$productionArea', { value: -1, _id: 1 }),
    employees: [
      { $group: { _id: '$employeeId', value: rejectionSum, name: { $last: '$inspectorName' } } },
      { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'employee' } },
      { $sort: { value: -1, _id: 1 } },
      { $project: { _id: 0, value: 1, name: { $ifNull: [{ $first: '$employee.name' }, '$name'] } } },
    ],
    areas: series('$rejectionArea', { value: -1, _id: 1 }),
    defectTotals: [{ $group: { _id: null, ...Object.fromEntries(defects.map(([key]) => [key, { $sum: '$defects.' + key }])) } }],
  } }]);
  const { submissions = 0, produced = 0, rejected = 0, employees = [] } = data.totals[0] ?? {};
  return {
    summary: { submissions, produced, rejected, percentage: produced ? (rejected / produced) * 100 : 0, employees: employees.length },
    charts: { trend: data.trend, shifts: data.shifts, machines: data.machines, employees: data.employees,
      areas: data.areas, defects: defects.map(([key, name]) => ({ name, value: data.defectTotals[0]?.[key] ?? 0 })).sort((a,b) => b.value - a.value) },
  };
}
export async function filterOptions() {
  const fields = ['inspectorName','shift','rejectionArea','productionArea','partName'];
  const values = await Promise.all(fields.map(field => Report.distinct(field)));
  return Object.fromEntries(fields.map((field, index) => [field, values[index].sort((a,b) => a.localeCompare(b))]));
}
