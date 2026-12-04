/**
 * Checks for proposed changes (actions). Run: `node ai/actions-test.js`.
 *
 * What matters: an engine only ever proposes (the database is untouched), a proposal is stored
 * with the run and its message, a person's decision is recorded once and audited, a proposal
 * cannot carry anything but what its type allows, and a write that carries `X-AI-Run-Id` is
 * attributed to that run in the audit log while one that does not is not.
 */
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const jsonServer = require('json-server');
const A = require('./actions');
const registry = require('./registry');
const { route } = require('./router');
const { createAiRoutes } = require('./index');
const { createAuditMiddleware } = require('../audit');

const db = JSON.parse(fs.readFileSync(process.env.DB_FILE || path.join(__dirname, '..', 'db.json'), 'utf8'));
const view = {
  get: (name) => db[name] || [],
  byId: (name, id) => (db[name] || []).find((row) => row.id === id) || null,
};
const now = new Date();

let passed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
  } catch (error) {
    console.error(`FAIL  ${name}\n      ${error.message}`);
    process.exitCode = 1;
  }
}

const throwsStatus = (fn, status) => assert.throws(fn, (error) => error.status === status);
const run = (toolId, input) => registry.get(toolId).run({ input, db: view, settings: db.settings, now, tools: registry.list() });

/** A new hire whose checklist has a task in each status. */
const onboarding = db.onboarding.find((record) => record.status === 'in-progress' && db.onboardingTasks.filter((t) => t.onboardingId === record.id).some((t) => t.status === 'in-progress'));
const hire = db.employees.find((employee) => employee.id === onboarding.employeeId);
const tasks = db.onboardingTasks.filter((task) => task.onboardingId === onboarding.id);
const inProgress = tasks.find((task) => task.status === 'in-progress');
const completed = tasks.find((task) => task.status === 'completed');

/** Words from a task's title that no other task in the checklist shares, so a request can name it. */
function uniqueWords(task) {
  const others = new Set(tasks.filter((other) => other.id !== task.id).flatMap((other) => other.title.toLowerCase().split(/[^a-z0-9]+/)));
  return task.title
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 3 && !others.has(word));
}

