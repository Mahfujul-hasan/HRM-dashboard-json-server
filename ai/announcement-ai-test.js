/**
 * Checks for the announcement drafting engine. Run: `node ai/announcement-ai-test.js`.
 *
 * What matters most: it never invents a date or contact (it leaves a visible placeholder),
 * it never publishes, and rewriting changes only the wording it was given.
 */
const assert = require('node:assert/strict');
const registry = require('./registry');
const router = require('./router');

const engine = registry.get('draft-announcement');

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

const future = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);
const db = {
  holidays: [{ id: 'hol_1', name: 'Founders Day', date: future }],
  trainings: [
    { id: 'trn_1', title: 'Fire Safety', status: 'scheduled', startDate: future, durationHours: 2, mode: 'in-person' },
  ],
  employees: [],
  designations: [],
};
const view = {
  get: (name) => db[name] || [],
  byId: (name, id) => (db[name] || []).find((row) => row.id === id) || null,
};
const run = (input) => engine.run({ input, db: view, settings: {}, now: new Date(), helpers: {}, tools: [] });

check('is registered under announcements', () => {
  assert.equal(engine?.module, 'announcements');
});

check('needs a topic to write a new draft', () => {
  assert.throws(() => run({ kind: 'general' }), /topic is required/);
});

check('leaves a placeholder for anything it was not told, instead of inventing it', () => {
  const result = run({ kind: 'event', topic: 'the summer picnic' });
  assert.match(result.data.body, /\[date, time and place — HR to confirm\]/);
  assert.match(result.data.body, /\[HR contact — HR to confirm\]/);
  assert.ok(result.data.placeholders >= 2);
  assert.match(result.limitation, /square brackets/);
});

check('uses the facts HR gave and does not add placeholders for those', () => {
  const result = run({ kind: 'event', topic: 'the summer picnic', details: 'It is on 2027-06-12 at the lake park.' });
  assert.match(result.data.body, /2027-06-12/);
  assert.doesNotMatch(result.data.body, /date, time and place/);
});

check('a holiday notice reads the upcoming holidays from the records and cites them', () => {
  const result = run({ kind: 'holiday', topic: 'upcoming public holidays' });
  assert.match(result.data.body, new RegExp(`Founders Day falls on ${future}`));
  assert.ok(result.sources.some((item) => item.id === 'hol_1'));
});

check('a training reminder cites the next scheduled program', () => {
  const result = run({ kind: 'training', topic: 'Fire Safety' });
  assert.match(result.data.body, /Fire Safety starts on/);
  assert.ok(result.sources.some((item) => item.id === 'trn_1'));
});

check('tone changes the greeting and the sign-off', () => {
  assert.match(run({ topic: 'x', tone: 'formal' }).data.body, /^Dear colleagues/);
  assert.match(run({ topic: 'x', tone: 'friendly' }).data.body, /^Hi everyone,/);
  assert.match(run({ topic: 'x', tone: 'urgent' }).data.body, /^Attention/);
});

check('length changes how much is written', () => {
  const short = run({ topic: 'x', length: 'short' }).data.body.length;
  const standard = run({ topic: 'x', length: 'standard' }).data.body.length;
  const long = run({ topic: 'x', length: 'long' }).data.body.length;
  assert.ok(short < standard && standard < long, `${short} < ${standard} < ${long}`);
});

check('names the audience in the greeting when given', () => {
  assert.match(run({ topic: 'x', audienceLabel: 'the Berlin office' }).data.body, /the Berlin office/);
});

check('the title carries the category', () => {
  assert.equal(run({ kind: 'policy', topic: 'remote work' }).data.title, 'Policy update: remote work');
});

check('rewriting shorter keeps the opening and drops the rest', () => {
  const text = 'Hello team. First fact. Second fact. Third fact. Fourth fact.';
  const result = run({ existingText: text, adjustment: 'shorter' });
  assert.match(result.data.body, /Hello team\./);
  assert.doesNotMatch(result.data.body, /Fourth fact/);
});

check('rewriting longer keeps every original word and adds to it', () => {
  const text = 'Hello team. The office is closed on Friday.';
  const result = run({ existingText: text, adjustment: 'longer' });
  assert.ok(result.data.body.startsWith(text));
  assert.ok(result.data.body.length > text.length);
});

check('rewriting for tone changes wording only', () => {
  assert.match(run({ existingText: "Hi all, we can't open. Thanks so much!", adjustment: 'more-formal' }).data.body, /cannot open/);
  assert.match(run({ existingText: 'Hello all. Thank you for your attention.', adjustment: 'friendlier' }).data.body, /Thanks so much!/);
});

check('rewriting needs a known adjustment', () => {
  assert.throws(() => run({ existingText: 'x', adjustment: 'louder' }), /adjustment must be one of/);
});

check('it never publishes and always carries a source, confidence and limitation', () => {
  for (const result of [run({ topic: 'x' }), run({ existingText: 'x', adjustment: 'shorter' })]) {
    assert.equal(result.data.publishAllowed, false);
    assert.ok(result.sources.length > 0);
    assert.ok(result.confidence > 0 && result.confidence < 1);
    assert.ok(result.limitation.length > 20);
  }
});

check('the chat routes announcement requests to it', () => {
  const route = (message) => router.route({ message, db: view, now: new Date() });
  const result = route('draft an announcement about the office closing early on Friday');
  assert.equal(result.toolId, 'draft-announcement');
  assert.match(result.input.topic, /office closing early on Friday/);
  assert.equal(route('write a holiday notice for the team').input.kind, 'holiday');
});

console.log(`${passed} announcement AI check(s) passed.`);
