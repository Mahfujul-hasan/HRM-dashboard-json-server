/**
 * Checks for the recruitment email drafts. Run: `node ai/hr-email-test.js`.
 *
 * Pins that every kind of draft produces a subject and a body addressed to the candidate, that an
 * offer never invents compensation or a start date, and that drafting never sends or decides.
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

const engine = registry.get('draft-hr-email');
const records = {
  candidates: [{ id: 'c1', jobId: 'j1', fullName: 'Ada Lovelace', stage: 'selected' }],
  jobs: [{ id: 'j1', title: 'Frontend Engineer' }],
};
const db = {
  get: () => [],
  byId: (name, id) => JSON.parse(JSON.stringify((records[name] || []).find((item) => item.id === id) || null)),
};
const settings = { company: { name: 'Northwind' } };
const run = (input) => engine.run({ input, db, settings, now: new Date('2026-11-18T00:00:00Z'), helpers, tools: [] });

for (const kind of ['interview-invitation', 'follow-up', 'rejection', 'offer']) {
  test(`${kind}: has a subject, addresses the candidate and names the role`, () => {
    const result = run({ kind, candidateId: 'c1' });
    assert.match(result.output, /^Subject: .+/);
    assert.match(result.output, /Hello Ada Lovelace,/);
    assert.match(result.output, /Frontend Engineer/);
    assert.equal(result.data.kind, kind);
    assert.equal(result.data.candidateId, 'c1');
  });
}

test('the invitation carries the interview time it was given', () => {
  const result = run({ kind: 'interview-invitation', candidateId: 'c1', interviewDate: 'Fri, 20 Nov 2026 · 10:30' });
  assert.match(result.output, /on Fri, 20 Nov 2026 · 10:30/);
});

test('an offer without details leaves them as placeholders instead of inventing them', () => {
  const result = run({ kind: 'offer', candidateId: 'c1' });
  assert.deepEqual(result.data.placeholders, ['[start date — HR to confirm]', '[compensation — HR to confirm]']);
  assert.ok(!/\$\d/.test(result.output), 'no made-up amount');
});

test('an offer uses the start date and compensation HR gives, and has no placeholders left', () => {
  const result = run({ kind: 'offer', candidateId: 'c1', startDate: '4 Jan 2027', offeredSalary: 72000 });
  assert.deepEqual(result.data.placeholders, []);
  assert.match(result.output, /Start date: 4 Jan 2027/);
  assert.match(result.output, /\$72,000/);
});

test('other kinds have no placeholders', () => {
  for (const kind of ['interview-invitation', 'follow-up', 'rejection']) {
    assert.deepEqual(run({ kind, candidateId: 'c1' }).data.placeholders, []);
  }
});

test('a rejection includes a reason only when HR supplies one', () => {
  assert.ok(!/\(/.test(run({ kind: 'rejection', candidateId: 'c1' }).output.split('\n').find((l) => /decided not to/.test(l))));
  assert.match(run({ kind: 'rejection', candidateId: 'c1', reason: 'the role was filled' }).output, /\(the role was filled\)/);
});

test('drafting sends nothing and decides nothing', () => {
  const before = JSON.stringify(records);
  const result = run({ kind: 'rejection', candidateId: 'c1' });
  assert.equal(JSON.stringify(records), before);
  assert.match(result.output, /Nothing is sent automatically/);
  assert.equal(result.data.decisionAllowed, false);
  assert.ok(result.limitation);
  assert.ok(result.sources.length >= 1);
});

if (!process.exitCode) console.log(`hr-email: ${passed} checks passed`);
