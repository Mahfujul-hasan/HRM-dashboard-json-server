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
  documents: [
    { id: 'd1', employeeId: 'e1', title: 'Contract e1', category: 'contract', expiryDate: '2026-12-10' },
    { id: 'd2', employeeId: 'e2', title: 'Visa e2', category: 'work-authorization', expiryDate: '2026-11-25' },
    { id: 'd3', employeeId: 'e3', title: 'Old cert e3', category: 'certification', expiryDate: '2026-10-01' },
    { id: 'd4', employeeId: 'e1', title: 'Far away', category: 'certification', expiryDate: '2027-06-01' },
    { id: 'd5', employeeId: 'e1', title: 'Archived', category: 'certification', expiryDate: '2026-11-22', archived: true },
    { id: 'd6', employeeId: null, title: 'Policy', category: 'policy', expiryDate: '2026-11-30' },
    { id: 'd7', employeeId: 'e3', title: 'Contract e3', category: 'contract', expiryDate: '2026-12-31' },
    { id: 'd8', employeeId: 'e4', title: 'Contract e4', category: 'contract', expiryDate: '2026-11-30' },
    { id: 'd9', employeeId: 'e1', title: 'No expiry', category: 'id-proof', expiryDate: null },
  ],
  jobs: [
    { id: 'j1', title: 'Backend Developer', departmentId: 'eng', designationId: 'dev', employmentType: 'full-time', locationId: 'hq', status: 'open' },
    { id: 'j2', title: 'Operations Lead', departmentId: 'ops', designationId: 'ops', employmentType: 'contract', locationId: 'hq', status: 'open' },
  ],
  candidates: [
    { id: 'c1', jobId: 'j1', fullName: 'Cand One', stage: 'new', appliedAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z' },
    { id: 'c2', jobId: 'j1', fullName: 'Cand Two', stage: 'screened', appliedAt: '2026-10-05T00:00:00Z', updatedAt: '2026-10-06T00:00:00Z' },
    { id: 'c3', jobId: 'j1', fullName: 'Cand Three', stage: 'offer-sent', appliedAt: '2026-09-10T00:00:00Z', updatedAt: '2026-10-20T00:00:00Z' },
    { id: 'c4', jobId: 'j1', fullName: 'Cand Four', stage: 'rejected', appliedAt: '2026-09-12T00:00:00Z', updatedAt: '2026-09-15T00:00:00Z' },
    { id: 'c5', jobId: 'j1', fullName: 'Cand Five', stage: 'joined', source: 'Referral', convertedEmployeeId: 'e2', appliedAt: '2026-07-31T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z' },
    { id: 'c6', jobId: 'j2', fullName: 'Cand Six', stage: 'new', appliedAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z' },
    { id: 'c7', jobId: 'j1', fullName: 'Cand Seven', stage: 'joined', source: 'Job board', convertedEmployeeId: null, appliedAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-21T00:00:00Z' },
    { id: 'c8', jobId: 'j1', fullName: 'Cand Eight', stage: 'new', appliedAt: '2025-01-01T00:00:00Z', updatedAt: '2025-01-01T00:00:00Z' },
  ],
  onboarding: [
    { id: 'ob1', employeeId: 'e2', startDate: '2026-09-10', status: 'in-progress', completionPercent: 67, taskCount: 15, completedTaskCount: 10, overdueTaskCount: 5, template: 'Standard' },
    { id: 'ob2', employeeId: 'e3', startDate: '2026-11-02', status: 'completed', completionPercent: 100, taskCount: 10, completedTaskCount: 10, overdueTaskCount: 0, template: 'Standard' },
    { id: 'ob3', employeeId: 'e1', startDate: '2024-01-01', status: 'completed', completionPercent: 100, taskCount: 8, completedTaskCount: 8, overdueTaskCount: 0, template: 'Standard' },
  ],
  trainings: [
    { id: 't1', title: 'Fire Safety' },
    { id: 't2', title: 'TypeScript' },
  ],
  trainingEnrollments: [
    { id: 'en1', trainingId: 't1', employeeId: 'e1', status: 'completed', assignedAt: '2026-06-01T00:00:00Z', score: 80, rating: 5 },
    { id: 'en2', trainingId: 't1', employeeId: 'e2', status: 'completed', assignedAt: '2026-06-02T00:00:00Z', score: 60, rating: 3 },
    { id: 'en3', trainingId: 't1', employeeId: 'e3', status: 'in-progress', assignedAt: '2026-06-03T00:00:00Z', score: null, rating: null },
    { id: 'en4', trainingId: 't2', employeeId: 'e1', status: 'dropped', assignedAt: '2026-06-04T00:00:00Z', score: null, rating: null },
    { id: 'en5', trainingId: 't2', employeeId: 'e2', status: 'completed', assignedAt: '2026-06-05T00:00:00Z', score: 90, rating: 4 },
    { id: 'en6', trainingId: 't1', employeeId: 'e4', status: 'completed', assignedAt: '2026-05-01T00:00:00Z', score: 100, rating: 5 },
    { id: 'en7', trainingId: 't1', employeeId: 'e1', status: 'completed', assignedAt: '2024-01-01T00:00:00Z', score: 10, rating: 1 },
  ],
  performanceCycles: [
    { id: 'c1', name: 'Annual 2025', periodEnd: '2025-12-31' },
    { id: 'c2', name: 'Mid-year 2026', periodEnd: '2026-06-30' },
  ],
  performanceReviews: [
    { id: 'pr_1', cycleId: 'c1', employeeId: 'e1', status: 'completed', rating: 4, ratedAt: '2026-02-10T00:00:00Z' },
    { id: 'pr_2', cycleId: 'c1', employeeId: 'e2', status: 'completed', rating: 3, ratedAt: '2026-02-11T00:00:00Z' },
    { id: 'pr_3', cycleId: 'c1', employeeId: 'e3', status: 'completed', rating: 5, ratedAt: '2026-02-12T00:00:00Z' },
    { id: 'pr_4', cycleId: 'c1', employeeId: 'e4', status: 'completed', rating: 2, ratedAt: '2026-02-12T00:00:00Z' },
    { id: 'pr_5', cycleId: 'c2', employeeId: 'e1', status: 'pending', rating: null, ratedAt: null },
    { id: 'pr_6', cycleId: 'c1', employeeId: 'e1', status: 'completed', rating: 1, ratedAt: '2020-02-10T00:00:00Z' },
  ],
  payrollRuns: [
    { id: 'pr1', month: '2026-09', status: 'finalized', employeeCount: 3, totalGross: 21000, totalDeductions: 3800, totalNet: 17200 },
    { id: 'pr2', month: '2026-10', status: 'finalized', employeeCount: 2, totalGross: 18000, totalDeductions: 3500, totalNet: 14500 },
    { id: 'pr3', month: '2026-11', status: 'draft', employeeCount: 3, totalGross: 30000, totalDeductions: 6000, totalNet: 24000 },
  ],
  payslips: [
    { id: 'ps1', employeeId: 'e1', month: '2026-09', gross: 10000, deductionsTotal: 2000, net: 8000, overtimeAmount: 100 },
    { id: 'ps2', employeeId: 'e2', month: '2026-09', gross: 6000, deductionsTotal: 1000, net: 5000, overtimeAmount: 0 },
    { id: 'ps5', employeeId: 'e4', month: '2026-09', gross: 5000, deductionsTotal: 800, net: 4200, overtimeAmount: 0 },
    { id: 'ps3', employeeId: 'e1', month: '2026-10', gross: 10000, deductionsTotal: 2000, net: 8000, overtimeAmount: 200 },
    { id: 'ps4', employeeId: 'e3', month: '2026-10', gross: 8000, deductionsTotal: 1500, net: 6500, overtimeAmount: 0 },
  ],
  salaryStructures: [
    { id: 's1', employeeId: 'e1', effectiveFrom: '2025-01-01', monthlyGross: 8000, previousStructureId: null },
    { id: 's2', employeeId: 'e1', effectiveFrom: '2026-10-10', monthlyGross: 10000, previousStructureId: 's1', revisionReason: 'Market adjustment' },
    { id: 's0', employeeId: 'e2', effectiveFrom: '2025-06-01', monthlyGross: 6000, previousStructureId: null },
    { id: 's3', employeeId: 'e2', effectiveFrom: '2026-05-01', monthlyGross: 6300, previousStructureId: 's0', revisionReason: 'Promotion' },
    { id: 's4', employeeId: 'e3', effectiveFrom: '2023-01-01', monthlyGross: 4000, previousStructureId: null },
    { id: 's5', employeeId: 'e3', effectiveFrom: '2024-03-01', monthlyGross: 5000, previousStructureId: 's4', revisionReason: 'Promotion' },
  ],
  leaveTypes: [
    { id: 'lvt_01', name: 'Annual Leave' },
    { id: 'lvt_02', name: 'Sick Leave' },
  ],
  leaveBalances: [
    { id: 'b1', employeeId: 'e1', leaveTypeId: 'lvt_01', year: 2026, entitled: 20, carriedForward: 5, adjustment: 0, used: 3, pending: 1, remaining: 21 },
    { id: 'b2', employeeId: 'e2', leaveTypeId: 'lvt_01', year: 2026, entitled: 20, carriedForward: 0, adjustment: 0, used: 0, pending: 0, remaining: 20 },
    { id: 'b3', employeeId: 'e1', leaveTypeId: 'lvt_02', year: 2026, entitled: 10, carriedForward: 0, adjustment: 0, used: 2, pending: 0, remaining: 8 },
    { id: 'b4', employeeId: 'e4', leaveTypeId: 'lvt_01', year: 2026, entitled: 20, carriedForward: 0, adjustment: 0, used: 9, pending: 0, remaining: 11 },
    { id: 'b5', employeeId: 'e1', leaveTypeId: 'lvt_01', year: 2025, entitled: 20, carriedForward: 0, adjustment: 0, used: 20, pending: 0, remaining: 0 },
  ],
  leaveRequests: [
    { id: 'r1', employeeId: 'e1', leaveTypeId: 'lvt_01', appliedOn: '2026-11-01', startDate: '2026-11-10', endDate: '2026-11-11', days: 2, status: 'approved', decidedAt: '2026-11-03T00:00:00.000Z' },
    { id: 'r2', employeeId: 'e2', leaveTypeId: 'lvt_02', appliedOn: '2026-10-10', startDate: '2026-10-12', endDate: '2026-10-12', days: 1, status: 'rejected', decidedAt: '2026-10-10T00:00:00.000Z' },
    { id: 'r3', employeeId: 'e3', leaveTypeId: 'lvt_01', appliedOn: '2026-11-15', startDate: '2026-12-01', endDate: '2026-12-02', days: 2, status: 'pending', decidedAt: null },
    { id: 'r4', employeeId: 'e1', leaveTypeId: 'lvt_01', appliedOn: '2026-06-01', startDate: '2026-06-10', endDate: '2026-06-10', days: 1, status: 'approved', decidedAt: '2026-06-02T00:00:00.000Z' },
    { id: 'r5', employeeId: 'e4', leaveTypeId: 'lvt_01', appliedOn: '2026-09-05', startDate: '2026-09-20', endDate: '2026-09-20', days: 1, status: 'cancelled', decidedAt: null },
  ],
  attendance: [
    { id: 'a1', employeeId: 'e1', date: '2026-11-17', status: 'present', lateMinutes: 0, overtimeMinutes: 0 },
    { id: 'a2', employeeId: 'e1', date: '2026-11-18', status: 'late', lateMinutes: 15, overtimeMinutes: 0 },
    { id: 'a3', employeeId: 'e1', date: '2026-11-19', status: 'late', lateMinutes: 25, overtimeMinutes: 0 },
    { id: 'a4', employeeId: 'e1', date: '2026-11-12', status: 'absent', lateMinutes: 0, overtimeMinutes: 0 },
    { id: 'a5', employeeId: 'e1', date: '2026-11-10', status: 'leave', lateMinutes: 0, overtimeMinutes: 0 },
    { id: 'a6', employeeId: 'e1', date: '2026-10-01', status: 'absent', lateMinutes: 0, overtimeMinutes: 0 }, // before the period
    { id: 'a7', employeeId: 'e2', date: '2026-11-17', status: 'present', lateMinutes: 0, overtimeMinutes: 60 },
    { id: 'a8', employeeId: 'e2', date: '2026-11-18', status: 'present', lateMinutes: 0, overtimeMinutes: 90 },
    { id: 'a9', employeeId: 'e2', date: '2026-11-19', status: 'half-day', lateMinutes: 0, overtimeMinutes: 0 },
    { id: 'a10', employeeId: 'e3', date: '2026-11-17', status: 'absent', lateMinutes: 0, overtimeMinutes: 0 },
    { id: 'a11', employeeId: 'e3', date: '2026-11-18', status: 'absent', lateMinutes: 0, overtimeMinutes: 0 },
    { id: 'a12', employeeId: 'e3', date: '2026-11-19', status: 'work-from-home', lateMinutes: 0, overtimeMinutes: 0 },
    { id: 'a13', employeeId: 'e4', date: '2026-11-17', status: 'present', lateMinutes: 0, overtimeMinutes: 120 }, // has left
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

check('department-wise: counts working people per top-level department, teams rolled up', () => {
  const output = run('department-wise');
  assert.deepStrictEqual(col(output, 'department'), ['Engineering', 'Operations']);
  assert.deepStrictEqual(col(output, 'headcount'), [2, 1]); // e1 + e2 (Web); e3. e4 left, e5 inactive.
  assert.deepStrictEqual(col(output, 'share'), [66.7, 33.3]);
  assert.deepStrictEqual(col(output, 'fullTime'), [2, 0]);
  assert.deepStrictEqual(col(output, 'contract'), [0, 1]);
  // e1 has served 34 months, e2 two: 18 months on average, 1.5 years.
  assert.deepStrictEqual(col(output, 'averageTenure'), [1.5, 0]);
  assert.strictEqual(output.summary[0].value, 3);
  assert.strictEqual(output.summary[2].value, 'Engineering (2)');
});

check('department-wise: filters narrow the people', () => {
  const output = run('department-wise', { employmentType: 'contract' });
  assert.deepStrictEqual(col(output, 'department'), ['Operations']);
});

check('new hires: the last three months by default, newest first, with a count per month', () => {
  const output = run('new-hires');
  assert.deepStrictEqual(col(output, 'employee'), ['Person e3', 'Person e2']);
  assert.deepStrictEqual(col(output, 'joined'), ['2026-11-02', '2026-09-10']);
  assert.deepStrictEqual(output.chart.data, [
    { label: '2026-09', value: 1 },
    { label: '2026-10', value: 0 },
    { label: '2026-11', value: 1 },
  ]);
  assert.strictEqual(output.summary[0].value, 2);
});

check('new hires: names the department and designation, and obeys the date range', () => {
  const output = run('new-hires', { from: '2026-11-01', to: '2026-11-30' });
  assert.deepStrictEqual(output.rows.map((row) => [row.employee, row.department, row.designation, row.employmentType]), [
    ['Person e3', 'Operations', 'Operator', 'contract'],
  ]);
});

check('attrition: lists who left in the period with how long they served and why', () => {
  const output = run('attrition');
  assert.strictEqual(output.rows.length, 1);
  assert.deepStrictEqual(output.rows[0], {
    employee: 'Person e4',
    department: 'Engineering',
    joined: '2024-01-01',
    left: '2026-10-15',
    tenure: 33,
    reason: 'Better offer',
    status: 'resigned',
  });
});

check('attrition: the rate is exits over the average of start and end headcount', () => {
  const output = run('attrition');
  // 2 employed on 2025-12-01 (e1, e4), 3 on 2026-11-20 (e1, e2, e3): average 2.5; one exit = 40%.
  assert.deepStrictEqual(Object.fromEntries(output.summary.map((item) => [item.label, item.value])), {
    Exits: 1,
    'Attrition rate': '40%',
    'Average headcount': 2.5,
    'Most common reason': 'Better offer (1)',
  });
  assert.deepStrictEqual(output.chart.data, [{ label: 'Better offer', value: 1 }]);
});

check('attrition: a period with no exits is empty, not an error', () => {
  const output = run('attrition', { from: '2026-01-01', to: '2026-03-31' });
  assert.deepStrictEqual(output.rows, []);
  assert.strictEqual(output.summary[0].value, 0);
  assert.strictEqual(output.summary[3].value, '—');
});

/* ------------------------------- time and leave ---------------------------- */

check('attendance: counts the records of working people in the last 30 days, by department', () => {
  const output = run('attendance');
  assert.deepStrictEqual(col(output, 'department'), ['Engineering', 'Operations', 'Web']);
  assert.deepStrictEqual(col(output, 'records'), [5, 3, 3]); // e1 (the 2026-10-01 record is outside), e3, e2
  assert.deepStrictEqual(col(output, 'present'), [3, 1, 3]); // late, work from home and half days count as present
  assert.deepStrictEqual(col(output, 'late'), [2, 0, 0]);
  assert.deepStrictEqual(col(output, 'absent'), [1, 2, 0]);
  assert.deepStrictEqual(col(output, 'onLeave'), [1, 0, 0]);
  assert.deepStrictEqual(col(output, 'remote'), [0, 1, 0]);
  assert.deepStrictEqual(col(output, 'rate'), [60, 33.3, 100]);
  assert.deepStrictEqual(output.summary.map((item) => item.value), [3, 11, '63.6%', 2]);
});

check('attendance: a date range replaces the default period', () => {
  const output = run('attendance', { from: '2026-10-01', to: '2026-10-31' });
  assert.deepStrictEqual(col(output, 'records'), [1]); // only e1 on 2026-10-01
});

check('late arrivals: lists only people who were late, with times, share and minutes', () => {
  const output = run('late-arrivals');
  assert.deepStrictEqual(output.rows, [
    { employee: 'Person e1', department: 'Engineering', daysRecorded: 5, timesLate: 2, lateShare: 40, totalMinutes: 40, averageMinutes: 20 },
  ]);
  assert.strictEqual(output.summary[3].value, 'Person e1 (2)');
});

check('absences: counts absent days apart from leave, most first, within the period', () => {
  const output = run('absences');
  assert.deepStrictEqual(output.rows.map((row) => [row.employee, row.absentDays, row.leaveDays, row.daysRecorded]), [
    ['Person e3', 2, 0, 3],
    ['Person e1', 1, 1, 5],
  ]);
  assert.deepStrictEqual(output.summary.map((item) => item.value), [2, 3, '27.3%']);
  assert.deepStrictEqual(output.chart.data, [
    { label: 'Operations', value: 2 },
    { label: 'Engineering', value: 1 },
  ]);
});

check('overtime: totals the recorded overtime of people still working', () => {
  const output = run('overtime');
  assert.deepStrictEqual(output.rows, [
    { employee: 'Person e2', department: 'Web', daysWithOvertime: 2, hours: 2.5, averageHoursPerDay: 1.3 },
  ]); // e4 left, so their 2 hours are not counted
  assert.strictEqual(output.summary[1].value, 2.5);
});

check('leave balance: the year of the period, working people only, one row per type', () => {
  const output = run('leave-balance');
  assert.deepStrictEqual(output.rows.map((row) => [row.employee, row.leaveType, row.entitled, row.used, row.remaining]), [
    ['Person e1', 'Annual Leave', 20, 3, 21],
    ['Person e1', 'Sick Leave', 10, 2, 8],
    ['Person e2', 'Annual Leave', 20, 0, 20],
  ]);
  assert.deepStrictEqual(output.summary.map((item) => item.value), [2026, 2, 5, 49]);
  const last = run('leave-balance', { to: '2025-12-31' });
  assert.deepStrictEqual(last.rows.map((row) => [row.employee, row.used]), [['Person e1', 20]]);
});

check('leave approvals: requests applied for in the period, newest first, with how they were decided', () => {
  const output = run('leave-approval');
  assert.deepStrictEqual(output.rows.map((row) => [row.employee, row.status, row.daysToDecide]), [
    ['Person e3', 'pending', null],
    ['Person e1', 'approved', 2],
    ['Person e2', 'rejected', 0],
    ['Person e4', 'cancelled', null],
  ]); // r4 was applied for in June, outside the period
  assert.deepStrictEqual(Object.fromEntries(output.summary.map((item) => [item.label, item.value])), {
    Requests: 4,
    Approved: 1,
    Rejected: 1,
    Waiting: 1,
    'Approval rate': '50%',
    'Average days to decide': 1,
  });
  assert.deepStrictEqual(output.chart.data, [
    { label: 'approved', value: 1 },
    { label: 'rejected', value: 1 },
    { label: 'pending', value: 1 },
    { label: 'cancelled', value: 1 },
  ]);
});

check('time reports: a filter that matches nobody is empty, not an error', () => {
  for (const id of ['attendance', 'late-arrivals', 'absences', 'overtime', 'leave-balance', 'leave-approval']) {
    const output = run(id, { departmentId: 'nowhere' });
    assert.deepStrictEqual(output.rows, [], id);
  }
});

/* ----------------------------------- pay ----------------------------------- */

check('payroll summary: one row per month with payslips summed, and a draft run shown from its totals', () => {
  const output = run('payroll-summary');
  assert.deepStrictEqual(col(output, 'month'), ['2026-09', '2026-10', '2026-11']);
  assert.deepStrictEqual(col(output, 'employees'), [3, 2, 3]);
  assert.deepStrictEqual(col(output, 'gross'), [21000, 18000, 30000]);
  assert.deepStrictEqual(col(output, 'deductions'), [3800, 3500, 6000]);
  assert.deepStrictEqual(col(output, 'net'), [17200, 14500, 24000]);
  assert.deepStrictEqual(col(output, 'overtime'), [100, 200, null]);
  assert.deepStrictEqual(col(output, 'status'), ['finalized', 'finalized', 'draft']);
});

check('payroll summary: filtering people sums only their payslips and drops a draft it cannot split', () => {
  const output = run('payroll-summary', { departmentId: 'ops' });
  assert.deepStrictEqual(output.rows.map((row) => [row.month, row.employees, row.gross, row.net]), [['2026-10', 1, 8000, 6500]]);
});

check('payroll summary: the summary adds up the rows and the notes call it confidential', () => {
  const output = run('payroll-summary');
  assert.deepStrictEqual(Object.fromEntries(output.summary.map((item) => [item.label, item.value])), {
    Months: 3,
    'Gross pay': '69,000',
    Deductions: '13,300',
    'Net pay': '55,700',
  });
  assert.ok(output.notes.some((note) => /Confidential/.test(note)));
  assert.deepStrictEqual(output.chart.data.map((point) => point.value), [17200, 14500, 24000]);
});

check('salary revisions: only changes to an earlier structure, in the period, newest first', () => {
  const output = run('salary-revision');
  assert.deepStrictEqual(output.rows, [
    { employee: 'Person e1', department: 'Engineering', effective: '2026-10-10', reason: 'Market adjustment', before: 8000, after: 10000, change: 2000, changePercent: 25 },
    { employee: 'Person e2', department: 'Web', effective: '2026-05-01', reason: 'Promotion', before: 6000, after: 6300, change: 300, changePercent: 5 },
  ]); // e3's revision was in 2024; first structures are not revisions
});

check('salary revisions: the summary, chart and a wider period', () => {
  const output = run('salary-revision');
  assert.deepStrictEqual(output.summary.map((item) => item.value), [2, 2, '15%', '2,300']);
  assert.deepStrictEqual(output.chart.data, [
    { label: 'Market adjustment', value: 1 },
    { label: 'Promotion', value: 1 },
  ]);
  const wide = run('salary-revision', { from: '2024-01-01', to: '2024-12-31' });
  assert.deepStrictEqual(wide.rows.map((row) => [row.employee, row.changePercent]), [['Person e3', 25]]);
  assert.ok(output.notes.some((note) => /Confidential/.test(note)));
});

check('pay reports: a filter that matches nobody is empty, not an error', () => {
  assert.deepStrictEqual(run('payroll-summary', { departmentId: 'nowhere' }).rows, []);
  assert.deepStrictEqual(run('salary-revision', { departmentId: 'nowhere' }).rows, []);
});

/* ---------------------------------- talent --------------------------------- */

check('recruitment funnel: who reached each stage, with the step-by-step conversion', () => {
  const output = run('recruitment-funnel');
  // c8 applied in 2025 (outside the six months), c4 was rejected. c1, c2, c3, c5, c6, c7 are live.
  assert.deepStrictEqual(col(output, 'reached'), [6, 4, 3, 3, 3, 3, 3, 2, 2]);
  assert.deepStrictEqual(col(output, 'atStage'), [2, 1, 0, 0, 0, 0, 1, 0, 2]);
  assert.deepStrictEqual(col(output, 'conversion'), [null, 66.7, 75, 100, 100, 100, 100, 66.7, 100]);
  assert.deepStrictEqual(Object.fromEntries(output.summary.map((item) => [item.label, item.value])), {
    Applicants: 7,
    Joined: 2,
    Rejected: 1,
    'Applied to joined': '28.6%',
  });
});

check('recruitment funnel: filters select the jobs, and the date range the applications', () => {
  assert.deepStrictEqual(col(run('recruitment-funnel', { departmentId: 'ops' }), 'reached')[0], 1);
  assert.strictEqual(run('recruitment-funnel', { employmentType: 'contract' }).summary[0].value, 1);
  assert.strictEqual(run('recruitment-funnel', { from: '2025-01-01', to: '2025-12-31' }).summary[0].value, 1);
});

check('time to hire: days from application to joining, using the hired employee\'s joining date', () => {
  const output = run('time-to-hire');
  assert.deepStrictEqual(output.rows.map((row) => [row.candidate, row.applied, row.joined, row.days]), [
    ['Cand Seven', '2026-09-01', '2026-09-21', 20], // not linked to an employee: the date last updated
    ['Cand Five', '2026-07-31', '2026-09-10', 41], // the joining date of e2
  ]);
  assert.deepStrictEqual(output.summary.map((item) => item.value), [2, 30.5, 20, 41]);
  assert.deepStrictEqual(output.chart.data, [{ label: 'Engineering', value: 30.5 }]);
});

check('onboarding completion: starts in the period, newest first, with what is overdue', () => {
  const output = run('onboarding-completion');
  assert.deepStrictEqual(output.rows.map((row) => [row.employee, row.status, row.completion, row.overdue]), [
    ['Person e3', 'completed', 100, 0],
    ['Person e2', 'in-progress', 67, 5],
  ]); // e1's onboarding started in 2024
  assert.deepStrictEqual(output.summary.map((item) => item.value), [2, '83.5%', 1, 1]);
  assert.deepStrictEqual(output.chart.data, [
    { label: 'completed', value: 1 },
    { label: 'in-progress', value: 1 },
  ]);
});

check('training completion: per program, leaving dropped people out of the rate', () => {
  const output = run('training-completion');
  assert.deepStrictEqual(output.rows, [
    { training: 'Fire Safety', enrolled: 4, completed: 3, inProgress: 1, dropped: 0, completionRate: 75, averageScore: 80, averageRating: 4.3 },
    { training: 'TypeScript', enrolled: 2, completed: 1, inProgress: 0, dropped: 1, completionRate: 100, averageScore: 90, averageRating: 4 },
  ]); // en7 was assigned in 2024
  assert.deepStrictEqual(output.summary.map((item) => item.value), [6, 4, '80%', 1]);
});

check('performance ratings: completed ratings in the period by department, with the spread', () => {
  const output = run('performance-rating');
  assert.deepStrictEqual(output.rows.map((row) => [row.department, row.rated, row.averageRating, row.rating2, row.rating4, row.high]), [
    ['Engineering', 2, 3, 1, 1, 50], // e1 (4) and e4 (2); pr_6 was rated in 2020
    ['Operations', 1, 5, 0, 0, 100],
    ['Web', 1, 3, 0, 0, 0],
  ]);
  assert.deepStrictEqual(output.summary.map((item) => item.value), [4, 3.5, '50%', 1]);
  assert.deepStrictEqual(output.chart.data.map((point) => point.value), [0, 1, 1, 1, 1]);
  assert.ok(output.notes.some((note) => /set by HR/.test(note)));
});

check('talent reports: a filter that matches nobody is empty, not an error', () => {
  for (const id of ['time-to-hire', 'onboarding-completion', 'training-completion', 'performance-rating']) {
    assert.deepStrictEqual(run(id, { departmentId: 'nowhere' }).rows, [], id);
  }
  assert.strictEqual(run('recruitment-funnel', { departmentId: 'nowhere' }).summary[0].value, 0);
});

/* ------------------------------ dates and documents ------------------------ */

check('document expiry: what lapsed in the last 90 days and what ends in the next 90, soonest first', () => {
  const output = run('document-expiry');
  assert.deepStrictEqual(output.rows.map((row) => [row.document, row.expires, row.daysLeft, row.status]), [
    ['Old cert e3', '2026-10-01', -50, 'Expired'],
    ['Visa e2', '2026-11-25', 5, 'Expiring soon'],
    ['Contract e4', '2026-11-30', 10, 'Expiring soon'],
    ['Policy', '2026-11-30', 10, 'Expiring soon'],
    ['Contract e1', '2026-12-10', 20, 'Expiring soon'],
    ['Contract e3', '2026-12-31', 41, 'Upcoming'],
  ]); // no archived document, none without an expiry, none far away
  assert.deepStrictEqual(output.summary.map((item) => item.value), [6, 1, 4, 4]);
  assert.strictEqual(output.rows[1].employee, 'Person e2');
  assert.strictEqual(output.rows[3].employee, 'Company');
});

check('document expiry: a person filter keeps their documents and drops the company\'s', () => {
  const output = run('document-expiry', { departmentId: 'ops' });
  assert.deepStrictEqual(output.rows.map((row) => row.document), ['Old cert e3', 'Contract e3']);
});

check('contract expiry: contract documents ending in the next 90 days, soonest first', () => {
  const output = run('contract-expiry');
  assert.deepStrictEqual(output.rows.map((row) => [row.employee, row.expires, row.daysLeft]), [
    ['Person e4', '2026-11-30', 10],
    ['Person e1', '2026-12-10', 20],
    ['Person e3', '2026-12-31', 41],
  ]);
  assert.deepStrictEqual(output.summary.map((item) => item.value), [3, 2, 'Person e4 (2026-11-30)']);
  assert.deepStrictEqual(output.chart.data, [
    { label: '2026-11', value: 1 },
    { label: '2026-12', value: 2 },
  ]);
  assert.deepStrictEqual(run('contract-expiry', { from: '2027-01-01', to: '2027-12-31' }).rows, []);
});

const birthdayState = () => ({
  departments: [{ id: 'eng', name: 'Engineering', parentId: null }],
  employees: [
    person('a', { dateOfBirth: '1990-11-25', joiningDate: '2020-12-01' }),
    person('b', { dateOfBirth: '1985-12-10', joiningDate: '2026-11-25' }), // joined this year: no anniversary
    person('c', { dateOfBirth: '1992-11-20', joiningDate: '2023-11-20' }),
    person('d', { status: 'resigned', dateOfBirth: '1990-11-22', joiningDate: '2019-11-22' }),
    person('f', { dateOfBirth: '1990-01-05', joiningDate: '2021-01-05' }),
  ],
});

check('birthdays and anniversaries: the next 30 days, in date order, with no age shown', () => {
  const output = runReport('birthdays-anniversaries', birthdayState(), {}, AS_OF);
  assert.deepStrictEqual(output.rows.map((row) => [row.date, row.employee, row.occasion, row.years]), [
    ['2026-11-20', 'Person c', 'Birthday', null],
    ['2026-11-20', 'Person c', 'Work anniversary', 3],
    ['2026-11-25', 'Person a', 'Birthday', null],
    ['2026-12-01', 'Person a', 'Work anniversary', 6],
    ['2026-12-10', 'Person b', 'Birthday', null],
  ]); // d has left; b's joining year is this year
  assert.deepStrictEqual(output.summary.map((item) => item.value), [3, 2]);
  assert.ok(output.columns.every((column) => column.key !== 'age'));
});

check('birthdays and anniversaries: a period across New Year finds the next year\'s dates', () => {
  const output = runReport('birthdays-anniversaries', birthdayState(), { from: '2026-12-20', to: '2027-01-10' }, AS_OF);
  assert.deepStrictEqual(output.rows.map((row) => [row.date, row.occasion, row.years]), [
    ['2027-01-05', 'Birthday', null],
    ['2027-01-05', 'Work anniversary', 6],
  ]);
});

const probationState = () => ({
  departments: [{ id: 'eng', name: 'Engineering', parentId: null }],
  designations: [{ id: 'dev', title: 'Developer' }],
  employees: [
    person('p1', { status: 'probation', joiningDate: '2026-06-05', probationEndDate: '2026-12-05' }),
    person('p2', { status: 'probation', joiningDate: '2026-05-01', probationEndDate: '2026-11-01' }), // overdue
    person('p3', { status: 'active', joiningDate: '2026-05-05', probationEndDate: '2026-11-05', confirmationDate: '2026-11-10' }),
    person('p4', { status: 'probation', probationEndDate: '2027-06-01' }),
    person('p5', { status: 'active', probationEndDate: '2025-01-01', confirmationDate: '2025-01-02' }),
  ],
});

check('probation completion: ends from 30 days ago to 60 days ahead, with the outcome of each', () => {
  const output = runReport('probation-completion', probationState(), {}, AS_OF);
  assert.deepStrictEqual(output.rows.map((row) => [row.employee, row.probationEnds, row.daysLeft, row.outcome]), [
    ['Person p2', '2026-11-01', -19, 'Overdue'],
    ['Person p3', '2026-11-05', -15, 'Confirmed'],
    ['Person p1', '2026-12-05', 15, 'On probation'],
  ]);
  assert.deepStrictEqual(output.summary.map((item) => item.value), [3, 1, 1, 1]);
  assert.strictEqual(output.rows[1].confirmed, '2026-11-10');
});

check('dates reports: a filter that matches nobody is empty, not an error', () => {
  for (const id of ['document-expiry', 'contract-expiry', 'birthdays-anniversaries', 'probation-completion']) {
    assert.deepStrictEqual(run(id, { departmentId: 'nowhere' }).rows, [], id);
  }
});

check('all 21 reports of the requirements are there, five categories, each with a distinct id', () => {
  const list = listReports();
  assert.strictEqual(list.length, 21);
  assert.strictEqual(new Set(list.map((item) => item.id)).size, 21);
  const counts = {};
  for (const item of list) counts[item.category] = (counts[item.category] || 0) + 1;
  assert.deepStrictEqual(counts, { people: 4, time: 6, pay: 2, talent: 5, dates: 4 });
});

console.log(`\n${passed} checks passed`);