(async () => {
  /* ------------------------------- the contract ----------------------------- */

  await check('a proposal for each known type is valid, low risk and waiting for a person', () => {
    const proposals = [
      A.action('announcement.save-draft', { title: 'Save it', params: { title: 'Eid', body: 'Closed.', category: 'holiday' } }),
      A.action('onboarding.set-task-status', { title: 'Tick it', params: { onboardingId: 'onb_001', taskId: 'obt_0001', status: 'completed' } }),
    ];
    assert.deepEqual(A.validateActions(proposals), []);
    for (const proposal of proposals) {
      assert.equal(proposal.status, 'proposed');
      assert.equal(proposal.risk, 'low');
      assert.equal(proposal.result, null);
    }
  });

  await check('an unknown type, or params that do not fit it, cannot be built', () => {
    throwsStatus(() => A.action('employee.delete', { title: 'No', params: {} }), 400);
    throwsStatus(() => A.action('announcement.save-draft', { title: 'x', params: { title: 'a', body: 'b', category: 'secret' } }), 400);
    throwsStatus(() => A.action('announcement.save-draft', { title: 'x', params: { title: '', body: 'b', category: 'general' } }), 400);
    throwsStatus(() => A.action('onboarding.set-task-status', { title: 'x', params: { onboardingId: '../x', taskId: 'obt_1', status: 'completed' } }), 400);
    throwsStatus(() => A.action('onboarding.set-task-status', { title: 'x', params: { onboardingId: 'onb_1', taskId: 'obt_1', status: 'deleted' } }), 400);
  });

  await check('params carry only what the type names: an extra field is dropped, not passed on', () => {
    const proposal = A.action('announcement.save-draft', {
      title: 'x',
      params: { title: 'a', body: 'b', category: 'general', audience: { type: 'all' }, status: 'published', url: 'https://evil.example' },
    });
    assert.deepEqual(Object.keys(proposal.params).sort(), ['body', 'category', 'title']);
  });

  await check('the validator refuses what the browser would drop', () => {
    const good = A.action('announcement.save-draft', { title: 'x', params: { title: 'a', body: 'b', category: 'general' } });
    assert.notDeepEqual(A.validateActions('nope'), []);
    assert.notDeepEqual(A.validateActions([{ ...good, risk: 'high' }]), [], 'a risk that does not match the type');
    assert.notDeepEqual(A.validateActions([{ ...good, type: 'employee.delete' }]), []);
    assert.notDeepEqual(A.validateActions([{ ...good, id: 'bad id!' }]), []);
    assert.notDeepEqual(A.validateActions([{ ...good, status: 'approved' }]), []);
    assert.notDeepEqual(A.validateActions([good, { ...good }]), [], 'repeated id');
    assert.notDeepEqual(A.validateActions(Array.from({ length: A.LIMITS.actions + 1 }, (_, i) => ({ ...good, id: `act_${i}` }))), []);
    assert.notDeepEqual(A.validateActions([{ ...good, params: { ...good.params, category: 'secret' } }]), []);
  });

  await check('a decision is recorded once, with who and when, and a second one is refused', () => {
    const [proposal] = [A.action('announcement.save-draft', { title: 'x', params: { title: 'a', body: 'b', category: 'general' } })];
    const user = { id: 'u_1' };
    const done = A.decide([proposal], proposal.id, { outcome: 'done', result: { summary: 'Saved', ref: { kind: 'page', page: 'announcements' } } }, { user, now });
    assert.equal(done.decided.status, 'done');
    assert.equal(done.decided.decidedBy, 'u_1');
    assert.equal(done.decided.decidedAt, now.toISOString());
    assert.deepEqual(done.decided.result, { summary: 'Saved', ref: { kind: 'page', page: 'announcements' } });
    throwsStatus(() => A.decide(done.actions, proposal.id, { outcome: 'dismissed' }, { user, now }), 409);
    throwsStatus(() => A.decide(done.actions, 'act_missing', { outcome: 'done' }, { user, now }), 404);
    throwsStatus(() => A.decide([proposal], proposal.id, { outcome: 'approved' }, { user, now }), 400);
    throwsStatus(() => A.decide([proposal], proposal.id, { outcome: 'done', result: {} }, { user, now }), 400);
    throwsStatus(
      () => A.decide([proposal], proposal.id, { outcome: 'done', result: { summary: 'x', ref: { kind: 'url', href: 'https://evil.example' } } }, { user, now }),
      400,
    );
    assert.equal(A.decide([proposal], proposal.id, { outcome: 'dismissed' }, { user, now }).decided.result, null);
  });

  /* --------------------------------- the engines ---------------------------- */

  await check('a new announcement draft proposes saving it, with the text it wrote', () => {
    const result = run('draft-announcement', { kind: 'holiday', topic: 'Eid holiday' });
    assert.equal(result.actions.length, 1);
    const [proposal] = result.actions;
    assert.equal(proposal.type, 'announcement.save-draft');
    assert.equal(proposal.params.title, result.data.title);
    assert.equal(proposal.params.body, result.data.body);
    assert.equal(proposal.params.category, 'holiday');
    assert.deepEqual(A.validateActions(result.actions), []);
  });

  await check('rewriting text HR already has proposes nothing', () => {
    const result = run('draft-announcement', { existingText: 'Hello team. The office is closed. Thanks.', adjustment: 'shorter' });
    assert.equal(result.actions, undefined);
  });

  await check('tools say whether they only answer or may also propose', () => {
    const tools = registry.list();
    const byId = Object.fromEntries(tools.map((tool) => [tool.id, tool]));
    assert.deepEqual([byId['hr-data-query'].kind, byId['hr-data-query'].risk, byId['hr-data-query'].ui], ['read', 'none', 'answer']);
    assert.deepEqual([byId['draft-announcement'].kind, byId['draft-announcement'].risk, byId['draft-announcement'].ui], ['action', 'low', 'confirm']);
    const update = byId['onboarding-task-update'];
    assert.deepEqual([update.kind, update.risk, update.ui], ['action', 'low', 'confirm']);
    assert.deepEqual(update.inputSchema.required, ['employeeId', 'request']);
    // Every tool that can propose says so, and none of the others claim a risk.
    for (const tool of tools) assert.equal(tool.kind === 'action', tool.risk !== 'none', tool.id);
  });

  await check('"mark the … task done for <person>" routes to the task update, with the person', () => {
    const word = uniqueWords(inProgress)[0];
    const routed = route({ message: `mark the ${word} task done for ${hire.fullName}`, db: view, now });
    assert.equal(routed.toolId, 'onboarding-task-update');
    assert.equal(routed.input.employeeId, hire.id);
  });

  await check('it proposes the one task that fits, and changes nothing', () => {
    const before = JSON.stringify(db.onboardingTasks);
    const word = uniqueWords(inProgress).slice(0, 2).join(' ');
    const result = run('onboarding-task-update', { employeeId: hire.id, request: `mark the ${word} task done for ${hire.fullName}` });
    assert.equal(result.actions.length, 1, result.output);
    assert.deepEqual(result.actions[0].params, { onboardingId: onboarding.id, taskId: inProgress.id, status: 'completed' });
    assert.ok(result.actions[0].title.includes(inProgress.title));
    assert.equal(JSON.stringify(db.onboardingTasks), before);
    assert.deepEqual(A.validateActions(result.actions), []);
  });

  await check('it reads the status from what was said: started, or re-opened', () => {
    const pending = tasks.find((task) => task.status === 'pending');
    const word = uniqueWords(pending).slice(0, 2).join(' ');
    const started = run('onboarding-task-update', { employeeId: hire.id, request: `I started the ${word} task for ${hire.fullName}` });
    assert.equal(started.actions[0].params.status, 'in-progress');
    const word2 = uniqueWords(completed).slice(0, 2).join(' ');
    const reopened = run('onboarding-task-update', { employeeId: hire.id, request: `reopen the ${word2} task for ${hire.fullName}` });
    assert.equal(reopened.actions[0].params.status, 'pending');
  });

  await check('a task that is already in that status is said so, not proposed again', () => {
    const word = uniqueWords(completed).slice(0, 2).join(' ');
    const result = run('onboarding-task-update', { employeeId: hire.id, request: `mark the ${word} task done for ${hire.fullName}` });
    assert.equal(result.actions, undefined);
    assert.match(result.output, /already/i);
  });

  await check('when two tasks fit, or none does, it asks and proposes nothing', () => {
    const vague = run('onboarding-task-update', { employeeId: hire.id, request: `mark a task as done for ${hire.fullName}` });
    assert.equal(vague.actions, undefined);
    assert.match(vague.output, /could not tell|more than one/i);

    // Two tasks share "check-in" in the seed checklist.
    const both = run('onboarding-task-update', { employeeId: hire.id, request: `tick the check-in task for ${hire.fullName}` });
    assert.equal(both.actions, undefined);
    assert.match(both.output, /more than one/i);
    assert.ok(both.blocks.some((block) => block.type === 'list'));
  });

  await check('an employee with no onboarding record gets an answer, not a proposal', () => {
    const without = db.employees.find((employee) => !db.onboarding.some((record) => record.employeeId === employee.id));
    const result = run('onboarding-task-update', { employeeId: without.id, request: 'mark the laptop task done' });
    assert.equal(result.actions, undefined);
    assert.match(result.output, /no onboarding record/i);
  });

  /* ---------------------------- prefill: the employee form ------------------- */

  const department = db.departments.find((item) => item.parentId !== null) || db.departments[0];
  const designation = db.designations[0];
  const location = db.locations[0];
  const existing = db.employees.find((employee) => employee.officialEmail);

  const addRequest = `Add a new employee Jane Doe, jane.doe@acme-test.com, ${department.name}, ${designation.title}, ${location.name}, part-time, joining 2026-12-01, phone 555-123-4567`;

  await check('the prefill proposal names only fields the Add employee form has, checked like the form would', () => {
    const proposal = A.action('employee.prefill-form', {
      title: 'Add Jane Doe',
      params: { firstName: 'Jane', lastName: 'Doe', officialEmail: 'jane@acme-test.com', departmentId: 'dep_01', salary: 99999, status: 'active' },
    });
    assert.deepEqual(Object.keys(proposal.params).sort(), ['departmentId', 'firstName', 'lastName', 'officialEmail']);
    assert.equal(proposal.risk, 'low');
    throwsStatus(() => A.action('employee.prefill-form', { title: 'x', params: { firstName: 'Jane' } }), 400);
    throwsStatus(() => A.action('employee.prefill-form', { title: 'x', params: { firstName: 'J', lastName: 'D', officialEmail: 'nope' } }), 400);
    throwsStatus(() => A.action('employee.prefill-form', { title: 'x', params: { firstName: 'J', lastName: 'D', joiningDate: '01/12/2026' } }), 400);
    throwsStatus(() => A.action('employee.prefill-form', { title: 'x', params: { firstName: 'J', lastName: 'D', employmentType: 'forever' } }), 400);
    assert.deepEqual(A.validateActions([proposal]), []);
  });

  await check('"add a new employee …" routes to the prefill tool', () => {
    assert.equal(route({ message: addRequest, db: view, now }).toolId, 'prefill-employee-form');
    assert.equal(route({ message: 'create a new employee named Sam Lee', db: view, now }).toolId, 'prefill-employee-form');
    assert.notEqual(route({ message: 'how many employees do we have?', db: view, now }).toolId, 'prefill-employee-form');
    assert.notEqual(route({ message: 'generate an onboarding plan for the new hire', db: view, now }).toolId, 'prefill-employee-form');
  });

  await check('it fills the form from the sentence, matches names to the data, and changes nothing', () => {
    const before = JSON.stringify(db.employees);
    const result = run('prefill-employee-form', { request: addRequest });
    const [proposal] = result.actions;
    assert.equal(proposal.type, 'employee.prefill-form');
    assert.deepEqual(proposal.params, {
      firstName: 'Jane',
      lastName: 'Doe',
      officialEmail: 'jane.doe@acme-test.com',
      phone: '555-123-4567',
      departmentId: department.parentId || department.id,
      ...(department.parentId ? { teamId: department.id } : {}),
      designationId: designation.id,
      locationId: location.id,
      employmentType: 'part-time',
      joiningDate: '2026-12-01',
    });
    assert.match(result.output, /still ask for/i);
    assert.equal(JSON.stringify(db.employees), before);
  });

  await check('a public mail domain is a personal address, and what was not said is left out', () => {
    const [proposal] = run('prefill-employee-form', { request: 'Add a new employee Sam Lee, sam.lee.test@gmail.com' }).actions;
    assert.deepEqual(proposal.params, { firstName: 'Sam', lastName: 'Lee', personalEmail: 'sam.lee.test@gmail.com' });
  });

  await check('an ambiguous written date is left for HR, a clear one is kept', () => {
    const ambiguous = run('prefill-employee-form', { request: 'Add a new employee Sam Lee joining 03/04/2026' }).actions[0].params;
    assert.equal('joiningDate' in ambiguous, false);
    const clear = run('prefill-employee-form', { request: 'Add a new employee Sam Lee, starting 1 December 2026' }).actions[0].params;
    assert.equal(clear.joiningDate, '2026-12-01');
  });

  await check('it asks for a name rather than guessing one, and proposes nothing', () => {
    const result = run('prefill-employee-form', { request: 'add a new employee' });
    assert.equal(result.actions, undefined);
    assert.match(result.output, /first and last name/i);
  });

  await check('an email that already belongs to someone stops it, naming them', () => {
    const result = run('prefill-employee-form', { request: `Add a new employee Jane Doe, ${existing.officialEmail}` });
    assert.equal(result.actions, undefined);
    assert.ok(result.output.includes(existing.fullName));
    assert.equal(result.data.duplicateOf, existing.id);
  });

  await check('the tool says it prefills a form rather than confirming in the chat', () => {
    const tool = registry.list().find((item) => item.id === 'prefill-employee-form');
    assert.deepEqual([tool.kind, tool.risk, tool.ui], ['action', 'low', 'prefill']);
    assert.deepEqual(tool.inputSchema.required, ['request']);
  });

  /* -------------------------------- the route ------------------------------- */

  function gateway() {
    const state = JSON.parse(JSON.stringify(db));
    state.aiConversations = [];
    state.aiRuns = [];
    state.auditLogs = [];
    const router = jsonServer.router(state);
    const middleware = createAiRoutes(router);
    const call = (method, url, body, { user = { id: 'u_1', email: 'hr@example.com', role: 'hr-admin' } } = {}) =>
      new Promise((resolve) => {
        const out = { status: 200, body: null };
        const res = {
          status(code) {
            out.status = code;
            return res;
          },
          jsonp(value) {
            out.body = value;
            resolve(out);
            return res;
          },
        };
        middleware({ method, path: url, body, query: {}, ip: '127.0.0.1', get: () => null, auditUser: user }, res, () =>
          resolve({ status: 404, body: null }),
        );
      });
    return { state, call, send: (body) => call('POST', '/ai/chat', body) };
  }

  const taskRequest = () => `mark the ${uniqueWords(inProgress).slice(0, 2).join(' ')} task done for ${hire.fullName}`;

  await check('chat stores the proposal on the run and on the message, so a reopened thread still offers it', async () => {
    const { state, send } = gateway();
    const { status, body } = await send({ message: taskRequest() });
    assert.equal(status, 201);
    assert.equal(body.run.toolId, 'onboarding-task-update');
    assert.equal(body.run.actions.length, 1);
    assert.deepEqual(body.message.actions, body.run.actions);
    const stored = state.aiConversations.find((conversation) => conversation.id === body.conversationId);
    assert.deepEqual(stored.messages.at(-1).actions, body.run.actions);
    assert.equal(state.onboardingTasks.find((task) => task.id === inProgress.id).status, 'in-progress', 'the server changed nothing');
  });

  await check('an answer with no proposal has no actions key on its message', async () => {
    const { send } = gateway();
    const { body } = await send({ message: 'how many employees do we have?' });
    assert.ok(body.run.actions === null);
    assert.equal('actions' in body.message, false);
  });

  await check('a decision updates the run and the thread, and is audited with the run id', async () => {
    const { state, call, send } = gateway();
    const { body } = await send({ message: taskRequest() });
    const action = body.run.actions[0];

    const result = await call('POST', `/ai/runs/${body.run.id}/actions/${action.id}`, {
      outcome: 'done',
      result: { summary: 'Marked completed', ref: { kind: 'onboarding', id: onboarding.id } },
    });
    assert.equal(result.status, 200);
    assert.equal(result.body.status, 'done');
    assert.equal(result.body.decidedBy, 'u_1');

    assert.equal(state.aiRuns.find((r) => r.id === body.run.id).actions[0].status, 'done');
    const conversation = state.aiConversations.find((c) => c.id === body.conversationId);
    assert.equal(conversation.messages.at(-1).actions[0].status, 'done');
    assert.deepEqual(conversation.messages.at(-1).actions[0].result, { summary: 'Marked completed', ref: { kind: 'onboarding', id: onboarding.id } });

    const entry = state.auditLogs.find((log) => log.action === 'ai.action.confirm');
    assert.ok(entry, 'the confirmation is in the audit log');
    assert.equal(entry.aiRunId, body.run.id);
    assert.equal(entry.userId, 'u_1');
    assert.equal(entry.details.action, 'onboarding.set-task-status');
    assert.equal(entry.newValue.status, 'done');
  });

  await check('dismissing is recorded and audited too', async () => {
    const { state, call, send } = gateway();
    const { body } = await send({ message: taskRequest() });
    const result = await call('POST', `/ai/runs/${body.run.id}/actions/${body.run.actions[0].id}`, { outcome: 'dismissed' });
    assert.equal(result.body.status, 'dismissed');
    assert.ok(state.auditLogs.some((log) => log.action === 'ai.action.dismiss' && log.aiRunId === body.run.id));
  });

  await check('a second decision is refused, so a double click cannot repeat the change', async () => {
    const { call, send } = gateway();
    const { body } = await send({ message: taskRequest() });
    const url = `/ai/runs/${body.run.id}/actions/${body.run.actions[0].id}`;
    assert.equal((await call('POST', url, { outcome: 'done', result: { summary: 'Done' } })).status, 200);
    assert.equal((await call('POST', url, { outcome: 'done', result: { summary: 'Done' } })).status, 409);
    assert.equal((await call('POST', url, { outcome: 'dismissed' })).status, 409);
  });

  await check('a decision needs a signed-in person, a real run and a real proposal', async () => {
    const { call, send } = gateway();
    const { body } = await send({ message: taskRequest() });
    const url = `/ai/runs/${body.run.id}/actions/${body.run.actions[0].id}`;
    assert.equal((await call('POST', url, { outcome: 'dismissed' }, { user: null })).status, 401);
    assert.equal((await call('POST', `/ai/runs/air_missing/actions/x`, { outcome: 'dismissed' })).status, 404);
    assert.equal((await call('POST', `/ai/runs/${body.run.id}/actions/act_missing`, { outcome: 'dismissed' })).status, 404);
    assert.equal((await call('POST', url, { outcome: 'approved' })).status, 400);
  });

  await check('an engine that proposes something invalid fails loudly instead of reaching HR', async () => {
    const engine = registry.get('hr-data-query');
    const original = engine.run;
    engine.run = (args) => ({ ...original(args), actions: [{ id: 'act_1', type: 'employee.delete', title: 'Delete', risk: 'low', status: 'proposed', params: {} }] });
    try {
      const { status } = await gateway().send({ message: 'how many employees do we have?' });
      assert.equal(status, 500);
    } finally {
      engine.run = original;
    }
  });

  await check('the catalogue served at /ai/tools carries kind, risk and ui', async () => {
    const { call } = gateway();
    const { body } = await call('GET', '/ai/tools');
    const update = body.find((tool) => tool.id === 'onboarding-task-update');
    assert.equal(update.kind, 'action');
    assert.equal(update.enabled, true);
    assert.ok(body.every((tool) => ['read', 'action'].includes(tool.kind) && ['none', 'low', 'medium', 'high'].includes(tool.risk)));
  });

  /* ------------------------- the write is attributed to the run -------------- */

  await check('a write that carries X-AI-Run-Id is audited against that run; one without it is not', async () => {
    const state = JSON.parse(JSON.stringify(db));
    state.auditLogs = [];
    state.aiRuns = [{ id: 'air_real' }];
    const router = jsonServer.router(state);
    const app = jsonServer.create();
    app.use(jsonServer.bodyParser);
    app.use(createAuditMiddleware(router, { flushDelayMs: 60000 }));
    app.use(router);

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const patch = (id, body, headers = {}) =>
      fetch(`${base}/onboardingTasks/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

    try {
      assert.equal((await patch(inProgress.id, { status: 'completed' }, { 'X-AI-Run-Id': 'air_real' })).status, 200);
      assert.equal((await patch(inProgress.id, { status: 'pending' })).status, 200);
      assert.equal((await patch(inProgress.id, { status: 'completed' }, { 'X-AI-Run-Id': 'air_invented' })).status, 200);
      assert.equal((await patch(inProgress.id, { status: 'pending' }, { 'X-AI-Run-Id': '../../etc' })).status, 200);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }

    const entries = state.auditLogs.filter((log) => log.entity === 'onboardingTask');
    assert.equal(entries.length, 4);
    assert.deepEqual(
      entries.map((entry) => entry.aiRunId),
      ['air_real', null, null, null],
      'only a run that exists, named in the header, is recorded',
    );
  });

  console.log(`${passed} checks passed`);
})();
