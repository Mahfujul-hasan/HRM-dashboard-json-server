/**
 * AI settings are enforced by the gateway, not by the screens. Run: `node ai/ai-settings-test.js`.
 *
 * The master switch, the per-tool switches, prompt logging and confidential documents are checked
 * through the real middleware; retention is checked on the pure functions it is built from.
 */
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const jsonServer = require('json-server');
const low = require('lowdb');
const Memory = require('lowdb/adapters/Memory');

const { createAiRoutes, createDbView } = require('./index');
const retention = require('./retention');

const seed = JSON.parse(fs.readFileSync(process.env.DB_FILE || path.join(__dirname, '..', 'db.json'), 'utf8'));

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

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-11-20T10:00:00.000Z');
const ago = (days) => new Date(NOW.getTime() - days * DAY).toISOString();

/* ------------------------------- the gateway ------------------------------ */

function gateway(aiPatch = {}) {
  const state = JSON.parse(JSON.stringify(seed));
  state.aiRuns = [];
  state.aiConversations = [];
  state.auditLogs = [];
  state.settings = { ...state.settings, ai: { ...state.settings.ai, ...aiPatch } };
  const router = jsonServer.router(state);
  const middleware = createAiRoutes(router);
  retention.resetSweepClock();

  const call = (method, route, body = {}, user = { id: 'u_1', email: 'hr@example.com', role: 'hr-admin' }) =>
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
        { method, path: route, body, query: {}, ip: '127.0.0.1', get: () => null, auditUser: user },
        res,
        () => resolve({ status: 'next', body: null }),
      );
    });
  return { call, db: router.db, state };
}

const QUESTION = { question: 'how many employees do we have?' };

