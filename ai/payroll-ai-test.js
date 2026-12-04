/**
 * Checks for the payroll validation AI. Run: `node ai/payroll-ai-test.js`.
 *
 * Synthetic people pin down each rule — every finding, its severity, and that nothing carries a
 * figure of pay — and the real seed is run through the engine to prove it holds together on
 * data nobody arranged for it.
 */
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const registry = require('./registry');
const helpers = require('./helpers');
const { analyzePayroll, previousMonth } = require('./payroll-model');
const { calculateRun } = require('../payroll-calc');
const { route } = require('./router');

const NOW = new Date('2026-11-18T09:00:00Z');
const engine = registry.get('payroll-validation');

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
  work: { workingDays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'] },
  attendance: { fullDayMinutes: 480, overtimeEnabled: true, overtimeMultiplier: 1.5, absenceDeductionEnabled: true },
  payroll: { currency: 'USD' },
};

const person = (id, name, over = {}) => ({
  id,
  employeeId: `EMP-${id}`,
  fullName: name,
  joiningDate: '2025-01-06',
  status: 'active',
  locationId: 'loc_1',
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
  bankAccountNumber: `****${employeeId.slice(-4).padStart(4, '0')}`,
  approvedBy: 'u_1',
  isCurrent: true,
  ...over,
});
const present = (employeeId, dates = WORKING) =>
  dates.map((date) => ({ id: `att_${employeeId}_${date}`, employeeId, date, status: 'present', overtimeMinutes: 0, leaveTypeId: null }));

const designations = [{ id: 'des_1', title: 'Engineer', salaryBand: { min: 100000, max: 140000, currency: 'USD' } }];

function world(over = {}) {
  const employees = over.employees || [person('0001', 'Ada'), person('0002', 'Ben')];
  const structures = over.structures || employees.map((item) => structure(item.id));
  const attendance = over.attendance || employees.flatMap((item) => present(item.id));
  const result = calculateRun({ month: MONTH, employees, structures, attendance, leaveTypes: [], holidays: [], settings, asOf: '2026-11-18' });
  return { result, employees, structures, designations, saved: over.saved || [] };
}
const analyze = (over) => analyzePayroll(world(over));
const codes = (analysis) => analysis.findings.map((item) => `${item.code}:${item.employeeId}`);

/** A saved payslip for last month, from a calculation, with fields adjusted. */
function lastMonth(employeeId, over = {}) {
  return { employeeId, month: '2026-09', proration: 1, gross: 10000, net: 7800, deductionsTotal: 2200, ...over };
}

/* --------------------------------- the rules -------------------------------- */

check('a clean month has nothing to acknowledge', () => {
  const analysis = analyze({});
  assert.deepEqual(analysis.findings, []);
  assert.equal(analysis.blockingCount, 0);
});

check('missing attendance is a high finding, with the number of days', () => {
  const employees = [person('0001', 'Ada'), person('0002', 'Ben')];
  const attendance = [...present('0001'), ...present('0002', WORKING.slice(3))];
  const analysis = analyze({ employees, attendance });
  const found = analysis.findings.find((item) => item.code === 'missing-attendance');
  assert.equal(found.employeeId, '0002');
  assert.equal(found.severity, 'high');
  assert.equal(found.days, 3);
  assert.equal(found.blocking, true);
  assert.equal(found.key, 'missing-attendance:0002');
});

check('someone with no salary structure is reported, not guessed at', () => {
  const employees = [person('0001', 'Ada'), person('0002', 'Ben')];
  const analysis = analyze({ employees, structures: [structure('0001')] });
  assert.ok(codes(analysis).includes('no-salary-structure:0002'));
});

