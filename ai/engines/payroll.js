/**
 * Payroll validation (requirements §5.9).
 *
 * Reads the month's calculated pay and finds what makes a run wrong before HR finalises it:
 * missing attendance, duplicates, pay outliers and unusual deductions. It never computes or
 * approves a salary — the calculation is `payroll-calc.js`, run here only to have something to
 * check — and its output carries no money, because an AI result is stored and shown before anyone
 * has asked to see pay.
 */

const { analyzePayroll, previousMonth } = require('../payroll-model');
const { explainVariance } = require('../payroll-variance');
const { calculateRun } = require('../../payroll-calc');
const { bullets, compose, confidenceFrom, monthKey, source } = require('../helpers');

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

const fail = (status, message) => Object.assign(new Error(message), { status });

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthLabel = (month) => `${MONTH_NAMES[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;

/**
 * The month a payroll question is about: the one given, the one a run id names, else the month of
 * the latest run — the draft HR is working on, or the last one finalized — else this month.
 */
function resolveMonth({ input, db, now }) {
  const today = now.toISOString().slice(0, 7);
  const runs = db.get('payrollRuns');
  let month = input.month;

  if (input.payrollRunId) {
    const run = runs.find((item) => item.id === input.payrollRunId);
    if (!run) throw fail(404, 'No payroll run found for the given id');
    month = run.month;
  }
  if (!month) {
    const latest = [...runs].sort((a, b) => b.month.localeCompare(a.month))[0];
    month = latest ? latest.month : monthKey(now);
  }

  if (!MONTH.test(month)) throw fail(400, 'month must be YYYY-MM');
  if (month > today) throw fail(400, `${month} has not started, so there is nothing to look at yet`);
  return month;
}

/** The calculation for a month, with what it was run against. */
function calculate({ month, db, settings, now }) {
  return calculateRun({
    month,
    employees: db.get('employees'),
    structures: db.get('salaryStructures'),
    attendance: db.get('attendance').filter((record) => record.date.startsWith(month)),
    leaveTypes: db.get('leaveTypes'),
    holidays: db.get('holidays'),
    settings,
    asOf: now.toISOString().slice(0, 10),
  });
}

/* ------------------------------- variance explainer ------------------------------ */

function varianceExplainer({ input, db, settings, now }) {
  const month = resolveMonth({ input, db, now });
  const before = previousMonth(month);
  const run = db.get('payrollRuns').find((item) => item.month === month) || null;
  const saved = db.get('payslips');
  const finalized = Boolean(run && run.status === 'finalized');

  // A finalized month is explained from what was paid; an open one from the calculation as it stands.
  const current = finalized ? saved.filter((slip) => slip.month === month) : calculate({ month, db, settings, now }).payslips;
  const previous = saved.filter((slip) => slip.month === before);

  const names = new Map(db.get('employees').map((person) => [person.id, person.fullName]));
  const variance = explainVariance({ current, previous, nameOf: (id) => names.get(id) || '' });

  const sources = [
    run ? source('report', run.id, `Payroll run ${month}`) : source('dataset', 'payroll', `Payroll calculation for ${month}`),
    source('dataset', 'payslips', `Payslips for ${before}`),
  ];
  const limitation =
    'Compares two months of payroll and says what moved the total. It shows no amounts, does not know why a pay revision or overtime happened, and a calculated month can still change before it is finalized.';

  if (!variance.comparable) {
    return {
      output: compose([
        `Payroll variance — ${month}`,
        previous.length
          ? `There is nothing to compare: ${month} has no payslips or calculated pay.`
          : `There is no finalized payroll for ${before} to compare ${month} with.`,
        'This explains differences between months only. It does not calculate or approve any pay.',
      ]),
      sources,
      confidence: 0.4,
      limitation,
      data: { month, previousMonth: before, ...variance, finalized, decisionAllowed: false, finalizeAllowed: false },
    };
  }

  const direction = variance.netChangePercent === 0 ? null : variance.netChangePercent > 0 ? 'higher' : 'lower';
  const signed = (points) => `${points > 0 ? '+' : ''}${points}`;
  const people = (count) => `${count} ${count === 1 ? 'person' : 'people'}`;

  return {
    output: compose([
      `Payroll variance — ${month} compared with ${before}`,
      `Total net pay is ${direction ? `${Math.abs(variance.netChangePercent)}% ${direction} than` : 'the same as'} last month, with ${people(variance.headcount.current)} in the run against ${variance.headcount.previous}.`,
      variance.drivers.length
        ? `What moved it — each point is 1% of last month's total net pay\n${bullets(variance.drivers.map((driver) => `${driver.label}: ${signed(driver.points)} (${people(driver.people)})`))}`
        : 'Nothing moved it by a noticeable amount.',
      variance.movers.length
        ? `People whose own pay changed most${variance.moverCount > variance.movers.length ? ` (${variance.movers.length} of ${variance.moverCount})` : ''}\n${bullets(variance.movers.map((mover) => `${mover.employeeName}: ${Math.abs(mover.changePercent)}% ${mover.changePercent > 0 ? 'higher' : 'lower'}, mostly ${mover.reason}`))}`
        : null,
      finalized ? null : `${month} is not finalized, so this follows the calculation as it stands today and may change.`,
      'Amounts are in the payroll preview, which is recorded when opened. This explains the differences; it does not calculate, approve or finalize any pay.',
    ]),
    sources,
    confidence: confidenceFrom({ evidence: variance.headcount.current / 5, max: 0.8, base: 0.55 }),
    limitation,
    data: { month, previousMonth: before, ...variance, finalized, decisionAllowed: false, finalizeAllowed: false },
  };
}

