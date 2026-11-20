/**
 * Checks for the dashboard's daily summary engine. Run: `node ai/dashboard-ai-test.js`.
 *
 * A small hand-made company on 2026-11-20. What matters most: every count equals what the
 * dashboard cards show, the headline names only what is non-zero, thresholds decide the flags,
 * and the run only reads.
 */
const assert = require('node:assert/strict');
const registry = require('./registry');
const { buildDashboard } = require('../stats');

const engine = registry.get('daily-workforce-summary');
const NOW = new Date('2026-11-20T10:00:00Z');

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
  } catch (error) {
    console.error(`FAIL  ${name}\n      ${error.message}`);
    process.exitCode = 1;
  }
}

const person = (id, over = {}) => ({
  id,
  fullName: `Person ${id}`,
  departmentId: 'eng',
  designationId: 'dev',
  employmentType: 'full-time',
  locationId: 'hq',
  status: 'active',
  joiningDate: '2024-01-01',
  exit: null,
  ...over,
});

const base = () => ({
  departments: [
    { id: 'eng', name: 'Engineering', parentId: null },
    { id: 'ops', name: 'Operations', parentId: null },
  ],
  employees: [person('e1'), person('e2'), person('e3'), person('e4'), person('e5', { departmentId: 'ops' })],
  attendance: [
    { id: 'a1', employeeId: 'e1', date: '2026-11-19', status: 'present', lateMinutes: 0 },
    { id: 'a2', employeeId: 'e2', date: '2026-11-19', status: 'late', lateMinutes: 20 },
    { id: 'a3', employeeId: 'e3', date: '2026-11-19', status: 'present', lateMinutes: 0 },
  ],
  leaveRequests: [],
  onboardingTasks: [],
  performanceReviews: [],
  trainingEnrollments: [],
  documents: [],
  jobs: [],
  candidates: [],
  payrollRuns: [],
  payslips: [],
  salaryStructures: [],
  leaveTypes: [],
  holidays: [],
  designations: [],
  settings: {},
});

const make = (data) => ({
  get: (name) => JSON.parse(JSON.stringify(data[name] || [])),
  byId: (name, id) => (data[name] || []).find((row) => row.id === id) || null,
});
const run = (data, input = {}) =>
  engine.run({ input, db: make(data), settings: {}, now: NOW, helpers: {}, tools: [] });
const insightOf = (result, key) => result.data.insights.find((item) => item.key === key);

check('is registered under the dashboard module', () => {
  assert.equal(engine?.module, 'dashboard');
});

check('says nothing needs attention when nothing does', () => {
  const result = run(base());
  assert.match(result.output, /Nothing needs urgent attention today\./);
});

check('its counts equal the dashboard cards', () => {
  const data = base();
  data.leaveRequests = [
    { id: 'l1', employeeId: 'e1', status: 'approved', startDate: '2026-11-19', endDate: '2026-11-23', days: 3 },
  ];
  data.onboardingTasks = [
    { id: 't1', employeeId: 'e2', status: 'pending', dueDate: '2026-11-01' },
    { id: 't2', employeeId: 'e2', status: 'pending', dueDate: '2026-11-02' },
  ];
  const result = run(data);
  const stats = buildDashboard(data, {}, '2026-11-20');
  assert.equal(result.data.kpis.onLeaveToday, stats.kpis.onLeaveToday);
  assert.equal(result.data.kpis.overdueOnboardingTasks, stats.kpis.overdueOnboardingTasks);
  assert.equal(insightOf(result, 'onboarding').count, 2);
  assert.match(result.output, /1 employee is on leave today, and 2 onboarding tasks are overdue\./);
});

check('the headline names only what is non-zero and joins it as a sentence', () => {
  const data = base();
  data.documents = [
    { id: 'd1', employeeId: 'e1', title: 'Contract', category: 'contract', expiryDate: '2026-12-01' },
  ];
  const result = run(data);
  assert.match(result.output, /1 contract expires in the next 30 days\./);
  assert.doesNotMatch(result.output, /on leave today,/);
});

