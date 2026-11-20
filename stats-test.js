/**
 * Dashboard statistics checks. Run: node stats-test.js
 *
 * A small hand-made company on 2026-11-20 (a Friday), so every figure below can be checked by
 * counting the fixtures, not by re-running the function.
 */

const assert = require('assert');
const { buildDashboard, readFilters, createStatsRoutes } = require('./stats');

let passed = 0;
function check(name, fn) {
  try {
    fn();
  } catch (error) {
    console.error(`FAIL ${name}`);
    throw error;
  }
  passed += 1;
  console.log(`ok  ${name}`);
}

const AS_OF = '2026-11-20';

const person = (id, over = {}) => ({
  id,
  fullName: `Person ${id}`,
  departmentId: 'eng',
  teamId: null,
  designationId: 'dev',
  employmentType: 'full-time',
  locationId: 'hq',
  status: 'active',
  joiningDate: '2024-01-01',
  probationEndDate: null,
  exit: null,
  ...over,
});

const state = () => ({
  departments: [
    { id: 'eng', name: 'Engineering', parentId: null },
    { id: 'eng-web', name: 'Web', parentId: 'eng' },
    { id: 'ops', name: 'Operations', parentId: null },
  ],
  employees: [
    person('e1'),
    person('e2', { departmentId: 'eng-web', joiningDate: '2026-11-03' }), // hired this month, in a sub-team
    person('e3', { departmentId: 'ops', employmentType: 'contract', locationId: 'remote' }),
    person('e4', { status: 'probation', probationEndDate: '2026-12-05', joiningDate: '2026-06-05' }),
    person('e5', { status: 'probation', probationEndDate: '2027-03-01' }), // too far away
    person('e6', {
      status: 'resigned',
      departmentId: 'ops',
      exit: { lastWorkingDate: '2026-11-10', reason: 'Better offer' },
    }),
    person('e7', {
      status: 'resigned',
      exit: { lastWorkingDate: '2025-06-01', reason: 'Relocation' }, // more than a year ago
    }),
  ],
  attendance: [
    // The 20th has no records yet: the 19th is the latest day with any.
    { id: 'a1', employeeId: 'e1', date: '2026-11-19', status: 'present', lateMinutes: 0 },
    { id: 'a2', employeeId: 'e2', date: '2026-11-19', status: 'late', lateMinutes: 25 },
    { id: 'a3', employeeId: 'e3', date: '2026-11-19', status: 'absent', lateMinutes: 0 },
    { id: 'a4', employeeId: 'e4', date: '2026-11-19', status: 'work-from-home', lateMinutes: 0 },
    { id: 'a5', employeeId: 'e6', date: '2026-11-19', status: 'present', lateMinutes: 0 }, // resigned
    { id: 'a6', employeeId: 'e1', date: '2026-11-18', status: 'present', lateMinutes: 0 },
    { id: 'a7', employeeId: 'e1', date: '2026-09-01', status: 'present', lateMinutes: 0 }, // outside 30 days
  ],
  leaveRequests: [
    { id: 'l1', employeeId: 'e1', status: 'approved', startDate: '2026-11-19', endDate: '2026-11-23', days: 3 },
    { id: 'l2', employeeId: 'e2', status: 'pending', startDate: '2026-12-01', endDate: '2026-12-02', days: 2 },
    { id: 'l3', employeeId: 'e3', status: 'approved', startDate: '2026-10-05', endDate: '2026-10-06', days: 2 },
    { id: 'l4', employeeId: 'e3', status: 'rejected', startDate: '2026-11-19', endDate: '2026-11-20', days: 2 },
  ],
  onboardingTasks: [
    { id: 't1', employeeId: 'e2', status: 'pending', dueDate: '2026-11-10' }, // overdue
    { id: 't2', employeeId: 'e2', status: 'in-progress', dueDate: '2026-12-10' },
    { id: 't3', employeeId: 'e2', status: 'completed', dueDate: '2026-11-05' },
  ],
  performanceReviews: [
    { id: 'r1', employeeId: 'e1', status: 'pending' },
    { id: 'r2', employeeId: 'e3', status: 'in-review' },
    { id: 'r3', employeeId: 'e4', status: 'completed' },
  ],
  trainingEnrollments: [
    { id: 'n1', employeeId: 'e1', status: 'completed' },
    { id: 'n2', employeeId: 'e2', status: 'completed' },
    { id: 'n3', employeeId: 'e3', status: 'in-progress' },
    { id: 'n4', employeeId: 'e4', status: 'dropped' }, // not counted either way
  ],
  documents: [
    { id: 'd1', employeeId: 'e1', title: 'Contract', category: 'contract', expiryDate: '2026-12-10' },
    { id: 'd2', employeeId: 'e2', title: 'Visa', category: 'work-authorization', expiryDate: '2026-11-25' },
    { id: 'd3', employeeId: 'e3', title: 'Old cert', category: 'certification', expiryDate: '2026-10-01' }, // expired
    { id: 'd4', employeeId: 'e1', title: 'Far', category: 'certification', expiryDate: '2027-06-01' },
    { id: 'd5', employeeId: 'e1', title: 'Archived', category: 'certification', expiryDate: '2026-11-22', archived: true },
    { id: 'd6', employeeId: null, title: 'Policy', category: 'policy', expiryDate: '2026-11-30' }, // company-wide
  ],
  jobs: [
    { id: 'j1', departmentId: 'eng', designationId: 'dev', employmentType: 'full-time', locationId: 'hq', status: 'open', openings: 2 },
    { id: 'j2', departmentId: 'ops', designationId: 'ops', employmentType: 'contract', locationId: 'remote', status: 'open', openings: 1 },
    { id: 'j3', departmentId: 'eng', designationId: 'dev', employmentType: 'full-time', locationId: 'hq', status: 'closed', openings: 1 },
  ],
  candidates: [
    { id: 'c1', jobId: 'j1', stage: 'new' },
    { id: 'c2', jobId: 'j1', stage: 'screened' },
    { id: 'c3', jobId: 'j1', stage: 'offer-sent' },
    { id: 'c4', jobId: 'j1', stage: 'rejected' },
    { id: 'c5', jobId: 'j3', stage: 'joined' },
    { id: 'c6', jobId: 'j2', stage: 'new' },
  ],
});