/* ----------------------------- communication draft ------------------------------- */

const COMMUNICATION_KINDS = ['payslip-available', 'payroll-delay', 'attendance-query', 'bank-details-request', 'payslip-correction'];
const NEEDS_PERSON = new Set(['attendance-query', 'bank-details-request', 'payslip-correction']);

function communicationDraft({ input, db, settings, now }) {
  const kind = input.kind;
  if (!COMMUNICATION_KINDS.includes(kind)) {
    throw fail(400, `kind must be one of: ${COMMUNICATION_KINDS.join(', ')}`);
  }
  if (NEEDS_PERSON.has(kind) && !input.employeeId) throw fail(400, 'This message is to one person — say who it is for');

  const month = resolveMonth({ input, db, now });
  const label = monthLabel(month);
  const employee = input.employeeId ? db.byId('employees', input.employeeId) : null;
  if (input.employeeId && !employee) throw fail(404, `Employee ${input.employeeId} was not found`);

  const run = db.get('payrollRuns').find((item) => item.month === month) || null;
  const company = (settings.company && settings.company.name) || 'HR';
  const greeting = employee ? `Hello ${employee.fullName.split(' ')[0]},` : 'Hello everyone,';
  const placeholders = [];
  const holder = (text) => {
    placeholders.push(text);
    return `[${text}]`;
  };
  const notes = [];

  const reason = String(input.reason || '').trim();
  const expected = String(input.expectedDate || '').trim();

  const templates = {
    'payslip-available': () => ({
      subject: `Your payslip for ${label} is ready`,
      body: employee
        ? [`Your payslip for ${label} is attached. It shows your earnings, deductions and net pay for the month.`, '', 'Please keep it confidential. If anything looks wrong, reply to this email and HR will look into it.']
        : [`Payslips for ${label} have now been issued. Each person receives theirs separately.`, '', 'Please keep yours confidential. If anything looks wrong, reply to this email and HR will look into it.'],
    }),
    'payroll-delay': () => ({
      subject: `Payroll for ${label} will be delayed`,
      body: [
        `Salary for ${label} will be paid later than usual, now expected ${expected ? `by ${expected}` : `on ${holder('new date')}`}.`,
        reason ? `The reason is ${reason.replace(/\.$/, '')}.` : null,
        '',
        'We are sorry for the inconvenience. If this causes you difficulty, please speak to HR.',
      ],
    }),
    'attendance-query': () => {
      const result = calculate({ month, db, settings, now });
      const missing = result.warnings.find((item) => item.code === 'missing-attendance' && item.employeeId === (employee && employee.id));
      const days = missing ? missing.days : 0;
      if (!days) notes.push(`The records show no missing attendance for ${employee.fullName} in ${label}. Check this is still needed before sending.`);
      return {
        subject: `Attendance for ${label} needs checking`,
        body: [
          days
            ? `Before payroll for ${label} is finalized, ${days} working ${days === 1 ? 'day has' : 'days have'} no attendance record for you.`
            : `Before payroll for ${label} is finalized, we would like you to confirm your attendance for the month.`,
          `Please tell HR by ${holder('date')} whether you were working, on leave or absent, so the records and your pay are correct.`,
        ],
      };
    },
    'bank-details-request': () => {
      const structure = db.get('salaryStructures').find((item) => item.employeeId === employee.id && item.isCurrent);
      if (structure && structure.bankName && structure.bankAccountNumber) {
        notes.push(`A bank account is already on file for ${employee.fullName}. Check this is still needed before sending.`);
      }
      return {
        subject: 'Please confirm your bank details for payroll',
        body: [
          `We do not have complete bank details on file for you, which we need to pay your salary for ${label}.`,
          'Please give the name of your bank and your account number to HR directly, not by email.',
        ],
      };
    },
    'payslip-correction': () => ({
      subject: `A correction to your ${label} payslip`,
      body: [
        `Your payslip for ${label} has been corrected${reason ? `: ${reason.replace(/\.$/, '')}` : ` — ${holder('what changed')}`}.`,
        'A corrected payslip is attached; please use it in place of the earlier one.',
        '',
        'If you have questions about it, speak to HR.',
      ],
    }),
  };

  const template = templates[kind]();

  if ((kind === 'payslip-available' || kind === 'payslip-correction') && !(run && run.status === 'finalized')) {
    notes.push(`The ${month} run is not finalized, so there are no payslips to attach yet. Send this only once it is.`);
  }
  if (kind === 'payroll-delay' && !reason) notes.push('No reason was given, so none is stated. Add one if people will ask.');
  if (placeholders.length) notes.push(`Fill in ${placeholders.map((item) => `[${item}]`).join(' and ')} before sending.`);

  const to = employee ? employee.officialEmail || employee.email || null : null;

  return {
    output: compose([
      employee ? (to ? `To: ${to}` : 'To: (no email address on file — add one to the employee record)') : 'To: All employees',
      `Subject: ${template.subject}`,
      [greeting, '', ...template.body.filter((line) => line !== null), '', 'Best regards,', `${company} HR team`].join('\n'),
      notes.length ? `Notes for you, not for the email:\n${bullets(notes)}` : null,
      'No pay figures are written into this draft. Nothing is sent automatically — review, edit, then send it yourself.',
    ]),
    sources: [
      employee ? source('employee', employee.id, employee.fullName) : null,
      run ? source('report', run.id, `Payroll run ${month}`) : source('dataset', 'payroll', `Payroll for ${month}`),
    ].filter(Boolean),
    confidence: 0.7,
    limitation:
      'A template filled from the payroll record. It does not know anything HR has said to the person or the company’s own wording — check the tone and the details before sending.',
    data: {
      kind,
      month,
      audience: employee ? 'person' : 'everyone',
      employeeId: employee ? employee.id : null,
      to,
      subject: template.subject,
      placeholders,
      decisionAllowed: false,
      finalizeAllowed: false,
    },
  };
}

