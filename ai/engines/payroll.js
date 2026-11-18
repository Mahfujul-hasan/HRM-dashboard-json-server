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
const { calculateRun } = require('../../payroll-calc');
const { bullets, compose, confidenceFrom, monthKey, source } = require('../helpers');

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

const fail = (status, message) => Object.assign(new Error(message), { status });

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
];