const run = (filters = {}) => buildDashboard(state(), filters, AS_OF);

/* ---------------------------------- people --------------------------------- */

check('active employees are those working, not those who left', () => {
  assert.strictEqual(run().kpis.activeEmployees, 5); // e1-e5; e6 and e7 resigned
});

check('new hires and exits default to this month', () => {
  const { kpis, period } = run();
  assert.strictEqual(kpis.newHires, 1); // e2
  assert.strictEqual(kpis.exits, 1); // e6; e7 left in 2025
  assert.deepStrictEqual(period, { from: '2026-11-01', to: AS_OF });
});

check('a date range moves hires and exits with it', () => {
  const { kpis } = run({ from: '2026-06-01', to: '2026-06-30' });
  assert.strictEqual(kpis.newHires, 1); // e4 joined 2026-06-05
  assert.strictEqual(kpis.exits, 0);
});

check('attrition is exits in the last year over headcount plus those exits', () => {
  // One exit in the last 365 days (e6): 1 / (5 working + 1) = 17%.
  assert.strictEqual(run().kpis.attritionRate, 17);
});

check('headcount by top-level department rolls sub-teams up', () => {
  const dist = run().charts.departmentDistribution;
  assert.deepStrictEqual(
    dist.map((item) => [item.name, item.count]),
    [
      ['Engineering', 4], // e1, e2 (Web), e4, e5
      ['Operations', 1],
    ],
  );
});

/* ---------------------------------- filters -------------------------------- */

check('a department filter includes the teams below it', () => {
  assert.strictEqual(run({ departmentId: 'eng' }).kpis.activeEmployees, 4);
  assert.strictEqual(run({ departmentId: 'eng-web' }).kpis.activeEmployees, 1);
  assert.strictEqual(run({ departmentId: 'ops' }).kpis.activeEmployees, 1);
});

check('filters combine', () => {
  assert.strictEqual(run({ departmentId: 'eng', employmentType: 'full-time' }).kpis.activeEmployees, 4);
  assert.strictEqual(run({ departmentId: 'ops', employmentType: 'full-time' }).kpis.activeEmployees, 0);
  assert.strictEqual(run({ locationId: 'remote' }).kpis.activeEmployees, 1);
  assert.strictEqual(run({ designationId: 'dev' }).kpis.activeEmployees, 5);
});

check('a status filter narrows the people counted', () => {
  assert.strictEqual(run({ status: 'probation' }).kpis.activeEmployees, 2);
  assert.strictEqual(run({ status: 'resigned' }).kpis.activeEmployees, 0);
  assert.strictEqual(run({ status: 'resigned' }).kpis.exits, 1);
});

