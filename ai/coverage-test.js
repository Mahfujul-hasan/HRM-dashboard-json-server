/**
 * The coverage sweep. Run: `node ai/coverage-test.js`.
 *
 * One row per everyday HR question, grouped by the 15 modules of the dashboard, each with the tool
 * or lookup that must answer it. What this pins: nothing falls through to "I could not work out
 * which data would answer that", every answer is well-formed (blocks that validate, a source, a
 * link to where it lives), nothing is written, and the numbers match what is in the records.
 *
 * When a module gains a question HR asks, add a row. A row that drifts to a different tool is
 * either a regression or a better route: change it here on purpose, not by accident.
 */
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const registry = require('./registry');
const { route } = require('./router');
const { validateBlocks } = require('./blocks');
const { openInPage } = require('./open-in-page');

const db = JSON.parse(fs.readFileSync(process.env.DB_FILE || path.join(__dirname, '..', 'db.json'), 'utf8'));
const view = { get: (name) => db[name] || [], byId: (name, id) => (db[name] || []).find((row) => row.id === id) || null };
const now = new Date();
const before = JSON.stringify(db);

const unique = (list, key) => list.find((item) => list.filter((other) => other[key] === item[key]).length === 1);
const person = unique(db.employees.filter((item) => item.status === 'active'), 'fullName');
const department = db.departments.find((item) => item.parentId === null);
const candidate = unique(db.candidates, 'fullName');
const job = db.jobs[0];
const training = db.trainings[0];
const survey = db.surveys[0];

/** [question, expected]; `expected` is a tool id, or `hr-data-query/<lookup>`. */
const MATRIX = {
  employees: [
    [`what is ${person.fullName}'s designation`, 'hr-data-query/employee-fact'],
    [`who is ${person.fullName}'s manager`, 'hr-data-query/employee-fact'],
    ['how many employees do we have', 'hr-data-query/headcount'],
    ['list inactive employees', 'hr-data-query/employee-list'],
    ['show employees without a manager', 'hr-data-query/employee-list'],
    [`who reports to ${person.fullName}`, 'hr-data-query/direct-reports'],
    ['list employees on probation', 'hr-data-query/probation'],
    [`show ${person.fullName}'s profile`, 'summarize-employee-profile'],
  ],
  departments: [
    [`who heads ${department.name}`, 'hr-data-query/department-head'],
    ['list all departments', 'hr-data-query/departments-overview'],
    ['which department is the biggest', 'hr-data-query/departments-overview'],
    [`show teams in ${department.name}`, 'hr-data-query/teams-in-department'],
    ['which designations exist', 'hr-data-query/designations-list'],
  ],
  recruitment: [
    ['how many candidates are in each stage', 'hr-data-query/pipeline-stages'],
    [`candidates for ${job.title}`, 'hr-data-query/candidate-list'],
    ['list shortlisted candidates', 'hr-data-query/candidate-list'],
    ['how many offers are pending', 'hr-data-query/candidate-list'],
    ['upcoming interviews this week', 'hr-data-query/interviews-upcoming'],
    [`show candidate ${candidate.fullName}`, 'hr-data-query/candidate-lookup'],
    ['which jobs have no candidates', 'hr-data-query/jobs-overview'],
    ['show open jobs', 'hr-data-query/open-jobs'],
  ],
  onboarding: [
    ['who is onboarding right now', 'hr-data-query/onboarding'],
    ['show overdue onboarding tasks', 'onboarding-overdue-followup'],
  ],
  attendance: [
    ['who is absent today', 'hr-data-query/attendance-today'],
    [`show ${person.fullName}'s attendance this month`, 'hr-data-query/attendance-person'],
    ['attendance rate last month', 'hr-data-query/attendance-rate'],
    ['who has missing check-outs', 'hr-data-query/attendance-exceptions'],
    ['show overtime this month', 'hr-data-query/attendance-exceptions'],
  ],
  leave: [
    ['who is on leave today', 'hr-data-query/on-leave'],
    ['show pending leave requests', 'hr-data-query/pending-leave'],
    ['upcoming holidays', 'hr-data-query/holidays-upcoming'],
    ['how many leave days were taken this year', 'hr-data-query/leave-taken'],
    ['leave calendar for next week', 'hr-data-query/leave-calendar'],
    ['which leave types exist', 'hr-data-query/leave-types-list'],
  ],
  payroll: [
    ['payroll total last month', 'hr-data-query/payroll-summary'],
    ['show the payroll runs', 'hr-data-query/payroll-runs'],
    ['which payroll run is still draft', 'hr-data-query/payroll-runs'],
    ['who has no salary structure', 'hr-data-query/no-salary-structure'],
    ['show payslips for last month', 'hr-data-query/payslips-month'],
  ],
  performance: [
    ['show the current appraisal cycle', 'hr-data-query/appraisal-cycles'],
    ['who has not completed their review', 'hr-data-query/reviews-pending'],
    ['show goals that are behind', 'hr-data-query/goals-behind'],
    ['average rating by department', 'hr-data-query/rating-by-department'],
  ],
  training: [
    ['show upcoming trainings', 'hr-data-query/trainings-upcoming'],
    ['who is enrolled in training', 'hr-data-query/training-enrollment'],
    [`enrollment for ${training.title}`, 'hr-data-query/training-enrollment'],
    ['training completion rate', 'training-feedback-summary'],
  ],
  documents: [
    ['which documents expire this month', 'document-expiry-assistant'],
    [`find the offer letter for ${person.fullName}`, 'search-documents'],
    ['how many documents do we have', 'hr-data-query/documents-count'],
    ['how many documents are missing for new joiners', 'hr-data-query/documents-missing'],
  ],
  announcements: [
    ['show published announcements', 'hr-data-query/announcements-list'],
    ['list draft announcements', 'hr-data-query/announcements-list'],
    ['which announcements expire soon', 'hr-data-query/announcements-list'],
    ['draft an announcement about the holiday', 'draft-announcement'],
  ],
  surveys: [
    ['show active surveys', 'hr-data-query/surveys-list'],
    [`how many responses did ${survey.title} get`, 'hr-data-query/surveys-list'],
    ['what are the main themes in exit interviews', 'analyze-exit-interview'],
  ],
  reports: [
    ['which reports are available', 'hr-data-query/report-catalog'],
    ['show the attrition report', 'hr-data-query/open-report'],
    ['explain the attendance report', 'report-explainer'],
  ],
  dashboard: [
    ['give me a daily summary', 'daily-workforce-summary'],
    ['show alerts', 'daily-workforce-summary'],
  ],
  audit: [
    ['who changed payroll recently', 'hr-data-query/audit-recent'],
    ['show recent audit entries', 'hr-data-query/audit-recent'],
    [`what changed on ${person.fullName}`, 'hr-data-query/audit-recent'],
    ['who approved the last leave', 'hr-data-query/audit-recent'],
  ],
  navigation: [
    ['open payroll', 'hr-data-query/open-page'],
    ['go to leave requests', 'hr-data-query/open-page'],
    [`open ${person.fullName}'s profile`, 'hr-data-query/open-page'],
    ['take me to the documents page', 'hr-data-query/open-page'],
  ],
};

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
  } catch (error) {
    console.error(`FAIL  ${name}\n      ${error.stack.split('\n').slice(0, 3).join('\n      ')}`);
    process.exitCode = 1;
  }
}

