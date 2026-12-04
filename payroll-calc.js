/**
 * The payroll calculation (requirements §5.9, workflow §6.3 step 8).
 *
 * Pure functions over plain database rows: nothing here reads or writes the database, so a run
 * can be previewed as often as HR likes and the same inputs always give the same figures. The
 * route in `payroll.js` only gathers the rows.
 *
 * What a month's pay is, for one person:
 *
 *   payable days  the working days between their first day and last day in the month. A joiner
 *                 or leaver is paid for those days only: proration = payable / month working days.
 *   basic, allowances   the structure in force on their last payable day, times the proration.
 *   absence       absent days, half days (0.5) and unpaid leave, each worth the daily rate
 *                 (full-month basic + allowances ÷ working days in the month), if the company
 *                 deducts for absence. Never more than they earned.
 *   overtime      overtime minutes ÷ 60 × hourly rate × the overtime multiplier, if overtime is on.
 *   retirement    the structure's figure, prorated.   insurance and other: the structure's, in full.
 *   tax           simplified progressive brackets on the annualised full-month gross, prorated,
 *                 plus the marginal tax on any overtime. It is not a real tax engine.
 *
 *   gross = basic + allowances + overtime
 *   net   = gross − (tax + retirement + insurance + other + absence)
 *
 * Money is rounded to the cent at each line, so a payslip's lines always add up to its totals.
 * The result carries warnings for what HR must look at; it never decides anything.
 */

const { eachDay, daysOffFor, isWorkingDay } = require('./ai/leave-model');

/** Statuses of people who have left: a last working day only counts for them. */
const LEFT_STATUSES = new Set(['resigned', 'terminated', 'retired']);

/** Simplified annual brackets: [upper bound, rate]. */
const TAX_BRACKETS = [
  [11600, 0.1],
  [47150, 0.12],
  [100525, 0.22],
  [191950, 0.24],
  [243725, 0.32],
  [Infinity, 0.35],
];

/** Calculated tax this far from the structure's own figure is flagged, and by at least this much. */
const TAX_DIFFERENCE_RATIO = 0.1;
const TAX_DIFFERENCE_MIN = 50;
/** Overtime above this share of the full-month gross is flagged. */
const HIGH_OVERTIME_RATIO = 0.25;

const round = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const sum = (values) => round(values.reduce((total, value) => total + value, 0));

function annualTax(annualGross) {
  let remaining = Math.max(0, annualGross);
  let previousCap = 0;
  let tax = 0;
  for (const [cap, rate] of TAX_BRACKETS) {
    if (remaining <= 0) break;
    const taxable = Math.min(remaining, cap - previousCap);
    tax += taxable * rate;
    remaining -= taxable;
    previousCap = cap;
  }
  return tax;
}

/** Tax for one month of a gross that is paid every month of the year. */
const monthlyTax = (monthlyGross) => round(annualTax(monthlyGross * 12) / 12);

/** `2026-11` → first and last day. */
function monthBounds(month) {
  const [year, number] = month.split('-').map(Number);
  const last = new Date(Date.UTC(year, number, 0)).getUTCDate();
  return { start: `${month}-01`, end: `${month}-${String(last).padStart(2, '0')}` };
}

/** The structure in force on a date: the latest one that has started, not just the "current" one. */
function structureOn(structures, employeeId, date) {
  return (
    structures
      .filter((item) => item.employeeId === employeeId && item.effectiveFrom <= date)
      .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom) || (b.createdAt || '').localeCompare(a.createdAt || ''))[0] ||
    null
  );
}

/** The days in the month a person is employed, or null if they are not employed in it at all. */
function payableWindow(employee, start, end) {
  const from = employee.joiningDate > start ? employee.joiningDate : start;
  let to = end;
  const lastDay = employee.exit && employee.exit.lastWorkingDate;
  if (LEFT_STATUSES.has(employee.status) && lastDay && lastDay < to) to = lastDay;
  return from <= to ? { from, to } : null;
}

/**
 * `days` is a count of days, safe to show anywhere. `amounts` holds money: the message never
 * quotes a salary figure, so a list of warnings can be shown before anyone has asked to see pay,
 * and the amounts travel apart for the screen that is allowed to show them.
 */
