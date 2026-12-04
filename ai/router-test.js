/**
 * Routing checks for the assistant.
 *
 *   node ai/router-test.js
 *
 * Each case is a question an HR user would actually type, with the tool it should reach.
 * Routing is the part of the chat most likely to be wrong, so it is tested on its own,
 * without HTTP and without running the engines.
 */

const fs = require('fs');
const path = require('path');
const { route } = require('./router');

const DB_FILE = process.env.DB_FILE || path.join(__dirname, '..', 'db.json');
const db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
const now = new Date();

const view = {
  get: (name) => db[name] || [],
  byId: (name, id) => (db[name] || []).find((row) => row.id === id) || null,
};

const employee = db.employees.find((item) => item.status === 'active');
const candidate = db.candidates.find((item) => item.stage === 'shortlisted') || db.candidates[0];

const CASES = [
  // General data questions → the assistant engine.
  { message: 'how many employees do we have?', expect: 'hr-data-query' },
  { message: 'who is on leave today?', expect: 'hr-data-query' },
  { message: 'who was late yesterday?', expect: 'hr-data-query' },
  { message: 'show me the new joiners', expect: 'hr-data-query' },
  { message: 'what needs my approval?', expect: 'hr-data-query' },
  { message: 'any birthdays this month?', expect: 'hr-data-query' },
  { message: 'what can you do?', expect: 'hr-data-query' },
  { message: 'how many open positions are there?', expect: 'hr-data-query' },
  { message: 'whose probation is ending?', expect: 'hr-data-query' },
  { message: 'what is the payroll total?', expect: 'hr-data-query' },

  // Specialist tools.
  { message: 'what is the policy on carry forward of annual leave?', expect: 'ask-hr-policy' },
  { message: 'how many leave days am i entitled to?', expect: 'ask-hr-policy' },
  { message: `check leave conflicts for ${employee.fullName} from 2026-12-01 to 2026-12-05`, expect: 'leave-conflict-check' },
  { message: 'draft the approval email for leave request lvr_0003', expect: 'leave-decision-email' },
  { message: `write a rejection email for ${employee.fullName}'s leave request`, expect: 'leave-decision-email' },
  { message: 'prepare an email telling them the leave was cancelled for lvr_0010', expect: 'leave-decision-email' },
  { message: 'explain the leave trend this quarter', expect: 'leave-trend-explainer' },
  { message: 'why has leave gone up recently', expect: 'leave-trend-explainer' },
  { message: 'how is leave usage changing in engineering?', expect: 'leave-trend-explainer' },
  { message: 'how does the sandwich rule work?', expect: 'ask-hr-policy' },
  { message: 'how is leave accrued?', expect: 'ask-hr-policy' },
  { message: 'when does the leave year start?', expect: 'ask-hr-policy' },
  { message: 'what is the rule on half day leave?', expect: 'ask-hr-policy' },
  { message: 'validate the payroll before i finalise it', expect: 'payroll-validation' },
  { message: 'why did payroll go up in october?', expect: 'payroll-variance-explainer' },
  { message: 'explain the payroll variance against last month', expect: 'payroll-variance-explainer' },
  { message: 'what changed in payroll since last month', expect: 'payroll-variance-explainer' },
  { message: 'draft an email telling staff the payslips are ready', expect: 'payroll-communication' },
  { message: 'write a message about the payroll delay', expect: 'payroll-communication' },
  { message: `email ${employee.fullName} about their missing attendance before payroll`, expect: 'payroll-communication' },
  { message: `draft a payslip correction notice for ${employee.fullName}`, expect: 'payroll-communication' },
  { message: 'find attendance anomalies in the last 14 days', expect: 'attendance-insight' },
  { message: 'explain the attendance trend this month', expect: 'attendance-trend-explainer' },
  { message: 'why did attendance drop last month', expect: 'attendance-trend-explainer' },
  { message: 'is the attendance data ready for the report?', expect: 'attendance-data-check' },
  { message: `what is the match score for ${candidate.fullName}?`, expect: 'candidate-match-score' },
  { message: `summarise the cv of ${candidate.fullName}`, expect: 'analyze-candidate-cv' },
  { message: `suggest interview times for ${candidate.fullName}`, expect: 'suggest-interview-slots' },
  { message: 'when can we interview them next week?', expect: 'suggest-interview-slots' },
  { message: 'write a job description for a Software Engineer', expect: 'generate-job-description' },
  { message: 'what interview questions should i ask?', expect: 'generate-interview-questions' },
  { message: `draft a rejection email for ${candidate.fullName}`, expect: 'draft-hr-email' },
  { message: `create an onboarding plan for ${employee.fullName}`, expect: 'generate-onboarding-plan' },
  { message: `which onboarding documents are missing for ${employee.fullName}?`, expect: 'onboarding-document-checklist' },
  { message: 'which onboarding tasks are overdue?', expect: 'onboarding-overdue-followup' },
  { message: `draft a welcome email for ${employee.fullName}`, expect: 'draft-hr-email' },
  { message: `draft the performance review for ${employee.fullName}`, expect: 'performance-feedback-summary' },
  { message: `summarize the profile of ${employee.fullName}`, expect: 'summarize-employee-profile' },
  { message: `give me a profile summary for ${employee.fullName}`, expect: 'summarize-employee-profile' },
  { message: `what is the skill gap for ${employee.fullName}?`, expect: 'skill-gap-analyzer' },
  { message: `recommend training for ${employee.fullName}`, expect: 'training-recommendation' },
  { message: `build a learning path for ${employee.fullName}`, expect: 'learning-path' },
  { message: 'how did the training go? any feedback on the courses', expect: 'training-feedback-summary' },
  { message: 'draft an announcement about the office closing early on Friday', expect: 'draft-announcement' },
  { message: 'write a holiday notice for the team', expect: 'draft-announcement' },
  { message: 'give me the daily workforce summary', expect: 'daily-workforce-summary' },
  { message: 'what needs my attention today?', expect: 'daily-workforce-summary' },
  { message: 'summarize today', expect: 'daily-workforce-summary' },
  { message: `who could fill the ${db.designations[0].title} role from inside?`, expect: 'internal-mobility' },
  { message: 'what are people saying in the engagement survey?', expect: 'analyze-survey-feedback' },
  { message: 'why are people leaving?', expect: 'analyze-exit-interview' },
  { message: 'which documents are expiring this month?', expect: 'document-expiry-assistant' },
  { message: 'find contracts expiring next month', expect: 'search-documents' },
  { message: `show me ${employee.fullName} visas`, expect: 'search-documents' },
  { message: 'are there duplicate employee records?', expect: 'data-quality-checker' },
  { message: 'how many people will we need to hire next quarter?', expect: 'workforce-forecasting' },
  { message: 'why did attrition go up this quarter?', expect: 'report-explainer' },
  { message: 'explain the attendance report', expect: 'report-explainer' },

  // An intent whose entity is missing must step aside rather than fail.
  { message: 'what is the skill gap?', expect: 'hr-data-query', note: 'no employee named' },
  { message: 'give me a match score', expect: 'hr-data-query', note: 'no candidate named' },
];