check('two people paid into the same bank account are both flagged, naming each other', () => {
  const employees = [person('0001', 'Ada'), person('0002', 'Ben'), person('0003', 'Cy')];
  const structures = [
    structure('0001', { bankAccountNumber: '****7777' }),
    structure('0002', { bankAccountNumber: '****7777' }),
    structure('0003'),
  ];
  const analysis = analyze({ employees, structures });
  const dupes = analysis.findings.filter((item) => item.code === 'duplicate-bank-account');
  assert.deepEqual(dupes.map((item) => item.employeeId).sort(), ['0001', '0002']);
  assert.match(dupes[0].message, /shares a bank account with Ben/);
  assert.deepEqual(dupes[0].relatedIds, ['0002']);
  assert.equal(dupes[0].severity, 'high');
});

check('the same account number at two different banks is not a duplicate', () => {
  const employees = [person('0001', 'Ada'), person('0002', 'Ben')];
  const structures = [
    structure('0001', { bankAccountNumber: '****7777' }),
    structure('0002', { bankAccountNumber: '****7777', bankName: 'Citi' }),
  ];
  assert.deepEqual(analyze({ employees, structures }).findings, []);
});

check('a payslip already saved for the month is a duplicate, and two of them say so', () => {
  const one = analyze({ saved: [{ employeeId: '0001', month: MONTH }] });
  assert.match(one.findings.find((item) => item.code === 'duplicate-payslip').message, /already has a payslip/);
  const two = analyze({ saved: [{ employeeId: '0001', month: MONTH }, { employeeId: '0001', month: MONTH }] });
  assert.match(two.findings.find((item) => item.code === 'duplicate-payslip').message, /already has 2 payslips/);
});

check('deductions above 40% of gross are a medium finding', () => {
  const employees = [person('0001', 'Ada'), person('0002', 'Ben')];
  const structures = [structure('0001'), structure('0002', { deductions: { tax: 1820.21, retirement: 275, insurance: 120, other: 3000 } })];
  const analysis = analyze({ employees, structures });
  const found = analysis.findings.find((item) => item.code === 'high-deductions');
  assert.equal(found.employeeId, '0002');
  assert.equal(found.severity, 'medium');
  assert.match(found.message, /\d+% of gross pay/);
});

check('deductions that moved ten points since last month are noted, and a similar month is not', () => {
  const moved = analyze({ saved: [lastMonth('0001', { deductionsTotal: 1000 })] });
  assert.ok(codes(moved).includes('deductions-shifted:0001'));
  const similar = analyze({ saved: [lastMonth('0001', { deductionsTotal: 2200, net: 7800 })] });
  assert.ok(!codes(similar).includes('deductions-shifted:0001'));
});

check('a net pay far from last month is a swing, in either direction, and says by how much', () => {
  const lower = analyze({ saved: [lastMonth('0001', { net: 12000 })] });
  const found = lower.findings.find((item) => item.code === 'pay-swing');
  assert.equal(found.employeeId, '0001');
  assert.match(found.message, /\d+% lower than last month/);
  const higher = analyze({ saved: [lastMonth('0001', { net: 4000 })] });
  assert.match(higher.findings.find((item) => item.code === 'pay-swing').message, /higher than last month/);
});

check('a part month is compared as a full month, so a joiner is not a swing', () => {
  const employees = [person('0001', 'Ada', { joiningDate: '2026-10-15' }), person('0002', 'Ben')];
  const structures = employees.map((item) => structure(item.id, { effectiveFrom: '2026-10-15' }));
  const analysis = analyze({ employees, structures, saved: [lastMonth('0001', { net: 7000, proration: 1 })] });
  assert.ok(!codes(analysis).includes('pay-swing:0001'));
});

check('pay outside the designation band is flagged, below and above', () => {
  const employees = [person('0001', 'Ada'), person('0002', 'Ben')];
  const structures = [structure('0001', { monthlyGross: 5000 }), structure('0002', { monthlyGross: 20000 })];
  const analysis = analyze({ employees, structures });
  const below = analysis.findings.find((item) => item.employeeId === '0001' && item.code === 'outside-band');
  const above = analysis.findings.find((item) => item.employeeId === '0002' && item.code === 'outside-band');
  assert.match(below.message, /below the Engineer band/);
  assert.match(above.message, /above the Engineer band/);
});

