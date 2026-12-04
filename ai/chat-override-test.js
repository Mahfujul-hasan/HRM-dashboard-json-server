/**
 * Checks for "use a different tool" in the assistant chat. Run: `node ai/chat-override-test.js`.
 *
 * The person can send the same message to a tool they pick instead of the one the router chose.
 * What matters: the tool still needs what it needs (no running on a guess), a switched-off tool
 * stays off, and the run records what it replaced so an override log can be built from it.
 */
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const jsonServer = require('json-server');
const { routeToTool, INTENTS } = require('./router');
const registry = require('./registry');
const { createAiRoutes } = require('./index');

const db = JSON.parse(fs.readFileSync(process.env.DB_FILE || path.join(__dirname, '..', 'db.json'), 'utf8'));
const view = { get: (name) => db[name] || [], byId: (name, id) => (db[name] || []).find((row) => row.id === id) || null };
const now = new Date();
const employee = db.employees.find((item) => item.status === 'active');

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

/* ------------------------------ routeToTool ------------------------------- */

check('the general data engine can always be chosen, and takes the message as its question', () => {
  const routing = routeToTool({ toolId: 'hr-data-query', message: 'who is late?', db: view, now });
  assert.equal(routing.toolId, 'hr-data-query');
  assert.deepEqual(routing.input, { question: 'who is late?' });
  assert.equal(routing.reason, 'Chosen by you.');
});

check('a tool that needs a subject is refused without one, and says what is missing', () => {
  assert.throws(
    () => routeToTool({ toolId: 'skill-gap-analyzer', message: 'what are the gaps?', db: view, now }),
    (error) => error.status === 400 && /needs employeeId/.test(error.message),
  );
});

check('the same tool runs once the message names the person, with the input built from it', () => {
  const routing = routeToTool({
    toolId: 'skill-gap-analyzer',
    message: `what is the skill gap for ${employee.fullName}?`,
    db: view,
    now,
  });
  assert.equal(routing.toolId, 'skill-gap-analyzer');
  assert.equal(routing.input.employeeId, employee.id);
});

check('a subject carried from earlier in the thread counts', () => {
  const routing = routeToTool({
    toolId: 'skill-gap-analyzer',
    message: 'and the skill gap?',
    db: view,
    now,
    context: { employeeId: employee.id },
  });
  assert.equal(routing.input.employeeId, employee.id);
});

check('a tool with no way to be built from a message cannot be chosen from the chat', () => {
  const withIntent = new Set(INTENTS.map((intent) => intent.toolId));
  const without = registry.list().map((tool) => tool.id).filter((id) => id !== 'hr-data-query' && !withIntent.has(id));
  if (!without.length) return;
  assert.throws(
    () => routeToTool({ toolId: without[0], message: 'hello', db: view, now }),
    (error) => error.status === 400 && /cannot be run from a chat message/.test(error.message),
  );
});

/* --------------------------------- the route ------------------------------- */

async function checkAsync(name, fn) {
  try {
    await fn();
    passed += 1;
  } catch (error) {
    console.error(`FAIL  ${name}
      ${error.message}`);
    process.exitCode = 1;
  }
}

function gateway(settingsPatch = {}) {
  const state = JSON.parse(JSON.stringify(db));
  state.aiConversations = [];
  state.aiRuns = [];
  state.auditLogs = state.auditLogs || [];
  state.settings = { ...state.settings, ai: { ...state.settings.ai, ...settingsPatch } };
  const router = jsonServer.router(state);
  const middleware = createAiRoutes(router);
  return (body) =>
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
      middleware({ method: 'POST', path: '/ai/chat', body, query: {}, ip: '127.0.0.1', get: () => null, auditUser: { id: 'u_1', email: 'hr@example.com', role: 'hr-admin' } }, res, () => resolve({ status: 404, body: null }));
    });
}

(async () => {
await checkAsync('chat without an override is unchanged: no override is recorded', async () => {
  const send = gateway();
  const { status, body } = await send({ message: 'how many employees do we have?' });
  assert.equal(status, 201);
  assert.equal(body.run.routing.overriddenFrom, undefined);
  assert.equal(body.run.routing.chosenBy, undefined);
});

await checkAsync('an override runs the chosen tool and records what it replaced', async () => {
  const send = gateway();
  const { status, body } = await send({ message: 'who was late?', toolId: 'attendance-insight', overrideOf: 'hr-data-query' });
  assert.equal(status, 201);
  assert.equal(body.run.toolId, 'attendance-insight');
  assert.equal(body.run.routing.chosenBy, 'user');
  assert.equal(body.run.routing.overriddenFrom, 'hr-data-query');
  assert.equal(body.routing.toolId, 'attendance-insight');
  assert.equal(body.run.status, 'draft');
});

await checkAsync('an override needing a subject that is not named is refused, not run on a guess', async () => {
  const send = gateway();
  const { status, body } = await send({ message: 'what are the gaps?', toolId: 'skill-gap-analyzer', overrideOf: 'hr-data-query' });
  assert.equal(status, 400);
  assert.match(body.message, /needs employeeId/);
});

await checkAsync('an unknown tool is refused', async () => {
  const { status, body } = await gateway()({ message: 'hi', toolId: 'no-such-tool' });
  assert.equal(status, 400);
  assert.match(body.message, /Unknown AI tool/);
});

await checkAsync('a tool switched off in AI settings cannot be chosen', async () => {
  const send = gateway({ features: { ...db.settings.ai.features, attendanceInsight: false } });
  const { status, body } = await send({ message: 'who was late?', toolId: 'attendance-insight' });
  assert.equal(status, 403);
  assert.match(body.message, /switched off/);
});

await checkAsync('an override naming a tool it did not replace records no origin', async () => {
  const { body } = await gateway()({ message: 'who was late?', toolId: 'attendance-insight', overrideOf: 'made-up' });
  assert.equal(body.run.routing.overriddenFrom, null);
  assert.equal(body.run.routing.chosenBy, 'user');
});

console.log(`${passed} checks passed`);
})();
