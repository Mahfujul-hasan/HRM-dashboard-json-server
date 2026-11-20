/**
 * Checks for the learning-path, training-feedback-summary and internal-mobility engines.
 * Run: `node ai/training-ai-test.js`.
 *
 * What matters most: they only read, they never choose or enrol anyone, and a thin result says so.
 */
const assert = require('node:assert/strict');
const registry = require('./registry');
const router = require('./router');

const NOW = new Date('2026-11-16T00:00:00Z');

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

function view(db) {
  return {
    get: (name) => db[name] || [],
    byId: (name, id) => (db[name] || []).find((row) => row.id === id) || null,
  };
}

function run(toolId, db, input) {
  return registry.get(toolId).run({ input, db: view(db), settings: {}, now: NOW, helpers: {}, tools: [] });
}

const des = (id, title, skills, minExperienceYears = 0) => ({
  id,
  title,
  requiredSkills: skills,
  minExperienceYears,
});
const emp = (id, name, designationId, skills, over = {}) => ({
  id,
  employeeId: id.toUpperCase(),
  fullName: name,
  firstName: name.split(' ')[0],
  lastName: name.split(' ')[1],
  status: 'active',
  designationId,
  departmentId: 'dep_1',
  experienceYears: 5,
  skills,
  ...over,
});
const trn = (id, title, skillsCovered, over = {}) => ({
  id,
  title,
  skillsCovered,
  departmentIds: [],
  startDate: '2026-12-01',
  endDate: '2026-12-02',
  durationHours: 8,
  cost: 100,
  mandatory: false,
  status: 'scheduled',
  mode: 'online',
  ...over,
});
const enr = (id, trainingId, employeeId, status, over = {}) => ({
  id,
  trainingId,
  employeeId,
  status,
  attendancePercent: 80,
  rating: null,
  feedback: '',
  certificateUrl: null,
  ...over,
});

const db = {
  designations: [
    des('des_dev', 'Developer', ['React', 'TypeScript', 'Testing']),
    des('des_lead', 'Tech Lead', ['React', 'TypeScript', 'Mentoring', 'Architecture'], 8),
  ],
  employees: [
    emp('emp_1', 'Ada Lovelace', 'des_dev', ['React']),
    emp('emp_2', 'Ben Carter', 'des_dev', ['React', 'TypeScript', 'Mentoring'], { experienceYears: 9 }),
    emp('emp_3', 'Cy Young', 'des_dev', ['React', 'TypeScript'], { status: 'resigned' }),
    emp('emp_4', 'Dee Park', 'des_lead', ['React', 'TypeScript', 'Mentoring', 'Architecture']),
    emp('emp_5', 'Eve Stone', 'des_dev', ['React']),
  ],
  trainings: [
    trn('trn_ts', 'Advanced TypeScript', ['TypeScript'], { startDate: '2026-11-20' }),
    trn('trn_test', 'Testing Basics', ['Testing'], { startDate: '2027-03-01' }),
    trn('trn_lead', 'Manager Essentials', ['Mentoring'], { mandatory: true, startDate: '2026-12-01' }),
    trn('trn_later', 'Leadership Intensive', ['Mentoring'], { startDate: '2026-12-28' }),
    trn('trn_off', 'Cancelled Course', ['Testing'], { status: 'cancelled' }),
    trn('trn_done', 'Old Course', ['TypeScript'], { status: 'completed' }),
  ],
  trainingEnrollments: [
    enr('e1', 'trn_done', 'emp_1', 'completed', {
      rating: 5,
      feedback: 'Great practical course, helpful trainer and clear exercises.',
      certificateUrl: 'x',
    }),
    enr('e2', 'trn_done', 'emp_2', 'completed', {
      rating: 3,
      feedback: 'Too much theory and the pace was slow.',
    }),
    enr('e3', 'trn_done', 'emp_3', 'dropped', { attendancePercent: 10 }),
    enr('e4', 'trn_done', 'emp_4', 'in-progress'),
  ],
  performanceReviews: [
    { id: 'r1', employeeId: 'emp_2', status: 'completed', rating: 5, ratedAt: '2026-07-01' },
    { id: 'r2', employeeId: 'emp_1', status: 'completed', rating: 2, ratedAt: '2026-07-01' },
  ],
  departments: [],
};

check('all three engines are registered under training', () => {
  for (const id of ['learning-path', 'training-feedback-summary', 'internal-mobility']) {
    assert.equal(registry.get(id)?.module, 'training', id);
  }
});

