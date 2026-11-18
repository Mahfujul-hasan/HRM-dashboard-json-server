/**
 * Finalizing a payroll run: what is refused, what is written, and the lock afterwards.
 * Run: node payroll-finalize-test.js
 */

const assert = require('assert');
const { calculateRun } = require('./payroll-calc');
const { planFinalize, lockedAgainst, warningKey, aiBlockers } = require('./payroll-finalize');
const { createPayrollRoutes } = require('./payroll');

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

/* ------------------------------- fixtures -------------------------------- */

const MONTH = '2026-10';
// October 2026 working days (Mon–Fri): the 1st–2nd, 5th–9th, 12th–16th, 19th–23rd, 26th–30th.
const WORKING = [
  '01', '02', '05', '06', '07', '08', '09', '12', '13', '14', '15', '16', '19', '20', '21', '22', '23', '26', '27', '28', '29', '30',
].map((day) => `2026-10-${day}`);

const settings = {
  work: { workingDays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'] },
  attendance: { fullDayMinutes: 480, overtimeEnabled: true, overtimeMultiplier: 1.5, absenceDeductionEnabled: true },
  payroll: { currency: 'USD', lockAfterFinalize: true },
};

const person = (id, code, name) => ({ id, employeeId: code, fullName: name, joiningDate: '2025-01-06', status: 'active', locationId: 'loc_01', exit: null });
const structure = (employeeId, over = {}) => ({
  id: `sal_${employeeId}`,
  employeeId,
  effectiveFrom: '2025-01-06',
  createdAt: '2025-01-06T00:00:00Z',
  currency: 'USD',
  basic: 5500,
  allowances: { housing: 2000, transport: 800, medical: 700, other: 1000 },
  deductions: { tax: 1820.21, retirement: 275, insurance: 120, other: 0 },
  bankName: 'Chase',
  bankAccountNumber: '****9117',
  approvedBy: 'u_1',
  ...over,
});
const attendanceFor = (employeeId, dates = WORKING) =>
  dates.map((date) => ({ id: `att_${employeeId}_${date}`, employeeId, date, status: 'present', overtimeMinutes: 0, leaveTypeId: null }));

function calc(over = {}) {
  return calculateRun({
    month: MONTH,
    employees: [person('emp_1', 'EMP-0001', 'Ada'), person('emp_2', 'EMP-0002', 'Ben')],
    structures: [structure('emp_1'), structure('emp_2')],
    attendance: [...attendanceFor('emp_1'), ...attendanceFor('emp_2')],
    leaveTypes: [],
    holidays: [],
    settings,
    asOf: '2026-11-18',
    ...over,
  });
}

let counter = 0;
const newId = (prefix) => `${prefix}_${++counter}`;
const base = (over = {}) => ({
  result: calc(),
  run: { id: 'pr_oct', month: MONTH, status: 'draft', preparedBy: 'u_9', createdAt: '2026-10-01T00:00:00Z' },
  acknowledged: [],
  today: '2026-11-18',
  userId: 'u_1',
  now: '2026-11-18T09:00:00.000Z',
  newId,
  ...over,
});
const refusal = (fn) => {
  try {
    fn();
  } catch (error) {
    return error;
  }
  assert.fail('expected a refusal');
};

/* ---------------------------------- planner ---------------------------------- */

check('a clean, finished month finalizes: payslips and the run, all from the calculation', () => {
  const plan = planFinalize(base());
  assert.strictEqual(plan.payslips.length, 2);
  assert.strictEqual(plan.run.status, 'finalized');
  assert.strictEqual(plan.run.id, 'pr_oct');
  assert.strictEqual(plan.run.employeeCount, 2);
  assert.strictEqual(plan.run.totalGross, 20000);
  assert.strictEqual(plan.run.totalNet, plan.payslips.reduce((total, slip) => Math.round((total + slip.net) * 100) / 100, 0));
  assert.strictEqual(plan.run.finalizedBy, 'u_1');
  assert.strictEqual(plan.run.finalizedAt, '2026-11-18T09:00:00.000Z');
  assert.strictEqual(plan.run.warningsResolved, true);
  assert.strictEqual(plan.run.preparedBy, 'u_9', 'whoever prepared it keeps that credit');
  assert.strictEqual(plan.run.createdAt, '2026-10-01T00:00:00Z');
});

check('each payslip belongs to the run, is unpaid, and carries no name', () => {
  const [slip] = planFinalize(base()).payslips;
  assert.strictEqual(slip.payrollRunId, 'pr_oct');
  assert.strictEqual(slip.paymentStatus, 'pending');
  assert.strictEqual(slip.paidOn, null);
  assert.strictEqual(slip.generatedAt, '2026-11-18T09:00:00.000Z');
  assert.ok(!('employeeName' in slip));
  assert.ok(slip.id.startsWith('ps_'));
});

check('a month with no run record yet gets one', () => {
  const plan = planFinalize(base({ run: null }));
  assert.ok(plan.run.id.startsWith('pr_'));
  assert.strictEqual(plan.run.preparedBy, 'u_1');
  assert.strictEqual(plan.run.createdAt, '2026-11-18T09:00:00.000Z');
  assert.ok(plan.payslips.every((slip) => slip.payrollRunId === plan.run.id));
});

check('a finalized run cannot be finalized again', () => {
  const error = refusal(() => planFinalize(base({ run: { id: 'pr_oct', status: 'finalized' } })));
  assert.strictEqual(error.status, 409);
  assert.match(error.message, /already finalized and locked/);
});

check('a month that is not over cannot be finalized, and the message says from when', () => {
  const error = refusal(() => planFinalize(base({ today: '2026-10-31' })));
  assert.strictEqual(error.status, 400);
  assert.match(error.message, /not over yet.*2026-11-01/);
  // The day after the last day is fine.
  assert.doesNotThrow(() => planFinalize(base({ today: '2026-11-01' })));
});

check('nothing to pay is not a run', () => {
  const error = refusal(() => planFinalize(base({ result: calc({ employees: [] }) })));
  assert.strictEqual(error.status, 400);
});

/* -------------------------------- warnings --------------------------------- */

const withWarning = () => calc({ structures: [structure('emp_1'), structure('emp_2', { approvedBy: null })] });

check('unacknowledged warnings block, and the refusal lists exactly which', () => {
  const error = refusal(() => planFinalize(base({ result: withWarning() })));
  assert.strictEqual(error.status, 409);
  assert.deepStrictEqual(error.unacknowledged, ['structure-unapproved:emp_2']);
  assert.match(error.message, /1 warning has not been resolved/);
});

check('acknowledging every warning lets it through, and records who accepted each', () => {
  const plan = planFinalize(base({ result: withWarning(), acknowledged: ['structure-unapproved:emp_2'] }));
  assert.strictEqual(plan.run.status, 'finalized');
  const [stored] = plan.run.validationWarnings;
  assert.strictEqual(stored.code, 'structure-unapproved');
  assert.strictEqual(stored.employeeId, 'emp_2');
  assert.strictEqual(stored.acknowledgedBy, 'u_1');
  assert.deepStrictEqual(plan.acknowledged, ['structure-unapproved:emp_2']);
});

check('acknowledging only some warnings is not enough', () => {
  const result = calc({
    structures: [structure('emp_1', { approvedBy: null }), structure('emp_2', { approvedBy: null })],
  });
  const error = refusal(() => planFinalize(base({ result, acknowledged: ['structure-unapproved:emp_1'] })));
  assert.deepStrictEqual(error.unacknowledged, ['structure-unapproved:emp_2']);
});

check('an acknowledgement for something that is no longer a warning does no harm', () => {
  assert.doesNotThrow(() => planFinalize(base({ acknowledged: ['missing-attendance:emp_1', 'nonsense'] })));
  assert.deepStrictEqual(planFinalize(base({ acknowledged: ['missing-attendance:emp_1'] })).run.validationWarnings, []);
});

check('someone with no salary structure blocks until acknowledged, and is left out of the run', () => {
  const result = calc({ structures: [structure('emp_1')] });
  const error = refusal(() => planFinalize(base({ result })));
  assert.deepStrictEqual(error.unacknowledged, ['no-salary-structure:emp_2']);

  const plan = planFinalize(base({ result, acknowledged: ['no-salary-structure:emp_2'] }));
  assert.strictEqual(plan.payslips.length, 1);
  assert.strictEqual(plan.run.employeeCount, 1);
});

check('warning keys are stable between recalculations', () => {
  assert.strictEqual(warningKey({ code: 'missing-attendance', employeeId: 'emp_9' }), 'missing-attendance:emp_9');
  const first = withWarning().warnings.map(warningKey);
  assert.deepStrictEqual(withWarning().warnings.map(warningKey), first);
});

/* ----------------------------------- lock ------------------------------------ */

const finalized = { id: 'pr_oct', month: MONTH, status: 'finalized' };
const lockedFor = (over) => lockedAgainst({ method: 'PATCH', collection: 'payslips', body: {}, run: finalized, lockAfterFinalize: true, ...over });

check('lock: a finalized run and its payslips cannot be edited or deleted', () => {
  for (const method of ['PATCH', 'PUT', 'DELETE', 'POST']) {
    assert.strictEqual(lockedFor({ method, collection: 'payrollRuns' }), true, `run ${method}`);
  }
  assert.strictEqual(lockedFor({ body: { net: 1 } }), true);
  assert.strictEqual(lockedFor({ method: 'DELETE' }), true);
});

check('lock: a payslip can still be marked paid, and nothing else with it', () => {
  assert.strictEqual(lockedFor({ body: { paymentStatus: 'paid', paidOn: '2026-11-20' } }), false);
  assert.strictEqual(lockedFor({ body: { paymentStatus: 'paid', net: 1 } }), true);
});

check('lock: a draft run is open, and so is everything when the company does not lock', () => {
  assert.strictEqual(lockedFor({ run: { ...finalized, status: 'draft' } }), false);
  assert.strictEqual(lockedFor({ run: null }), false);
  assert.strictEqual(lockedFor({ lockAfterFinalize: false }), false);
});

/* ---------------------------------- the route -------------------------------- */

function fakeDb(data) {
  return {
    writes: 0,
    write() {
      this.writes += 1;
    },
    get: (name) => ({
      value: () => data[name],
      push: (...items) => {
        data[name].push(...items);
        return { value: () => data[name] };
      },
    }),
  };
}

function freshData() {
  return {
    employees: [person('emp_1', 'EMP-0001', 'Ada'), person('emp_2', 'EMP-0002', 'Ben')],
    salaryStructures: [structure('emp_1'), structure('emp_2')],
    attendance: [...attendanceFor('emp_1'), ...attendanceFor('emp_2')],
    leaveTypes: [],
    holidays: [],
    settings,
    payrollRuns: [{ id: 'pr_oct', month: MONTH, status: 'draft', preparedBy: 'u_9', createdAt: '2026-10-01T00:00:00Z' }],
    payslips: [],
    auditLogs: [],
  };
}

function call(data, method, path, { body = {}, query = {}, today = '2026-11-18' } = {}) {
  const db = fakeDb(data);
  let n = 0;
  const handler = createPayrollRoutes({ db }, { today: () => today, newId: (prefix) => `${prefix}_t${++n}`, now: () => '2026-11-18T09:00:00.000Z' });
  let status = 200;
  let json;
  let passedOn = false;
  const req = { method, path, body, query, auditUser: { id: 'u_1', email: 'hr@x.test' }, ip: '::1', get: () => null };
  const res = {
    status(code) {
      status = code;
      return this;
    },
    json(payload) {
      json = payload;
      return this;
    },
  };
  handler(req, res, () => {
    passedOn = true;
  });
  return { status, json, passedOn, db };
}

check('route: finalizes, writing the payslips, the run and one audit entry together', () => {
  const data = freshData();
  const response = call(data, 'POST', `/payroll/runs/${MONTH}/finalize`);

  assert.strictEqual(response.status, 200);
  assert.strictEqual(response.json.payslips, 2);
  assert.strictEqual(data.payslips.length, 2);
  assert.strictEqual(data.payrollRuns.length, 1, 'the draft run is updated, not duplicated');
  assert.strictEqual(data.payrollRuns[0].status, 'finalized');
  assert.strictEqual(data.payrollRuns[0].finalizedBy, 'u_1');
  assert.strictEqual(data.auditLogs.length, 1);
  const entry = data.auditLogs[0];
  assert.strictEqual(entry.action, 'payroll.finalize');
  assert.strictEqual(entry.entityLabel, MONTH);
  assert.strictEqual(entry.oldValue.status, 'draft');
  assert.strictEqual(entry.newValue.status, 'finalized');
  assert.strictEqual(entry.details.payslips, 2);
  assert.strictEqual(entry.userId, 'u_1');
  assert.strictEqual(response.db.writes, 1);
});

check('route: ignores any figures the browser sends, and uses its own calculation', () => {
  const data = freshData();
  call(data, 'POST', `/payroll/runs/${MONTH}/finalize`, { body: { totalNet: 1, payslips: [{ net: 999999 }] } });
  assert.strictEqual(data.payrollRuns[0].totalGross, 20000);
  assert.ok(data.payslips.every((slip) => slip.net < 20000));
});

check('route: refuses with the unacknowledged list, and writes nothing', () => {
  const data = freshData();
  data.salaryStructures[1].approvedBy = null;
  const before = JSON.stringify(data);

  const response = call(data, 'POST', `/payroll/runs/${MONTH}/finalize`);
  assert.strictEqual(response.status, 409);
  assert.deepStrictEqual(response.json.unacknowledged, ['structure-unapproved:emp_2']);
  assert.strictEqual(JSON.stringify(data), before);

  const accepted = call(data, 'POST', `/payroll/runs/${MONTH}/finalize`, { body: { acknowledged: response.json.unacknowledged } });
  assert.strictEqual(accepted.status, 200);
});

check('route: a second finalize is refused and writes nothing more', () => {
  const data = freshData();
  call(data, 'POST', `/payroll/runs/${MONTH}/finalize`);
  const second = call(data, 'POST', `/payroll/runs/${MONTH}/finalize`);
  assert.strictEqual(second.status, 409);
  assert.strictEqual(data.payslips.length, 2);
  assert.strictEqual(data.auditLogs.length, 1);
});

check('route: a month that is not over, or not a month, is refused', () => {
  const data = freshData();
  assert.strictEqual(call(data, 'POST', `/payroll/runs/${MONTH}/finalize`, { today: '2026-10-20' }).status, 400);
  assert.strictEqual(call(data, 'POST', '/payroll/runs/October/finalize').status, 400);
  assert.strictEqual(data.payslips.length, 0);
});

check('route: after finalizing, the run and payslips are locked, but a payslip can be marked paid', () => {
  const data = freshData();
  call(data, 'POST', `/payroll/runs/${MONTH}/finalize`);
  const slip = data.payslips[0];

  const edit = call(data, 'PATCH', `/payslips/${slip.id}`, { body: { net: 1 } });
  assert.strictEqual(edit.status, 409);
  assert.match(edit.json.message, /finalized and locked/);
  assert.strictEqual(call(data, 'DELETE', `/payslips/${slip.id}`).status, 409);
  assert.strictEqual(call(data, 'PATCH', '/payrollRuns/pr_oct', { body: { totalNet: 1 } }).status, 409);
  assert.strictEqual(call(data, 'POST', '/payslips', { body: { payrollRunId: 'pr_oct', net: 5 } }).status, 409);

  const paid = call(data, 'PATCH', `/payslips/${slip.id}`, { body: { paymentStatus: 'paid', paidOn: '2026-11-20' } });
  assert.strictEqual(paid.passedOn, true, 'left for the normal handler');
  assert.strictEqual(paid.status, 200);
});

check('route: a draft run is not locked, and other collections are left alone', () => {
  const data = freshData();
  data.payslips.push({ id: 'ps_x', payrollRunId: 'pr_oct' });
  assert.ok(call(data, 'PATCH', '/payslips/ps_x', { body: { net: 1 } }).passedOn);
  assert.ok(call(data, 'PATCH', '/employees/emp_1', { body: { a: 1 } }).passedOn);
  assert.ok(call(data, 'GET', '/payslips').passedOn);
});

check('route: switching the lock off in settings leaves finalized records editable', () => {
  const data = freshData();
  call(data, 'POST', `/payroll/runs/${MONTH}/finalize`);
  data.settings = { ...settings, payroll: { ...settings.payroll, lockAfterFinalize: false } };
  assert.ok(call(data, 'PATCH', `/payslips/${data.payslips[0].id}`, { body: { net: 1 } }).passedOn);
});

/* ------------------------------- AI validation ------------------------------- */

const aiFinding = (over = {}) => ({
  code: 'pay-swing',
  severity: 'medium',
  employeeId: 'emp_1',
  employeeName: 'Ada',
  message: 'Ada: net pay is 31% lower than last month',
  blocking: true,
  ...over,
});
const aiRunOf = (findings, over = {}) => ({
  id: 'air_1',
  toolId: 'payroll-validation',
  status: 'draft',
  data: { month: MONTH, findings },
  ...over,
});

check('ai: its high and medium findings must be acknowledged too, and low ones need not be', () => {
  const run = aiRunOf([aiFinding(), aiFinding({ code: 'peer-outlier', severity: 'low', blocking: false })]);
  const error = refusal(() => planFinalize(base({ aiRun: run })));
  assert.strictEqual(error.status, 409);
  assert.deepStrictEqual(error.unacknowledged, ['pay-swing:emp_1']);

  const plan = planFinalize(base({ aiRun: run, acknowledged: ['pay-swing:emp_1'] }));
  assert.deepStrictEqual(plan.acknowledged, ['pay-swing:emp_1']);
  assert.strictEqual(plan.run.validationWarnings[0].acknowledgedBy, 'u_1');
  assert.deepStrictEqual(plan.run.aiValidation, { runId: 'air_1', status: 'draft' });
});

check('ai: a problem the calculation and the AI both raise is one acknowledgement', () => {
  const result = calc({ structures: [structure('emp_1'), structure('emp_2', { approvedBy: null })] });
  const run = aiRunOf([aiFinding({ code: 'structure-unapproved', employeeId: 'emp_2' })]);
  const error = refusal(() => planFinalize(base({ result, aiRun: run })));
  assert.deepStrictEqual(error.unacknowledged, ['structure-unapproved:emp_2']);
});

check('ai: a result HR rejected is set aside, but the calculation still stands', () => {
  const rejected = aiRunOf([aiFinding()], { status: 'rejected' });
  assert.deepStrictEqual(aiBlockers(rejected, MONTH), []);
  assert.strictEqual(planFinalize(base({ aiRun: rejected })).payslips.length, 2);
  const result = calc({ structures: [structure('emp_1'), structure('emp_2', { approvedBy: null })] });
  assert.strictEqual(refusal(() => planFinalize(base({ result, aiRun: rejected }))).status, 409);
});

check('ai: a result for another month, or another tool, is refused rather than ignored', () => {
  assert.strictEqual(refusal(() => planFinalize(base({ aiRun: aiRunOf([], { data: { month: '2026-09', findings: [] } }) }))).status, 400);
  assert.strictEqual(refusal(() => planFinalize(base({ aiRun: aiRunOf([], { toolId: 'hr-data-query' }) }))).status, 400);
});

check('ai: no AI result at all is fine, so switching AI off never stops payroll', () => {
  assert.strictEqual(planFinalize(base()).run.aiValidation, null);
});

check('route: the stored AI findings are enforced, whatever the browser says about them', () => {
  const data = freshData();
  data.aiRuns = [aiRunOf([aiFinding()])];

  const refused = call(data, 'POST', `/payroll/runs/${MONTH}/finalize`, { body: { aiRunId: 'air_1' } });
  assert.strictEqual(refused.status, 409);
  assert.deepStrictEqual(refused.json.unacknowledged, ['pay-swing:emp_1']);
  assert.strictEqual(data.payslips.length, 0);

  const done = call(data, 'POST', `/payroll/runs/${MONTH}/finalize`, { body: { aiRunId: 'air_1', acknowledged: ['pay-swing:emp_1'] } });
  assert.strictEqual(done.status, 200);
  assert.strictEqual(data.auditLogs[0].aiRunId, 'air_1');
  assert.strictEqual(data.payrollRuns[0].aiValidation.runId, 'air_1');
});

check('route: an AI result that does not exist is refused', () => {
  const data = freshData();
  const response = call(data, 'POST', `/payroll/runs/${MONTH}/finalize`, { body: { aiRunId: 'air_nope' } });
  assert.strictEqual(response.status, 400);
  assert.strictEqual(data.payslips.length, 0);
});

console.log(`\n${passed} checks passed`);
