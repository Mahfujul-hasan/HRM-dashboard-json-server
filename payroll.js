/**
 * Payroll routes for the mock API.
 *
 *   GET  /payroll/preview?month=YYYY-MM[&employeeId=emp_001]   the month's pay, calculated, nothing written
 *   POST /payroll/runs/:month/finalize   { acknowledged: ["code:employeeId", …], aiRunId? }   finalize and lock the month
 *
 * Finalizing recalculates the month, refuses unless every warning is acknowledged and the month is
 * over, then writes the payslips and the run together. A finalized run and its payslips are then
 * locked against edits (settings.payroll.lockAfterFinalize), except that a payslip can still be
 * marked paid. The arithmetic is in `payroll-calc.js`, the rules for finalizing in
 * `payroll-finalize.js`.
 *
 * Responses carry salaries. The mock API has no access control, so the dashboard writes the audit
 * entry for showing them; a real backend would check the caller's permission here.
 */

const crypto = require('crypto');
const { calculateRun } = require('./payroll-calc');
const { planFinalize, lockedAgainst } = require('./payroll-finalize');

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const newId = (prefix) => `${prefix}_${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;

function createPayrollRoutes(router, options = {}) {
  const db = router.db;
  const today = options.today || (() => new Date().toISOString().slice(0, 10));
  const idFor = options.newId || newId;
  const nowIso = options.now || (() => new Date().toISOString());

  function calculate(month, employeeId) {
    const employees = db.get('employees').value() || [];
    return calculateRun({
      month,
      employees: employeeId ? employees.filter((employee) => employee.id === employeeId) : employees,
      structures: db.get('salaryStructures').value() || [],
      attendance: (db.get('attendance').value() || []).filter((record) => record.date.startsWith(month)),
      leaveTypes: db.get('leaveTypes').value() || [],
      holidays: db.get('holidays').value() || [],
      settings: db.get('settings').value() || {},
      asOf: today(),
    });
  }

  const runOf = (month) => (db.get('payrollRuns').value() || []).find((item) => item.month === month) || null;

  /** Writes to a finalized run's records are refused while the company locks finalized payroll. */
  function lock(req, res) {
    if (!['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method)) return false;
    const [, collection, recordId] = req.path.split('/');
    if (collection !== 'payslips' && collection !== 'payrollRuns') return false;

    let run = null;
    if (collection === 'payrollRuns') {
      run = (db.get('payrollRuns').value() || []).find((item) => item.id === recordId) || null;
    } else if (recordId) {
      const slip = (db.get('payslips').value() || []).find((item) => item.id === recordId);
      run = slip ? (db.get('payrollRuns').value() || []).find((item) => item.id === slip.payrollRunId) || null : null;
    } else if (req.body && req.body.payrollRunId) {
      run = (db.get('payrollRuns').value() || []).find((item) => item.id === req.body.payrollRunId) || null;
    }

    const settings = db.get('settings').value() || {};
    const blocked = lockedAgainst({
      method: req.method,
      collection,
      body: req.body,
      run,
      lockAfterFinalize: settings.payroll && settings.payroll.lockAfterFinalize,
    });
    if (!blocked) return false;
    res.status(409).json({ message: `Payroll for ${run.month} is finalized and locked, so this cannot be changed.`, status: 409 });
    return true;
  }

  function finalize(req, res, month) {
    try {
      const result = calculate(month);
      const run = runOf(month);
      const now = nowIso();
      const userId = req.auditUser ? req.auditUser.id : null;

      // An AI validation of this month, if HR ran one, adds its high and medium findings to what
      // must be acknowledged. Only the id is read from the request; the findings are the stored ones.
      const aiRunId = req.body && req.body.aiRunId;
      const aiRun = aiRunId ? (db.get('aiRuns').value() || []).find((item) => item.id === aiRunId) || null : null;
      if (aiRunId && !aiRun) throw Object.assign(new Error('That AI result could not be found.'), { status: 400 });

      const plan = planFinalize({
        result,
        run,
        aiRun,
        acknowledged: req.body && req.body.acknowledged,
        today: today(),
        userId,
        now,
        newId: idFor,
      });

      /* Allowed: from here on, write. */
      const before = run ? JSON.parse(JSON.stringify(run)) : null;
      if (run) Object.assign(run, plan.run);
      else db.get('payrollRuns').push(plan.run).value();
      db.get('payslips').push(...plan.payslips).value();

      db.get('auditLogs')
        .push({
          id: idFor('aud'),
          action: 'payroll.finalize',
          entity: 'payrollRun',
          entityId: plan.run.id,
          entityLabel: month,
          userId,
          userEmail: req.auditUser ? req.auditUser.email : null,
          oldValue: before ? { status: before.status, totalNet: before.totalNet, employeeCount: before.employeeCount } : null,
          newValue: {
            status: 'finalized',
            totalGross: plan.run.totalGross,
            totalDeductions: plan.run.totalDeductions,
            totalNet: plan.run.totalNet,
            employeeCount: plan.run.employeeCount,
          },
          aiRunId: aiRun ? aiRun.id : null,
          details: { payslips: plan.payslips.length, acknowledgedWarnings: plan.acknowledged },
          ip: req.ip,
          userAgent: req.get ? req.get('user-agent') || null : null,
          createdAt: now,
        })
        .value();

      if (typeof req.scheduleDbWrite === 'function') req.scheduleDbWrite();
      else db.write();

      return res.json({ run: plan.run, payslips: plan.payslips.length });
    } catch (error) {
      const status = error.status || 500;
      const body = { message: error.message, status };
      if (error.unacknowledged) body.unacknowledged = error.unacknowledged;
      return res.status(status).json(body);
    }
  }

  return (req, res, next) => {
    if (lock(req, res)) return undefined;

    if (req.method === 'GET' && /^\/payroll\/preview\/?$/.test(req.path)) {
      const { month, employeeId } = req.query;

      if (typeof month !== 'string' || !MONTH.test(month)) {
        return res.status(400).json({ message: 'month must be YYYY-MM' });
      }
      if (month > today().slice(0, 7)) {
        return res.status(400).json({ message: `${month} has not started, so there is nothing to calculate yet` });
      }
      if (employeeId && !(db.get('employees').value() || []).some((employee) => employee.id === employeeId)) {
        return res.status(404).json({ message: 'No such employee' });
      }
      return res.json(calculate(month, employeeId));
    }

    const finalizing = /^\/payroll\/runs\/([^/]+)\/finalize\/?$/.exec(req.path);
    if (req.method === 'POST' && finalizing) {
      const month = decodeURIComponent(finalizing[1]);
      if (!MONTH.test(month)) return res.status(400).json({ message: 'month must be YYYY-MM' });
      return finalize(req, res, month);
    }

    return next();
  };
}

module.exports = { createPayrollRoutes };