check('learning path orders mandatory first, then the most gaps closed, then soonest', () => {
  const result = run('learning-path', db, { employeeId: 'emp_5', targetDesignationId: 'des_lead' });
  const now = result.data.phases.find((phase) => phase.name === 'Now (next 30 days)');
  // Eve lacks TypeScript and Mentoring. Manager Essentials is mandatory, so it leads.
  assert.deepEqual(
    now.items.map((item) => item.title),
    ['Manager Essentials', 'Advanced TypeScript'],
  );
});

check('learning path puts programs into now / next / later by start date', () => {
  const result = run('learning-path', db, { employeeId: 'emp_5' });
  const placed = Object.fromEntries(
    result.data.phases.map((phase) => [phase.name, phase.items.map((item) => item.title)]),
  );
  // Eve lacks TypeScript and Testing, and the mandatory program applies to everyone.
  assert.deepEqual(placed['Now (next 30 days)'], ['Manager Essentials', 'Advanced TypeScript']);
  assert.deepEqual(placed['Later (after 90 days)'], ['Testing Basics']);
});

check('learning path skips cancelled and finished programs and ones already taken', () => {
  const titles = run('learning-path', db, { employeeId: 'emp_5' }).data.phases.flatMap((phase) =>
    phase.items.map((item) => item.title),
  );
  assert.ok(!titles.includes('Cancelled Course'));
  assert.ok(!titles.includes('Old Course'));
});

check('learning path says which skills no program covers, and enrols no one', () => {
  const result = run('learning-path', db, { employeeId: 'emp_5', targetDesignationId: 'des_lead' });
  assert.deepEqual(result.data.uncovered, ['Architecture']);
  assert.match(result.output, /No program covers: Architecture/);
  assert.match(result.output, /nothing is enrolled by it/);
});

check('learning path rejects an unknown employee', () => {
  assert.throws(() => run('learning-path', db, { employeeId: 'nope' }), /employeeId/);
});

check('feedback summary reports completion over those who stayed, ratings and certificates', () => {
  const result = run('training-feedback-summary', db, { trainingId: 'trn_done' });
  // 4 enrolments, 1 dropped: 2 of 3 who stayed have completed.
  assert.equal(result.data.completionRate, 67);
  assert.equal(result.data.averageRating, 4);
  assert.equal(result.data.dropped, 1);
  assert.equal(result.data.withoutCertificate, 1);
});

check('feedback summary reads sentiment from the comments', () => {
  const result = run('training-feedback-summary', db, { trainingId: 'trn_done' });
  assert.equal(result.data.sentiment.positive, 1);
  assert.match(result.output, /2 comment\(s\)/);
  assert.match(result.output, /read the comments themselves/);
});

check('feedback summary covers every program when none is named, and fails on no enrolments', () => {
  assert.equal(run('training-feedback-summary', db, {}).data.enrolments, 4);
  assert.throws(
    () => run('training-feedback-summary', db, { trainingId: 'trn_ts' }),
    /No enrolments/,
  );
});

check('internal mobility ranks by skill coverage and leaves out leavers and the current holders', () => {
  const result = run('internal-mobility', db, { designationId: 'des_lead' });
  const names = result.data.candidates.map((candidate) => candidate.name);
  assert.deepEqual(names, ['Ben Carter', 'Ada Lovelace', 'Eve Stone']);
  assert.ok(!names.includes('Cy Young'));
  assert.ok(!names.includes('Dee Park'));
});

check('internal mobility shows missing skills and experience shortfalls', () => {
  const result = run('internal-mobility', db, { designationId: 'des_lead' });
  const ben = result.data.candidates[0];
  assert.deepEqual(ben.missing, ['Architecture']);
  assert.equal(ben.experienceShort, 0);
  assert.equal(ben.lastRating, 5);
  assert.equal(result.data.candidates[1].experienceShort, 3);
});

check('internal mobility never selects anyone', () => {
  const result = run('internal-mobility', db, { designationId: 'des_lead' });
  assert.equal(result.data.selectionAllowed, false);
  assert.match(result.output, /nobody is selected by it/);
});

check('the chat routes each question to its engine', () => {
  const ctx = view(db);
  const route = (message) => router.route({ message, db: ctx, now: NOW });
  assert.equal(route('build a learning path for Ada Lovelace')?.toolId, 'learning-path');
  assert.equal(route('how did the training go, any feedback on the course trn_done')?.toolId, 'training-feedback-summary');
  assert.equal(route('who could fill the Tech Lead role from inside')?.toolId, 'internal-mobility');
  assert.equal(route('recommend training for Ada Lovelace')?.toolId, 'training-recommendation');
});

console.log(`${passed} training AI check(s) passed.`);
