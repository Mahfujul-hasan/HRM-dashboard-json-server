/**
 * Checks for the sensitive operations. Run: `node ai/sensitive-test.js`.
 *
 * What matters: asking to approve leave, publish or delete puts a card in front of a person and
 * changes nothing; the leave card carries no recommendation, only which request; an unreviewed AI
 * announcement is never offered for publishing; finalizing payroll, salary changes, ratings and
 * candidate decisions are only ever pointed at their page; and a question about any of them is
 * still a question.
 */
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const A = require('./actions');
const registry = require('./registry');
const { route } = require('./router');

const db = JSON.parse(fs.readFileSync(process.env.DB_FILE || path.join(__dirname, '..', 'db.json'), 'utf8'));
const makeView = (data) => ({
  get: (name) => data[name] || [],
  byId: (name, id) => (data[name] || []).find((row) => row.id === id) || null,
});
const view = makeView(db);
const now = new Date();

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

const unique = (employee) => db.employees.filter((item) => item.fullName === employee.fullName).length === 1;
const pending = db.leaveRequests.find((item) => item.status === 'pending' && unique(db.employees.find((e) => e.id === item.employeeId)));
const decided = db.leaveRequests.find((item) => item.status === 'approved' && unique(db.employees.find((e) => e.id === item.employeeId)));
const person = db.employees.find((item) => item.id === pending.employeeId);
const decidedPerson = db.employees.find((item) => item.id === decided.employeeId);
const draft = db.announcements.find((item) => item.status === 'draft');
const today = now.toISOString().slice(0, 10);
const live = db.announcements.find((item) => item.status === 'published' && (!item.expiryDate || item.expiryDate >= today));
const candidate = db.candidates[0];

const where = (message, context = {}) => route({ message, db: view, now, context, extra: {} });
const tool = (id, input, data = db) => registry.get(id).run({ input, db: makeView(data), settings: db.settings, now, tools: registry.list() });

/* ---------------------------------- routing --------------------------------- */

check('"approve X’s leave" is a card for a person; asking whether to still runs the check', () => {
  assert.equal(where(`approve the leave for ${person.fullName}`).toolId, 'decide-leave');
  assert.equal(where(`reject ${person.fullName}’s leave request`).toolId, 'decide-leave');
  assert.equal(where(`please approve ${pending.id}`).toolId, 'decide-leave');
  assert.equal(where(`should I approve the leave for ${person.fullName}?`).toolId, 'leave-conflict-check');
  assert.equal(where(`check leave conflicts for ${person.fullName}`).toolId, 'leave-conflict-check');
  assert.equal(where(`write a rejection email for ${person.fullName}’s leave request`).toolId, 'leave-decision-email');
});

check('publishing and deleting an announcement need the announcement named', () => {
  const publish = where(`publish ${draft.title}`);
  assert.equal(publish.toolId, 'publish-announcement');
  assert.equal(publish.input.announcementId, draft.id);
  assert.equal(where('publish the announcement').toolId, 'publish-announcement');
  assert.equal(where(`delete the ${draft.title} announcement`).input.announcementId, draft.id);
  assert.equal(where(`delete the ${draft.title} announcement`).toolId, 'delete-announcement');
});

check('a title is a name, not an instruction: one that says "draft" or "delete" does not stop the request', () => {
  const odd = { ...draft, id: 'ann_odd', title: 'AI draft launch notice' };
  const withOdd = makeView({ ...db, announcements: [...db.announcements, odd] });
  const asked = route({ message: 'publish AI draft launch notice', db: withOdd, now, context: {}, extra: {} });
  assert.equal(asked.toolId, 'publish-announcement');
  assert.equal(asked.input.announcementId, 'ann_odd');
  const removed = route({ message: 'delete the AI draft launch notice announcement', db: withOdd, now, context: {}, extra: {} });
  assert.equal(removed.toolId, 'delete-announcement');
});

