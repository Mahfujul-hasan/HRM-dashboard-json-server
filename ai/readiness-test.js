/**
 * Real-backend readiness. Run: `node ai/readiness-test.js`.
 *
 * The assistant is meant to be swapped for a real model and a real backend without moving the
 * rules. This proves the seams: every tool describes its input as a JSON Schema a model can call;
 * the planner can be replaced by a model and a model's call is treated as untrusted input; the
 * server can read a stored file when the browser sent no text; and a role's permissions are held
 * in one table and enforced at every door (tools, lookups, confidential documents, pay, deciding).
 */
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const jsonServer = require('json-server');
const registry = require('./registry');
const { route } = require('./router');
const { createAiRoutes, createDbView } = require('./index');
const { coerceInput, describeForModel, fromToolName, inputSchemaOf, toToolName } = require('./tool-schema');
const { RULES, createLlmPlanner, rulePlanner, systemPrompt } = require('./planner');
const permissions = require('./permissions');
const { extractText, withText } = require('./extract-text');
const { UPLOAD_DIR } = require('../uploads');

const db = JSON.parse(fs.readFileSync(process.env.DB_FILE || path.join(__dirname, '..', 'db.json'), 'utf8'));
const view = { get: (name) => db[name] || [], byId: (name, id) => (db[name] || []).find((row) => row.id === id) || null };
const now = new Date();

let passed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
  } catch (error) {
    console.error(`FAIL  ${name}\n      ${error.stack.split('\n').slice(0, 3).join('\n      ')}`);
    process.exitCode = 1;
  }
}

const unique = (list, key) => list.find((item) => list.filter((other) => other[key] === item[key]).length === 1);
const person = unique(db.employees.filter((item) => item.status === 'active'), 'fullName');
const pending = db.leaveRequests.find((item) => item.status === 'pending' && unique([db.employees.find((e) => e.id === item.employeeId)], 'fullName'));
const leaver = db.employees.find((item) => item.id === pending.employeeId);

/** A server in memory, asked as a given user, with a given planner. */
function gateway({ planner, settings } = {}) {
  const state = JSON.parse(JSON.stringify(db));
  state.aiConversations = [];
  state.aiRuns = [];
  state.auditLogs = [];
  if (settings) state.settings = { ...state.settings, ai: { ...state.settings.ai, ...settings } };
  const router = jsonServer.router(state);
  const middleware = createAiRoutes(router, planner ? { planner } : undefined);
  const call = (method, route_, body, user = { id: 'u_1', email: 'hr@example.com', role: 'hr-admin' }, query = {}) =>
    new Promise((resolve) => {
      const res = {
        status(code) {
          res.code = code;
          return res;
        },
        jsonp(value) {
          resolve({ status: res.code || 200, body: value });
          return res;
        },
      };
      middleware({ method, path: route_, body, query, ip: '127.0.0.1', get: () => null, auditUser: user }, res, () => resolve({ status: 404, body: null }));
    });
  return { state, call };
}

const READ_ONLY = { id: 'u_2', email: 'viewer@example.com', role: 'read-only' };

/* ------------------------------ 1. tool descriptors --------------------------- */