(async () => {
  await check('with AI switched off, nothing runs and the reason points at Settings', async () => {
    const { call } = gateway({ enabled: false });
    const run = await call('POST', '/ai/run', { toolId: 'hr-data-query', input: QUESTION });
    assert.equal(run.status, 403);
    assert.match(run.body.message, /Settings → AI/);

    const chat = await call('POST', '/ai/chat', { message: 'how many employees?' });
    assert.equal(chat.status, 403);
  });

  await check('one tool switched off blocks that tool and leaves the rest running', async () => {
    const { call } = gateway({ features: { ...seed.settings.ai.features, attendanceInsight: false } });
    const off = await call('POST', '/ai/run', { toolId: 'attendance-insight', input: {} });
    assert.equal(off.status, 403);
    assert.match(off.body.message, /attendance-insight is switched off/);

    const on = await call('POST', '/ai/run', { toolId: 'hr-data-query', input: QUESTION });
    assert.equal(on.status, 201);
  });

  await check('the tool catalogue says which tools are off and why', async () => {
    const { call } = gateway({ features: { ...seed.settings.ai.features, attendanceInsight: false } });
    const { body } = await call('GET', '/ai/tools');
    const off = body.find((tool) => tool.id === 'attendance-insight');
    assert.equal(off.enabled, false);
    assert.match(off.disabledReason, /switched off in Settings → AI/);
    const on = body.find((tool) => tool.id === 'hr-data-query');
    assert.equal(on.enabled, true);
    assert.equal(on.disabledReason, null);
  });

  await check('with prompt logging off, the run keeps neither the prompt nor the input', async () => {
    const { call } = gateway({ logPrompts: false });
    const { body } = await call('POST', '/ai/run', { toolId: 'hr-data-query', input: QUESTION });
    assert.equal(body.prompt, null);
    assert.equal(body.input, null);
    assert.ok(body.output, 'the answer is still produced and reviewable');
  });

  await check('confidential documents are invisible to the AI unless settings allow them', async () => {
    const closed = createDbView({ get: (name) => ({ value: () => seed[name] }) }, { ai: { allowConfidentialDocuments: false } });
    const open = createDbView({ get: (name) => ({ value: () => seed[name] }) }, { ai: { allowConfidentialDocuments: true } });
    assert.ok(seed.documents.some((document) => document.confidential));
    assert.ok(closed.get('documents').every((document) => !document.confidential));
    assert.ok(open.get('documents').some((document) => document.confidential));
    assert.equal(closed.allowConfidential, false);
  });

  /* ------------------------------- retention ------------------------------ */

  const store = (state = {}) => {
    const db = low(new Memory());
    db.setState({ aiRuns: [], aiConversations: [], auditLogs: [], settings: { ai: {} }, ...state });
    return db;
  };
  const run = (id, days, extra = {}) => ({ id, createdAt: ago(days), prompt: 'asked', input: { a: 1 }, ...extra });

  await check('retention defaults to 90 days when the setting is missing or nonsense', () => {
    assert.equal(retention.retentionDaysOf({}), 90);
    assert.equal(retention.retentionDaysOf({ ai: { retentionDays: 0 } }), 90);
    assert.equal(retention.retentionDaysOf({ ai: { retentionDays: -4 } }), 90);
    assert.equal(retention.retentionDaysOf({ ai: { retentionDays: 30 } }), 30);
  });

  await check('a plan counts what would go without deleting it', () => {
    const db = store({ aiRuns: [run('a', 100), run('b', 10), run('c', 91)] });
    const plan = retention.plan(db, { ai: { retentionDays: 90 } }, NOW);
    assert.equal(plan.expiredRuns, 2);
    assert.equal(plan.totalRuns, 3);
    assert.equal(db.get('aiRuns').value().length, 3, 'planning deletes nothing');
  });

  await check('a sweep deletes runs past retention, keeps the rest, and audits the counts only', () => {
    const db = store({ aiRuns: [run('old', 120), run('new', 5)] });
    const result = retention.sweep(db, { ai: { retentionDays: 90 } }, { now: NOW, user: { id: 'u_1', email: 'hr@x.dev' } });
    assert.equal(result.deletedRuns, 1);
    assert.deepEqual(db.get('aiRuns').value().map((item) => item.id), ['new']);

    const [entry] = db.get('auditLogs').value();
    assert.equal(entry.action, 'ai.retention.purge');
    assert.equal(entry.userId, 'u_1');
    assert.equal(entry.details.deletedRuns, 1);
    assert.equal(entry.details.manual, true);
    assert.ok(!JSON.stringify(entry).includes('asked'), 'the audit entry never repeats what was asked');
  });

  await check('a sweep that finds nothing writes no audit entry', () => {
    const db = store({ aiRuns: [run('new', 5)] });
    retention.sweep(db, { ai: { retentionDays: 90 } }, { now: NOW });
    assert.equal(db.get('auditLogs').value().length, 0);
  });

  await check('chat messages past retention go too, and an emptied thread is removed', () => {
    const message = (id, days) => ({ id, createdAt: ago(days), content: 'text' });
    const db = store({
      aiConversations: [
        { id: 'dead', messages: [message('m1', 200), message('m2', 199)] },
        { id: 'mixed', messages: [message('m3', 200), message('m4', 2)] },
        { id: 'live', messages: [message('m5', 1)] },
      ],
    });
    const result = retention.sweep(db, { ai: { retentionDays: 90 } }, { now: NOW });
    assert.equal(result.deletedMessages, 3);
    assert.equal(result.deletedConversations, 1);
    const left = db.get('aiConversations').value();
    assert.deepEqual(left.map((item) => item.id), ['mixed', 'live']);
    assert.deepEqual(left[0].messages.map((item) => item.id), ['m4']);
  });

  await check('switching prompt logging off scrubs prompts already stored', () => {
    const db = store({ aiRuns: [run('a', 1), run('b', 2, { prompt: null, input: null })] });
    const result = retention.sweep(db, { ai: { retentionDays: 90, logPrompts: false } }, { now: NOW });
    assert.equal(result.scrubbedPrompts, 1);
    assert.ok(db.get('aiRuns').value().every((item) => item.prompt === null && item.input === null));
  });

  await check('with prompt logging on, prompts are left alone', () => {
    const db = store({ aiRuns: [run('a', 1)] });
    const result = retention.sweep(db, { ai: { retentionDays: 90, logPrompts: true } }, { now: NOW });
    assert.equal(result.scrubbedPrompts, 0);
    assert.equal(db.get('aiRuns').value()[0].prompt, 'asked');
  });

  await check('the sweep runs at most once a minute, whatever the traffic', () => {
    const db = store({ aiRuns: [run('old', 120)] });
    retention.resetSweepClock();
    assert.equal(retention.sweepIfDue(db, NOW).deletedRuns, 1);
    db.get('aiRuns').push(run('old2', 120)).value();
    assert.equal(retention.sweepIfDue(db, new Date(NOW.getTime() + 10_000)), null);
    assert.equal(retention.sweepIfDue(db, new Date(NOW.getTime() + 61_000)).deletedRuns, 1);
  });

  await check('the retention routes show the plan and delete on request, attributed to a person', async () => {
    const { call, db } = gateway({ retentionDays: 30 });
    // One sweep has just happened, so the lazy sweep stays out of the way of what is checked here.
    retention.sweepIfDue(db, new Date());
    db.get('aiRuns').value().push(run('old', 60), run('new', 1));

    const plan = await call('GET', '/ai/retention');
    assert.equal(plan.body.retentionDays, 30);
    assert.equal(plan.body.expiredRuns, 1);
    assert.equal(db.get('aiRuns').value().length, 2, 'asking for the plan deletes nothing');

    const anonymous = await call('POST', '/ai/retention/purge', {}, null);
    assert.equal(anonymous.status, 401);
    assert.equal(db.get('aiRuns').value().length, 2);

    const purge = await call('POST', '/ai/retention/purge');
    assert.equal(purge.status, 200);
    assert.equal(purge.body.deletedRuns, 1);
    assert.deepEqual(db.get('aiRuns').value().map((item) => item.id), ['new']);
    assert.equal(db.get('auditLogs').value().at(-1).userId, 'u_1');
  });

  console.log(`${passed} checks passed`);
})();
