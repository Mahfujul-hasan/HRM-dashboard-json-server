/**
 * Checks for the onboarding AI tools. Run: `node ai/onboarding-ai-test.js`.
 *
 * Pins what the document checklist counts as received or missing, how overdue tasks are grouped
 * and escalated, what the welcome email says and does not make up — and that none of them
 * writes anything or contacts anyone.
 */
const assert = require('node:assert/strict');
const registry = require('./registry');
const helpers = require('./helpers');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
  } catch (error) {
    console.error(`FAIL  ${name}\n      ${error.message}`);
    process.exitCode = 1;
  }
}

const data = {
  employees: [
    { id: 'e1', fullName: 'Ada Lovelace', employmentType: 'full-time', experienceYears: 5, joiningDate: '2026-11-02', reportingManagerId: 'e9', designationId: 'des1' },
    { id: 'e2', fullName: 'Bo Contract', employmentType: 'contract', experienceYears: 3, joiningDate: '2026-11-02', reportingManagerId: null },
    { id: 'e3', fullName: 'Cy Intern', employmentType: 'intern', experienceYears: 0, joiningDate: '2026-11-02', reportingManagerId: null },
    { id: 'e9', fullName: 'Grace Hopper', employmentType: 'full-time', experienceYears: 12, joiningDate: '2020-01-01' },
    { id: 'e8', fullName: 'Alan Turing', employmentType: 'full-time', experienceYears: 9, joiningDate: '2019-01-01' },
  ],
  designations: [{ id: 'des1', title: 'Software Engineer' }],
  documents: [
    { id: 'd1', employeeId: 'e1', category: 'id-proof', archived: false },
    { id: 'd2', employeeId: 'e1', category: 'nda', archived: false },
    { id: 'd3', employeeId: 'e1', category: 'tax-form', archived: true },
    { id: 'd4', employeeId: 'e2', category: 'appointment-letter', archived: false },
  ],
  onboarding: [
    { id: 'o1', employeeId: 'e1', status: 'in-progress', startDate: '2026-11-02', orientationDate: '2026-11-02', orientationNotes: 'Meet at reception, bring your passport', buddyEmployeeId: 'e8' },
    { id: 'o2', employeeId: 'e2', status: 'in-progress', startDate: '2026-12-20', orientationDate: null, orientationNotes: '', buddyEmployeeId: null },
    { id: 'o3', employeeId: 'e3', status: 'completed', startDate: '2026-10-01' },
  ],
  onboardingTasks: [
    { id: 't1', onboardingId: 'o1', title: 'Issue laptop', category: 'asset', ownerRole: 'IT', ownerEmployeeId: null, dueDate: '2026-11-02', status: 'pending' },
    { id: 't2', onboardingId: 'o1', title: 'Sign NDA', category: 'compliance', ownerRole: 'HR', ownerEmployeeId: 'e8', dueDate: '2026-11-13', status: 'in-progress' },
    { id: 't3', onboardingId: 'o1', title: 'Collect certificates', category: 'documentation', ownerRole: 'HR', ownerEmployeeId: 'e8', dueDate: '2026-11-16', status: 'pending' },
    { id: 't4', onboardingId: 'o1', title: 'Done already', category: 'documentation', ownerRole: 'HR', ownerEmployeeId: null, dueDate: '2026-11-01', status: 'completed' },
    { id: 't5', onboardingId: 'o1', title: 'Not due yet', category: 'review', ownerRole: 'Manager', ownerEmployeeId: null, dueDate: '2026-11-30', status: 'pending' },
    { id: 't6', onboardingId: 'o3', title: 'Old task', category: 'review', ownerRole: 'HR', ownerEmployeeId: null, dueDate: '2026-10-05', status: 'pending' },
  ],
};
const db = {
  get: (name) => JSON.parse(JSON.stringify(data[name] || [])),
  byId: (name, id) => JSON.parse(JSON.stringify((data[name] || []).find((item) => item.id === id) || null)),
};
const settings = { company: { name: 'Northwind' } };
const now = new Date('2026-11-18T08:00:00Z');
const run = (toolId, input) => registry.get(toolId).run({ input, db, settings, now, helpers, tools: [] });

/* ------------------------------ documents ------------------------------ */

test('lists what is received and what is missing from the employee’s filed documents', () => {
  const result = run('onboarding-document-checklist', { employeeId: 'e1' });
  const byCategory = Object.fromEntries(result.data.items.map((item) => [item.category, item]));
  assert.equal(byCategory['id-proof'].status, 'received');
  assert.equal(byCategory['id-proof'].documentId, 'd1');
  assert.equal(byCategory.nda.status, 'received');
  assert.equal(byCategory['education-certificate'].status, 'missing');
  assert.match(result.output, /Still needed/);
});

test('does not count an archived document as received', () => {
  const result = run('onboarding-document-checklist', { employeeId: 'e1' });
  assert.equal(result.data.items.find((item) => item.category === 'tax-form').status, 'missing');
});