const failures = [];

for (const testCase of CASES) {
  const result = route({ message: testCase.message, db: view, now, context: {}, extra: {} });
  const ok = result.toolId === testCase.expect;
  if (!ok) {
    failures.push(`"${testCase.message}" → ${result.toolId} (expected ${testCase.expect})`);
  }
  console.log(
    `  ${ok ? 'ok ' : 'FAIL'} ${testCase.message.slice(0, 58).padEnd(60)} → ${result.toolId}${testCase.note ? `  [${testCase.note}]` : ''}`,
  );
}

// Entity extraction and follow-up context.
const named = route({ message: `tell me about ${employee.fullName}`, db: view, now, context: {}, extra: {} });
if (named.entities.employeeId !== employee.id) {
  failures.push(`Name "${employee.fullName}" did not resolve to ${employee.id}`);
}

const followUp = route({
  message: 'what is the skill gap?',
  db: view,
  now,
  context: { employeeId: employee.id },
  extra: {},
});
if (followUp.toolId !== 'skill-gap-analyzer') {
  failures.push(`Follow-up with carried context went to ${followUp.toolId}, expected skill-gap-analyzer`);
}

// A name in the current message must replace whoever the thread was about.
const other = db.employees.find((item) => item.id !== employee.id && item.status === 'active' && item.lastName.length > 3);
const switched = route({
  message: `recommend training for ${other.fullName}`,
  db: view,
  now,
  context: { employeeId: employee.id },
  extra: {},
});
if (switched.entities.employeeId !== other.id) {
  failures.push(`Naming ${other.fullName} did not override the carried subject`);
}

// Carried context must not leak into a tool that was not asked about a person.
const wholeOrg = route({
  message: 'are there any duplicate records?',
  db: view,
  now,
  context: { employeeId: employee.id },
  extra: {},
});
if (wholeOrg.input.employeeId) {
  failures.push('Carried employee leaked into the organisation-wide data-quality check');
}

// A forward window must be read as a window, not ignored.
const forward = route({ message: 'which documents expire in the next 60 days?', db: view, now, context: {}, extra: {} });
if (forward.input.withinDays !== 60) {
  failures.push(`"next 60 days" produced withinDays ${forward.input.withinDays}, expected 60`);
}

// "Approve X's leave" puts a card in front of HR, who presses the button; asking whether to is a question
// and runs the conflict check, which only reports.
const approval = route({ message: `approve the leave for ${other.fullName}`, db: view, now, context: {}, extra: {} });
if (approval.toolId !== 'decide-leave') {
  failures.push(`Leave approval request went to ${approval.toolId}, expected decide-leave`);
}
const approvalQuestion = route({ message: `should I approve the leave for ${other.fullName}?`, db: view, now, context: {}, extra: {} });
if (approvalQuestion.toolId !== 'leave-conflict-check') {
  failures.push(`"Should I approve" went to ${approvalQuestion.toolId}, expected leave-conflict-check`);
}

// The kind of payroll message is read from the words, and a message to everyone names no one.
const delayNotice = route({ message: 'draft a message about the payroll delay', db: view, now, context: { employeeId: employee.id }, extra: {} });
if (delayNotice.input.kind !== 'payroll-delay') failures.push(`A delay message was read as ${delayNotice.input.kind}`);
if (delayNotice.input.employeeId) failures.push('A message to everyone inherited the carried employee');
const attendanceNotice = route({ message: `email ${employee.fullName} about their missing attendance before payroll`, db: view, now, context: {}, extra: {} });
if (attendanceNotice.input.kind !== 'attendance-query' || attendanceNotice.input.employeeId !== employee.id) {
  failures.push(`An attendance message was read as ${JSON.stringify(attendanceNotice.input)}`);
}

console.log('');
if (failures.length) {
  console.error(`${failures.length} routing failure(s):\n`);
  for (const failure of failures) console.error(`  ✗ ${failure}`);
  console.error('');
  process.exit(1);
}
console.log(`All ${CASES.length} routing case(s) passed, plus entity resolution and follow-up context.\n`);
