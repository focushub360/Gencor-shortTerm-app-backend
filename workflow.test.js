import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import ExcelJS from 'exceljs';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { app } from './app.js';
import { Report, User } from './models.js';
import { columns, defects } from './report-fields.js';

test('employee-to-admin reporting workflow', { timeout: 240000 }, async t => {
  const mongo = await MongoMemoryServer.create({ binary: { downloadDir: process.env.MONGOMS_DOWNLOAD_DIR || join(tmpdir(), 'gencor-mongodb') } });
  t.after(async () => { await mongoose.disconnect(); await mongo.stop(); });
  const email = 'employee@example.test';
  const adminEmail = 'admin@example.test';
  const password = randomUUID();
  const uri = mongo.getUri('workflow');
  process.env.JWT_SECRET = randomUUID() + randomUUID();
  const seed = spawn(process.execPath, [fileURLToPath(new URL('./seed.js', import.meta.url))], {
    env: { ...process.env, MONGODB_URI: uri, ADMIN_EMAIL: adminEmail, ADMIN_PASSWORD: password,
      EMPLOYEE_EMAIL: email, EMPLOYEE_PASSWORD: password }, stdio: 'inherit',
  });
  const [seedExit] = await once(seed, 'exit');
  assert.equal(seedExit, 0);
  await mongoose.connect(uri);
  await Promise.all([Report.init(), User.init()]);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const base = 'http://127.0.0.1:' + server.address().port + '/api';
  const frontendOrigin = 'https://frontend.example.test';
  process.env.FRONTEND_ORIGINS = frontendOrigin;
  t.after(() => { delete process.env.FRONTEND_ORIGINS; });
  const preflight = await fetch(base + '/auth/login', { method: 'OPTIONS', headers: {
    Origin: frontendOrigin, 'Access-Control-Request-Method': 'POST',
    'Access-Control-Request-Headers': 'content-type',
  } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), frontendOrigin);
  assert.match(preflight.headers.get('access-control-allow-headers'), /Content-Type/i);
  const unlistedOrigin = await fetch(base + '/health', { headers: { Origin: 'https://unlisted.example.test' } });
  assert.equal(unlistedOrigin.headers.get('access-control-allow-origin'), null);
  const browserLogin = await fetch(base + '/auth/login', { method: 'POST', headers: {
    Origin: frontendOrigin, 'Content-Type': 'application/json',
  }, body: JSON.stringify({ email: adminEmail, password }) });
  assert.equal(browserLogin.status, 200);
  assert.equal(browserLogin.headers.get('access-control-allow-origin'), frontendOrigin);
  async function request(path, { token, body, method = body === undefined ? 'GET' : 'POST', status = 200 } = {}) {
    const response = await fetch(base + path, { method, headers: {
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    }, body: body === undefined ? undefined : JSON.stringify(body) });
    assert.equal(response.status, status, response.status === status ? undefined : await response.text());
    return path.includes('/export') ? Buffer.from(await response.arrayBuffer()) : response.json();
  }
  const login = email => request('/auth/login', { body: { email, password } });
  const { token: admin } = await login(adminEmail);
  const { token: employee } = await login(email);
  assert.equal((await request('/master-data/production-areas', { token: employee })).length, 20);
  assert.equal((await request('/master-data/parts', { token: employee })).length, 23);
  assert.deepEqual((await request('/master-data/rejection-areas', { token: employee })).map(option => option.name),
    ['Production', 'Final Inspection -1', 'Final Inspection -2']);
  const { id: secondId } = await request('/admin/employees', {
    token: admin, status: 201, body: { name: 'Second Inspector', email: 'second@example.test', password, employeeCode: '00027' },
  });
  await request('/admin/employees', {
    token: admin, status: 400, body: { name: 'Missing ID', email: 'missing@example.test', password },
  });
  assert.equal((await request('/admin/employees', {
    token: admin, status: 409, body: { name: 'Duplicate ID', email: 'duplicate@example.test', password, employeeCode: ' 00027 ' },
  })).message, 'This Employee ID is already assigned.');
  const { token: secondEmployee } = await login('second@example.test');
  const list = await request('/admin/employees', { token: admin });
  assert.equal(list.find(employee => employee.id === secondId).employeeCode, '00027');
  await request('/admin/employees/' + secondId, {
    token: admin, method: 'PATCH', body: { name: 'Second Inspector Updated', employeeCode: 'E-00027' },
  });
  const updated = await request('/auth/me', { token: secondEmployee });
  assert.equal(updated.name, 'Second Inspector Updated');
  assert.equal(updated.employeeCode, 'E-00027');
  for (const [key, body] of [
    ['rejection-areas',[{ name: 'Test area' }]],
    ['parts',[{ name: 'Test part', qr: 'test:part:1' }, { name: 'Other test part' }]],
  ]) await request('/master-data/' + key, { token: admin, method: 'PUT', body });
  assert.equal((await request('/master-data/parts', { token: employee }))[0].qr, 'test:part:1');
  const report = { requestId: randomUUID(), shift: '1st Shift', rejectionArea: 'Test area',
    productionArea: 'CNC-1', partName: 'Test part', producedQuantity: 100, inspectorName: 'Spoofed',
    startedAt: new Date(Date.now() - 10000).toISOString(), employeeEmail: 'spoofed@example.test',
    totalRejectionQuantity: 999, defects: { bh: 2, crack: 3, powerCutDamage: 1 } };
  await request('/rejections', { token: employee, status: 400, body: { ...report, producedQuantity: 1.5 } });
  await request('/rejections', { token: employee, status: 400, body: { ...report, defects: { bh: -1 } } });

  const stream = await fetch(base + '/admin/events', { headers: { Authorization: 'Bearer ' + admin },
    signal: AbortSignal.timeout(10000) });
  const reader = stream.body.getReader();
  try {
    const saved = await request('/rejections', { token: employee, status: 201, body: report });
    assert.match(new TextDecoder().decode((await reader.read()).value), /data: submission/);
    assert.equal(saved.totalRejectionQuantity, 6);
    assert.equal(saved.inspectorName, 'Sample Inspector');
    assert.equal(saved.employeeEmail, email);
    assert.equal(saved.employeeCode, '');
    assert.equal(saved.employeeName, 'Sample Inspector');
    assert.ok(saved.startTime < saved.completionTime);
    assert.equal(saved.lastModifiedTime, '');
    assert.equal(Object.keys(saved.defects).length, 22);
    assert.equal((await Report.findById(saved._id)).totalRejectionQuantity, 6);
    await request('/admin/employees/' + saved.employeeId, {
      token: admin, method: 'PATCH', body: { name: 'Renamed Inspector', employeeCode: '00042' },
    });
    assert.equal((await request('/rejections', { token: employee, body: report })).submissionId, saved.submissionId);
    await request('/rejections', { token: secondEmployee, status: 201,
      body: { ...report, requestId: randomUUID(), partName: 'Other test part', producedQuantity: 0, defects: { bh: 4 } } });
    assert.equal((await request('/rejections/my-records', { token: employee })).total, 1);
    assert.equal((await request('/rejections/my-records', { token: employee })).records[0].employeeCode, '00042');
    assert.equal((await request('/rejections/my-records', { token: secondEmployee })).records[0].inspectorName, 'Second Inspector Updated');
    assert.equal((await request('/rejections/my-records?search=00042', { token: secondEmployee })).total, 0);
    for (const term of [saved.submissionId, 'renamed inspector', 'sample inspector', email, '00042']) {
      const matches = await request('/admin/rejections?' + new URLSearchParams({ search: term }), { token: admin });
      assert.deepEqual(matches.records.map(record => record.submissionId), [saved.submissionId]);
    }
    for (const term of ['cnc-1', 'test area', '1st shift', 'test part']) {
      const matches = await request('/admin/rejections?' + new URLSearchParams({ search: term }), { token: admin });
      assert.equal(matches.total, 2);
    }
    await request('/admin/rejections', { token: employee, status: 403 });
    await request('/admin/dashboard', { status: 401 });
    const page = await request('/admin/rejections?limit=1&sort=submissionId&direction=asc', { token: admin });
    assert.equal(page.total, 2);
    assert.equal(page.records.length, 1);
    assert.equal(page.pages, 2);
    const parameters = new URLSearchParams({ from: saved.date, to: saved.date, inspectorName: saved.inspectorName,
      shift: saved.shift, rejectionArea: saved.rejectionArea, productionArea: saved.productionArea,
      partName: saved.partName, search: '00042' });
    const filter = '?' + parameters;
    const filtered = await request('/admin/rejections' + filter, { token: admin });
    assert.deepEqual(filtered.records.map(record => record.submissionId), [saved.submissionId]);
    assert.equal(filtered.records[0].employeeCode, '00042');
    const details = await request('/admin/rejections/' + saved.submissionId, { token: admin });
    assert.equal(details.defects.powerCutDamage, 1);
    assert.equal(details.employeeCode, '00042');
    assert.equal((await request('/admin/rejections?search=%5B', { token: admin })).total, 0);
    const { summary, charts } = await request('/admin/dashboard' + filter, { token: admin });
    assert.deepEqual(summary, { submissions: 1, produced: 100, rejected: 6, percentage: 6, employees: 1 });
    assert.equal(charts.defects.length, defects.length);
    for (const key of ['trend','shifts','machines','employees','areas']) assert.equal(charts[key][0].value, 6);
    assert.equal((await request('/admin/analytics?partName=Other+test+part', { token: admin })).summary.percentage, 0);

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await request('/admin/rejections/export' + filter, { token: admin }));
    const sheet = workbook.getWorksheet('Rejection Reports');
    assert.equal(sheet.rowCount, 2);
    assert.deepEqual(sheet.getRow(1).values.slice(1), columns.map(([,label]) => label));
    assert.equal(sheet.getRow(2).getCell(1).value, saved.submissionId);
    assert.deepEqual(Array.from({ length: 7 }, (_, index) => sheet.getRow(2).getCell(index + 2).value),
      [saved.startTime, saved.completionTime, email, 'Sample Inspector', null, 'Sample Inspector', '1st Shift']);
    assert.equal(sheet.getRow(2).getCell(14).value, 3);
    assert.equal(sheet.getRow(2).getCell(15).value, 0);
    assert.equal(sheet.getRow(2).getCell(columns.length - 1).value, 6);
    assert.equal(sheet.getRow(2).getCell(columns.length).value, '00042');
    assert.equal(workbook.getWorksheet('Summary').getCell('B5').value, 0.06);
    await workbook.xlsx.load(await request('/admin/rejections/export?limit=1', { token: admin }));
    assert.equal(workbook.getWorksheet('Rejection Reports').rowCount, 3);
  } finally { await reader.cancel(); }
});