check('a filter that matches nobody gives zeros, not an error', () => {
  const { kpis, charts } = run({ departmentId: 'nowhere' });
  assert.strictEqual(kpis.activeEmployees, 0);
  assert.strictEqual(kpis.trainingCompletionRate, 0);
  assert.strictEqual(kpis.attritionRate, 0);
  assert.deepStrictEqual(charts.departmentDistribution, []);
});

check('malformed filters are dropped, not guessed at', () => {
  const filters = readFilters({ from: 'yesterday', to: '2026-13-45', departmentId: '' });
  assert.strictEqual(filters.from, undefined);
  assert.strictEqual(filters.to, undefined);
  assert.strictEqual(filters.departmentId, undefined);
});

/* ------------------------------ leave and attendance ----------------------- */

check('on leave today counts approved leave covering the day, for working staff only', () => {
  assert.strictEqual(run().kpis.onLeaveToday, 1); // l1; l4 was rejected
});

check('present and late use the latest day with records, and say which', () => {
  const result = run();
  assert.strictEqual(result.attendanceDate, '2026-11-19');
  // e1 present, e2 late (still present), e4 working from home; e3 absent; resigned e6 not counted.
  assert.strictEqual(result.kpis.presentToday, 3);
  assert.strictEqual(result.kpis.lateToday, 1);
});

check('pending leave requests', () => {
  assert.strictEqual(run().kpis.pendingLeaveRequests, 1);
});

check('the attendance trend covers the last 30 days, oldest first', () => {
  const trend = run().charts.attendanceTrend;
  assert.deepStrictEqual(
    trend.map((day) => day.date),
    ['2026-11-18', '2026-11-19'],
  );
  assert.deepStrictEqual(trend[1], { date: '2026-11-19', present: 4, late: 1, absent: 1, leave: 0 });
});

check('the leave trend is the last six months of approved days', () => {
  const trend = run().charts.leaveTrend;
  assert.strictEqual(trend.length, 6);
  assert.strictEqual(trend[0].month, '2026-06');
  assert.strictEqual(trend[5].month, '2026-11');
  assert.deepStrictEqual(trend.find((item) => item.month === '2026-10'), { month: '2026-10', days: 2, requests: 1 });
  assert.deepStrictEqual(trend.find((item) => item.month === '2026-11'), { month: '2026-11', days: 3, requests: 1 });
});

/* -------------------------- onboarding, reviews, training ------------------ */

check('onboarding tasks still to do, and those overdue', () => {
  const { kpis } = run();
  assert.strictEqual(kpis.pendingOnboardingTasks, 2);
  assert.strictEqual(kpis.overdueOnboardingTasks, 1);
});

check('pending reviews are those not completed', () => {
  assert.strictEqual(run().kpis.pendingReviews, 2);
});

check('training completion ignores people who dropped out', () => {
  // 2 completed of 3 counted (the drop is excluded) = 67%.
  assert.strictEqual(run().kpis.trainingCompletionRate, 67);
});

/* ---------------------------------- dates ahead ---------------------------- */

check('only probation ending in the next 30 days is upcoming', () => {
  const result = run();
  assert.strictEqual(result.kpis.probationEnding, 1);
  assert.deepStrictEqual(result.upcoming.probationEnds, [{ employeeId: 'e4', name: 'Person e4', date: '2026-12-05' }]);
});

check('contracts are counted apart from other documents, and expired ones are not "expiring"', () => {
  const { kpis, upcoming } = run();
  assert.strictEqual(kpis.contractsExpiring, 1); // d1
  assert.strictEqual(kpis.documentsExpiring, 2); // d2 visa, d6 company policy
  assert.strictEqual(kpis.documentsExpired, 1); // d3; archived d5 is ignored
  assert.deepStrictEqual(upcoming.documentExpiries.map((item) => item.id), ['d2', 'd6']);
  assert.strictEqual(upcoming.documentExpiries[0].employeeName, 'Person e2');
});

check('a company-wide document stays when people are filtered, a person\'s does not', () => {
  const { kpis } = run({ departmentId: 'ops' });
  assert.strictEqual(kpis.contractsExpiring, 0); // e1's contract belongs to Engineering
  assert.strictEqual(kpis.documentsExpiring, 1); // only d6
});

/* ------------------------------------ hiring ------------------------------- */

