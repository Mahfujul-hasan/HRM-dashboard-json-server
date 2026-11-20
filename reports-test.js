/**
 * Report engine checks. Run: node reports-test.js
 *
 * Each batch of reports adds its own section below, built on the same small company so every
 * figure can be checked by counting the fixtures. Today is 2026-11-20.
 */

const assert = require('assert');
const { createReportRoutes, listReports, runReport, CATEGORIES } = require('./reports');

let passed = 0;
function check(name, fn) {
  try {
    fn();
  } catch (error) {
    console.error(`FAIL ${name}`);
    throw error;
  }
  passed += 1;
  console.log(`ok  ${name}`);
}

const AS_OF = '2026-11-20';

const person = (id, over = {}) => ({
  id,
  fullName: `Person ${id}`,
  departmentId: 'eng',
  teamId: null,
  designationId: 'dev',
  employmentType: 'full-time',
  locationId: 'hq',
  status: 'active',
  joiningDate: '2024-01-01',
  dateOfBirth: '1990-01-01',
  probationEndDate: null,
  exit: null,
  ...over,
});

const state = () => ({
  departments: [
    { id: 'eng', name: 'Engineering', parentId: null },
    { id: 'eng-web', name: 'Web', parentId: 'eng' },
    { id: 'ops', name: 'Operations', parentId: null },
  ],
  designations: [
    { id: 'dev', title: 'Developer' },
    { id: 'ops', title: 'Operator' },
  ],
  employees: [
    person('e1'),
    person('e2', { departmentId: 'eng-web', joiningDate: '2026-09-10' }),
    person('e3', { departmentId: 'ops', designationId: 'ops', employmentType: 'contract', joiningDate: '2026-11-02' }),
    person('e4', { status: 'resigned', exit: { lastWorkingDate: '2026-10-15', reason: 'Better offer' } }),
    person('e5', { status: 'inactive', joiningDate: '2023-01-01' }),
  ],
});

const run = (id, filters = {}) => runReport(id, state(), filters, AS_OF);
const col = (output, key) => output.rows.map((row) => row[key]);

/* ------------------------------- framework -------------------------------- */

check('lists every report with what it offers, and the categories they sit in', () => {
  const list = listReports();
  assert.ok(list.length >= 1);
  for (const item of list) {
    assert.ok(item.id && item.title && item.description, `${item.id} is described`);
    assert.ok(CATEGORIES.some((category) => category.id === item.category), `${item.id} has a known category`);
    assert.ok(Array.isArray(item.filters) && item.filters.length > 0, `${item.id} offers filters`);
  }
});

check('every report returns columns, rows, a summary and notes in the same shape', () => {
  for (const { id } of listReports()) {
    const output = run(id);
    assert.ok(Array.isArray(output.columns) && output.columns.length > 0, `${id} has columns`);
    assert.ok(Array.isArray(output.rows), `${id} has rows`);
    assert.ok(Array.isArray(output.summary), `${id} has a summary`);
    assert.ok(Array.isArray(output.notes), `${id} has notes`);
    const keys = new Set(output.columns.map((column) => column.key));
    for (const row of output.rows) {
      for (const key of Object.keys(row)) assert.ok(keys.has(key), `${id}: row key "${key}" has a column`);
    }
    for (const column of output.columns) {
      assert.ok(['text', 'number', 'percent', 'date', 'month', 'currency'].includes(column.type), `${id}: ${column.key} type`);
    }
    if (output.chart) {
      assert.ok(['bar', 'line', 'donut'].includes(output.chart.type), `${id} chart type`);
      assert.ok(output.chart.data.every((point) => typeof point.label === 'string' && typeof point.value === 'number'), `${id} chart data`);
    }
  }
});

check('only the filters a report offers are echoed back as applied', () => {
  const output = run('headcount', { departmentId: 'eng', status: 'active' });
  assert.deepStrictEqual(output.appliedFilters, { departmentId: 'eng' });
});

check('an unknown report is not found', () => {
  assert.strictEqual(runReport('nope', state(), {}, AS_OF), null);
});

check('the route serves the catalogue and a report, and passes everything else on', () => {
  const route = createReportRoutes({ db: { getState: state } }, { today: () => AS_OF });
  const call = (method, path, query = {}) => {
    const out = { body: null, status: 200, next: false };
    route(
      { method, path, query },
      { json: (value) => (out.body = value), status: (code) => ({ json: (value) => ((out.status = code), (out.body = value)) }) },
      () => (out.next = true),
    );
    return out;
  };

  const catalogue = call('GET', '/reports/definitions');
  assert.ok(catalogue.body.reports.length >= 1 && catalogue.body.categories.length === 5);

  const one = call('GET', '/reports/headcount', { departmentId: 'ops' });
  assert.strictEqual(one.body.id, 'headcount');
  assert.strictEqual(one.body.asOf, AS_OF);

  assert.strictEqual(call('GET', '/reports/nope').status, 404);
  assert.strictEqual(call('GET', '/employees').next, true);
  assert.strictEqual(call('POST', '/reports/headcount').next, true);
});

check('malformed filters are ignored rather than guessed at', () => {
  const route = createReportRoutes({ db: { getState: state } }, { today: () => AS_OF });
  let body = null;
  route({ method: 'GET', path: '/reports/headcount', query: { from: 'last year', to: '2026-13-40' } }, { json: (v) => (body = v) }, () => {});
  assert.deepStrictEqual(body.appliedFilters, {});
  assert.strictEqual(body.rows.length, 12);
});

/* --------------------------------- people --------------------------------- */

check('headcount: one row per month, counting who was employed on the last day', () => {
  const output = run('headcount', { from: '2026-08-01', to: '2026-11-20' });
  assert.deepStrictEqual(col(output, 'month'), ['2026-08', '2026-09', '2026-10', '2026-11']);
  // e1 always; e4 until 2026-10-15; e2 from 2026-09-10; e3 from 2026-11-02. e5 is inactive.
  assert.deepStrictEqual(col(output, 'headcount'), [2, 3, 2, 3]);
  assert.deepStrictEqual(col(output, 'joiners'), [0, 1, 0, 1]);
  assert.deepStrictEqual(col(output, 'leavers'), [0, 0, 1, 0]);
  assert.deepStrictEqual(col(output, 'change'), [0, 1, -1, 1]);
});

check('headcount: the summary and chart agree with the rows', () => {
  const output = run('headcount', { from: '2026-08-01', to: '2026-11-20' });
  assert.deepStrictEqual(Object.fromEntries(output.summary.map((item) => [item.label, item.value])), {
    'Headcount now': 3,
    'Joined in the period': 2,
    'Left in the period': 1,
    'Change since the start': 1,
  });
  assert.deepStrictEqual(output.chart.data.map((point) => point.value), [2, 3, 2, 3]);
});

check('headcount: defaults to the last twelve months', () => {
  const output = run('headcount');
  assert.strictEqual(output.rows.length, 12);
  assert.strictEqual(output.rows[0].month, '2025-12');
  assert.strictEqual(output.rows[11].month, '2026-11');
});

check('headcount: a department filter includes its teams, and a filter matching nobody is empty not an error', () => {
  const eng = run('headcount', { from: '2026-11-01', to: '2026-11-20', departmentId: 'eng' });
  assert.strictEqual(eng.rows[0].headcount, 2); // e1 and e2 (Web)
  const none = run('headcount', { from: '2026-11-01', to: '2026-11-20', departmentId: 'nowhere' });
  assert.strictEqual(none.rows[0].headcount, 0);
});

console.log(`\n${passed} checks passed`);
