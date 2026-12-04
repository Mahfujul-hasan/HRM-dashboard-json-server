/**
 * Pay reports (requirements §5.15): payroll summary and salary revisions.
 *
 * These carry salary figures, so the notes say so. Exporting one is audited like any other report
 * export, and no AI tool ever receives these figures.
 */

const {
  average,
  monthOf,
  monthsBetween,
  nameMap,
  periodOf,
  percent,
  result,
  round,
  rows,
  scopePeople,
} = require('./common');

const PAY_FILTERS = ['dateRange', 'department', 'designation', 'employmentType', 'location'];
const CONFIDENTIAL = 'Confidential: this report contains salary figures. Exporting it is recorded in the audit log.';

const money = (value) => Math.round(value);
const sum = (list, key) => list.reduce((total, item) => total + (Number(item[key]) || 0), 0);

/* ------------------------------ payroll summary ----------------------------- */

const payrollSummary = {
  id: 'payroll-summary',
  title: 'Payroll summary',
  description: 'Gross pay, deductions and net pay for each month, with the status of its run.',
  category: 'pay',
  filters: PAY_FILTERS,

  run({ state, filters, asOf }) {
    const period = periodOf(filters, asOf, 12);
    const people = scopePeople(state, filters, { ignoreStatus: true });
    const ids = new Set(people.map((person) => person.id));
    const everyone = !filters.departmentId && !filters.designationId && !filters.employmentType && !filters.locationId;
    const runs = new Map(rows(state.payrollRuns).map((run) => [run.month, run]));

    const data = [];
    for (const month of monthsBetween(monthOf(period.from), monthOf(period.to))) {
      const run = runs.get(month);
      const slips = rows(state.payslips).filter((slip) => slip.month === month && ids.has(slip.employeeId));

      if (slips.length) {
        data.push({
          month,
          status: run ? run.status : 'paid',
          employees: slips.length,
          gross: money(sum(slips, 'gross')),
          overtime: money(sum(slips, 'overtimeAmount')),
          deductions: money(sum(slips, 'deductionsTotal')),
          net: money(sum(slips, 'net')),
        });
      } else if (run && everyone) {
        // A run still being prepared has no payslips yet: show what the calculation totals to.
        data.push({
          month,
          status: run.status,
          employees: run.employeeCount,
          gross: money(run.totalGross),
          overtime: null,
          deductions: money(run.totalDeductions),
          net: money(run.totalNet),
        });
      }
    }

    return result({
      columns: [
        { key: 'month', label: 'Month', type: 'month' },
        { key: 'status', label: 'Run status', type: 'text' },
        { key: 'employees', label: 'Employees', type: 'number' },
        { key: 'gross', label: 'Gross pay', type: 'currency' },
        { key: 'overtime', label: 'of which overtime', type: 'currency' },
        { key: 'deductions', label: 'Deductions', type: 'currency' },
        { key: 'net', label: 'Net pay', type: 'currency' },
      ],
      rows: data,
      summary: [
        { label: 'Months', value: data.length },
        { label: 'Gross pay', value: money(sum(data, 'gross')).toLocaleString('en-US') },
        { label: 'Deductions', value: money(sum(data, 'deductions')).toLocaleString('en-US') },
        { label: 'Net pay', value: money(sum(data, 'net')).toLocaleString('en-US') },
      ],
      chart: { type: 'line', label: 'Net pay per month', data: data.map((row) => ({ label: row.month, value: row.net })) },
      notes: [
        CONFIDENTIAL,
        'A month whose run is still a draft shows the run\'s calculated totals, which can change before it is finalized.',
        'Months with no payroll run and no payslips are left out.',
      ],
    });
  },
};

/* ------------------------------ salary revisions ---------------------------- */

const salaryRevision = {
  id: 'salary-revision',
  title: 'Salary revisions',
  description: 'Changes to monthly gross pay in the period: from, to, by how much and why.',
  category: 'pay',
  filters: PAY_FILTERS,

  run({ state, filters, asOf }) {
    const period = periodOf(filters, asOf, 12);
    const people = scopePeople(state, filters, { ignoreStatus: true });
    const personById = new Map(people.map((person) => [person.id, person]));
    const departments = nameMap(state.departments);
    const structures = new Map(rows(state.salaryStructures).map((structure) => [structure.id, structure]));

    const data = rows(state.salaryStructures)
      .filter(
        (structure) =>
          structure.previousStructureId &&
          structures.has(structure.previousStructureId) &&
          personById.has(structure.employeeId) &&
          structure.effectiveFrom >= period.from &&
          structure.effectiveFrom <= period.to,
      )
      .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom) || a.id.localeCompare(b.id))
      .map((structure) => {
        const before = structures.get(structure.previousStructureId);
        const person = personById.get(structure.employeeId);
        return {
          employee: person.fullName,
          department: departments.get(person.departmentId) || null,
          effective: structure.effectiveFrom,
          reason: structure.revisionReason || null,
          before: money(before.monthlyGross),
          after: money(structure.monthlyGross),
          change: money(structure.monthlyGross - before.monthlyGross),
          changePercent: before.monthlyGross ? round(percent(structure.monthlyGross - before.monthlyGross, before.monthlyGross), 1) : null,
        };
      });

    const byReason = new Map();
    for (const row of data) byReason.set(row.reason || 'Not recorded', (byReason.get(row.reason || 'Not recorded') || 0) + 1);

    return result({
      columns: [
        { key: 'employee', label: 'Employee', type: 'text' },
        { key: 'department', label: 'Department', type: 'text' },
        { key: 'effective', label: 'Effective from', type: 'date' },
        { key: 'reason', label: 'Reason', type: 'text' },
        { key: 'before', label: 'Monthly gross before', type: 'currency' },
        { key: 'after', label: 'Monthly gross after', type: 'currency' },
        { key: 'change', label: 'Change', type: 'currency' },
        { key: 'changePercent', label: 'Change', type: 'percent' },
      ],
      rows: data,
      summary: [
        { label: 'Revisions', value: data.length },
        { label: 'People', value: new Set(data.map((row) => row.employee)).size },
        { label: 'Average change', value: `${round(average(data.map((row) => row.changePercent || 0)), 1)}%` },
        { label: 'Added to monthly gross', value: money(sum(data, 'change')).toLocaleString('en-US') },
      ],
      chart: { type: 'bar', label: 'Revisions by reason', data: [...byReason].sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label, value })) },
      notes: [CONFIDENTIAL, 'Only changes made by revising an earlier salary structure are listed; a first structure is not a revision.'],
    });
  },
};

module.exports = [payrollSummary, salaryRevision];
