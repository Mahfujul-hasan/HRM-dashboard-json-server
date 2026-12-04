/**
 * Checks for the payroll variance explainer and the payroll communication draft.
 * Run: `node ai/payroll-explain-test.js`.
 *
 * Both are shown before anyone has asked to see pay, so as well as what they say, these check what
 * they leave out: no amount, in the text or in the data.
 */
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const registry = require('./registry');
const helpers = require('./helpers');
const { explainVariance } = require('./payroll-variance');
const { calculateRun } = require('../payroll-calc');
const { route } = require('./router');

const NOW = new Date('2026-11-18T09:00:00Z');
const variance = registry.get('payroll-variance-explainer');
const message = registry.get('payroll-communication');

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`ok  ${name}`);
  } catch (error) {
    console.error(`FAIL  ${name}\n      ${error.message}`);
    process.exitCode = 1;
  }
}

/* -------------------------------- fixtures --------------------------------- */

const MONTH = '2026-10';
const WORKING = [
  '01', '02', '05', '06', '07', '08', '09', '12', '13', '14', '15', '16', '19', '20', '21', '22', '23', '26', '27', '28', '29', '30',
].map((day) => `2026-10-${day}`);

const settings = {
  company: { name: 'Northwind' },
  work: { workingDays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'] },
  attendance: { fullDayMinutes: 480, overtimeEnabled: true, overtimeMultiplier: 1.5, absenceDeductionEnabled: true },
  payroll: { currency: 'USD' },
};

const person = (id, name, over = {}) => ({
  id,
  employeeId: `EMP-${id}`,
  fullName: name,
  email: `${name.toLowerCase().replace(/\s/g, '.')}@example.com`,
  joiningDate: '2025-01-06',
  status: 'active',
  designationId: 'des_1',
  exit: null,
  ...over,
});
const structure = (employeeId, over = {}) => ({
  id: `sal_${employeeId}`,
  employeeId,
  effectiveFrom: '2025-01-06',
  createdAt: '2025-01-06T00:00:00Z',
  currency: 'USD',
  basic: 5500,
  allowances: { housing: 2000, transport: 800, medical: 700, other: 1000 },
  deductions: { tax: 1820.21, retirement: 275, insurance: 120, other: 0 },
  monthlyGross: 10000,
  bankName: 'Chase',
  bankAccountNumber: `****${employeeId}`,
  approvedBy: 'u_1',
  isCurrent: true,
  ...over,
});
const present = (employeeId, dates = WORKING) =>
  dates.map((date) => ({ id: `att_${employeeId}_${date}`, employeeId, date, status: 'present', overtimeMinutes: 0, leaveTypeId: null }));

function makeView(data) {
  return {
    get: (name) => JSON.parse(JSON.stringify(data[name] || [])),
    byId: (name, id) => (data[name] || []).find((row) => row.id === id) || null,
  };
}

/** October's calculation, saved as if it were September's, with some people's pay adjusted. */
function septemberOf(employees, structures, adjust = {}) {
  const result = calculateRun({
    month: MONTH,
    employees,
    structures,
    attendance: employees.flatMap((item) => present(item.id)),
    leaveTypes: [],
    holidays: [],
    settings,
    asOf: '2026-11-18',
  });
  return result.payslips
    .filter((slip) => !(adjust[slip.employeeId] || {}).drop)
    .map((slip, index) => {
      const { employeeName, structureId, proration, ...stored } = slip;
      return { id: `ps_${index}`, ...stored, ...(adjust[slip.employeeId] || {}), month: '2026-09', employeeId: slip.employeeId };
    });
}

function synthetic(over = {}) {
  const employees = over.employees || [person('0001', 'Ada Lovelace'), person('0002', 'Ben Carter')];
  const structures = over.salaryStructures || employees.map((item) => structure(item.id));
  return {
    settings,
    employees,
    salaryStructures: structures,
    attendance: employees.flatMap((item) => present(item.id)),
    designations: [{ id: 'des_1', title: 'Engineer' }],
    payrollRuns: [],
    payslips: septemberOf(employees, structures),
    leaveTypes: [],
    holidays: [],
    ...over,
  };
}

const runVariance = (data, input) => variance.run({ input, db: makeView(data), settings, now: NOW, helpers, tools: [] });
const runMessage = (data, input) => message.run({ input, db: makeView(data), settings, now: NOW, helpers, tools: [] });

/* ----------------------------- the variance maths --------------------------- */

const slip = (employeeId, over = {}) => ({
  employeeId,
  employeeCode: `EMP-${employeeId}`,
  structureId: `sal_${employeeId}`,
  proration: 1,
  basic: 6000,
  allowancesTotal: 4000,
  overtimeAmount: 0,
  absenceDeduction: 0,
  deductionsTotal: 2000,
  net: 8000,
  ...over,
});

check('variance: an unchanged month moves nothing', () => {
  const same = [slip('1'), slip('2')];
  const out = explainVariance({ current: same, previous: same });
  assert.equal(out.comparable, true);
  assert.equal(out.netChangePercent, 0);
  assert.deepEqual(out.drivers, []);
  assert.deepEqual(out.movers, []);
});

check('variance: a joiner and a leaver are counted, as a share of last month', () => {
  const out = explainVariance({
    current: [slip('1'), slip('3')],
    previous: [slip('1'), slip('2')],
  });
  assert.equal(out.netChangePercent, 0);
  const joined = out.drivers.find((item) => item.key === 'joiners');
  const left = out.drivers.find((item) => item.key === 'leavers');
  assert.equal(joined.people, 1);
  assert.equal(left.people, 1);
  assert.equal(joined.points, 50);
  assert.equal(left.points, -50);
});

check('variance: a pay revision is named, with the person and the size of the change', () => {
  const out = explainVariance({
    current: [slip('1', { structureId: 'sal_new', basic: 7000, net: 8800, deductionsTotal: 2200 }), slip('2')],
    previous: [slip('1'), slip('2')],
    nameOf: (id) => ({ 1: 'Ada' })[id] || '',
  });
  assert.equal(out.drivers[0].key, 'revisions');
  assert.equal(out.drivers[0].people, 1);
  assert.equal(out.movers.length, 1);
  assert.equal(out.movers[0].employeeName, 'Ada');
  assert.equal(out.movers[0].changePercent, 10);
  assert.equal(out.movers[0].reason, 'a change to their pay');
});

check('variance: overtime, absence and deductions each get their own line', () => {
  const out = explainVariance({
    current: [slip('1', { overtimeAmount: 800, net: 8800 }), slip('2', { absenceDeduction: 400, deductionsTotal: 2400, net: 7600 }), slip('3', { deductionsTotal: 2200, net: 7800 })],
    previous: [slip('1'), slip('2'), slip('3')],
  });
  const byKey = Object.fromEntries(out.drivers.map((item) => [item.key, item]));
  assert.ok(byKey.overtime.points > 0);
  assert.ok(byKey.absence.points < 0);
  assert.ok(byKey.deductions.points < 0);
});

check('variance: the lines add up to the change in the total', () => {
  const out = explainVariance({
    current: [
      slip('1', { structureId: 'sal_new', basic: 6600, net: 8600 }),
      slip('2', { overtimeAmount: 500, net: 8500 }),
      slip('3', { absenceDeduction: 300, deductionsTotal: 2300, net: 7700 }),
      slip('5'),
    ],
    previous: [slip('1'), slip('2'), slip('3'), slip('4')],
  });
  const total = out.drivers.reduce((sum, item) => sum + item.points, 0);
  assert.ok(Math.abs(total - out.netChangePercent) <= 0.3, `${total} against ${out.netChangePercent}`);
});

check('variance: a part month is not read as a change in pay', () => {
  const out = explainVariance({
    current: [slip('1', { proration: 0.5, basic: 3000, allowancesTotal: 2000, deductionsTotal: 1000, net: 4000 })],
    previous: [slip('1')],
  });
  assert.deepEqual(out.movers, []);
  assert.equal(out.drivers[0].key, 'partMonth');
  assert.ok(out.netChangePercent < 0);
});

check('variance: older payslips with no proration or structure are read as whole months', () => {
  const old = (employeeId, over = {}) => ({ employeeId, basic: 6000, allowancesTotal: 4000, overtimeAmount: 0, absenceDeduction: 0, deductionsTotal: 2000, net: 8000, ...over });
  const out = explainVariance({ current: [old('1', { basic: 6600, net: 8600 })], previous: [old('1')] });
  assert.equal(out.drivers[0].key, 'revisions');
});

check('variance: with nothing to compare against it says so instead of guessing', () => {
  assert.equal(explainVariance({ current: [slip('1')], previous: [] }).comparable, false);
  assert.equal(explainVariance({ current: [], previous: [slip('1')] }).comparable, false);
});

check('variance: the biggest movers come first, and only a few are listed', () => {
  const people = Array.from({ length: 12 }, (unused, index) => String(index + 1));
  const out = explainVariance({
    current: people.map((id, index) => slip(id, { structureId: 'new', basic: 6000 + (index + 1) * 100, net: 8000 + (index + 1) * 100 })),
    previous: people.map((id) => slip(id)),
  });
  assert.ok(out.movers.length <= 8);
  assert.ok(out.moverCount >= out.movers.length);
  const sizes = out.movers.map((item) => Math.abs(item.changePercent));
  assert.deepEqual(sizes, [...sizes].sort((a, b) => b - a));
});

/* --------------------------- the variance engine ---------------------------- */

check('variance engine: explains an open month from the calculation, with no amounts', () => {
  const employees = [person('0001', 'Ada Lovelace'), person('0002', 'Ben Carter')];
  const structures = employees.map((item) => structure(item.id));
  const data = synthetic({
    employees,
    salaryStructures: structures,
    payslips: septemberOf(employees, structures, { '0002': { net: 6000, overtimeAmount: 0 } }),
    payrollRuns: [{ id: 'pr_draft', month: MONTH, status: 'draft' }],
  });
  const out = runVariance(data, { month: MONTH });
  assert.equal(out.data.month, MONTH);
  assert.equal(out.data.previousMonth, '2026-09');
  assert.equal(out.data.comparable, true);
  assert.equal(out.data.finalized, false);
  assert.match(out.output, /not finalized/);
  assert.match(out.output, /Ben Carter/);
  assert.ok(!/\$|\b\d{4,}\b/.test(out.output.replace(/20\d\d-\d\d/g, '')), 'no amounts in the text');
  assert.ok(!/"(net|gross|basic|amount|amounts)":/.test(JSON.stringify(out.data)), 'no amounts in the data');
  assert.equal(out.data.decisionAllowed, false);
  assert.equal(out.data.finalizeAllowed, false);
  assert.ok(out.sources.length >= 2);
  assert.ok(out.confidence > 0 && out.confidence < 1);
  assert.match(out.limitation, /no amounts/);
});

check('variance engine: a finalized month is explained from what was paid', () => {
  const employees = [person('0001', 'Ada Lovelace')];
  const structures = [structure('0001')];
  const september = septemberOf(employees, structures);
  const october = september.map((item) => ({ ...item, id: 'ps_oct', month: MONTH, net: item.net + 1000, basic: item.basic + 1000, gross: item.gross + 1000 }));
  const data = synthetic({
    employees,
    salaryStructures: structures,
    payslips: [...september, ...october],
    payrollRuns: [{ id: 'pr_oct', month: MONTH, status: 'finalized' }],
  });
  const out = runVariance(data, { payrollRunId: 'pr_oct' });
  assert.equal(out.data.finalized, true);
  assert.ok(out.data.netChangePercent > 0);
  assert.doesNotMatch(out.output, /not finalized/);
  assert.equal(out.sources[0].id, 'pr_oct');
});

check('variance engine: no month given means the latest run', () => {
  const data = synthetic({ payrollRuns: [{ id: 'pr_a', month: '2026-09', status: 'finalized' }, { id: 'pr_b', month: MONTH, status: 'draft' }] });
  assert.equal(runVariance(data, {}).data.month, MONTH);
});

check('variance engine: nothing to compare against is said plainly', () => {
  const out = runVariance(synthetic({ payslips: [] }), { month: MONTH });
  assert.equal(out.data.comparable, false);
  assert.match(out.output, /no finalized payroll for 2026-09/);
});

check('variance engine: an unknown run, a future month and a bad month are refused', () => {
  assert.throws(() => runVariance(synthetic(), { payrollRunId: 'pr_nope' }), { status: 404 });
  assert.throws(() => runVariance(synthetic(), { month: '2026-12' }), { status: 400 });
  assert.throws(() => runVariance(synthetic(), { month: 'October' }), { status: 400 });
});

check('variance engine: it only reads', () => {
  const data = synthetic({ payrollRuns: [{ id: 'pr_draft', month: MONTH, status: 'draft' }] });
  const before = JSON.stringify(data);
  runVariance(data, { month: MONTH });
  assert.equal(JSON.stringify(data), before);
});

/* --------------------------- the communication draft -------------------------- */

const finalized = { payrollRuns: [{ id: 'pr_oct', month: MONTH, status: 'finalized' }] };
const ada = 'emp_ada';
const withAda = (over = {}) => {
  const employees = [person(ada, 'Ada Lovelace'), person('0002', 'Ben Carter')];
  return synthetic({ employees, salaryStructures: employees.map((item) => structure(item.id)), ...over });
};

check('message: payslips are ready — to everyone, or to one person with the payslip attached', () => {
  const all = runMessage(withAda(finalized), { kind: 'payslip-available', month: MONTH });
  assert.match(all.output, /^To: All employees/);
  assert.match(all.output, /Subject: Your payslip for October 2026 is ready/);
  assert.match(all.output, /Hello everyone,/);
  assert.equal(all.data.audience, 'everyone');

  const one = runMessage(withAda(finalized), { kind: 'payslip-available', month: MONTH, employeeId: ada });
  assert.match(one.output, /To: ada.lovelace@example.com/);
  assert.match(one.output, /Hello Ada,/);
  assert.match(one.output, /attached/);
  assert.equal(one.data.audience, 'person');
  assert.equal(one.data.employeeId, ada);
  assert.equal(one.sources[0].id, ada);
});

check('message: payslips for a run that is not finalized come with a warning not to send', () => {
  const out = runMessage(withAda(), { kind: 'payslip-available', month: MONTH });
  assert.match(out.output, /not finalized, so there are no payslips to attach/);
});

check('message: a delay leaves the date and reason for HR when they are not given', () => {
  const bare = runMessage(withAda(finalized), { kind: 'payroll-delay', month: MONTH });
  assert.match(bare.output, /on \[new date\]/);
  assert.deepEqual(bare.data.placeholders, ['new date']);
  assert.match(bare.output, /Fill in \[new date\]/);
  assert.match(bare.output, /No reason was given/);

  const full = runMessage(withAda(finalized), { kind: 'payroll-delay', month: MONTH, expectedDate: '25 November', reason: 'a bank holiday' });
  assert.match(full.output, /expected by 25 November/);
  assert.match(full.output, /The reason is a bank holiday\./);
  assert.deepEqual(full.data.placeholders, []);
  assert.doesNotMatch(full.output, /Fill in/);
});

check('message: an attendance query says how many days are missing', () => {
  const data = withAda({});
  data.attendance = data.attendance.filter((record) => !(record.employeeId === ada && record.date <= '2026-10-05'));
  const out = runMessage(data, { kind: 'attendance-query', month: MONTH, employeeId: ada });
  assert.match(out.output, /3 working days have no attendance record for you/);
  assert.match(out.output, /Fill in \[date\]/);

  const nothing = runMessage(withAda({}), { kind: 'attendance-query', month: MONTH, employeeId: ada });
  assert.match(nothing.output, /no missing attendance for Ada Lovelace/);
});

check('message: a bank-details request never asks for them by email', () => {
  const out = runMessage(withAda({}), { kind: 'bank-details-request', month: MONTH, employeeId: ada });
  assert.match(out.output, /directly, not by email/);
  assert.match(out.output, /already on file for Ada Lovelace/);

  const missing = withAda({});
  missing.salaryStructures = missing.salaryStructures.map((item) => (item.employeeId === ada ? { ...item, bankName: '', bankAccountNumber: '' } : item));
  assert.doesNotMatch(runMessage(missing, { kind: 'bank-details-request', month: MONTH, employeeId: ada }).output, /already on file/);
});

check('message: a correction states what changed, or leaves it to HR', () => {
  const given = runMessage(withAda(finalized), { kind: 'payslip-correction', month: MONTH, employeeId: ada, reason: 'overtime was missing' });
  assert.match(given.output, /has been corrected: overtime was missing\./);
  const bare = runMessage(withAda(finalized), { kind: 'payslip-correction', month: MONTH, employeeId: ada });
  assert.match(bare.output, /\[what changed\]/);
  assert.deepEqual(bare.data.placeholders, ['what changed']);
});

check('message: a person-to-person kind needs a person, and a known one', () => {
  for (const kind of ['attendance-query', 'bank-details-request', 'payslip-correction']) {
    assert.throws(() => runMessage(withAda(finalized), { kind, month: MONTH }), { status: 400 });
  }
  assert.throws(() => runMessage(withAda(finalized), { kind: 'payslip-available', month: MONTH, employeeId: 'emp_nobody' }), { status: 404 });
});

check('message: an unknown kind, month or run is refused', () => {
  assert.throws(() => runMessage(withAda(), { kind: 'bonus-announcement', month: MONTH }), { status: 400 });
  assert.throws(() => runMessage(withAda(), { month: MONTH }), { status: 400 });
  assert.throws(() => runMessage(withAda(), { kind: 'payroll-delay', month: '2026-12' }), { status: 400 });
  assert.throws(() => runMessage(withAda(), { kind: 'payroll-delay', payrollRunId: 'pr_nope' }), { status: 404 });
});

check('message: no draft carries an amount, sends anything or decides anything', () => {
  const data = withAda(finalized);
  for (const kind of ['payslip-available', 'payroll-delay', 'attendance-query', 'bank-details-request', 'payslip-correction']) {
    const out = runMessage(data, { kind, month: MONTH, employeeId: ada });
    assert.ok(!/\$|\b\d{3,}\b/.test(out.output.replace(/20\d\d/g, '')), `${kind}: no amounts`);
    assert.match(out.output, /Nothing is sent automatically/);
    assert.equal(out.data.decisionAllowed, false);
    assert.equal(out.data.finalizeAllowed, false);
    assert.ok(out.confidence > 0 && out.confidence < 1);
    assert.ok(out.limitation.length > 0);
  }
});

check('message: it only reads', () => {
  const data = withAda(finalized);
  const before = JSON.stringify(data);
  runMessage(data, { kind: 'attendance-query', month: MONTH, employeeId: ada });
  assert.equal(JSON.stringify(data), before);
});

check('the chat reaches both, and a message to everyone names no one', () => {
  // An empty view: the routing needs no people, and the fixtures lack the fields name matching reads.
  const view = makeView({});
  const ask = (text, context = {}) => route({ message: text, db: view, now: NOW, context, extra: {} });
  assert.equal(ask('why did payroll go up in october?').toolId, 'payroll-variance-explainer');
  const everyone = ask('draft an email telling staff the payslips are ready', { employeeId: ada });
  assert.equal(everyone.toolId, 'payroll-communication');
  assert.equal(everyone.input.kind, 'payslip-available');
  assert.equal(everyone.input.employeeId, undefined);
});

/* ------------------------------- the real seed ------------------------------ */

const DB_FILE = process.env.DB_FILE || path.join(__dirname, '..', 'db.json');
if (fs.existsSync(DB_FILE)) {
  const seed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  const view = makeView(seed);
  const months = seed.payrollRuns.map((item) => item.month).sort().slice(1);

  check('seed: every month with a month before it can be explained, with no amounts', () => {
    for (const month of months) {
      const out = variance.run({ input: { month }, db: view, settings: seed.settings, now: NOW, helpers, tools: [] });
      assert.equal(out.data.comparable, true, `${month} compares`);
      const total = out.data.drivers.reduce((sum, item) => sum + item.points, 0);
      assert.ok(Math.abs(total - out.data.netChangePercent) <= 0.1 * (out.data.drivers.length + 1), `${month}: ${total} against ${out.data.netChangePercent}`);
      assert.ok(!/\$|\b\d{4,}\b/.test(out.output.replace(/20\d\d-\d\d/g, '')), `${month}: no amounts`);
    }
  });

  check('seed: the first month has nothing before it, and says so', () => {
    const first = seed.payrollRuns.map((item) => item.month).sort()[0];
    const out = variance.run({ input: { month: first }, db: view, settings: seed.settings, now: NOW, helpers, tools: [] });
    assert.equal(out.data.comparable, false);
  });

  check('seed: every kind of message can be drafted for a real person', () => {
    const someone = seed.employees.find((item) => item.status === 'active');
    for (const kind of ['payslip-available', 'payroll-delay', 'attendance-query', 'bank-details-request', 'payslip-correction']) {
      const out = message.run({ input: { kind, employeeId: someone.id }, db: view, settings: seed.settings, now: NOW, helpers, tools: [] });
      assert.match(out.output, /Subject: /);
      assert.equal(out.data.employeeId, someone.id);
    }
  });
}

console.log(`\n${passed} checks passed`);
