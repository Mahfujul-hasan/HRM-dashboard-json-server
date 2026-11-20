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

console.log(`\n${passed} checks passed`);