check('words that only look similar are not mistaken for these', () => {
  assert.notEqual(where('publish a job posting for the new role').toolId, 'publish-announcement');
  assert.notEqual(where('show me the latest announcements').toolId, 'delete-announcement');
  assert.notEqual(where('remove duplicate records').toolId, 'delete-announcement');
  assert.notEqual(where('draft an announcement about the holiday').toolId, 'publish-announcement');
  assert.notEqual(where('how do I publish an announcement?').toolId, 'publish-announcement');
});

check('the four page-only things are handoffs, with the month, person or candidate when named', () => {
  const payroll = where('finalize payroll for 2026-10');
  assert.equal(payroll.toolId, 'page-only-handoff');
  assert.deepEqual([payroll.input.topic, payroll.input.month], ['payroll-finalize', '2026-10']);

  const salary = where(`raise ${person.fullName}’s salary`);
  assert.equal(salary.toolId, 'page-only-handoff');
  assert.deepEqual([salary.input.topic, salary.input.employeeId], ['salary-change', person.id]);

  assert.equal(where(`set the performance rating for ${person.fullName}`).input.topic, 'performance-rating');

  const reject = where(`reject candidate ${candidate.fullName}`);
  assert.equal(reject.toolId, 'page-only-handoff');
  assert.deepEqual([reject.input.topic, reject.input.candidateId], ['candidate-decision', candidate.id]);
});

check('a question about them, or a draft, is still a question', () => {
  assert.notEqual(where('why did payroll change this month?').toolId, 'page-only-handoff');
  assert.notEqual(where('explain the salary cost trend').toolId, 'page-only-handoff');
  assert.notEqual(where(`draft a rejection email for ${candidate.fullName}`).toolId, 'page-only-handoff');
  assert.notEqual(where('validate payroll for last month').toolId, 'page-only-handoff');
});

/* -------------------------------- leave decision ---------------------------- */

check('a pending request becomes one card that carries only which request, and no advice', () => {
  const before = JSON.stringify(db.leaveRequests);
  const result = tool('decide-leave', { employeeId: person.id });
  assert.equal(JSON.stringify(db.leaveRequests), before, 'the engine wrote');

  assert.equal(result.actions.length, 1);
  const [card] = result.actions;
  assert.equal(card.type, 'leave.decide');
  assert.equal(card.risk, 'high');
  assert.deepEqual(Object.keys(card.params), ['leaveRequestId']);
  assert.equal(card.params.leaveRequestId, pending.id);
  assert.deepEqual(A.validateActions(result.actions), []);

  assert.match(result.output, /I have no recommendation/);
  assert.doesNotMatch(result.output + (card.summary || ''), /\b(I recommend|you should (approve|reject)|looks fine to approve)\b/i);
  assert.equal(result.data.decisionAllowed, false);
});

check('a request that is not pending, or a person with none, gets no card', () => {
  const closed = tool('decide-leave', { leaveRequestId: decided.id });
  assert.equal(closed.actions, undefined);
  assert.match(closed.output, /already approved/);

  const none = tool('decide-leave', { employeeId: decidedPerson.id, leaveRequestId: undefined }, {
    ...db,
    leaveRequests: db.leaveRequests.filter((item) => !(item.employeeId === decidedPerson.id && item.status === 'pending')),
  });
  assert.equal(none.actions, undefined);
  assert.match(none.output, /no pending leave request/);

  assert.throws(() => tool('decide-leave', { leaveRequestId: 'lvr_nope' }), (error) => error.status === 404);
  assert.throws(() => tool('decide-leave', {}), (error) => error.status === 404);
});

/* --------------------------------- announcements ---------------------------- */

check('a ready draft is offered for publishing, as a medium-risk card, and nothing is written', () => {
  const before = JSON.stringify(db.announcements);
  const result = tool('publish-announcement', { announcementId: draft.id });
  assert.equal(JSON.stringify(db.announcements), before);
  const [card] = result.actions;
  assert.equal(card.type, 'announcement.publish');
  assert.equal(card.risk, 'medium');
  assert.deepEqual(card.params, { announcementId: draft.id });
  assert.deepEqual(A.validateActions(result.actions), []);
});

