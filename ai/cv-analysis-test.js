/**
 * Checks for the CV analysis. Run: `node ai/cv-analysis-test.js`.
 *
 * Pins what the candidate extractor reads from a CV, that it never invents a field the text does
 * not support, and that the engine reports where the CV and the candidate record disagree without
 * ever changing the record or offering a decision.
 */
const assert = require('node:assert/strict');
const registry = require('./registry');
const helpers = require('./helpers');
const { extractCandidateProposals } = require('./candidate-extraction');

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

const CV = `Ada Lovelace
Email: ada.lovelace@example.com
Phone: (415) 555-0100

Summary
Software engineer with 7 years of experience building data systems.

Senior Engineer at Analytical Engines, March 2021 - Present

Skills: TypeScript, React, SQL, Agile

Education
BSc Mathematics, Oxford University, 2012

Certifications
AWS Certified Developer
Scrum Master (PSM I)

Notice period: 2 months
Referee: Vern Hills (208) 897-4563
`;

const one = (proposals, field) => proposals.find((item) => item.field === field);

test('reads the core fields, each with the line it came from', () => {
  const proposals = extractCandidateProposals(CV);
  assert.equal(one(proposals, 'fullName').value, 'Ada Lovelace');
  assert.equal(one(proposals, 'email').value, 'ada.lovelace@example.com');
  assert.equal(one(proposals, 'phone').value, '(415) 555-0100');
  assert.equal(one(proposals, 'experienceYears').value, 7);
  assert.deepEqual(one(proposals, 'skills').value, ['TypeScript', 'React', 'SQL', 'Agile']);
  for (const proposal of proposals) {
    assert.ok(proposal.evidence, `${proposal.field} has evidence`);
    assert.ok(proposal.confidence > 0 && proposal.confidence < 1, `${proposal.field} confidence`);
    assert.ok(proposal.id, `${proposal.field} has an id`);
  }
});

test('reads the current role from a "Title at Company ... Present" line', () => {
  const proposals = extractCandidateProposals(CV);
  assert.equal(one(proposals, 'currentTitle').value, 'Senior Engineer');
  assert.equal(one(proposals, 'currentCompany').value, 'Analytical Engines');
});

test('reads education, certifications under a heading, and the notice period in days', () => {
  const proposals = extractCandidateProposals(CV);
  assert.match(one(proposals, 'education').value, /BSc Mathematics, Oxford University, 2012/);
  assert.deepEqual(one(proposals, 'certifications').value, ['AWS Certified Developer', 'Scrum Master (PSM I)']);
  assert.equal(one(proposals, 'noticePeriodDays').value, 60);
});

test('never takes a referee’s number as the candidate’s', () => {
  const noOwnPhone = CV.replace('Phone: (415) 555-0100\n', '');
  const proposals = extractCandidateProposals(noOwnPhone);
  assert.equal(one(proposals, 'phone'), undefined);
});

test('proposes nothing for text with nothing to read, rather than guessing', () => {
  assert.deepEqual(extractCandidateProposals('lorem ipsum dolor sit amet'), []);
  assert.deepEqual(extractCandidateProposals(''), []);
});

test('falls back to known skill words, with a note and lower confidence', () => {
  const proposals = extractCandidateProposals('Some Person\nI have used Python and Docker daily.');
  const skills = one(proposals, 'skills');
  assert.deepEqual(skills.value, ['Python', 'Docker']);
  assert.ok(skills.confidence < 0.7);
  assert.ok(skills.note);
});

/* ------------------------------ the engine ------------------------------ */

const engine = registry.get('analyze-candidate-cv');
const settings = { company: { name: 'Northwind' } };
const candidate = {
  id: 'c1',
  jobId: 'j1',
  fullName: 'Ada Lovelace',
  email: 'ada@old-address.example',
  phone: '(415) 555-0100',
  currentTitle: 'Senior Engineer',
  currentCompany: 'Analytical Engines',
  experienceYears: 5,
  education: 'BSc Mathematics',
  skills: ['TypeScript', 'SQL'],
  noticePeriodDays: 30,
  expectedSalary: 90000,
  source: 'LinkedIn',
};
const db = {
  get: () => [],
  byId: (name, id) =>
    JSON.parse(JSON.stringify(name === 'candidates' && id === 'c1' ? candidate : name === 'jobs' && id === 'j1' ? { id: 'j1', title: 'Engineer' } : null)),
};
const run = (input) => engine.run({ input, db, settings, now: new Date('2026-11-18T00:00:00Z'), helpers, tools: [] });

test('reports where the CV and the record disagree, and does not touch the record', () => {
  const before = JSON.stringify(candidate);
  const result = run({ candidateId: 'c1', cvText: CV });
  assert.equal(JSON.stringify(candidate), before);
  assert.match(result.output, /Differs from the record/);
  assert.match(result.output, /Email: the CV says "ada.lovelace@example.com"/);
  assert.match(result.output, /Experience: the CV says 7 year\(s\), the record says 5/);
  assert.match(result.output, /Skills in the CV but not on the record: React, Agile/);
  assert.equal(result.data.target, 'candidate');
  assert.equal(result.data.candidateId, 'c1');
  assert.ok(result.data.proposals.length > 5);
});

test('never offers a decision, and says it must not screen anyone out', () => {
  const result = run({ candidateId: 'c1', cvText: CV });
  assert.equal(result.data.decisionAllowed, false);
  assert.match(result.limitation, /screen anyone out/);
  assert.ok(result.sources.some((item) => item.kind === 'document'));
});

test('says so when the CV text yields nothing, instead of inventing a summary', () => {
  const result = run({ candidateId: 'c1', cvText: 'lorem ipsum dolor sit amet' });
  assert.match(result.output, /No candidate details could be read/);
  assert.deepEqual(result.data.proposals, []);
});

test('without CV text, restates the record and says no CV was read', () => {
  const result = run({ candidateId: 'c1' });
  assert.match(result.output, /No CV text was supplied/);
  assert.deepEqual(result.data.proposals, []);
});

test('works on a CV alone, with no candidate record', () => {
  const result = run({ cvText: CV });
  assert.match(result.output, /CV summary — uploaded document/);
  assert.equal(result.data.candidateId, null);
  assert.ok(!/Differs from the record/.test(result.output));
});

test('refuses when given neither a candidate nor text', () => {
  assert.throws(() => run({}), /Provide a candidateId or the CV text/);
});

if (!process.exitCode) console.log(`cv-analysis: ${passed} checks passed`);