const warning = (employee, code, severity, message, extra = {}) => ({
  employeeId: employee.id,
  employeeCode: employee.employeeId,
  employeeName: employee.fullName,
  code,
  severity,
  message,
  ...extra,
});

/**
 * One person's pay for a month, with the warnings HR should see. `records` are their attendance
 * rows for the month; `asOf` is today, so days still to come are not reported as missing.
 */
function calculateEmployee({ employee, structure, month, records, leaveTypes, holidays, settings, asOf, window }) {
  const { start, end } = monthBounds(month);
  const attendance = settings.attendance || {};
  const workingDays = (settings.work && settings.work.workingDays) || ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
  const off = daysOffFor(holidays, employee.locationId);
  const isWorking = (date) => isWorkingDay(date, workingDays, off);

  const monthDates = eachDay(start, end).filter(isWorking);
  const payableDates = eachDay(window.from, window.to).filter(isWorking);
  const proration = monthDates.length ? payableDates.length / monthDates.length : 0;

  const inWindow = records.filter((record) => record.date >= window.from && record.date <= window.to);
  const byDate = new Map(inWindow.map((record) => [record.date, record]));
  const unpaidTypes = new Set(leaveTypes.filter((type) => type.paid === false).map((type) => type.id));

  /* --- earnings --- */
  const basic = round(structure.basic * proration);
  const allowances = {};
  for (const [name, value] of Object.entries(structure.allowances || {})) allowances[name] = round(value * proration);
  const allowancesTotal = sum(Object.values(allowances));

  const fullMonthPay = round(structure.basic + sum(Object.values(structure.allowances || {})));
  const dailyRate = monthDates.length ? fullMonthPay / monthDates.length : 0;
  const fullDayHours = (attendance.fullDayMinutes || 480) / 60;
  const hourlyRate = dailyRate / fullDayHours;

  /* --- absence: absent days, half days and unpaid leave, on days they were due to work --- */
  let absentDays = 0;
  for (const date of payableDates) {
    const record = byDate.get(date);
    if (!record) continue;
    if (record.status === 'absent') absentDays += 1;
    else if (record.status === 'half-day') absentDays += 0.5;
    else if (record.status === 'leave' && unpaidTypes.has(record.leaveTypeId)) absentDays += 1;
  }
  const earned = round(basic + allowancesTotal);
  const absenceDeduction = attendance.absenceDeductionEnabled === false ? 0 : round(Math.min(earned, absentDays * dailyRate));

  /* --- overtime --- */
  const overtimeMinutes = attendance.overtimeEnabled === false ? 0 : inWindow.reduce((total, record) => total + (record.overtimeMinutes || 0), 0);
  const overtimeAmount = round((overtimeMinutes / 60) * hourlyRate * (attendance.overtimeMultiplier || 1));

  const gross = round(earned + overtimeAmount);

  /* --- deductions --- */
  const stored = structure.deductions || {};
  const retirement = round((stored.retirement || 0) * proration);
  const insurance = round(stored.insurance || 0);
  const other = round(stored.other || 0);
  // Tax: the full-month figure prorated, plus what the overtime adds on top of it.
  const baseTax = monthlyTax(fullMonthPay);
  const overtimeTax = proration > 0 ? round(monthlyTax(fullMonthPay + overtimeAmount) - baseTax) : 0;
  const tax = round(baseTax * proration + overtimeTax);

  const deductions = { tax, retirement, insurance, other };
  const deductionsTotal = round(sum(Object.values(deductions)) + absenceDeduction);
  const net = round(gross - deductionsTotal);

  const payslip = {
    employeeId: employee.id,
    employeeCode: employee.employeeId,
    employeeName: employee.fullName,
    month,
    currency: structure.currency || (settings.payroll && settings.payroll.currency) || 'USD',
    structureId: structure.id,
    payableFrom: window.from,
    payableTo: window.to,
    workingDays: monthDates.length,
    payableDays: payableDates.length,
    // For display only; the amounts use the exact ratio.
    proration: Math.round(proration * 10000) / 10000,
    basic,
    allowances,
    allowancesTotal,
    overtimeMinutes,
    overtimeAmount,
    absentDays,
    absenceDeduction,
    deductions,
    deductionsTotal,
    gross,
    net,
  };

  /* --- warnings --- */
  const warnings = [];
  const missing = payableDates.filter((date) => date <= asOf && !byDate.has(date));
  if (missing.length) {
    warnings.push(
      warning(
        employee,
        'missing-attendance',
        'high',
        `${missing.length} working ${missing.length === 1 ? 'day has' : 'days have'} no attendance record for ${employee.fullName} in ${month}`,
        { days: missing.length },
      ),
    );
  }
  if (net < 0) {
    warnings.push(warning(employee, 'negative-net', 'high', `${employee.fullName}'s deductions are more than their pay`, { amounts: { net } }));
  }
  if (!structure.approvedBy) warnings.push(warning(employee, 'structure-unapproved', 'medium', `${employee.fullName}'s salary structure has not been approved`));
  if (structure.effectiveFrom > window.from) {
    warnings.push(
      warning(
        employee,
        'mid-month-revision',
        'medium',
        `${employee.fullName}'s pay changed on ${structure.effectiveFrom}; the whole month uses the new structure`,
      ),
    );
  }
  if (fullMonthPay > 0 && overtimeAmount > fullMonthPay * HIGH_OVERTIME_RATIO) {
    warnings.push(warning(employee, 'high-overtime', 'medium', `Overtime is over 25% of ${employee.fullName}'s monthly pay`));
  }
  if (!structure.bankName || !structure.bankAccountNumber) {
    warnings.push(warning(employee, 'no-bank-account', 'medium', `${employee.fullName} has no bank account on file`));
  }
  const storedTax = stored.tax || 0;
  const expectedTax = round(baseTax);
  if (storedTax > 0 && Math.abs(storedTax - expectedTax) > Math.max(TAX_DIFFERENCE_MIN, expectedTax * TAX_DIFFERENCE_RATIO)) {
    warnings.push(
      warning(
        employee,
        'tax-differs',
        'low',
        `Calculated tax for ${employee.fullName} differs from the tax on their salary structure`,
        { amounts: { calculated: expectedTax, structure: storedTax } },
      ),
    );
  }

  return { payslip, warnings };
}

