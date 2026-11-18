/**
 * Finalizing a payroll run (requirements §6.3 steps 9–10): what is written, and when it is refused.
 *
 * A pure planner. It takes the calculation, the run as it stands and what HR acknowledged, and
 * returns the run record and payslips to store — or throws an error carrying the HTTP status to
 * answer with. Nothing is read from the request but the list of acknowledged warnings: the figures
 * always come from a fresh calculation, so a browser cannot finalize numbers the server did not work out.
 *
 * Finalizing is HR's decision. It is refused until the month is over, and until every warning has
 * been resolved (by fixing the data, which makes it disappear from the calculation) or acknowledged
 * (HR has looked and accepts it).
 */

/** Identifies one warning across recalculations, so an acknowledgement stays tied to it. */
const warningKey = (item) => `${item.code}:${item.employeeId}`;

const fail = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });

const nextDay = (date) => new Date(new Date(`${date}T00:00:00Z`).getTime() + 86400000).toISOString().slice(0, 10);

/** Everything HR has to accept before finalizing: the calculation's warnings, and who was left out. */
function blockers(result) {
  const skipped = result.skipped.map((item) => ({
    employeeId: item.employeeId,
    employeeCode: item.employeeCode,
    employeeName: item.employeeName,
    code: item.reason,
    severity: 'high',
    message: `${item.employeeName} has no salary structure and is not in this run`,
  }));
  return [...result.warnings, ...skipped];
}

function planFinalize({ result, run, acknowledged = [], today, userId, now, newId }) {
  if (run && run.status === 'finalized') {
    throw fail(409, `Payroll for ${result.month} is already finalized and locked.`);
  }
  if (today <= result.periodEnd) {
    throw fail(400, `${result.month} is not over yet. It can be finalized from ${nextDay(result.periodEnd)}.`);
  }
  if (!result.payslips.length) throw fail(400, `There is nothing to finalize for ${result.month}.`);

  const accepted = new Set(Array.isArray(acknowledged) ? acknowledged : []);
  const all = blockers(result);
  const open = all.filter((item) => !accepted.has(warningKey(item)));
  if (open.length) {
    throw fail(
      409,
      `${open.length} ${open.length === 1 ? 'warning has' : 'warnings have'} not been resolved or acknowledged.`,
      { unacknowledged: open.map(warningKey) },
    );
  }

  const runId = (run && run.id) || newId('pr');
  const payslips = result.payslips.map((slip) => {
    // The person's name is looked up by id everywhere else; it is not part of a stored payslip.
    const { employeeName, ...stored } = slip;
    return { id: newId('ps'), payrollRunId: runId, ...stored, paymentStatus: 'pending', paidOn: null, generatedAt: now };
  });

  const record = {
    id: runId,
    month: result.month,
    periodStart: result.periodStart,
    periodEnd: result.periodEnd,
    status: 'finalized',
    currency: result.currency,
    employeeCount: payslips.length,
    totalGross: result.totals.gross,
    totalDeductions: result.totals.deductions,
    totalNet: result.totals.net,
    validationWarnings: all.map((item) => ({
      code: item.code,
      employeeId: item.employeeId,
      message: item.message,
      severity: item.severity,
      acknowledgedBy: userId,
      acknowledgedAt: now,
    })),
    warningsResolved: true,
    preparedBy: (run && run.preparedBy) || userId,
    finalizedBy: userId,
    finalizedAt: now,
    createdAt: (run && run.createdAt) || now,
    updatedAt: now,
  };

  return { run: record, payslips, acknowledged: all.map(warningKey) };
}

/**
 * Whether a write to a finalized run's records is refused. The payslips and the run are fixed
 * once finalized — except that a payslip's payment can still be marked paid.
 */
const PAYMENT_FIELDS = new Set(['paymentStatus', 'paidOn']);

function lockedAgainst({ method, collection, body, run, lockAfterFinalize }) {
  if (lockAfterFinalize === false) return false;
  if (!run || run.status !== 'finalized') return false;
  if (collection === 'payslips' && method === 'PATCH') {
    return !Object.keys(body || {}).every((key) => PAYMENT_FIELDS.has(key));
  }
  return true;
}

module.exports = { planFinalize, lockedAgainst, warningKey, blockers };