check('one person far from their role is a low finding, which needs no acknowledgement', () => {
  // A deviation that large needs enough people in the role to be possible at all.
  const ids = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10'].map((n) => `00${n}`);
  const employees = ids.map((id) => person(id, `P${id}`));
  const structures = employees.map((item) => structure(item.id, { monthlyGross: item.id === '0010' ? 11800 : 10000 }));
  const analysis = analyze({ employees, structures });
  const found = analysis.findings.find((item) => item.code === 'peer-outlier');
  assert.equal(found.employeeId, '0010');
  assert.equal(found.severity, 'low');
  assert.equal(found.blocking, false);
  assert.equal(analysis.blockingCount, 0);
});

check('findings are one per kind per person, most serious first', () => {
  const employees = [person('0001', 'Ada'), person('0002', 'Ben')];
  const structures = [structure('0001', { bankAccountNumber: '****1' }), structure('0002', { bankAccountNumber: '****1', monthlyGross: 5000 })];
  const attendance = [...present('0001', WORKING.slice(2)), ...present('0002')];
  const analysis = analyze({ employees, structures, attendance });
  const keys = analysis.findings.map((item) => item.key);
  assert.equal(new Set(keys).size, keys.length);
  const ranks = analysis.findings.map((item) => ({ high: 0, medium: 1, low: 2 })[item.severity]);
  assert.deepEqual(ranks, [...ranks].sort());
});

check('no finding carries a figure of pay, in its text or its data', () => {
  const employees = [person('0001', 'Ada'), person('0002', 'Ben')];
  const structures = [
    structure('0001', { bankAccountNumber: '****1', monthlyGross: 5000 }),
    structure('0002', { bankAccountNumber: '****1', deductions: { tax: 1820.21, retirement: 275, insurance: 120, other: 3000 } }),
  ];
  const analysis = analyze({ employees, structures, saved: [lastMonth('0001', { net: 12000 })] });
  assert.ok(analysis.findings.length >= 4);
  const text = JSON.stringify(analysis);
  for (const secret of ['5500', '10000', '7784', '1820', '3000', '5000', '12000', '$']) {
    assert.ok(!text.includes(secret), `leaked ${secret}`);
  }
  assert.ok(!('amounts' in analysis.findings[0]));
});

check('the month before, across a year end', () => {
  assert.equal(previousMonth('2026-11'), '2026-10');
  assert.equal(previousMonth('2026-01'), '2025-12');
});

/* --------------------------------- the engine ------------------------------- */

function makeView(data) {
  return {
    get: (name) => JSON.parse(JSON.stringify(data[name] || [])),
    byId: (name, id) => (data[name] || []).find((row) => row.id === id) || null,
  };
}
const runEngine = (data, input, now = NOW) => engine.run({ input, db: makeView(data), settings: data.settings || settings, now, helpers, tools: [] });

function synthetic(over = {}) {
  const employees = [person('0001', 'Ada'), person('0002', 'Ben')];
  return {
    settings,
    employees,
    salaryStructures: employees.map((item) => structure(item.id)),
    attendance: employees.flatMap((item) => present(item.id)),
    designations,
    payrollRuns: [],
    payslips: [],
    leaveTypes: [],
    holidays: [],
    ...over,
  };
}

check('engine: validates a month that has no run yet, which is the one HR is about to finalize', () => {
  const out = runEngine(synthetic(), { month: MONTH });
  assert.equal(out.data.month, MONTH);
  assert.equal(out.data.finalizeAllowed, false);
  assert.equal(out.data.checkedCount, 2);
  assert.ok(out.sources.length > 0);
  assert.ok(out.confidence > 0 && out.confidence < 1);
  assert.match(out.limitation, /does not recompute/);
});