check('open vacancies add up openings of open jobs', () => {
  const { kpis } = run();
  assert.strictEqual(kpis.openJobs, 2);
  assert.strictEqual(kpis.openVacancies, 3);
});

check('active candidates leave out rejected and joined', () => {
  assert.strictEqual(run().kpis.activeCandidates, 4); // c1, c2, c3, c6
});

check('the funnel counts who reached each stage', () => {
  const funnel = run().charts.recruitmentFunnel;
  const reached = Object.fromEntries(funnel.map((item) => [item.stage, item.reached]));
  assert.strictEqual(reached.new, 5); // every candidate who is not rejected
  assert.strictEqual(reached.screened, 3); // c2, c3, c5
  assert.strictEqual(reached['offer-sent'], 2); // c3, c5
  assert.strictEqual(reached.joined, 1);
  assert.strictEqual(funnel.find((item) => item.stage === 'new').count, 2);
});

check('hiring follows the filters on the jobs', () => {
  const { kpis } = run({ departmentId: 'ops' });
  assert.strictEqual(kpis.openJobs, 1);
  assert.strictEqual(kpis.activeCandidates, 1);
});

/* ------------------------------------- route ------------------------------- */

check('the route answers GET /stats/dashboard and passes everything else on', () => {
  const route = createStatsRoutes({ db: { getState: state } }, { today: () => AS_OF });

  let body = null;
  let passedOn = false;
  route({ method: 'GET', path: '/stats/dashboard', query: { departmentId: 'ops' } }, { json: (value) => (body = value) }, () => (passedOn = true));
  assert.strictEqual(passedOn, false);
  assert.strictEqual(body.kpis.activeEmployees, 1);
  assert.strictEqual(body.asOf, AS_OF);

  passedOn = false;
  route({ method: 'GET', path: '/employees', query: {} }, { json: () => assert.fail('not ours') }, () => (passedOn = true));
  assert.strictEqual(passedOn, true);
  passedOn = false;
  route({ method: 'POST', path: '/stats/dashboard', query: {} }, { json: () => assert.fail('not ours') }, () => (passedOn = true));
  assert.strictEqual(passedOn, true);
});

/* ------------------------- notification settings -------------------------- */

const withNotifications = (notifications) => buildDashboard({ ...state(), settings: { notifications } }, {}, AS_OF);

check('without settings every look-ahead is 30 days and both reminders are on', () => {
  const stats = run();
  assert.deepStrictEqual(stats.windows, { documents: 30, probation: 30, contracts: 30 });
  assert.deepStrictEqual(stats.reminders, { onboardingOverdue: true, pendingLeaveReminder: true });
});

check('each kind of date follows its own window from settings', () => {
  const stats = withNotifications({ documentExpiryDays: 4, probationEndDays: 14, contractExpiryDays: 30 });
  assert.deepStrictEqual(stats.windows, { documents: 4, probation: 14, contracts: 30 });
  assert.strictEqual(stats.kpis.probationEnding, 0); // e4 ends in 15 days
  assert.strictEqual(stats.kpis.contractsExpiring, 1); // d1 in 20 days
  assert.strictEqual(stats.kpis.documentsExpiring, 0); // the nearest other document is 5 days away
});

check('a longer window brings more in, and the upcoming lists agree with the counts', () => {
  const stats = withNotifications({ documentExpiryDays: 60, probationEndDays: 60, contractExpiryDays: 7 });
  assert.strictEqual(stats.kpis.probationEnding, stats.upcoming.probationEnds.length);
  assert.strictEqual(stats.kpis.contractsExpiring, 0); // d1 is 20 days away
  assert.strictEqual(stats.kpis.documentsExpiring, stats.upcoming.documentExpiries.length);
});

check('nonsense windows fall back to 30 days instead of hiding what is due', () => {
  const stats = withNotifications({ documentExpiryDays: 0, probationEndDays: -3, contractExpiryDays: 'soon' });
  assert.deepStrictEqual(stats.windows, { documents: 30, probation: 30, contracts: 30 });
});

check('a reminder is reported off only when it is explicitly switched off', () => {
  assert.deepStrictEqual(withNotifications({ onboardingOverdue: false }).reminders, {
    onboardingOverdue: false,
    pendingLeaveReminder: true,
  });
  assert.strictEqual(withNotifications({ pendingLeaveReminder: false }).reminders.pendingLeaveReminder, false);
});

console.log(`\n${passed} checks passed`);