function ask(message) {
  const routed = route({ message, db: view, now, context: {}, extra: {} });
  const engine = registry.get(routed.toolId);
  const result = engine.run({ input: routed.input, db: view, settings: db.settings, now, tools: registry.list() });
  const handler = result.data && result.data.handler;
  return { routed, engine, result, got: handler ? `${routed.toolId}/${handler}` : routed.toolId };
}

for (const [module, rows] of Object.entries(MATRIX)) {
  for (const [message, expected] of rows) {
    check(`${module}: "${message}" -> ${expected}`, () => {
      const { engine, result, got } = ask(message);
      assert.equal(got, expected);
      assert.notEqual(result.data && result.data.handler, 'unmatched');

      // Well-formed: a source, an answer, blocks that validate, and somewhere to open it.
      assert.ok(Array.isArray(result.sources) && result.sources.length, 'no source');
      assert.ok(result.output.length > 0, 'no text');
      const blocks = result.blocks || [];
      assert.deepEqual(validateBlocks(blocks), []);
      const link = blocks.some((block) => block.type === 'navigate' || block.type === 'table' || block.type === 'list') || openInPage(engine, result);
      assert.ok(link, 'nothing to open it with');
    });
  }
}

check('every module of the dashboard has at least two questions here', () => {
  const modules = ['employees', 'departments', 'recruitment', 'onboarding', 'attendance', 'leave', 'payroll', 'performance', 'training', 'documents', 'announcements', 'surveys', 'reports', 'dashboard', 'audit'];
  for (const module of modules) assert.ok((MATRIX[module] || []).length >= 2, `${module} has too few questions`);
});

check('answering writes nothing', () => {
  assert.equal(JSON.stringify(db), before);
});

/* ----------------------------- the numbers are the records' ------------------- */

const num = (text) => Number(String(text).match(/\d[\d,]*/)[0].replace(/,/g, ''));
const tableOf = (result) => result.blocks.find((block) => block.type === 'table');