/**
 * A whole month, for everyone employed in it. People with no salary structure on their last
 * payable day are listed under `skipped`, not given a guess.
 */
function calculateRun({ month, employees, structures, attendance, leaveTypes = [], holidays = [], settings = {}, asOf }) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('month must be YYYY-MM');
  const { start, end } = monthBounds(month);
  const today = asOf || new Date().toISOString().slice(0, 10);

  const recordsOf = new Map();
  for (const record of attendance) {
    if (!record.date.startsWith(month)) continue;
    if (!recordsOf.has(record.employeeId)) recordsOf.set(record.employeeId, []);
    recordsOf.get(record.employeeId).push(record);
  }

  const payslips = [];
  const skipped = [];
  const warnings = [];

  for (const employee of employees) {
    const window = payableWindow(employee, start, end);
    if (!window) continue;

    const structure = structureOn(structures, employee.id, window.to);
    if (!structure) {
      skipped.push({ employeeId: employee.id, employeeCode: employee.employeeId, employeeName: employee.fullName, reason: 'no-salary-structure' });
      continue;
    }

    const result = calculateEmployee({
      employee,
      structure,
      month,
      records: recordsOf.get(employee.id) || [],
      leaveTypes,
      holidays,
      settings,
      asOf: today,
      window,
    });
    payslips.push(result.payslip);
    warnings.push(...result.warnings);
  }

  payslips.sort((a, b) => a.employeeCode.localeCompare(b.employeeCode));

  return {
    month,
    periodStart: start,
    periodEnd: end,
    currency: (settings.payroll && settings.payroll.currency) || 'USD',
    payslips,
    skipped,
    warnings,
    totals: {
      employeeCount: payslips.length,
      gross: sum(payslips.map((item) => item.gross)),
      deductions: sum(payslips.map((item) => item.deductionsTotal)),
      net: sum(payslips.map((item) => item.net)),
    },
  };
}

module.exports = {
  annualTax,
  monthlyTax,
  monthBounds,
  structureOn,
  payableWindow,
  calculateEmployee,
  calculateRun,
  TAX_BRACKETS,
  LEFT_STATUSES,
};
