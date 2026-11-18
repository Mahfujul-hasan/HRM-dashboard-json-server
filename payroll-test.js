/**
 * Payroll calculation checks. Run: node payroll-test.js
 *
 * November 2026 is the month used throughout: the 1st is a Sunday, so Monday to Friday gives 21
 * working days (the 2nd–6th, 9th–13th, 16th–20th, 23rd–27th and the 30th). A structure worth
 * 10,000 a month makes the daily rate 10000 / 21 = 476.19 and every figure below easy to check by
 * hand. Tax is checked against the bracket arithmetic written out in the test, not the function.
 */

const assert = require('assert');
const { annualTax, monthlyTax, monthBounds, structureOn, payableWindow, calculateRun } = require('./payroll-calc');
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

const close = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 0.005, `${message || ''} expected ${expected}, got ${actual}`);

/* ------------------------------- fixtures -------------------------------- */

const MONTH = '2026-11';
const WORKING = ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13', '2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-30'];

const settings = {
  work: { workingDays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'] },
  attendance: { fullDayMinutes: 480, overtimeEnabled: true, overtimeMultiplier: 1.5, absenceDeductionEnabled: true },
  payroll: { currency: 'USD' },
};

const employee = (over = {}) => ({
  id: 'emp_1',
  employeeId: 'EMP-0001',
  fullName: 'Ada Lovelace',
  joiningDate: '2025-01-06',
  status: 'active',
  locationId: 'loc_01',
  exit: null,
  ...over,
});

const structure = (over = {}) => ({
  id: 'sal_1',
  employeeId: 'emp_1',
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

const record = (date, over = {}) => ({ id: `att_${date}`, employeeId: 'emp_1', date, status: 'present', overtimeMinutes: 0, leaveTypeId: null, ...over });
const fullAttendance = (dates = WORKING, over = {}) => dates.map((date) => record(date, over));

const leaveTypes = [
  { id: 'lvt_paid', paid: true },
  { id: 'lvt_unpaid', paid: false },
];

function run(over = {}) {
  const input = {
    month: MONTH,
    employees: [employee()],
    structures: [structure()],
    attendance: fullAttendance(),
    leaveTypes,
    holidays: [],
    settings,
    asOf: '2026-12-01',
    ...over,
  };
  return calculateRun(input);
}
const only = (result) => {
  assert.strictEqual(result.payslips.length, 1, 'one payslip');
  return result.payslips[0];
};
const codes = (result) => result.warnings.map((item) => item.code).sort();

/* ----------------------------------- tax ---------------------------------- */

check('tax: nothing owed on nothing, or on a negative amount', () => {
  assert.strictEqual(annualTax(0), 0);
  assert.strictEqual(annualTax(-500), 0);
});

check('tax: each bracket is charged at its own rate', () => {
  close(annualTax(11600), 1160); // 10% of the first 11,600
  close(annualTax(47150), 1160 + 35550 * 0.12);
  close(annualTax(120000), 1160 + 35550 * 0.12 + 53375 * 0.22 + 19475 * 0.24); // 21,842.50
});

check('tax: a month is a twelfth of the year', () => {
  assert.strictEqual(monthlyTax(10000), 1820.21);
  assert.strictEqual(monthlyTax(1000), 100.67); // 12,000 a year: 1,160 + 400 × 12% = 1,208
});

/* ------------------------------ dates & windows --------------------------- */

check('month bounds, including February in a leap year', () => {
  assert.deepStrictEqual(monthBounds('2026-11'), { start: '2026-11-01', end: '2026-11-30' });
  assert.strictEqual(monthBounds('2028-02').end, '2028-02-29');
});

check('payable window: whole month, a joiner, a leaver', () => {
  const { start, end } = monthBounds(MONTH);
  assert.deepStrictEqual(payableWindow(employee(), start, end), { from: start, to: end });
  assert.deepStrictEqual(payableWindow(employee({ joiningDate: '2026-11-16' }), start, end), { from: '2026-11-16', to: end });
  assert.deepStrictEqual(
    payableWindow(employee({ status: 'resigned', exit: { lastWorkingDate: '2026-11-13' } }), start, end),
    { from: start, to: '2026-11-13' },
  );
});

check('payable window: a withdrawn resignation does not end the month early', () => {
  const { start, end } = monthBounds(MONTH);
  const window = payableWindow(employee({ status: 'active', exit: { lastWorkingDate: '2026-11-13' } }), start, end);
  assert.strictEqual(window.to, end);
});

check('payable window: not employed in the month at all', () => {
  const { start, end } = monthBounds(MONTH);
  assert.strictEqual(payableWindow(employee({ joiningDate: '2026-12-01' }), start, end), null);
  assert.strictEqual(payableWindow(employee({ status: 'terminated', exit: { lastWorkingDate: '2026-10-30' } }), start, end), null);
});

/* ------------------------------ structure choice -------------------------- */

check('structure: the latest one that has started wins, not just the flagged current one', () => {
  const list = [
    structure({ id: 'a', effectiveFrom: '2025-01-06' }),
    structure({ id: 'b', effectiveFrom: '2026-06-01' }),
    structure({ id: 'c', effectiveFrom: '2027-01-01' }),
  ];
  assert.strictEqual(structureOn(list, 'emp_1', '2026-11-30').id, 'b');
  assert.strictEqual(structureOn(list, 'emp_1', '2026-05-31').id, 'a');
  assert.strictEqual(structureOn(list, 'emp_1', '2024-12-31'), null);
  assert.strictEqual(structureOn(list, 'someone-else', '2026-11-30'), null);
});

check('structure: a tie on start date goes to the later record', () => {
  const list = [structure({ id: 'a', createdAt: '2026-01-01T00:00:00Z' }), structure({ id: 'b', createdAt: '2026-02-01T00:00:00Z' })];
  assert.strictEqual(structureOn(list, 'emp_1', '2026-11-30').id, 'b');
});

/* ------------------------------ a clean full month ------------------------ */

check('a full month with nothing unusual pays the structure, less tax and the standing deductions', () => {
  const result = run();
  const slip = only(result);
  assert.strictEqual(slip.workingDays, 21);
  assert.strictEqual(slip.payableDays, 21);
  assert.strictEqual(slip.proration, 1);
  assert.strictEqual(slip.basic, 5500);
  assert.deepStrictEqual(slip.allowances, { housing: 2000, transport: 800, medical: 700, other: 1000 });
  assert.strictEqual(slip.gross, 10000);
  assert.deepStrictEqual(slip.deductions, { tax: 1820.21, retirement: 275, insurance: 120, other: 0 });
  assert.strictEqual(slip.absenceDeduction, 0);
  assert.strictEqual(slip.deductionsTotal, 2215.21);
  assert.strictEqual(slip.net, 7784.79);
  assert.deepStrictEqual(result.warnings, []);
});

/* --------------------------------- proration ------------------------------ */

check('a joiner mid-month is paid for the working days from their first day', () => {
  const slip = only(
    run({
      employees: [employee({ joiningDate: '2026-11-16' })],
      structures: [structure({ effectiveFrom: '2026-11-16' })],
      attendance: fullAttendance(WORKING.filter((date) => date >= '2026-11-16')),
    }),
  );
  assert.strictEqual(slip.payableDays, 11);
  assert.strictEqual(slip.proration, 0.5238);
  assert.strictEqual(slip.basic, 2880.95); // 5500 × 11 / 21
  assert.deepStrictEqual(slip.allowances, { housing: 1047.62, transport: 419.05, medical: 366.67, other: 523.81 });
  assert.strictEqual(slip.allowancesTotal, 2357.15);
  assert.strictEqual(slip.gross, 5238.1);
  assert.strictEqual(slip.deductions.retirement, 144.05); // 275 × 11 / 21
  assert.strictEqual(slip.deductions.insurance, 120); // flat, not prorated
});

check('a leaver is paid up to their last working day', () => {
  const slip = only(
    run({
      employees: [employee({ status: 'resigned', exit: { lastWorkingDate: '2026-11-13' } })],
      attendance: fullAttendance(WORKING.filter((date) => date <= '2026-11-13')),
    }),
  );
  assert.strictEqual(slip.payableDays, 10);
  assert.strictEqual(slip.basic, 2619.05); // 5500 × 10 / 21
});

check('people not employed in the month get no payslip, and are not "skipped" either', () => {
  const result = run({
    employees: [
      employee({ id: 'future', employeeId: 'EMP-0002', joiningDate: '2026-12-01' }),
      employee({ id: 'gone', employeeId: 'EMP-0003', status: 'terminated', exit: { lastWorkingDate: '2026-10-30' } }),
    ],
    attendance: [],
  });
  assert.strictEqual(result.payslips.length, 0);
  assert.strictEqual(result.skipped.length, 0);
});

check('a holiday is not a working day: the month is shorter and the daily rate higher', () => {
  const holidays = [{ date: '2026-11-26', type: 'public', locationIds: ['loc_01'] }];
  const slip = only(
    run({
      holidays,
      attendance: fullAttendance(WORKING.filter((date) => date !== '2026-11-26')),
      employees: [employee()],
    }),
  );
  assert.strictEqual(slip.workingDays, 20);
  assert.strictEqual(slip.proration, 1);
  // One absence now costs 10000 / 20.
  const absent = only(
    run({
      holidays,
      attendance: [...fullAttendance(WORKING.filter((date) => date !== '2026-11-26' && date !== '2026-11-03')), record('2026-11-03', { status: 'absent' })],
    }),
  );
  assert.strictEqual(absent.absenceDeduction, 500);
});

check('a holiday at another location does not change this person’s month', () => {
  const holidays = [{ date: '2026-11-26', type: 'public', locationIds: ['loc_02'] }];
  assert.strictEqual(only(run({ holidays })).workingDays, 21);
});

/* --------------------------------- absence -------------------------------- */

const withDays = (changes) => WORKING.map((date) => record(date, changes[date] || {}));

check('absent days and half days are each worth the daily rate (half a rate for a half day)', () => {
  const slip = only(
    run({
      attendance: withDays({
        '2026-11-03': { status: 'absent' },
        '2026-11-04': { status: 'absent' },
        '2026-11-05': { status: 'half-day' },
      }),
    }),
  );
  assert.strictEqual(slip.absentDays, 2.5);
  assert.strictEqual(slip.absenceDeduction, 1190.48); // 2.5 × 10000 / 21
  assert.strictEqual(slip.gross, 10000); // absence is a deduction, not a cut to gross
  assert.strictEqual(slip.net, round2(7784.79 - 1190.48));
});

check('unpaid leave is deducted; paid leave is not', () => {
  const slip = only(
    run({
      attendance: withDays({
        '2026-11-03': { status: 'leave', leaveTypeId: 'lvt_unpaid' },
        '2026-11-04': { status: 'leave', leaveTypeId: 'lvt_paid' },
      }),
    }),
  );
  assert.strictEqual(slip.absentDays, 1);
  assert.strictEqual(slip.absenceDeduction, 476.19);
});

check('late, work-from-home and on-duty days are not absences', () => {
  const slip = only(
    run({ attendance: withDays({ '2026-11-03': { status: 'late' }, '2026-11-04': { status: 'work-from-home' }, '2026-11-05': { status: 'on-duty' } }) }),
  );
  assert.strictEqual(slip.absentDays, 0);
});

check('with absence deduction switched off, the days are reported but nothing is taken', () => {
  const slip = only(
    run({
      settings: { ...settings, attendance: { ...settings.attendance, absenceDeductionEnabled: false } },
      attendance: withDays({ '2026-11-03': { status: 'absent' } }),
    }),
  );
  assert.strictEqual(slip.absentDays, 1);
  assert.strictEqual(slip.absenceDeduction, 0);
});

check('absence can never take more than was earned', () => {
  const slip = only(run({ attendance: WORKING.map((date) => record(date, { status: 'absent' })) }));
  assert.strictEqual(slip.absenceDeduction, 10000);
  const joiner = only(
    run({
      employees: [employee({ joiningDate: '2026-11-16' })],
      structures: [structure({ effectiveFrom: '2026-11-16' })],
      attendance: WORKING.filter((date) => date >= '2026-11-16').map((date) => record(date, { status: 'absent' })),
    }),
  );
  assert.strictEqual(joiner.absenceDeduction, 5238.1);
});

check('absences before someone joined, or after they left, are ignored', () => {
  const slip = only(
    run({
      employees: [employee({ joiningDate: '2026-11-16' })],
      structures: [structure({ effectiveFrom: '2026-11-16' })],
      attendance: [
        record('2026-11-03', { status: 'absent' }), // before their first day
        ...fullAttendance(WORKING.filter((date) => date >= '2026-11-16')),
      ],
    }),
  );
  assert.strictEqual(slip.absentDays, 0);
});

/* --------------------------------- overtime -------------------------------- */

check('overtime is hours × hourly rate × multiplier', () => {
  const slip = only(run({ attendance: withDays({ '2026-11-03': { overtimeMinutes: 360 }, '2026-11-04': { overtimeMinutes: 240 } }) }));
  assert.strictEqual(slip.overtimeMinutes, 600);
  // hourly = 10000 / 21 / 8 = 59.5238; 10 h × 1.5 = 892.86
  assert.strictEqual(slip.overtimeAmount, 892.86);
  assert.strictEqual(slip.gross, 10892.86);
});

check('overtime adds tax at the margin, on top of the month’s base tax', () => {
  const slip = only(run({ attendance: withDays({ '2026-11-03': { overtimeMinutes: 600 } }) }));
  assert.ok(slip.deductions.tax > 1820.21);
  assert.strictEqual(slip.deductions.tax, round2(1820.21 + (monthlyTax(10000 + slip.overtimeAmount) - 1820.21)));
  // Past 100,525 a year, the extra is taxed at 24%.
  const extra = slip.deductions.tax - 1820.21;
  assert.ok(extra < slip.overtimeAmount * 0.24 + 0.02 && extra > slip.overtimeAmount * 0.2);
});

check('overtime switched off pays none', () => {
  const slip = only(
    run({
      settings: { ...settings, attendance: { ...settings.attendance, overtimeEnabled: false } },
      attendance: withDays({ '2026-11-03': { overtimeMinutes: 600 } }),
    }),
  );
  assert.strictEqual(slip.overtimeMinutes, 0);
  assert.strictEqual(slip.overtimeAmount, 0);
});

check('overtime is not prorated for a joiner', () => {
  const slip = only(
    run({
      employees: [employee({ joiningDate: '2026-11-16' })],
      structures: [structure({ effectiveFrom: '2026-11-16' })],
      attendance: [...fullAttendance(WORKING.filter((date) => date >= '2026-11-17')), record('2026-11-16', { overtimeMinutes: 480 })],
    }),
  );
  assert.strictEqual(slip.overtimeAmount, 714.29); // 8 h × 59.5238 × 1.5, whatever the proration
});

/* -------------------------------- structures -------------------------------- */

check('someone with no salary structure is skipped with a reason, not given a guess', () => {
  const result = run({ structures: [] });
  assert.strictEqual(result.payslips.length, 0);
  assert.deepStrictEqual(
    result.skipped.map((item) => [item.employeeId, item.reason]),
    [['emp_1', 'no-salary-structure']],
  );
  assert.strictEqual(result.totals.employeeCount, 0);
});

check('a structure that starts after the month is not used', () => {
  const result = run({ structures: [structure({ effectiveFrom: '2026-12-01' })] });
  assert.strictEqual(result.skipped.length, 1);
});

check('a revision partway through the month applies to the whole month, with a warning', () => {
  const result = run({
    structures: [structure(), structure({ id: 'sal_2', effectiveFrom: '2026-11-10', basic: 6000, createdAt: '2026-11-10T00:00:00Z' })],
  });
  const slip = only(result);
  assert.strictEqual(slip.structureId, 'sal_2');
  assert.strictEqual(slip.basic, 6000);
  assert.deepStrictEqual(codes(result), ['mid-month-revision']);
});

/* --------------------------------- warnings --------------------------------- */

check('warning: working days with no attendance record', () => {
  const result = run({ attendance: [] });
  assert.deepStrictEqual(codes(result), ['missing-attendance']);
  assert.match(result.warnings[0].message, /21 working days have no attendance/);
  assert.strictEqual(result.warnings[0].severity, 'high');
  assert.strictEqual(result.warnings[0].days, 21);
});

check('warnings never quote money in their message; amounts travel in their own field', () => {
  const negative = run({ structures: [structure({ deductions: { tax: 0, retirement: 0, insurance: 12000, other: 0 } })] });
  const net = negative.warnings.find((item) => item.code === 'negative-net');
  assert.ok(!/\d{3,}/.test(net.message), net.message);
  assert.strictEqual(net.amounts.net, negative.payslips[0].net);

  const tax = run({ structures: [structure({ deductions: { tax: 900, retirement: 275, insurance: 120, other: 0 } })] }).warnings.find((item) => item.code === 'tax-differs');
  assert.ok(!/\d{3,}/.test(tax.message), tax.message);
  assert.deepStrictEqual(tax.amounts, { calculated: 1820.21, structure: 900 });
});

check('warning: days that have not happened yet are not missing', () => {
  const result = run({ asOf: '2026-11-10', attendance: fullAttendance(WORKING.filter((date) => date <= '2026-11-09')) });
  // Records through the 9th; the 10th is today and has none yet, the rest are in the future.
  assert.match(result.warnings[0].message, /1 working day has no attendance/);
});

check('warning: an unapproved structure', () => {
  assert.deepStrictEqual(codes(run({ structures: [structure({ approvedBy: null })] })), ['structure-unapproved']);
});

check('warning: no bank account to pay into', () => {
  assert.deepStrictEqual(codes(run({ structures: [structure({ bankAccountNumber: '' })] })), ['no-bank-account']);
});

check('warning: overtime above a quarter of the month’s pay', () => {
  // 40 h × 59.5238 × 1.5 = 3571.43, over 2,500.
  const result = run({ attendance: withDays({ '2026-11-03': { overtimeMinutes: 2400 } }) });
  assert.ok(codes(result).includes('high-overtime'));
});

check('warning: deductions larger than pay', () => {
  const result = run({ structures: [structure({ deductions: { tax: 0, retirement: 0, insurance: 12000, other: 0 } })] });
  assert.ok(codes(result).includes('negative-net'));
  assert.ok(only(result).net < 0);
});

check('warning: tax far from the structure’s own figure, but not when it matches', () => {
  assert.ok(codes(run({ structures: [structure({ deductions: { tax: 900, retirement: 275, insurance: 120, other: 0 } })] })).includes('tax-differs'));
  assert.ok(!codes(run()).includes('tax-differs'));
  // A structure that records no tax has nothing to compare.
  assert.ok(!codes(run({ structures: [structure({ deductions: { tax: 0, retirement: 275, insurance: 120, other: 0 } })] })).includes('tax-differs'));
});

/* ------------------------------ run-level properties ------------------------- */

check('every payslip adds up, and the run totals are the sum of the payslips', () => {
  const people = ['a', 'b', 'c', 'd'].map((letter, index) =>
    employee({ id: `emp_${letter}`, employeeId: `EMP-000${index + 1}`, fullName: letter.toUpperCase(), joiningDate: index === 3 ? '2026-11-12' : '2025-01-06' }),
  );
  const structures = people.map((person, index) =>
    structure({ id: `sal_${person.id}`, employeeId: person.id, basic: 3000 + index * 777.77, allowances: { housing: 1111.11 * (index + 1), transport: 333.33, medical: 0, other: 91.91 } }),
  );
  const attendance = people.flatMap((person, index) =>
    WORKING.map((date, day) => record(date, { employeeId: person.id, status: day % 9 === index ? 'absent' : 'present', overtimeMinutes: day % 5 === 0 ? 37 * (index + 1) : 0 })),
  );
  const result = run({ employees: people, structures, attendance });

  assert.strictEqual(result.payslips.length, 4);
  for (const slip of result.payslips) {
    close(slip.allowancesTotal, Object.values(slip.allowances).reduce((a, b) => a + b, 0));
    close(slip.gross, slip.basic + slip.allowancesTotal + slip.overtimeAmount);
    close(slip.deductionsTotal, Object.values(slip.deductions).reduce((a, b) => a + b, 0) + slip.absenceDeduction);
    close(slip.net, slip.gross - slip.deductionsTotal);
    for (const value of [slip.basic, slip.gross, slip.net, slip.deductionsTotal]) assert.strictEqual(round2(value), value, 'whole cents');
  }
  close(result.totals.gross, result.payslips.reduce((total, slip) => total + slip.gross, 0));
  close(result.totals.deductions, result.payslips.reduce((total, slip) => total + slip.deductionsTotal, 0));
  close(result.totals.net, result.totals.gross - result.totals.deductions);
  assert.strictEqual(result.totals.employeeCount, 4);
});

check('payslips come back in employee-code order', () => {
  const people = [employee({ id: 'x', employeeId: 'EMP-0009' }), employee({ id: 'y', employeeId: 'EMP-0002' })];
  const result = run({
    employees: people,
    structures: people.map((person) => structure({ id: `s_${person.id}`, employeeId: person.id })),
    attendance: [],
  });
  assert.deepStrictEqual(result.payslips.map((slip) => slip.employeeCode), ['EMP-0002', 'EMP-0009']);
});

check('the calculation does not change what it was given, and gives the same answer twice', () => {
  const input = {
    month: MONTH,
    employees: [employee()],
    structures: [structure()],
    attendance: withDays({ '2026-11-03': { status: 'absent', overtimeMinutes: 120 } }),
    leaveTypes,
    holidays: [],
    settings,
    asOf: '2026-12-01',
  };
  const frozen = JSON.stringify(input);
  const first = calculateRun(input);
  assert.strictEqual(JSON.stringify(input), frozen);
  assert.deepStrictEqual(calculateRun(input), first);
});

check('a month that is not YYYY-MM is refused', () => {
  for (const month of ['2026-13', '2026-1', 'November', '', undefined]) {
    assert.throws(() => run({ month }), /YYYY-MM/);
  }
});

/* ---------------------------------- the route ------------------------------- */

function routeFor(db, today = '2026-11-18') {
  const handler = createPayrollRoutes({ db }, { today: () => today });
  return (method, path, query = {}) => {
    let status = 200;
    let body;
    let passedOn = false;
    const res = {
      status(code) {
        status = code;
        return this;
      },
      json(payload) {
        body = payload;
        return this;
      },
    };
    handler({ method, path, query }, res, () => {
      passedOn = true;
    });
    return { status, body, passedOn };
  };
}

const fakeDb = (data) => ({ get: (name) => ({ value: () => data[name] }) });
const data = {
  employees: [employee(), employee({ id: 'emp_2', employeeId: 'EMP-0002', fullName: 'Ben' })],
  salaryStructures: [structure(), structure({ id: 'sal_2', employeeId: 'emp_2' })],
  attendance: [...fullAttendance(), ...fullAttendance(WORKING, { employeeId: 'emp_2' })],
  leaveTypes,
  holidays: [],
  settings,
};

check('route: previews a month for everyone, or for one person', () => {
  const call = routeFor(fakeDb(data));
  const all = call('GET', '/payroll/preview', { month: MONTH });
  assert.strictEqual(all.status, 200);
  assert.strictEqual(all.body.payslips.length, 2);

  const one = call('GET', '/payroll/preview', { month: MONTH, employeeId: 'emp_2' });
  assert.deepStrictEqual(one.body.payslips.map((slip) => slip.employeeId), ['emp_2']);
});

check('route: refuses a bad month, and a month that has not started', () => {
  const call = routeFor(fakeDb(data));
  assert.strictEqual(call('GET', '/payroll/preview', {}).status, 400);
  assert.strictEqual(call('GET', '/payroll/preview', { month: '2026-13' }).status, 400);
  const future = call('GET', '/payroll/preview', { month: '2026-12' });
  assert.strictEqual(future.status, 400);
  assert.match(future.body.message, /has not started/);
  // The current month is allowed: it is the draft HR is preparing.
  assert.strictEqual(call('GET', '/payroll/preview', { month: '2026-11' }).status, 200);
});

check('route: an unknown employee is a 404', () => {
  assert.strictEqual(routeFor(fakeDb(data))('GET', '/payroll/preview', { month: MONTH, employeeId: 'nobody' }).status, 404);
});

check('route: leaves every other request alone, and never writes', () => {
  const call = routeFor(fakeDb(data));
  assert.ok(call('POST', '/payroll/preview', { month: MONTH }).passedOn);
  assert.ok(call('GET', '/employees', {}).passedOn);
  const before = JSON.stringify(data);
  call('GET', '/payroll/preview', { month: MONTH });
  assert.strictEqual(JSON.stringify(data), before);
});

/* ----------------------------- against the seeded data ------------------------ */

function round2(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

try {
  const db = require('./db.json');
  check('seeded data: a past month calculates for everyone employed, with sane payslips', () => {
    const month = '2026-10';
    const result = calculateRun({
      month,
      employees: db.employees,
      structures: db.salaryStructures,
      attendance: db.attendance.filter((item) => item.date.startsWith(month)),
      leaveTypes: db.leaveTypes,
      holidays: db.holidays,
      settings: db.settings,
      asOf: '2026-11-18',
    });
    assert.ok(result.payslips.length > 50, `payslips: ${result.payslips.length}`);
    const run = db.payrollRuns.find((item) => item.month === month);
    // The seeded run counts the same employed people.
    assert.strictEqual(result.payslips.length + result.skipped.length, run.employeeCount);
    for (const slip of result.payslips) {
      close(slip.net, slip.gross - slip.deductionsTotal);
      assert.ok(slip.gross > 0, `${slip.employeeCode} gross`);
      assert.ok(slip.proration > 0 && slip.proration <= 1, `${slip.employeeCode} proration`);
    }
  });
} catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error;
  console.log('skip seeded-data check (no db.json)');
}

console.log(`\n${passed} checks passed`);
