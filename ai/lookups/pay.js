/**
 * Lookups for payroll: which runs exist and in what state, who has no pay set up, how many
 * payslips a month produced. Totals only; a person's salary is shown on their own record, behind
 * the page's audited reveal, never in a chat answer.
 */

const { B, label, looked, period, plural, sentenceAnswer, tableAnswer } = require('./kit');

const money = (value, currency = 'USD') =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 0 }).format(value || 0);

module.exports = [
  {
    // "show the payroll runs", "which payroll run is still draft"
    key: 'payroll-runs',
    patterns: [/\bpayroll runs?\b/i, /\bpay ?runs?\b/i, /\bwhich (payroll|month)\b.{0,25}\b(draft|finali[sz]ed|pending|open|locked)\b/i, /\bpayroll\b.{0,20}\b(draft|not finali[sz]ed|still open)\b/i],
    run({ db, message }) {
      const lower = message.toLowerCase();
      const status = /\bdraft|not finali[sz]ed|still open|pending\b/.test(lower) ? 'draft' : /\bfinali[sz]ed|locked|closed\b/.test(lower) ? 'finalized' : null;
      let runs = [...db.get('payrollRuns')].sort((a, b) => b.month.localeCompare(a.month));
      if (status) runs = runs.filter((item) => item.status === status);
      const draft = db.get('payrollRuns').filter((item) => item.status === 'draft');
      const text = runs.length
        ? status
          ? `${plural(runs.length, 'payroll run')} ${status === 'draft' ? 'still in draft' : 'finalized'}.`
          : `${plural(db.get('payrollRuns').length, 'payroll run')} on file; ${draft.length ? `${draft.map((item) => item.month).join(', ')} ${draft.length === 1 ? 'is' : 'are'} still in draft` : 'all are finalized'}.`
        : `No ${status || ''} payroll runs.`.replace('  ', ' ');
      return tableAnswer({
        text,
        title: 'Payroll runs',
        columns: [{ label: 'Month' }, { label: 'Status' }, { label: 'People', align: 'right' }, { label: 'Net pay', align: 'right' }],
        rows: runs.map((item) => ({ cells: [item.month, label(item.status), item.employeeCount, money(item.totalNet, item.currency)], ref: B.ref.payrollRun(item.month) })),
        ref: B.ref.page('payroll'),
        linkLabel: 'Open Payroll',
        sources: [looked('payrollRuns', `${db.get('payrollRuns').length} payroll runs`)],
        data: { count: runs.length, status },
      });
    },
  },

  {
    // "who has no salary structure", "employees without pay set up"
    key: 'no-salary-structure',
    patterns: [/\b(no|without|missing|lacking)\b.{0,12}\bsalary (structure|setup|set-up|details)\b/i, /\bsalary (structure|setup)\b.{0,20}\b(missing|not set|none)\b/i, /\bnot set up for (pay|payroll)\b/i],
    run({ db }) {
      const withPay = new Set(db.get('salaryStructures').filter((item) => item.isCurrent).map((item) => item.employeeId));
      const rows = db.get('employees').filter((item) => item.status !== 'resigned' && !withPay.has(item.id));
      return tableAnswer({
        text: rows.length ? `${plural(rows.length, 'current employee')} ${rows.length === 1 ? 'has' : 'have'} no salary structure, so payroll would skip ${rows.length === 1 ? 'them' : 'them'}.` : 'Every current employee has a salary structure.',
        title: 'No salary structure',
        columns: [{ label: 'Employee' }, { label: 'Joined' }],
        rows: rows.map((item) => ({ cells: [item.fullName, item.joiningDate], ref: B.ref.employee(item.id) })),
        ref: B.ref.page('payroll'),
        linkLabel: 'Open Payroll',
        sources: [looked('salaryStructures', `${withPay.size} current structures`)],
        data: { count: rows.length },
      });
    },
  },

  {
    // "how many payslips for last month", "payslips for 2026-10"
    key: 'payslips-month',
    patterns: [/\bpayslips?\b/i],
    run({ db, message, now }) {
      if (/\b(email|mail|message|notice|draft|write|download|pdf)\b/i.test(message)) return null;
      const range = period(message, now, 'last month');
      const month = range.from.slice(0, 7);
      const slips = db.get('payslips').filter((item) => item.month === month);
      if (!slips.length) {
        return sentenceAnswer({
          text: `No payslips have been generated for ${month}.`,
          ref: B.ref.payrollRun(month),
          linkLabel: `Open the ${month} payroll`,
          sources: [looked('payslips', month)],
          data: { month, count: 0 },
        });
      }
      const paid = slips.filter((item) => item.paymentStatus === 'paid').length;
      return sentenceAnswer({
        text: `${plural(slips.length, 'payslip')} were generated for ${month}; ${paid} marked paid.`,
        stats: [
          { label: 'Payslips', value: slips.length, hint: month },
          { label: 'Paid', value: paid },
          { label: 'Net pay', value: money(slips.reduce((sum, item) => sum + (item.net || 0), 0), slips[0].currency) },
        ],
        ref: B.ref.payrollRun(month),
        linkLabel: `Open the ${month} payroll`,
        sources: [looked('payslips', `${slips.length} payslips, ${month}`)],
        data: { month, count: slips.length, paid },
      });
    },
  },
];