test('asks a contractor for a contract and an intern for an agreement, not an appointment letter', () => {
  const contractor = run('onboarding-document-checklist', { employeeId: 'e2' }).data.items.map((item) => item.category);
  assert.ok(contractor.includes('contract') && !contractor.includes('appointment-letter'));
  const intern = run('onboarding-document-checklist', { employeeId: 'e3' });
  assert.ok(intern.data.items.some((item) => /internship agreement/.test(item.label)));
});

test('asks for proof of past work from an experienced hire but not an intern', () => {
  assert.ok(run('onboarding-document-checklist', { employeeId: 'e1' }).data.items.some((item) => item.category === 'experience-letter'));
  assert.ok(!run('onboarding-document-checklist', { employeeId: 'e3' }).data.items.some((item) => item.category === 'experience-letter'));
});

test('counts the missing documents and says what it does not know', () => {
  const result = run('onboarding-document-checklist', { employeeId: 'e1' });
  assert.equal(result.data.missingCount, result.data.items.filter((item) => item.status === 'missing').length);
  assert.ok(result.limitation);
  assert.ok(result.sources.length >= 2);
  assert.equal(result.data.decisionAllowed, false);
});

test('refuses an unknown employee', () => {
  assert.throws(() => run('onboarding-document-checklist', { employeeId: 'nope' }), /employeeId is required/);
});

/* ------------------------------ overdue ------------------------------ */

test('finds only unfinished tasks that are past due, on records still open', () => {
  const result = run('onboarding-overdue-followup', {});
  const ids = result.data.items.map((item) => item.taskId).sort();
  assert.deepEqual(ids, ['t1', 't2', 't3']);
});

test('counts days late and escalates the longer a task has been overdue', () => {
  const items = Object.fromEntries(run('onboarding-overdue-followup', {}).data.items.map((item) => [item.taskId, item]));
  assert.equal(items.t1.daysLate, 16);
  assert.match(items.t1.action, /Escalate to their manager/);
  assert.equal(items.t2.daysLate, 5);
  assert.match(items.t2.action, /what is blocking it/);
  assert.equal(items.t3.daysLate, 2);
  assert.match(items.t3.action, /^Send a reminder\./);
});

test('says the new hire is held up when equipment or access they need is overdue after they started', () => {
  const items = Object.fromEntries(run('onboarding-overdue-followup', {}).data.items.map((item) => [item.taskId, item]));
  assert.match(items.t1.action, /cannot work properly/);
  assert.ok(!/cannot work properly/.test(items.t3.action));
});

test('names the owner, falling back to the team, and puts the longest overdue first', () => {
  const { items } = run('onboarding-overdue-followup', {}).data;
  assert.equal(items[0].taskId, 't1');
  assert.equal(items[0].owner, 'IT');
  assert.equal(items.find((item) => item.taskId === 't2').owner, 'Alan Turing');
});

test('can be limited to one record or one new hire', () => {
  assert.equal(run('onboarding-overdue-followup', { onboardingId: 'o1' }).data.total, 3);
  assert.equal(run('onboarding-overdue-followup', { employeeId: 'e2' }).data.total, 0);
});

test('says so when nothing is overdue, and never changes a task', () => {
  const before = JSON.stringify(data);
  const none = run('onboarding-overdue-followup', { employeeId: 'e2' });
  assert.match(none.output, /No onboarding task is overdue/);
  run('onboarding-overdue-followup', {});
  assert.equal(JSON.stringify(data), before);
  assert.match(run('onboarding-overdue-followup', {}).output, /Nobody has been contacted/);
});

/* -------------------------------- welcome -------------------------------- */

test('a welcome email uses the first day, orientation notes, manager and buddy on record', () => {
  const result = run('draft-hr-email', { kind: 'welcome', employeeId: 'e1' });
  assert.match(result.output, /Subject: Welcome to Northwind, Ada!/);
  assert.match(result.output, /joining Northwind as Software Engineer/);
  assert.match(result.output, /Your first day is 2026-11-02/);
  assert.match(result.output, /Meet at reception, bring your passport/);
  assert.match(result.output, /Your manager: Grace Hopper/);
  assert.match(result.output, /Your buddy: Alan Turing/);
  assert.deepEqual(result.data.placeholders, []);
});

test('a welcome email leaves what it does not know as placeholders instead of inventing it', () => {
  const result = run('draft-hr-email', { kind: 'welcome', employeeId: 'e2' });
  assert.ok(result.data.placeholders.length >= 3, JSON.stringify(result.data.placeholders));
  assert.ok(result.data.placeholders.includes('[manager — HR to confirm]'));
  assert.ok(result.data.placeholders.includes('[buddy — HR to confirm]'));
});

test('a welcome email is only a draft', () => {
  const result = run('draft-hr-email', { kind: 'welcome', employeeId: 'e1' });
  assert.match(result.output, /Nothing is sent automatically/);
  assert.equal(result.data.decisionAllowed, false);
});

if (!process.exitCode) console.log(`onboarding-ai: ${passed} checks passed`);
