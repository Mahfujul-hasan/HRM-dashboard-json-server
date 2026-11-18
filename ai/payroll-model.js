/**
 * What the payroll validation looks for (requirements §5.9, workflow §6.3 step 8).
 *
 * Pure functions over the month's calculation and the rows around it; nothing here reads the
 * database, writes anything or changes a figure. The calculation decides what each person is paid;
 * this reads its result and says what looks wrong.
 *
 * Findings never carry money. A finding is stored with the AI run and shown before anyone has
 * asked to see pay, so it says "above the band" or "31% lower than last month" and leaves the
 * amounts to the payroll preview, which is audited when it is opened.
 *
 * A finding identifies itself as `code:employeeId`, the same key the finalize step uses for the
 * calculation's own warnings, so one acknowledgement covers a problem both of them raise.
 */

/** Deductions above this share of gross are unusual. */
const HIGH_DEDUCTION_SHARE = 0.4;
/** Deductions' share of gross moving this far (as a fraction) from last month is unusual. */
const DEDUCTION_SHIFT = 0.1;
/** Net pay for a full month moving this far from last month is unusual. */
const PAY_SWING = 0.25;
/** Pay this far outside the designation's band is an outlier. */
const BAND_TOLERANCE = 0.15;
/** Standard deviations from the role's mean, with at least this many people in the role. */
const PEER_DEVIATIONS = 2.5;
const PEER_MIN = 4;
/** This many absent days or more are worth a look on the payslip. */
const ABSENT_DAYS = 5;

const percent = (part, total) => (total ? Math.round((part / total) * 100) : 0);

/** The findings a person has to look at before payroll is finalized; the rest are for information. */
const isBlocking = (finding) => finding.severity === 'high' || finding.severity === 'medium';

const keyOf = (finding) => `${finding.code}:${finding.employeeId}`;

