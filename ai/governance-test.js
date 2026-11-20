/* AI governance figures. Run: node ai/governance-test.js */
const assert = require('node:assert/strict');
const { buildGovernance, summariseTools, overrideLog, MIN_DECIDED } = require('./governance');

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

let n = 0;
const run = (over = {}) => ({
  id: `air_${(n += 1)}`,
  toolId: 'attendance-insight',
  module: 'attendance',
  status: 'draft',
  confidence: 0.7,
  editedOutput: null,
  previousRunId: null,
  routing: null,
  createdBy: 'u_1',
  createdAt: '2026-11-10T09:00:00.000Z',
  ...over,
});

const only = (runs, toolId) => summariseTools(runs).find((tool) => tool.toolId === toolId);

check('runs are counted by decision, and awaiting means not yet decided', () => {
  const tool = only(
    [run({ status: 'approved' }), run({ status: 'approved' }), run({ status: 'rejected' }), run()],
    'attendance-insight',
  );
  assert.deepEqual([tool.runs, tool.approved, tool.rejected, tool.awaiting], [4, 2, 1, 1]);
});

check('the approval rate is out of what was decided, not out of everything generated', () => {
  const tool = only([run({ status: 'approved' }), run({ status: 'rejected' }), run(), run(), run()], 'attendance-insight');
  assert.equal(tool.decided, 2);
  assert.equal(tool.approvalRate, 50);
  assert.equal(tool.rejectionRate, 50);
});

check('with nothing decided there is no rate, not a rate of zero', () => {
  const tool = only([run(), run()], 'attendance-insight');
  assert.equal(tool.approvalRate, null);
  assert.equal(tool.rejectionRate, null);
  assert.equal(tool.flagged, false);
});

check('edits, regenerations and overrides are counted from the runs', () => {
  const tool = only(
    [
      run({ editedOutput: 'my wording' }),
      run({ editedOutput: '   ' }),
      run({ previousRunId: 'air_x' }),
      run({ routing: { chosenBy: 'user', overriddenFrom: 'hr-data-query' } }),
      run({ routing: { chosenBy: 'router' } }),
    ],
    'attendance-insight',
  );
  assert.equal(tool.edited, 1, 'a blank edit is not an edit');
  assert.equal(tool.regenerated, 1);
  assert.equal(tool.overridden, 1);
});

check('average confidence is a whole percent, and low-confidence approvals are counted', () => {
  const tool = only(
    [run({ confidence: 0.4, status: 'approved' }), run({ confidence: 0.8, status: 'approved' }), run({ confidence: 0.3 })],
    'attendance-insight',
  );
  assert.equal(tool.averageConfidence, 50);
  assert.equal(tool.lowConfidenceApproved, 1);
});

check('a tool is flagged only with enough decisions and a high rejection rate', () => {
  const many = (rejected, approved) => [
    ...Array.from({ length: rejected }, () => run({ status: 'rejected' })),
    ...Array.from({ length: approved }, () => run({ status: 'approved' })),
  ];
  assert.equal(only(many(MIN_DECIDED - 1, 0), 'attendance-insight').flagged, false, 'too few decisions to say');
  assert.equal(only(many(2, 3), 'attendance-insight').flagged, true, '40% of 5');
  assert.equal(only(many(1, 4), 'attendance-insight').flagged, false, '20%');
});

check('tools are listed busiest first, then by name', () => {
  const tools = summariseTools([
    run({ toolId: 'b-tool' }),
    run({ toolId: 'a-tool' }),
    run({ toolId: 'c-tool' }),
    run({ toolId: 'c-tool' }),
  ]);
  assert.deepEqual(tools.map((tool) => tool.toolId), ['c-tool', 'a-tool', 'b-tool']);
});

check('the override log lists only runs where a person chose the tool, newest first, with what it replaced', () => {
  const log = overrideLog([
    run({ id: 'a', createdAt: '2026-11-01T00:00:00.000Z', routing: { chosenBy: 'user', overriddenFrom: 'hr-data-query' } }),
    run({ id: 'b', routing: { chosenBy: 'router' } }),
    run({ id: 'c', createdAt: '2026-11-09T00:00:00.000Z', routing: { chosenBy: 'user', overriddenFrom: null } }),
    run({ id: 'd', routing: null }),
  ]);
  assert.deepEqual(log.map((item) => item.runId), ['c', 'a']);
  assert.equal(log[1].replacedToolId, 'hr-data-query');
  assert.equal(log[0].replacedToolId, null);
});

check('the period keeps only runs created inside it, ends included', () => {
  const runs = [
    run({ createdAt: '2026-10-31T23:00:00.000Z' }),
    run({ createdAt: '2026-11-01T00:00:00.000Z' }),
    run({ createdAt: '2026-11-30T23:59:00.000Z' }),
    run({ createdAt: '2026-12-01T00:00:00.000Z' }),
  ];
  assert.equal(buildGovernance(runs, { from: '2026-11-01', to: '2026-11-30' }).totals.runs, 2);
  assert.equal(buildGovernance(runs, {}).totals.runs, 4);
});

check('the totals add up and agree with the tools', () => {
  const g = buildGovernance([
    run({ status: 'approved' }),
    run({ status: 'approved', toolId: 'x' }),
    run({ status: 'rejected', toolId: 'x' }),
    run(),
    run({ routing: { chosenBy: 'user', overriddenFrom: 'y' } }),
  ]);
  assert.equal(g.totals.runs, 5);
  assert.equal(g.totals.approved + g.totals.rejected + g.totals.awaiting, 5);
  assert.equal(g.totals.approvalRate, 67);
  assert.equal(g.totals.overridden, 1);
  assert.equal(g.tools.reduce((sum, tool) => sum + tool.runs, 0), g.totals.runs);
});

check('no runs gives empty, honest figures', () => {
  const g = buildGovernance([]);
  assert.equal(g.totals.runs, 0);
  assert.equal(g.totals.approvalRate, null);
  assert.deepEqual(g.tools, []);
  assert.deepEqual(g.overrides, []);
});

console.log(`${passed} checks passed`);
