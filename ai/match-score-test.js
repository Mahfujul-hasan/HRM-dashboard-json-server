/**
 * Checks for the candidate match score. Run: `node ai/match-score-test.js`.
 *
 * Pins the weighting, the strengths / gaps it reports, that a score never carries a hiring
 * decision, and that it changes nothing on the candidate.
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

const engine = registry.get('candidate-match-score');
const job = {
  id: 'j1',
  title: 'Frontend Engineer',
  requiredSkills: ['React', 'TypeScript', 'CSS', 'Testing'],
  niceToHaveSkills: ['GraphQL'],
  minExperienceYears: 4,
  salaryRange: { min: 70000, max: 100000 },
};
const strong = {
  id: 'c1',
  jobId: 'j1',
  fullName: 'Ada Lovelace',
  skills: ['react', 'TypeScript', 'CSS', 'Testing', 'GraphQL'],
  experienceYears: 6,
  expectedSalary: 90000,
};
const weak = { id: 'c2', jobId: 'j1', fullName: 'Bo Peep', skills: ['Excel'], experienceYears: 1, expectedSalary: 150000 };
const none = { id: 'c3', jobId: 'j1', fullName: 'No Skills', skills: [], experienceYears: 0, expectedSalary: 80000 };

const records = { candidates: [strong, weak, none], jobs: [job, { id: 'j2', title: 'Lead', requiredSkills: [], salaryRange: { min: 1, max: 2 } }] };
const db = {
  get: () => [],
  byId: (name, id) => JSON.parse(JSON.stringify((records[name] || []).find((item) => item.id === id) || null)),
};
const run = (input) => engine.run({ input, db, settings: {}, now: new Date('2026-11-18T00:00:00Z'), helpers, tools: [] });

test('a full match scores 100 and recommends a screening call', () => {
  const result = run({ candidateId: 'c1' });
  assert.equal(result.data.score, 100);
  assert.deepEqual(result.data.missing, []);
  assert.deepEqual(result.data.niceMatched, ['GraphQL']);
  assert.match(result.data.nextStep, /screening call/);
  assert.match(result.output, /No gaps against the required skills/);
});

test('weights skills 55%, experience 30%, salary fit 15%', () => {
  const result = run({ candidateId: 'c2' });
  const { skillScore, experienceScore, salaryFit, score } = result.data;
  assert.equal(skillScore, 0);
  assert.equal(experienceScore, 25);
  assert.equal(salaryFit, 50);
  assert.equal(score, Math.round(0 * 0.55 + 25 * 0.3 + 50 * 0.15));
  assert.deepEqual(result.data.matched, []);
  assert.deepEqual(result.data.missing, ['React', 'TypeScript', 'CSS', 'Testing']);
});

test('lists the strengths and the gaps by name', () => {
  const result = run({ candidateId: 'c1', jobId: 'j1' });
  assert.match(result.output, /Strengths/);
  const partial = run({ candidateId: 'c2' });
  assert.match(partial.output, /No recorded experience with React/);
});

test('a low score recommends HR review, never rejection', () => {
  const result = run({ candidateId: 'c3' });
  assert.ok(result.data.score < 45);
  assert.match(result.data.nextStep, /HR review/);
  assert.ok(!/reject|not suitable|decline|disqualif/i.test(result.data.nextStep));
});

test('never carries a decision, and says it cannot select or reject', () => {
  for (const candidateId of ['c1', 'c2', 'c3']) {
    const result = run({ candidateId });
    assert.equal(result.data.decisionAllowed, false);
    assert.match(result.output, /cannot select or reject/);
    assert.ok(result.limitation);
    assert.ok(result.sources.length >= 2);
  }
});

test('does not change the candidate', () => {
  const before = JSON.stringify(strong);
  run({ candidateId: 'c1' });
  assert.equal(JSON.stringify(strong), before);
});

test('scores against another vacancy when one is given', () => {
  const result = run({ candidateId: 'c1', jobId: 'j2' });
  assert.equal(result.data.jobId, 'j2');
});

test('refuses an unknown candidate or vacancy', () => {
  assert.throws(() => run({ candidateId: 'nope' }), /candidateId is required/);
  assert.throws(() => run({ candidateId: 'c1', jobId: 'nope' }), /job for this candidate was not found/);
});

if (!process.exitCode) console.log(`match-score: ${passed} checks passed`);