function previousMonth(month) {
  const [year, number] = month.split('-').map(Number);
  const date = new Date(Date.UTC(year, number - 2, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

function finding(slipOrPerson, code, severity, message, extra = {}) {
  const base = {
    code,
    severity,
    employeeId: slipOrPerson.employeeId,
    employeeCode: slipOrPerson.employeeCode,
    employeeName: slipOrPerson.employeeName,
    message,
    kind: 'data',
    ...extra,
  };
  return { ...base, key: keyOf(base), blocking: isBlocking(base) };
}

/** What the calculation itself already flagged about attendance and missing pay set-up. */
function fromCalculation(result) {
  const out = [];
  for (const warning of result.warnings) {
    if (warning.code !== 'missing-attendance') continue;
    out.push(finding(warning, 'missing-attendance', 'high', warning.message, { days: warning.days }));
  }
  for (const person of result.skipped) {
    out.push(
      finding(person, 'no-salary-structure', 'high', `${person.employeeName} has no salary structure and is not in this run`),
    );
  }
  return out;
}

/** The same bank account on more than one person's pay. */
function duplicateAccounts(result, structures) {
  const byAccount = new Map();
  for (const slip of result.payslips) {
    const structure = structures.get(slip.structureId);
    if (!structure || !structure.bankName || !structure.bankAccountNumber) continue;
    const account = `${structure.bankName}|${structure.bankAccountNumber}`;
    byAccount.set(account, [...(byAccount.get(account) || []), slip]);
  }

  const out = [];
  for (const slips of byAccount.values()) {
    if (slips.length < 2) continue;
    for (const slip of slips) {
      const others = slips.filter((item) => item.employeeId !== slip.employeeId);
      out.push(
        finding(
          slip,
          'duplicate-bank-account',
          'high',
          `${slip.employeeName} shares a bank account with ${others.map((item) => item.employeeName).join(', ')}`,
          { relatedIds: others.map((item) => item.employeeId) },
        ),
      );
    }
  }
  return out;
}

/** A person with two payslips for the month already saved, or one saved while the run is open. */
function duplicatePayslips(result, existing) {
  const out = [];
  const seen = new Map();
  for (const saved of existing) {
    if (saved.month !== result.month) continue;
    seen.set(saved.employeeId, [...(seen.get(saved.employeeId) || []), saved]);
  }
  for (const slip of result.payslips) {
    const saved = seen.get(slip.employeeId) || [];
    if (!saved.length) continue;
    out.push(
      finding(
        slip,
        'duplicate-payslip',
        'high',
        saved.length > 1
          ? `${slip.employeeName} already has ${saved.length} payslips for ${result.month}`
          : `${slip.employeeName} already has a payslip for ${result.month}`,
      ),
    );
  }
  return out;
}

/** Deductions that are large, or that have moved since last month. */
function deductionChecks(result, previous) {
  const out = [];
  const before = new Map(previous.map((slip) => [slip.employeeId, slip]));

  for (const slip of result.payslips) {
    const share = slip.gross > 0 ? slip.deductionsTotal / slip.gross : 0;

    if (share > HIGH_DEDUCTION_SHARE) {
      out.push(
        finding(slip, 'high-deductions', 'medium', `${slip.employeeName}: deductions are ${percent(slip.deductionsTotal, slip.gross)}% of gross pay`),
      );
    }

    const last = before.get(slip.employeeId);
    if (last && last.gross > 0 && slip.gross > 0) {
      const lastShare = last.deductionsTotal / last.gross;
      if (Math.abs(share - lastShare) >= DEDUCTION_SHIFT && share <= HIGH_DEDUCTION_SHARE) {
        out.push(
          finding(
            slip,
            'deductions-shifted',
            'medium',
            `${slip.employeeName}: deductions went from ${percent(last.deductionsTotal, last.gross)}% to ${percent(slip.deductionsTotal, slip.gross)}% of gross pay since last month`,
          ),
        );
      }
    }

    if (slip.absentDays >= ABSENT_DAYS) {
      out.push(
        finding(slip, 'high-absence-deduction', 'low', `${slip.employeeName}: ${slip.absentDays} absent days are deducted`),
      );
    }
  }
  return out;
}

/** Pay that is far from the designation's band, from the others in the same role, or from last month. */
function outlierChecks(result, { employees, designations, structures, previous }) {
  const out = [];
  const people = new Map(employees.map((employee) => [employee.id, employee]));
  const roles = new Map(designations.map((designation) => [designation.id, designation]));

  const byRole = new Map();
  for (const slip of result.payslips) {
    const structure = structures.get(slip.structureId);
    const person = people.get(slip.employeeId);
    if (!structure || !person || !person.designationId) continue;
    byRole.set(person.designationId, [...(byRole.get(person.designationId) || []), { slip, structure }]);
  }

  for (const [designationId, list] of byRole) {
    const role = roles.get(designationId);
    if (!role) continue;

    for (const { slip, structure } of list) {
      const annual = structure.monthlyGross * 12;
      const band = role.salaryBand;
      if (band && annual < band.min * (1 - BAND_TOLERANCE)) {
        out.push(finding(slip, 'outside-band', 'medium', `${slip.employeeName}: pay is below the ${role.title} band`));
      } else if (band && annual > band.max * (1 + BAND_TOLERANCE)) {
        out.push(finding(slip, 'outside-band', 'medium', `${slip.employeeName}: pay is above the ${role.title} band`));
      }
    }

    if (list.length >= PEER_MIN) {
      const values = list.map((item) => item.structure.monthlyGross);
      const mean = values.reduce((total, value) => total + value, 0) / values.length;
      const deviation = Math.sqrt(values.reduce((total, value) => total + (value - mean) ** 2, 0) / values.length);
      for (const { slip, structure } of list) {
        if (deviation > 0 && Math.abs(structure.monthlyGross - mean) > deviation * PEER_DEVIATIONS) {
          out.push(
            finding(
              slip,
              'peer-outlier',
              'low',
              `${slip.employeeName}: pay is far from others in the ${role.title} role`,
            ),
          );
        }
      }
    }
  }

  // A full month's net, so a part month (a joiner or leaver) is not read as a swing.
  const before = new Map(previous.map((slip) => [slip.employeeId, slip]));
  // Older stored payslips carry no proration; they were written for whole months.
  const fullMonth = (slip) => {
    const share = typeof slip.proration === 'number' ? slip.proration : 1;
    return share > 0 ? slip.net / share : 0;
  };
  for (const slip of result.payslips) {
    const last = before.get(slip.employeeId);
    if (!last) continue;
    const now = fullMonth(slip);
    const then = fullMonth(last);
    if (then <= 0 || now <= 0) continue;
    const change = (now - then) / then;
    if (Math.abs(change) >= PAY_SWING) {
      out.push(
        finding(
          slip,
          'pay-swing',
          'medium',
          `${slip.employeeName}: net pay is ${Math.round(Math.abs(change) * 100)}% ${change > 0 ? 'higher' : 'lower'} than last month`,
        ),
      );
    }
  }
  return out;
}

const SEVERITY_RANK = { high: 0, medium: 1, low: 2, info: 3 };

/** Every finding for the month, most serious first, one per kind of problem per person. */
function analyzePayroll({ result, employees = [], designations = [], structures = [], saved = [] }) {
  const structureById = new Map(structures.map((structure) => [structure.id, structure]));
  const previous = saved.filter((slip) => slip.month === previousMonth(result.month));
  const thisMonth = saved.filter((slip) => slip.month === result.month);

  const all = [
    ...fromCalculation(result),
    ...duplicateAccounts(result, structureById),
    ...duplicatePayslips(result, thisMonth),
    ...deductionChecks(result, previous),
    ...outlierChecks(result, { employees, designations, structures: structureById, previous }),
  ];

  const seen = new Set();
  const findings = all.filter((item) => {
    if (seen.has(item.key)) return false;
    seen.add(item.key);
    return true;
  });

  findings.sort(
    (a, b) =>
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
      (a.employeeName || '').localeCompare(b.employeeName || '') ||
      a.code.localeCompare(b.code),
  );

  const bySeverity = {
    high: findings.filter((item) => item.severity === 'high').length,
    medium: findings.filter((item) => item.severity === 'medium').length,
    low: findings.filter((item) => item.severity === 'low').length,
  };

  return { findings, bySeverity, blockingCount: findings.filter(isBlocking).length };
}

module.exports = {
  analyzePayroll,
  isBlocking,
  keyOf,
  previousMonth,
  HIGH_DEDUCTION_SHARE,
  PAY_SWING,
};