module.exports = [
  {
    id: 'payroll-validation',
    module: 'payroll',
    label: 'Payroll Validation',
    purpose: 'Flags missing attendance, duplicates, pay outliers and unusual deductions',
    input: {
      payrollRunId: 'string — the run to validate (or give a month)',
      month: 'string — YYYY-MM',
    },
    prompt: (input) => `Validate payroll for ${input.payrollRunId || input.month}`,

    run({ input, db, settings, now }) {
      const today = now.toISOString().slice(0, 10);

      let month = input.month || monthKey(now);
      if (input.payrollRunId) {
        const run = db.get('payrollRuns').find((item) => item.id === input.payrollRunId);
        if (!run) throw fail(404, 'No payroll run found for the given id');
        month = run.month;
      }
      if (!MONTH.test(month)) throw fail(400, 'month must be YYYY-MM');
      if (month > today.slice(0, 7)) throw fail(400, `${month} has not started, so there is nothing to validate yet`);

      const saved = db.get('payslips');
      const run = db.get('payrollRuns').find((item) => item.month === month) || null;
      const employees = db.get('employees');
      const structures = db.get('salaryStructures');

      const result = calculateRun({
        month,
        employees,
        structures,
        attendance: db.get('attendance').filter((record) => record.date.startsWith(month)),
        leaveTypes: db.get('leaveTypes'),
        holidays: db.get('holidays'),
        settings,
        asOf: today,
      });

      // Payslips already saved for this month belong to a finalized run; they are not
      // "duplicates" of the calculation of that same run, so only a draft is compared.
      const analysis = analyzePayroll({
        result,
        employees,
        designations: db.get('designations'),
        structures,
        saved: run && run.status === 'finalized' ? saved.filter((slip) => slip.month !== month) : saved,
      });
      const { findings, bySeverity, blockingCount } = analysis;

      const counts = `${findings.length} finding(s): ${bySeverity.high} high, ${bySeverity.medium} medium, ${bySeverity.low} low.`;

      return {
        output: compose([
          `Payroll validation — ${month}: ${result.payslips.length} people checked, ${counts}`,
          findings.length
            ? `Findings\n${bullets(findings.slice(0, 40).map((item) => `[${item.severity}] ${item.message}`))}`
            : 'No findings in the checks that ran.',
          findings.length > 40 ? `… and ${findings.length - 40} more.` : null,
          blockingCount
            ? `${blockingCount} high or medium finding(s) should be resolved or acknowledged before the run is finalised.`
            : 'Nothing here needs to be acknowledged before finalising.',
          'This checks the data only. It does not calculate, approve or finalise any pay — payroll figures come from the payroll calculation and are finalised by HR.',
        ]),
        sources: [
          run ? source('report', run.id, `Payroll run ${month}`) : source('dataset', 'payroll', `Payroll calculation for ${month}`),
          source('dataset', 'attendance', `Attendance for ${month}`),
          source('dataset', 'salaryStructures', `Salary structures (${structures.filter((item) => item.isCurrent).length} current)`),
          source('dataset', 'payslips', `Payslips for ${previousMonth(month)}, to compare against`),
        ],
        confidence: confidenceFrom({ evidence: result.payslips.length / 5, max: 0.85, base: 0.6 }),
        limitation:
          'Threshold and completeness checks only. It cannot tell a correct unusual payment from a mistake, bank accounts are compared as they are masked in the records, and it does not recompute the payroll.',
        data: {
          month,
          findings,
          bySeverity,
          blockingCount,
          checkedCount: result.payslips.length,
          skippedCount: result.skipped.length,
          finalizeAllowed: false,
        },
      };
    },
  },
  {
    id: 'payroll-variance-explainer',
    module: 'payroll',
    label: 'Payroll Variance Explainer',
    purpose: 'Explains in plain language what moved the total between this month and the last, without amounts',
    input: {
      payrollRunId: 'string — the run to explain (or give a month)',
      month: 'string — YYYY-MM (default: the latest run)',
    },
    prompt: (input) => `Explain the payroll variance for ${input.payrollRunId || input.month || 'the latest run'}`,
    run: varianceExplainer,
  },
  {
    id: 'payroll-communication',
    module: 'payroll',
    label: 'Payroll Communication',
    purpose: 'Drafts payslip, delay, attendance, bank-detail and correction messages for HR to review and send',
    input: {
      kind: `string — ${COMMUNICATION_KINDS.join(' | ')}`,
      month: 'string — YYYY-MM (default: the latest run)',
      payrollRunId: 'string — or the run the message is about',
      employeeId: 'string — who it is for; leave out for a message to everyone (payslip-available, payroll-delay)',
      reason: 'string — the reason or the correction to state (optional)',
      expectedDate: 'string — payroll-delay: when pay is now expected, as it should be written (optional)',
    },
    prompt: (input) => `Draft a payroll ${input.kind} message${input.employeeId ? ` for ${input.employeeId}` : ' for everyone'}`,
    run: communicationDraft,
  },
];
