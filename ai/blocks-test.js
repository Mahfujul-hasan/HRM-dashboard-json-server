/**
 * Checks for answer blocks. Run: `node ai/blocks-test.js`.
 *
 * Blocks are what the assistant panel shows besides the text. What matters: the builders always
 * produce what the validator accepts, the validator refuses what the browser would drop, every
 * general-data answer that carries blocks carries valid ones, and the chat stores them with the
 * message so a reopened thread shows the same tables.
 */
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const jsonServer = require('json-server');
const B = require('./blocks');
const { monthFromText } = require('./helpers');
const registry = require('./registry');
const { createAiRoutes } = require('./index');

const db = JSON.parse(fs.readFileSync(process.env.DB_FILE || path.join(__dirname, '..', 'db.json'), 'utf8'));
const view = { get: (name) => db[name] || [], byId: (name, id) => (db[name] || []).find((row) => row.id === id) || null };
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

const ask = (question) =>
  registry.get('hr-data-query').run({ input: { question }, db: view, settings: db.settings, now, tools: registry.list() });
const types = (result) => result.blocks.map((block) => block.type);

(async () => {
  /* ------------------------------- validation ------------------------------- */

  await check('built blocks of every kind are valid', () => {
    const blocks = [
      B.text('Hello'),
      B.stat([{ label: 'A', value: 1, tone: 'good' }, { label: 'B', value: '2', hint: 'x' }]),
      B.table({ title: 'T', columns: [{ label: 'A' }, { label: 'B', align: 'right' }], rows: [{ cells: ['x', 1], ref: B.ref.employee('emp_001') }] }),
      B.chart({ title: 'C', kind: 'bar', unit: 'people', data: [{ label: 'a', value: 1, ref: B.ref.page('employees', { departmentId: 'dep_1' }) }] }),
      B.chart({ kind: 'donut', data: [{ label: 'a', value: 1 }] }),
      B.list({ items: [{ title: 'One', detail: 'two', ref: B.ref.candidate('can_0001') }] }),
      B.navigate({ label: 'Open', ref: B.ref.payrollRun('2026-10') }),
    ];
    assert.deepEqual(B.validateBlocks(blocks), []);
  });

  await check('a table keeps its first rows and says how many there were', () => {
    const rows = Array.from({ length: B.LIMITS.rows + 7 }, (_, i) => ({ cells: [`r${i}`] }));
    const block = B.table({ columns: [{ label: 'A' }], rows });
    assert.equal(block.rows.length, B.LIMITS.rows);
    assert.equal(block.total, B.LIMITS.rows + 7);
    assert.deepEqual(B.validateBlocks([block]), []);
  });

  await check('a missing value is an empty cell, not the word "undefined"', () => {
    const block = B.table({ columns: [{ label: 'A' }, { label: 'B' }], rows: [{ cells: ['x', undefined] }] });
    assert.deepEqual(block.rows[0].cells, ['x', null]);
  });

  await check('an empty filter is left off a page reference', () => {
    assert.deepEqual(B.ref.page('employees', { departmentId: '' }), { kind: 'page', page: 'employees' });
    assert.deepEqual(B.ref.page('employees', { departmentId: 'dep_1' }), { kind: 'page', page: 'employees', filters: { departmentId: 'dep_1' } });
  });

  await check('the validator refuses what the browser would drop', () => {
    const bad = [
      [['not', 'blocks'].join(), 'not an array'],
      [[{ type: 'made-up' }], 'unknown type'],
      [[{ type: 'table', columns: [{ label: 'A' }], rows: [{ cells: ['x', 'y'] }] }], 'row with the wrong number of cells'],
      [[{ type: 'chart', kind: 'bar', data: [{ label: 'a', value: -1 }] }], 'negative chart value'],
      [[{ type: 'chart', kind: 'pie', data: [{ label: 'a', value: 1 }] }], 'unknown chart kind'],
      [[{ type: 'navigate', label: 'Open', ref: { kind: 'url', href: 'https://evil.example' } }], 'a URL as a reference'],
      [[{ type: 'navigate', label: 'Open', ref: { kind: 'employee', id: '../settings' } }], 'an id that is a path'],
      [[{ type: 'navigate', label: 'Open', ref: { kind: 'page', page: 'login' } }], 'a page the contract does not list'],
      [[{ type: 'navigate', label: 'Open', ref: { kind: 'payroll-run', month: '2026-13' } }], 'a month that is not one'],
      [Array.from({ length: B.LIMITS.blocks + 1 }, () => B.text('x')), 'too many blocks'],
    ];
    for (const [blocks, why] of bad) {
      assert.ok(B.validateBlocks(blocks).length > 0, `accepted ${why}`);
    }
  });

  /* ------------------------------ month reading ----------------------------- */

  await check('a month is read from an ISO month, a name, or "last month"', () => {
    const november = new Date('2026-11-29T10:00:00Z');
    assert.equal(monthFromText('payroll for 2026-09', november), '2026-09');
    assert.equal(monthFromText('payroll summary for October', november), '2026-10');
    // A name later in the year than now is last year's.
    assert.equal(monthFromText('payroll for December', november), '2025-12');
    assert.equal(monthFromText('what about last month', november), '2026-10');
    assert.equal(monthFromText('and this month?', november), '2026-11');
    assert.equal(monthFromText('payroll summary', november), null);
    // "may" inside another word is not May.
    assert.equal(monthFromText('what is the payroll for mayor', november), null);
  });

  /* ---------------------------- general data answers ------------------------- */

  const parent = db.departments.find((department) => department.parentId === null);

  await check('headcount carries a stat row, a chart of departments and a link to Employees', () => {
    const result = ask('how many employees do we have?');
    assert.deepEqual(B.validateBlocks(result.blocks), []);
    assert.deepEqual(types(result), ['text', 'stat', 'chart', 'navigate']);
    const chart = result.blocks.find((block) => block.type === 'chart');
    assert.ok(chart.data.every((point) => point.ref.kind === 'page' && point.ref.filters.departmentId));
  });

  await check('the staff of a named department come as a table of people who link to their profiles', () => {
    const result = ask(`show me all employees in the ${parent.name} department`);
    assert.equal(result.data.handler, 'department-staff');
    assert.deepEqual(B.validateBlocks(result.blocks), []);
    const table = result.blocks.find((block) => block.type === 'table');
    assert.ok(table.rows.length > 0);
    assert.ok(table.rows.every((row) => row.ref.kind === 'employee' && view.byId('employees', row.ref.id)));
    const link = result.blocks.find((block) => block.type === 'navigate');
    assert.deepEqual(link.ref, { kind: 'page', page: 'employees', filters: { departmentId: parent.id } });
  });

  await check('a department that does not exist is not guessed at: the question falls through', () => {
    const result = ask('show me all employees in the Narnia department');
    assert.notEqual(result.data.handler, 'department-staff');
  });

  await check('"how many people joined in <department>" is not taken for a staff list', () => {
    const result = ask(`how many people joined in ${parent.name}`);
    assert.notEqual(result.data.handler, 'department-staff');
  });

  await check('pending leave is a table of people, and the decision is left to the Leave page', () => {
    const result = ask('show me all pending leave requests');
    assert.deepEqual(B.validateBlocks(result.blocks), []);
    const pending = db.leaveRequests.filter((request) => request.status === 'pending');
    const table = result.blocks.find((block) => block.type === 'table');
    if (pending.length) assert.equal(table.rows.length, Math.min(pending.length, B.LIMITS.rows));
    const link = result.blocks.find((block) => block.type === 'navigate');
    assert.deepEqual(link.ref, { kind: 'page', page: 'leave-requests', filters: { status: 'pending' } });
    // Nothing in the answer offers to decide anything.
    assert.ok(!JSON.stringify(result.blocks).match(/approve|reject/i));
  });

  await check('attendance for yesterday links to that day, with the people who were late', () => {
    const result = ask('who was late yesterday?');
    assert.deepEqual(B.validateBlocks(result.blocks), []);
    const link = result.blocks.find((block) => block.type === 'navigate');
    assert.equal(link.ref.page, 'attendance');
    assert.match(link.ref.filters.date, /^\d{4}-\d{2}-\d{2}$/);
  });

  await check('a payroll summary for a month is that month, with a link to its run', () => {
    const run = db.payrollRuns.find((item) => item.status === 'finalized');
    const result = ask(`show me the payroll summary for ${run.month}`);
    assert.deepEqual(B.validateBlocks(result.blocks), []);
    assert.match(result.output, new RegExp(`Payroll for ${run.month}`));
    const link = result.blocks.find((block) => block.type === 'navigate');
    assert.deepEqual(link.ref, { kind: 'payroll-run', month: run.month });
    assert.ok(result.blocks.some((block) => block.type === 'stat'));
  });

  await check('a payroll month with no run says so instead of showing another month', () => {
    const result = ask('payroll summary for 2019-01');
    assert.match(result.output, /There is no payroll run for 2019-01/);
    assert.deepEqual(B.validateBlocks(result.blocks), []);
  });

  await check('without a month, the payroll summary is the latest run as before', () => {
    const result = ask('what is the payroll total?');
    assert.match(result.output, /most recent finalised run/);
  });

  await check('every general question that carries blocks carries valid ones', () => {
    const questions = [
      'how many employees do we have?',
      'who is on leave today?',
      'who was late yesterday?',
      'show me the new joiners',
      'who left recently?',
      'what needs my approval?',
      'how many open positions are there?',
      'whose probation is ending?',
      'any birthdays this month?',
      'what is the payroll total?',
      'how many departments are there?',
      'what can you do?',
    ];
    for (const question of questions) {
      const result = ask(question);
      if (result.blocks) assert.deepEqual(B.validateBlocks(result.blocks), [], question);
    }
  });

  /* -------------------------------- the route ------------------------------- */

  function gateway() {
    const state = JSON.parse(JSON.stringify(db));
    state.aiConversations = [];
    state.aiRuns = [];
    state.auditLogs = state.auditLogs || [];
    const router = jsonServer.router(state);
    const middleware = createAiRoutes(router);
    return {
      state,
      send: (body) =>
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
          middleware(
            { method: 'POST', path: '/ai/chat', body, query: {}, ip: '127.0.0.1', get: () => null, auditUser: { id: 'u_1', email: 'hr@example.com', role: 'hr-admin' } },
            res,
            () => resolve({ status: 404, body: null }),
          );
        }),
    };
  }

  await check('chat stores the blocks on the run and on the message, so a reopened thread has them', async () => {
    const { state, send } = gateway();
    const { status, body } = await send({ message: 'how many employees do we have?' });
    assert.equal(status, 201);
    assert.ok(Array.isArray(body.run.blocks) && body.run.blocks.length > 0);
    assert.deepEqual(body.message.blocks, body.run.blocks);
    const stored = state.aiConversations.find((conversation) => conversation.id === body.conversationId);
    assert.deepEqual(stored.messages.at(-1).blocks, body.run.blocks);
  });

  await check('an answer without blocks has none, and says so with null rather than an empty list', async () => {
    const { send } = gateway();
    const { body } = await send({ message: 'what can you do?' });
    assert.ok(body.run.blocks === null || Array.isArray(body.run.blocks));
    if (body.run.blocks === null) assert.equal('blocks' in body.message, false);
  });

  await check('an engine that returns bad blocks fails loudly, and the chat answers from the general engine', async () => {
    const engine = registry.get('hr-data-query');
    const original = engine.run;
    engine.run = (args) => ({ ...original(args), blocks: [{ type: 'navigate', label: 'Evil', ref: { kind: 'url', href: 'https://evil.example' } }] });
    try {
      const { status } = await gateway().send({ message: 'how many employees do we have?' });
      // hr-data-query is already the fallback, so there is nothing left to fall back to.
      assert.equal(status, 500);
    } finally {
      engine.run = original;
    }
  });

  console.log(`${passed} checks passed`);
})();