(async () => {
  await check('every tool has a JSON Schema for its input, read from its descriptor when it has none of its own', () => {
    for (const tool of registry.list()) {
      const schema = inputSchemaOf(tool);
      assert.equal(schema.type, 'object', tool.id);
      assert.ok(schema.properties && typeof schema.properties === 'object', tool.id);
      for (const name of Object.keys(tool.input || {})) assert.ok(schema.properties[name], `${tool.id}.${name}`);
      for (const name of schema.required || []) assert.ok(schema.properties[name], `${tool.id} requires ${name}, which is not a property`);
    }
  });

  await check('the descriptor words become types, lists of values, formats and required fields', () => {
    const schema = (id) => inputSchemaOf(registry.get(id));
    assert.deepEqual(schema('draft-announcement').properties.kind.enum, ['general', 'hr-notice', 'policy', 'holiday', 'event', 'training']);
    assert.deepEqual(schema('draft-announcement').properties.tone.enum, ['neutral', 'formal', 'friendly', 'urgent']);
    assert.equal(schema('suggest-interview-slots').properties.from.pattern, '^\\d{4}-\\d{2}-\\d{2}$');
    assert.equal(schema('generate-job-description').properties.skills.type, 'array');
    assert.deepEqual(schema('candidate-match-score').required, ['candidateId']);
    assert.equal(schema('document-expiry-assistant').properties.withinDays.type, 'number');
    // A tool's own schema wins over a derived one.
    assert.deepEqual(schema('decide-leave'), registry.get('decide-leave').inputSchema);
    // The descriptor line stays as the property's description, so a model reads what a developer reads.
    assert.match(schema('leave-conflict-check').properties.startDate.description, /YYYY-MM-DD/);
  });

  await check('what the router itself sends passes the schema: the derived schemas are honest', () => {
    const questions = [
      `summarise ${person.fullName}`, `check conflicts for ${leaver.fullName}'s leave`, 'validate the draft payroll', 'which documents expire in 60 days',
      'draft a welcome email for ' + person.fullName, `write a rejection email for ${leaver.fullName}'s leave request`, 'explain the attendance report',
      'forecast hiring next quarter', 'find data quality problems', `what is ${person.fullName}'s skill gap`, 'recommend training for ' + person.fullName,
      'daily summary', `onboarding plan for ${person.fullName}`, 'draft an announcement about the holiday', `add a new employee Jane Doe, jane@acme-test.com`,
      'analyze the exit interviews', 'what is the leave policy', 'internal mobility for a senior engineer',
    ];
    let seen = 0;
    for (const message of questions) {
      const routed = route({ message, db: view, now, context: {}, extra: {} });
      const tool = registry.get(routed.toolId);
      const { problems } = coerceInput(inputSchemaOf(tool), JSON.parse(JSON.stringify(routed.input)));
      assert.deepEqual(problems.filter((item) => !/is required/.test(item)), [], `${routed.toolId} for "${message}"`);
      seen += 1;
    }
    assert.ok(seen > 15);
  });

  await check('the catalogue as a model takes it: names a provider accepts, read or propose said in the description', () => {
    const described = registry.list().map(describeForModel);
    assert.equal(new Set(described.map((item) => item.name)).size, described.length);
    for (const item of described) {
      assert.match(item.name, /^[a-z0-9_]+$/);
      assert.equal(item.input_schema.type, 'object');
    }
    const leave = described.find((item) => item.name === 'decide_leave');
    assert.match(leave.description, /only PROPOSES/);
    assert.match(described.find((item) => item.name === 'leave_conflict_check').description, /only reads/);
    assert.equal(fromToolName(toToolName('decide-leave')), 'decide-leave');
  });

  await check('GET /ai/tools carries every tool’s schema; ?format=llm is limited to what the caller may call', async () => {
    const { call } = gateway();
    const all = (await call('GET', '/ai/tools')).body;
    assert.equal(all.length, registry.list().length);
    assert.ok(all.every((tool) => tool.inputSchema && tool.inputSchema.type === 'object'));

    const adminLlm = (await call('GET', '/ai/tools', {}, undefined, { format: 'llm' })).body;
    assert.equal(adminLlm.length, all.length);
    assert.ok(adminLlm.every((tool) => tool.name && tool.description && tool.input_schema));

    const viewerLlm = (await call('GET', '/ai/tools', {}, READ_ONLY, { format: 'llm' })).body;
    assert.ok(!viewerLlm.some((tool) => ['decide_leave', 'publish_announcement', 'payroll_validation'].includes(tool.name)));
    const viewerAll = (await call('GET', '/ai/tools', {}, READ_ONLY)).body;
    const closed = viewerAll.find((tool) => tool.id === 'decide-leave');
    assert.equal(closed.enabled, false);
    assert.match(closed.disabledReason, /Your role \(Read-only\)/);
  });

  /* ------------------------------- 2. the planner ------------------------------- */

  const planFor = (complete, over = {}) =>
    createLlmPlanner({ complete }).plan({
      message: `summarise ${person.fullName}'s profile`,
      db: view,
      now,
      context: {},
      extra: {},
      tools: registry.list().map((tool) => ({ ...tool, usable: true })),
      role: 'hr-admin',
      registry,
      ...over,
    });

  await check('a model that picks a tool and fills its input is followed, and the input is cleaned', async () => {
    const plan = await planFor(async () => ({
      toolUse: { name: 'summarize_employee_profile', input: { employeeId: person.id, invented: 'x' } },
      rationale: 'asked for a summary of one person',
    }));
    assert.equal(plan.toolId, 'summarize-employee-profile');
    assert.deepEqual(plan.input, { employeeId: person.id });
    assert.equal(plan.chosenBy, 'model');
    assert.match(plan.reason, /Chosen by the model: asked for a summary/);
  });

  await check('a call the model should not have made is not obeyed: unknown tool, wrong type, no tool, an outage', async () => {
    const cases = [
      [async () => ({ toolUse: { name: 'wipe_database', input: {} } }), /not available to you/],
      [async () => ({ toolUse: { name: 'summarize_employee_profile', input: { employeeId: 42 } } }), /did not fit its input/],
      [async () => ({ toolUse: { name: 'draft_announcement', input: { kind: 'sell-everything' } } }), /did not fit its input/],
      [async () => ({ text: 'Sure, here is a summary.' }), /chose no tool/],
      [async () => {
        throw new Error('503');
      }, /could not be reached/],
    ];
    for (const [complete, why] of cases) {
      const plan = await planFor(complete);
      assert.equal(plan.chosenBy, 'rules');
      assert.match(plan.reason, why);
      // The rules still answer the question.
      assert.equal(plan.toolId, 'summarize-employee-profile');
    }
  });

  await check('the model is shown only what this person may run, and the rules it must keep', async () => {
    let shown;
    await planFor(async ({ system, tools }) => {
      shown = { system, tools };
      return { text: '' };
    }, { role: 'read-only', tools: registry.list().map((tool) => ({ ...tool, usable: permissions.canUseTool('read-only', tool).ok && tool.id !== 'ask-hr-policy' })) });
    const names = shown.tools.map((tool) => tool.name);
    assert.ok(!names.includes('decide_leave') && !names.includes('payroll_validation'));
    assert.ok(!names.includes('ask_hr_policy'), 'a tool switched off is not offered either');
    assert.ok(names.includes('leave_conflict_check'));
    for (const rule of RULES) assert.ok(shown.system.includes(rule));
    assert.match(shown.system, /Never approve or reject leave/);
    assert.match(systemPrompt({ page: { entityType: 'employee', entityId: 'emp_001' } }), /record on screen is a employee \(emp_001\)/);
  });

  await check('a model that asks for a tool the role may not use is refused even if it was never offered it', async () => {
    const plan = await planFor(async () => ({ toolUse: { name: 'decide_leave', input: { employeeId: leaver.id } } }), {
      tools: registry.list().map((tool) => ({ ...tool, usable: tool.id !== 'decide-leave' })),
    });
    assert.equal(plan.chosenBy, 'rules');
    assert.notEqual(plan.toolId, 'decide-leave');
  });

  await check('through the gateway: the model’s choice is the run, with the reason on it, and the rules are the fallback', async () => {
    const planner = createLlmPlanner({
      complete: async () => ({ toolUse: { name: 'leave_conflict_check', input: { employeeId: leaver.id } }, rationale: 'a leave question' }),
    });
    const { call } = gateway({ planner });
    const { status, body } = await call('POST', '/ai/chat', { message: `what do you think about ${leaver.fullName}'s leave?` });
    assert.equal(status, 201);
    assert.equal(body.run.toolId, 'leave-conflict-check');
    assert.match(body.routing.reason, /Chosen by the model/);

    const down = createLlmPlanner({ complete: async () => { throw new Error('offline'); } });
    const fallback = await gateway({ planner: down }).call('POST', '/ai/chat', { message: 'how many employees do we have' });
    assert.equal(fallback.status, 201);
    assert.equal(fallback.body.run.toolId, 'hr-data-query');
  });

  await check('a model can ask for a sensitive tool and still only get a proposal: nothing is written', async () => {
    const planner = createLlmPlanner({ complete: async () => ({ toolUse: { name: 'decide_leave', input: { leaveRequestId: pending.id } } }) });
    const { call, state } = gateway({ planner });
    const before = JSON.stringify([state.leaveRequests, state.leaveBalances, state.attendance, state.announcements]);
    const { body } = await call('POST', '/ai/chat', { message: 'please deal with that leave request' });
    assert.equal(body.run.toolId, 'decide-leave');
    assert.equal(body.run.actions[0].status, 'proposed');
    assert.deepEqual(Object.keys(body.run.actions[0].params), ['leaveRequestId']);
    assert.equal(JSON.stringify([state.leaveRequests, state.leaveBalances, state.attendance, state.announcements]), before);
  });

  await check('the default planner is the rule router, unchanged', async () => {
    const plan = await rulePlanner.plan({ message: 'how many employees do we have', db: view, now, context: {}, extra: {} });
    assert.equal(plan.toolId, 'hr-data-query');
  });

  /* ---------------------------- 3. reading a stored file ------------------------ */

  const stored = (name, content) => {
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    fs.writeFileSync(path.join(UPLOAD_DIR, name), content);
    return () => fs.rmSync(path.join(UPLOAD_DIR, name), { force: true });
  };
  const attach = (id, ext, mimeType, over = {}) => ({ uploadId: id, fileName: `${id}.${ext}`, name: `file.${ext}`, mimeType, sizeBytes: 100, ...over });

  await check('the server reads a stored text file when the browser sent no text, and the browser’s text wins when it did', () => {
    const id = 'a0a0a0a0a0a0a0a0a0a0a0a0';
    const cleanup = stored(`${id}.txt`, 'Remote Work Policy\nThis policy applies to all employees.');
    try {
      const [read] = withText([attach(id, 'txt', 'text/plain')]);
      assert.match(read.text, /Remote Work Policy/);
      assert.equal(read.readBy, 'server');
      assert.equal(read.ocr, false);

      const [browser] = withText([attach(id, 'txt', 'text/plain', { text: 'from the browser' })]);
      assert.equal(browser.text, 'from the browser');
      assert.equal(browser.readBy, undefined);
    } finally {
      cleanup();
    }
  });

  await check('what the server cannot read, or must not, is left alone and never throws', () => {
    const id = 'b1b1b1b1b1b1b1b1b1b1b1b1';
    const cleanup = stored(`${id}.txt`, Buffer.from([0x50, 0x4b, 0x00, 0x03]));
    try {
      assert.equal(extractText(attach(id, 'txt', 'text/plain')), null, 'a binary file called text');
    } finally {
      cleanup();
    }
    assert.equal(extractText(attach('c2c2c2c2c2c2c2c2c2c2c2c2', 'pdf', 'application/pdf')), null, 'a type needing a real OCR');
    assert.equal(extractText(attach('d3d3d3d3d3d3d3d3d3d3d3d3', 'txt', 'text/plain')), null, 'a file that is not there');
    assert.equal(extractText({ fileName: '../../package.json', mimeType: 'text/plain' }), null, 'a path, not a stored name');
    const [same] = withText([attach('c2c2c2c2c2c2c2c2c2c2c2c2', 'pdf', 'application/pdf')]);
    assert.equal(same.text, undefined);
  });

  await check('through the chat: a file with no text is read by the server, reviewed, and its words are not kept', async () => {
    const id = 'e4e4e4e4e4e4e4e4e4e4e4e4';
    const cleanup = stored(`${id}.txt`, 'Remote Work Policy\nThis policy applies to all employees. Issued on 2026-01-01.');
    try {
      const { call, state } = gateway();
      const { status, body } = await call('POST', '/ai/chat', { message: 'file this', attachments: [attach(id, 'txt', 'text/plain', { name: 'Remote-Work-Policy.txt' })] });
      assert.equal(status, 201);
      assert.equal(body.run.toolId, 'review-document');
      assert.equal(body.run.actions[0].params.category, 'policy');
      const thread = state.aiConversations[0];
      assert.equal(JSON.stringify(thread.messages[0]).includes('applies to all employees'), false);
    } finally {
      cleanup();
    }
  });

  /* ------------------------------- 4. role permissions --------------------------- */

  await check('the matrix: HR administrator may do everything; read-only may read, not propose, not see pay', () => {
    const tools = registry.list();
    const [admin, viewer] = permissions.matrix(tools);
    assert.equal(admin.tools.length, tools.length);
    assert.ok(admin.decide && admin.confidential && admin.sensitive);

    assert.ok(viewer.tools.length > 0 && viewer.tools.length < tools.length);
    for (const tool of tools.filter((item) => item.kind === 'action')) assert.ok(!viewer.tools.includes(tool.id), tool.id);
    for (const tool of tools.filter((item) => item.module === 'payroll')) assert.ok(!viewer.tools.includes(tool.id), tool.id);
    assert.ok(viewer.tools.includes('leave-conflict-check') && viewer.tools.includes('hr-data-query'));
    assert.deepEqual([viewer.decide, viewer.confidential, viewer.sensitive], [false, false, false]);
  });

  await check('a role the matrix does not know has nothing allowed, and a missing user is the one dev role', () => {
    assert.equal(permissions.roleOf({ role: 'contractor' }), null);
    assert.equal(permissions.canUseTool(null, registry.get('hr-data-query')).ok, false);
    assert.equal(permissions.canUseLookup(null, 'headcount').ok, false);
    assert.equal(permissions.canDecide(null), false);
    assert.equal(permissions.roleOf(null), 'hr-admin');
  });

  await check('a tool the role may not use is refused with a 403 that says why, and nothing is stored', async () => {
    const { call, state } = gateway();
    for (const toolId of ['payroll-validation', 'decide-leave', 'draft-announcement']) {
      const { status, body } = await call('POST', '/ai/run', { toolId, input: {} }, READ_ONLY);
      assert.equal(status, 403, toolId);
      assert.match(body.message, /Your role \(Read-only\)/);
    }
    assert.equal(state.aiRuns.length, 0);
    assert.equal((await call('POST', '/ai/run', { toolId: 'leave-conflict-check', input: { leaveRequestId: pending.id } }, READ_ONLY)).status, 201);
  });

  await check('in the chat a refused tool answers in words instead of failing, and a forced tool is refused', async () => {
    const { call } = gateway();
    const asked = await call('POST', '/ai/chat', { message: `approve the leave for ${leaver.fullName}` }, READ_ONLY);
    assert.equal(asked.status, 201);
    assert.equal(asked.body.run.toolId, 'hr-data-query');
    assert.match(asked.body.message.content, /Your role \(Read-only\)/);
    assert.equal(asked.body.run.actions, null);

    const forced = await call('POST', '/ai/chat', { message: 'approve it', toolId: 'decide-leave' }, READ_ONLY);
    assert.equal(forced.status, 403);
  });

  await check('a lookup of pay, the audit trail or ratings is withheld from a role that may not see it, and says so', async () => {
    const { call } = gateway();
    for (const message of ['payroll total last month', 'show the payroll runs', 'who changed payroll recently', 'who has no salary structure']) {
      const asked = await call('POST', '/ai/chat', { message }, READ_ONLY);
      assert.equal(asked.body.run.data.withheld, true, message);
      assert.match(asked.body.message.content, /Your role \(Read-only\) cannot see that information/);
      const admin = await call('POST', '/ai/chat', { message });
      assert.notEqual(admin.body.run.data.withheld, true, message);
    }
  });

  await check('a person’s pay is not in an answer for a role that may not see it, even when asked for by name', async () => {
    const { call } = gateway();
    const withPay = await call('POST', '/ai/chat', { message: `tell me about ${person.fullName} and their salary` });
    const without = await call('POST', '/ai/chat', { message: `tell me about ${person.fullName} and their salary` }, READ_ONLY);
    assert.equal(withPay.body.run.data.sensitiveShown, true);
    assert.equal(without.body.run.data.sensitiveShown, false);
    assert.doesNotMatch(without.body.message.content, /monthly gross|basic|net pay/i);
  });

  await check('confidential documents need both keys: the setting and a role that may see them', () => {
    const settings = { ai: { allowConfidentialDocuments: true } };
    const source = { get: (name) => ({ value: () => (name === 'documents' ? [{ id: 'a', confidential: true }, { id: 'b', confidential: false }] : []) }) };
    assert.equal(createDbView(source, settings, 'hr-admin').get('documents').length, 2);
    assert.equal(createDbView(source, settings, 'read-only').get('documents').length, 1);
    assert.equal(createDbView(source, { ai: { allowConfidentialDocuments: false } }, 'hr-admin').get('documents').length, 1);
  });

  await check('a role that may not decide cannot confirm or dismiss a proposal, and the proposal stays open', async () => {
    const { call, state } = gateway();
    const made = await call('POST', '/ai/chat', { message: `approve the leave for ${leaver.fullName}` });
    const run = made.body.run;
    const actionId = run.actions[0].id;

    const refused = await call('POST', `/ai/runs/${run.id}/actions/${actionId}`, { outcome: 'dismissed' }, READ_ONLY);
    assert.equal(refused.status, 403);
    assert.equal(state.aiRuns.find((item) => item.id === run.id).actions[0].status, 'proposed');

    const allowed = await call('POST', `/ai/runs/${run.id}/actions/${actionId}`, { outcome: 'dismissed' });
    assert.equal(allowed.status, 200);
  });

  await check('settings still apply on top of the role: a tool switched off is off for the administrator too', async () => {
    const { call } = gateway({ settings: { features: { leaveConflictCheck: false } } });
    const { status } = await call('POST', '/ai/run', { toolId: 'leave-conflict-check', input: { leaveRequestId: pending.id } });
    assert.equal(status, 403);
  });

  console.log(`${passed} readiness checks passed`);
})();