check('flags a gap when three people of one department would be off together', () => {
  const data = base();
  data.leaveRequests = [
    { id: 'l1', employeeId: 'e1', status: 'approved', startDate: '2026-12-01', endDate: '2026-12-03', days: 3 },
    { id: 'l2', employeeId: 'e2', status: 'approved', startDate: '2026-12-02', endDate: '2026-12-04', days: 3 },
    { id: 'l3', employeeId: 'e3', status: 'pending', startDate: '2026-12-02', endDate: '2026-12-02', days: 1 },
  ];
  const leave = insightOf(run(data), 'leave');
  assert.equal(leave.severity, 'medium');
  assert.equal(leave.conflicts.length, 1);
  assert.equal(leave.conflicts[0].department, 'Engineering');
  assert.equal(leave.conflicts[0].people, 3);
});

check('two people off together is not a gap, and other departments do not count', () => {
  const data = base();
  data.leaveRequests = [
    { id: 'l1', employeeId: 'e1', status: 'approved', startDate: '2026-12-01', endDate: '2026-12-03', days: 3 },
    { id: 'l3', employeeId: 'e3', status: 'pending', startDate: '2026-12-02', endDate: '2026-12-02', days: 1 },
    { id: 'l5', employeeId: 'e5', status: 'approved', startDate: '2026-12-02', endDate: '2026-12-02', days: 1 },
  ];
  assert.equal(insightOf(run(data), 'leave').conflicts.length, 0);
});

check('flags a high late share and people who are repeatedly late', () => {
  const data = base();
  data.attendance = [
    { id: 'a1', employeeId: 'e1', date: '2026-11-19', status: 'late', lateMinutes: 10 },
    { id: 'a2', employeeId: 'e1', date: '2026-11-18', status: 'late', lateMinutes: 10 },
    { id: 'a3', employeeId: 'e1', date: '2026-11-17', status: 'late', lateMinutes: 10 },
    { id: 'a4', employeeId: 'e2', date: '2026-11-19', status: 'present', lateMinutes: 0 },
  ];
  const attendance = insightOf(run(data), 'attendance');
  assert.equal(attendance.severity, 'medium');
  assert.match(attendance.text, /1 person was late 3\+ times/);
  assert.match(attendance.text, /at or above 15%/);
});

check('reports stalled candidates and open jobs nobody applied to', () => {
  const data = base();
  data.jobs = [
    { id: 'j1', status: 'open', openings: 2 },
    { id: 'j2', status: 'open', openings: 1 },
  ];
  data.candidates = [
    { id: 'c1', jobId: 'j1', stage: 'screened', updatedAt: '2026-10-01T00:00:00Z' },
    { id: 'c2', jobId: 'j1', stage: 'offer-sent', updatedAt: '2026-10-01T00:00:00Z' },
    { id: 'c3', jobId: 'j1', stage: 'new', updatedAt: '2026-11-18T00:00:00Z' },
  ];
  const pipeline = insightOf(run(data), 'pipeline');
  assert.equal(pipeline.severity, 'medium');
  assert.equal(pipeline.count, 2); // c1 stalled, j2 without applicants
  assert.match(pipeline.text, /1 offer out/);
  assert.match(pipeline.text, /1 candidate has had no movement/);
  assert.match(pipeline.text, /1 open job has no applicants/);
});

check('takes payroll data issues from the payroll check, without claiming gaps it did not find', () => {
  const payroll = insightOf(run(base()), 'payroll');
  // Nobody here has a salary structure, so the check has findings, but none is missing attendance.
  assert.equal(payroll.count, 0);
  assert.equal(payroll.severity, 'medium');
  assert.match(payroll.text, /0 payroll records are missing attendance data/);
});

check('a filter narrows the numbers and is reported back', () => {
  const result = run(base(), { departmentId: 'ops' });
  assert.deepEqual(result.data.filters, { departmentId: 'ops' });
  assert.equal(result.data.kpis.activeEmployees, 1);
  assert.match(result.output, /\(filtered\)/);
});

check('carries sources, a confidence below 1 and a limitation', () => {
  const result = run(base());
  assert.ok(result.sources.length >= 5);
  assert.ok(result.confidence > 0 && result.confidence < 1);
  assert.match(result.limitation, /fixed thresholds/);
  assert.match(result.limitation, /Confidential documents/);
});

check('only reads: the data is the same after a run', () => {
  const data = base();
  const before = JSON.stringify(data);
  run(data);
  assert.equal(JSON.stringify(data), before);
});

console.log(`${passed} checks passed`);
