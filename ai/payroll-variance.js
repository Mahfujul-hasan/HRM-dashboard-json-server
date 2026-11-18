/**
 * How a month's payroll differs from the month before it (requirements §5.9: "explain payroll
 * variations and salary anomalies in simple language").
 *
 * A pure function over two lists of payslips. It breaks the change in total net pay into the
 * things that caused it — joiners and leavers, pay revisions, part months, overtime, absence and
 * other deductions — so that the explanation adds up.
 *
 * Nothing it returns is an amount. A result is stored and shown before anyone has asked to see pay,
 * so every figure is a percentage of last month's total or a count of people. Individual changes
 * are given as a percentage of that person's own pay, the same as the payroll validation does.
 */

const MOVER_MIN = 0.05;
const MOVER_LIMIT = 8;

const slot = () => ({ amount: 0, people: new Set() });

const fixedPay = (slip) => (slip.basic || 0) + (slip.allowancesTotal || 0);
const otherDeductions = (slip) => (slip.deductionsTotal || 0) - (slip.absenceDeduction || 0);

/** Older stored payslips carry no proration; they were written for whole months. */
function prorationOf(slip) {
  if (typeof slip.proration === 'number') return slip.proration;
  if (slip.payableDays && slip.workingDays) return slip.payableDays / slip.workingDays;
  return 1;
}

const round1 = (value) => Math.round(value * 10) / 10;

const DRIVERS = [
  ['joiners', 'People who joined'],
  ['leavers', 'People who left'],
  ['revisions', 'Pay revisions'],
  ['partMonth', 'Part months'],
  ['overtime', 'Overtime'],
  ['absence', 'Absence deductions'],
  ['deductions', 'Tax and other deductions'],
];

/** The component of a person's change that moved most, as a reason in words. */
function reasonFor(parts) {
  const ranked = Object.entries(parts)
    .map(([key, amount]) => [key, Math.abs(amount)])
    .filter(([, amount]) => amount > 0.5)
    .sort((a, b) => b[1] - a[1]);
  if (!ranked.length) return 'a small change across several lines';
  return {
    revisions: 'a change to their pay',
    partMonth: 'a part month',
    overtime: 'overtime',
    absence: 'absence deductions',
    deductions: 'tax or other deductions',
  }[ranked[0][0]];
}

/**
 * @param {{ current: object[], previous: object[], nameOf?: (employeeId: string) => string }} input
 *   Payslips for the month and for the one before. Either may be saved payslips or a calculation.
 */
function explainVariance({ current, previous, nameOf = () => '' }) {
  const totalNet = (slips) => slips.reduce((total, slip) => total + (slip.net || 0), 0);
  const before = totalNet(previous);
  const after = totalNet(current);

  if (!current.length || !previous.length || before <= 0) {
    return {
      comparable: false,
      headcount: { current: current.length, previous: previous.length },
      netChangePercent: null,
      drivers: [],
      movers: [],
    };
  }

  const buckets = Object.fromEntries(DRIVERS.map(([key]) => [key, slot()]));
  const previousBy = new Map(previous.map((slip) => [slip.employeeId, slip]));
  const currentBy = new Map(current.map((slip) => [slip.employeeId, slip]));
  const movers = [];

  for (const slip of current) {
    const last = previousBy.get(slip.employeeId);
    if (!last) {
      buckets.joiners.amount += slip.net || 0;
      buckets.joiners.people.add(slip.employeeId);
      continue;
    }

    const changedProration = Math.abs(prorationOf(slip) - prorationOf(last)) > 0.0001;
    const knownStructures = slip.structureId && last.structureId;
    const revised = knownStructures ? slip.structureId !== last.structureId : !changedProration;

    const parts = {
      [revised ? 'revisions' : 'partMonth']: fixedPay(slip) - fixedPay(last),
      overtime: (slip.overtimeAmount || 0) - (last.overtimeAmount || 0),
      absence: -((slip.absenceDeduction || 0) - (last.absenceDeduction || 0)),
      deductions: -(otherDeductions(slip) - otherDeductions(last)),
    };
    for (const [key, amount] of Object.entries(parts)) {
      if (Math.abs(amount) < 0.005) continue;
      buckets[key].amount += amount;
      buckets[key].people.add(slip.employeeId);
    }

    // A whole month on each side, so a part month is not read as a change in pay.
    const now = slip.net / (prorationOf(slip) || 1);
    const then = last.net / (prorationOf(last) || 1);
    if (then > 0 && now > 0) {
      const change = (now - then) / then;
      if (Math.abs(change) >= MOVER_MIN) {
        movers.push({
          employeeId: slip.employeeId,
          employeeCode: slip.employeeCode,
          employeeName: nameOf(slip.employeeId) || slip.employeeName || slip.employeeCode,
          changePercent: Math.round(change * 100),
          reason: reasonFor(parts),
        });
      }
    }
  }

  for (const last of previous) {
    if (currentBy.has(last.employeeId)) continue;
    buckets.leavers.amount -= last.net || 0;
    buckets.leavers.people.add(last.employeeId);
  }

  const drivers = DRIVERS.map(([key, label]) => ({
    key,
    label,
    points: round1((buckets[key].amount / before) * 100),
    people: buckets[key].people.size,
  }))
    .filter((driver) => driver.people > 0 && driver.points !== 0)
    .sort((a, b) => Math.abs(b.points) - Math.abs(a.points));

  movers.sort((a, b) => Math.abs(b.changePercent) - Math.abs(a.changePercent));

  return {
    comparable: true,
    headcount: { current: current.length, previous: previous.length },
    netChangePercent: round1(((after - before) / before) * 100),
    drivers,
    movers: movers.slice(0, MOVER_LIMIT),
    moverCount: movers.length,
  };
}

module.exports = { explainVariance, prorationOf };
