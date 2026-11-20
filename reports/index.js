/**
 * Report engine for the mock API (requirements §5.15).
 *
 *   GET /reports/definitions        the catalogue: id, title, description, category, filters offered
 *   GET /reports/:id?from=&to=&departmentId=&designationId=&status=&employmentType=&locationId=
 *                                   one report: columns, rows, summary figures and a chart
 *
 * Each definition is a pure function of the database state and the filters, so a real backend can
 * replace this file with queries and the dashboard, which only reads this shape, does not change.
 * Reports read; they never write. Exporting one is audited by the dashboard, not here, because the
 * server cannot tell a screen from a download.
 *
 * Local development only.
 */

const { isDate, readFilters, ymd } = require('./common');

const CATEGORIES = [
  { id: 'people', label: 'People' },
  { id: 'time', label: 'Time and leave' },
  { id: 'pay', label: 'Pay' },
  { id: 'talent', label: 'Talent' },
  { id: 'dates', label: 'Dates and documents' },
];

const FILES = ['./people', './time', './pay', './talent', './dates'];

const definitions = new Map();
for (const file of FILES) {
  for (const definition of require(file)) {
    if (definitions.has(definition.id)) throw new Error(`Duplicate report id: ${definition.id}`);
    definitions.set(definition.id, definition);
  }
}

const describe = ({ id, title, description, category, filters }) => ({ id, title, description, category, filters });

function listReports() {
  return [...definitions.values()].map(describe);
}

function runReport(id, state, filters, asOf) {
  const definition = definitions.get(id);
  if (!definition) return null;
  const output = definition.run({ state, filters, asOf });
  // Only the filters this report offers are echoed back, so the screen shows what was applied.
  const offered = new Set(definition.filters);
  const applied = {};
  for (const [key, value] of Object.entries(filters)) {
    const group = { from: 'dateRange', to: 'dateRange', departmentId: 'department', designationId: 'designation', status: 'status', employmentType: 'employmentType', locationId: 'location' }[key];
    if (value && offered.has(group)) applied[key] = value;
  }
  return { ...describe(definition), asOf, generatedAt: new Date().toISOString(), appliedFilters: applied, ...output };
}

function createReportRoutes(router, options = {}) {
  const db = router.db;
  const today = options.today || (() => ymd(Date.now()));

  return (req, res, next) => {
    if (req.method !== 'GET' || !req.path.startsWith('/reports/')) return next();
    const id = req.path.slice('/reports/'.length).replace(/\/$/, '');

    if (id === 'definitions') return res.json({ categories: CATEGORIES, reports: listReports() });

    const asOf = isDate(req.query.asOf) ? req.query.asOf : today();
    const report = runReport(id, db.getState(), readFilters(req.query), asOf);
    if (!report) return res.status(404).json({ message: `No report called "${id}"` });
    return res.json(report);
  };
}

module.exports = { CATEGORIES, createReportRoutes, listReports, runReport };