check('an AI draft nobody has approved is never offered, and the answer says who must approve it', () => {
  const ai = { ...draft, id: 'ann_ai', aiGenerated: true, aiApprovedBy: null };
  const result = tool('publish-announcement', { announcementId: 'ann_ai' }, { ...db, announcements: [...db.announcements, ai] });
  assert.equal(result.actions, undefined);
  assert.match(result.output, /nobody has approved it/);

  const approved = { ...ai, aiApprovedBy: 'u_1' };
  const ok = tool('publish-announcement', { announcementId: 'ann_ai' }, { ...db, announcements: [...db.announcements, approved] });
  assert.equal(ok.actions.length, 1);
});

check('an announcement that is already out gets no publish card; no name asks which', () => {
  const out = tool('publish-announcement', { announcementId: live.id });
  assert.equal(out.actions, undefined);
  assert.match(out.output, /already published/);

  const which = tool('publish-announcement', {});
  assert.equal(which.actions, undefined);
  assert.match(which.output, /Which announcement/);
  assert.ok(which.blocks.some((block) => block.type === 'list'));
});

check('deleting is a high-risk card that says there is no undo, and says when it is live', () => {
  const result = tool('delete-announcement', { announcementId: live.id });
  const [card] = result.actions;
  assert.equal(card.type, 'announcement.delete');
  assert.equal(card.risk, 'high');
  assert.match(result.output, /no undo/);
  assert.match(result.output, /employees will stop seeing it/);
  assert.deepEqual(A.validateActions(result.actions), []);

  assert.equal(tool('delete-announcement', {}).actions, undefined);
  assert.throws(() => tool('delete-announcement', { announcementId: 'ann_nope' }), (error) => error.status === 404);
});

/* --------------------------------- page-only -------------------------------- */

check('every page-only topic explains and opens the page, and proposes nothing', () => {
  for (const [topic, extra, kind] of [
    ['payroll-finalize', { month: '2026-10' }, 'payroll-run'],
    ['salary-change', { employeeId: person.id }, 'employee'],
    ['performance-rating', {}, 'page'],
    ['candidate-decision', { candidateId: candidate.id }, 'candidate'],
  ]) {
    const result = tool('page-only-handoff', { topic, ...extra });
    assert.equal(result.actions, undefined, topic);
    assert.match(result.output, /I do not do this from the chat/);
    assert.equal(result.blocks.find((block) => block.type === 'navigate').ref.kind, kind, topic);
  }
  assert.throws(() => tool('page-only-handoff', { topic: 'delete-everything' }), (error) => error.status === 400);
});

/* ---------------------------------- contract -------------------------------- */

check('the descriptors say what each tool is, and the registry accepts them', () => {
  const described = Object.fromEntries(registry.list().map((item) => [item.id, item]));
  assert.deepEqual([described['decide-leave'].kind, described['decide-leave'].risk], ['action', 'high']);
  assert.deepEqual([described['publish-announcement'].kind, described['publish-announcement'].risk], ['action', 'medium']);
  assert.deepEqual([described['delete-announcement'].kind, described['delete-announcement'].risk], ['action', 'high']);
  assert.deepEqual([described['page-only-handoff'].kind, described['page-only-handoff'].ui], ['read', 'page']);
});

check('a proposal with the wrong risk, or extra params, is refused', () => {
  const [card] = tool('decide-leave', { employeeId: person.id }).actions;
  assert.ok(A.validateActions([{ ...card, risk: 'low' }]).length > 0);
  assert.deepEqual(A.validateActions([{ ...card, params: { ...card.params, decision: 'approve' } }]), [], 'extra params are dropped, not trusted');
  assert.throws(() => A.action('leave.decide', { title: 'x', params: {} }), (error) => error.status === 400);
});

console.log(`${passed} sensitive-operation checks passed`);