check('the pipeline counts add up to the candidates on file', () => {
  const { result } = ask('how many candidates are in each stage');
  const table = tableOf(result);
  const total = table.rows.reduce((sum, row) => sum + Number(row.cells[1]), 0);
  assert.equal(total, db.candidates.length);
  const shortlisted = table.rows.find((row) => row.cells[0] === 'Shortlisted');
  assert.equal(Number(shortlisted.cells[1]), db.candidates.filter((item) => item.stage === 'shortlisted').length);
});

check('the shortlisted list is exactly the shortlisted candidates', () => {
  const { result } = ask('list shortlisted candidates');
  assert.equal(num(result.output), db.candidates.filter((item) => item.stage === 'shortlisted').length);
  for (const row of tableOf(result).rows) assert.equal(row.cells[2], 'Shortlisted');
});

check('departments by headcount add up to the people who have not left', () => {
  const { result } = ask('list all departments');
  const table = tableOf(result);
  assert.equal(table.rows.reduce((sum, row) => sum + Number(row.cells[2]), 0), db.employees.filter((item) => item.status !== 'resigned').length);
});

check('the next holiday is the earliest one that has not passed, and none are in the past', () => {
  const { result } = ask('upcoming holidays');
  const today = now.toISOString().slice(0, 10);
  const rows = tableOf(result).rows;
  const first = db.holidays.filter((item) => item.date >= today).sort((a, b) => a.date.localeCompare(b.date))[0];
  assert.ok(result.output.includes(first.name));
  assert.equal(rows.length, Math.min(12, db.holidays.filter((item) => item.date >= today).length));
});

check('the attendance rate leaves leave days out and matches the records', () => {
  const { result } = ask('attendance rate last month');
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const from = new Date(Date.UTC(year, month - 1, 1)).toISOString().slice(0, 10);
  const to = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  const records = db.attendance.filter((item) => item.date >= from && item.date <= to && item.status !== 'leave');
  const attended = records.filter((item) => ['present', 'late', 'half-day', 'work-from-home', 'on-duty'].includes(item.status)).length;
  const rate = Math.round((attended / records.length) * 1000) / 10;
  assert.ok(result.output.includes(`${rate}%`), `${result.output} should say ${rate}%`);
});

check('payroll runs: the draft ones are exactly the draft ones', () => {
  const { result } = ask('which payroll run is still draft');
  const rows = tableOf(result).rows;
  assert.equal(rows.length, db.payrollRuns.filter((item) => item.status === 'draft').length);
  assert.ok(rows.every((row) => row.cells[1] === 'Draft'));
  assert.ok(rows.every((row) => row.ref && row.ref.kind === 'payroll-run'));
});

check('an average rating never exposes a group smaller than three', () => {
  const { result } = ask('average rating by department');
  const rows = tableOf(result).rows;
  assert.ok(rows.every((row) => Number(row.cells[2]) >= 3));
  assert.match(result.output, /fewer than 3/);
});

check('who reports to someone lists exactly their direct reports', () => {
  const manager = db.employees.find((item) => db.employees.some((other) => other.reportingManagerId === item.id) && db.employees.filter((x) => x.fullName === item.fullName).length === 1);
  const { result } = ask(`who reports to ${manager.fullName}`);
  const expected = db.employees.filter((item) => item.reportingManagerId === manager.id && item.status !== 'resigned').length;
  assert.equal(tableOf(result).rows.length, Math.min(15, expected));
  assert.equal(num(result.output), expected);
});

check('the audit answer shows the newest entries first and hides AI chatter unless asked', () => {
  const { result } = ask('show recent audit entries');
  const rows = tableOf(result).rows;
  assert.ok(rows.length > 0);
  assert.ok(rows.every((row) => !String(row.cells[2]).startsWith('ai.')));
  const ai = tableOf(ask('show recent AI audit entries').result).rows;
  assert.ok(ai.every((row) => String(row.cells[2]).startsWith('ai.')));
});

check('the report catalogue lists every report, and a cut table says how many there were', () => {
  const { listReports } = require('../reports');
  assert.equal(tableOf(ask('which reports are available').result).rows.length, listReports().length);

  const many = ask('list employees without a manager').result;
  const table = tableOf(many);
  if (table && num(many.output) > table.rows.length) assert.equal(table.total, num(many.output));
});

check('a name that is not in the records is not guessed', () => {
  const { got } = ask('what is Zzyzx Qwerty designation');
  assert.notEqual(got, 'hr-data-query/employee-fact');
});

check('the sensitive words stay with their own tools: nothing here approves, publishes or deletes', () => {
  const announcement = db.announcements[0];
  for (const message of ['approve the leave for ' + person.fullName, 'finalize payroll for 2026-10', `delete the ${announcement.title} announcement`]) {
    const { routed } = ask(message);
    assert.ok(['decide-leave', 'page-only-handoff', 'delete-announcement'].includes(routed.toolId), `${message} -> ${routed.toolId}`);
  }
});

console.log(`${passed} coverage checks passed`);
