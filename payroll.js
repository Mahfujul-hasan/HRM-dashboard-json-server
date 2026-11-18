/**
 * Payroll preview for the mock API.
 *
 *   GET /payroll/preview?month=YYYY-MM[&employeeId=emp_001]
 *
 * Calculates the month's pay from the salary structures, attendance, leave types, holidays and
 * settings, and returns it without writing anything. Finalizing a run (which writes payslips and
 * locks the month) is a separate step. The arithmetic is in `payroll-calc.js`.
 *
 * The response carries salaries. The mock API has no access control, so the dashboard writes the
 * audit entry for showing them; a real backend would check the caller's permission here.
 */

const { calculateRun } = require('./payroll-calc');

function createPayrollRoutes(router, options = {}) {
  const db = router.db;
  const today = options.today || (() => new Date().toISOString().slice(0, 10));

  return (req, res, next) => {
    if (req.method !== 'GET' || !/^\/payroll\/preview\/?$/.test(req.path)) return next();

    const { month, employeeId } = req.query;
    const current = today().slice(0, 7);

    if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      return res.status(400).json({ message: 'month must be YYYY-MM' });
    }
    if (month > current) {
      return res.status(400).json({ message: `${month} has not started, so there is nothing to calculate yet` });
    }

    const employees = db.get('employees').value() || [];
    const result = calculateRun({
      month,
      employees: employeeId ? employees.filter((employee) => employee.id === employeeId) : employees,
      structures: db.get('salaryStructures').value() || [],
      attendance: (db.get('attendance').value() || []).filter((record) => record.date.startsWith(month)),
      leaveTypes: db.get('leaveTypes').value() || [],
      holidays: db.get('holidays').value() || [],
      settings: db.get('settings').value() || {},
      asOf: today(),
    });

    if (employeeId && !employees.some((employee) => employee.id === employeeId)) {
      return res.status(404).json({ message: 'No such employee' });
    }
    return res.json(result);
  };
}

module.exports = { createPayrollRoutes };