check('engine: output and data hold no figure of pay', () => {
  const data = synthetic({
    salaryStructures: [structure('0001', { monthlyGross: 5000, bankAccountNumber: '****1' }), structure('0002', { bankAccountNumber: '****1' })],
    payslips: [lastMonth('0001', { net: 12000 })],
  });
  const out = runEngine(data, { month: MONTH });
  assert.ok(out.data.findings.length > 0);
  assert.ok(!/\$|\b\d{4,}\b/.test(out.output.replace(MONTH, '')), 'output has no money');
  assert.ok(!JSON.stringify(out.data).match(/\b(net|gross|basic|amounts)\b"?:\s*\d/), 'data has no pay figures');
});

check('engine: a run id stands for its month', () => {
  const data = synthetic({ payrollRuns: [{ id: 'pr_x', month: MONTH, status: 'draft' }] });
  assert.equal(runEngine(data, { payrollRunId: 'pr_x' }).data.month, MONTH);
  assert.equal(runEngine(data, { payrollRunId: 'pr_x' }).sources[0].id, 'pr_x');
  assert.throws(() => runEngine(data, { payrollRunId: 'pr_nope' }), { status: 404 });
});

check('engine: a month that has not started, or is not a month, is refused', () => {
  assert.throws(() => runEngine(synthetic(), { month: '2026-12' }), { status: 400 });
  assert.throws(() => runEngine(synthetic(), { month: 'October' }), { status: 400 });
});

check('engine: a finalized month is not accused of duplicating its own payslips', () => {
  const data = synthetic({
    payrollRuns: [{ id: 'pr_x', month: MONTH, status: 'finalized' }],
    payslips: [{ employeeId: '0001', month: MONTH, payrollRunId: 'pr_x' }],
  });
  const out = runEngine(data, { month: MONTH });
  assert.ok(!out.data.findings.some((item) => item.code === 'duplicate-payslip'));
});

check('engine: it only reads — the data it was given is untouched', () => {
  const data = synthetic();
  const before = JSON.stringify(data);
  runEngine(data, { month: MONTH });
  assert.equal(JSON.stringify(data), before);
});

check('the chat reaches it for "validate the payroll"', () => {
  const choice = route({ message: 'validate the payroll before I finalise it', db: makeView({}), now: NOW, context: {}, extra: {} });
  assert.equal(choice.toolId, 'payroll-validation');
});

/* ------------------------------- the real seed ------------------------------ */

const DB_FILE = process.env.DB_FILE || path.join(__dirname, '..', 'db.json');
if (fs.existsSync(DB_FILE)) {
  const seed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  const view = makeView(seed);
  const months = seed.payrollRuns.map((item) => item.month);

  check('seed: every seeded month validates, with unique keys and no money', () => {
    for (const month of months) {
      const out = engine.run({ input: { month }, db: view, settings: seed.settings, now: NOW, helpers, tools: [] });
      const keys = out.data.findings.map((item) => item.key);
      assert.equal(new Set(keys).size, keys.length, `${month}: keys are unique`);
      for (const item of out.data.findings) {
        assert.ok(item.code && item.severity && item.message && item.employeeId, `${month}: ${item.key}`);
        assert.equal(item.blocking, item.severity === 'high' || item.severity === 'medium');
      }
      assert.ok(!out.output.includes('$'), `${month}: no money in the text`);
    }
  });

  check('seed: the draft month names whoever has days with no attendance', () => {
    const draft = seed.payrollRuns.find((item) => item.status === 'draft');
    if (!draft) return;
    const out = engine.run({ input: { payrollRunId: draft.id }, db: view, settings: seed.settings, now: NOW, helpers, tools: [] });
    assert.equal(out.data.month, draft.month);
    assert.equal(out.data.checkedCount + out.data.skippedCount > 0, true);
  });
}

console.log(`\n${passed} checks passed`);
