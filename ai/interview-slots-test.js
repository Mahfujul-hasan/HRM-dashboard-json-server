/**
 * Checks for the interview slot suggestions. Run: `node ai/interview-slots-test.js`.
 *
 * Pins that suggested times respect working days and hours, lunch, holidays where an interviewer
 * works, approved leave, and interviews the panel already has — and that the tool only suggests.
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

const engine = registry.get('suggest-interview-slots');
const settings = { work: { workingDays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], workingHours: { start: '09:00', end: '18:00' }, breakMinutes: 60 } };
// 2026-11-18 is a Wednesday, so the window starts Thursday 19th.
const now = new Date('2026-11-18T08:00:00Z');

const employees = [
  { id: 'emp_1', fullName: 'Grace Hopper', locationId: 'loc_a' },
  { id: 'emp_2', fullName: 'Alan Turing', locationId: 'loc_b' },
];
let holidays = [];
let leave = [];
let interviews = [];
const db = {
  get: (name) => JSON.parse(JSON.stringify({ holidays, leaveRequests: leave, interviews }[name] || [])),
  byId: (name, id) => JSON.parse(JSON.stringify((name === 'employees' ? employees : []).find((item) => item.id === id) || null)),
};
const reset = () => {
  holidays = [];
  leave = [];
  interviews = [];
};
const run = (input) => engine.run({ input, db, settings, now, helpers, tools: [] });

test('suggests times on working days, inside working hours and outside lunch', () => {
  reset();
  const { slots } = run({ interviewerEmployeeIds: ['emp_1'], durationMinutes: 60, days: 7 }).data;
  assert.ok(slots.length > 0);
  for (const slot of slots) {
    assert.ok(!['Sat', 'Sun'].includes(slot.weekday), `${slot.date} is ${slot.weekday}`);
    assert.ok(slot.time >= '09:00' && slot.endTime <= '18:00', `${slot.time}-${slot.endTime}`);
    assert.ok(slot.endTime <= '13:00' || slot.time >= '14:00', `${slot.time}-${slot.endTime} overlaps lunch`);
  }
  assert.ok(slots[0].date > '2026-11-18', 'never suggests today or the past');
});

test('leaves out a holiday where an interviewer works, but not one for another office', () => {
  reset();
  holidays = [
    { id: 'h1', name: 'Founders Day', date: '2026-11-19', type: 'public', locationIds: ['loc_a'] },
    { id: 'h2', name: 'Other Office Day', date: '2026-11-20', type: 'public', locationIds: ['loc_z'] },
  ];
  const result = run({ interviewerEmployeeIds: ['emp_1'], days: 3 }).data;
  assert.ok(!result.slots.some((slot) => slot.date === '2026-11-19'));
  assert.ok(result.slots.some((slot) => slot.date === '2026-11-20'));
  assert.ok(result.skipped.some((item) => item.date === '2026-11-19' && /Founders Day/.test(item.reason)));
});

test('leaves out a day when any interviewer is on approved leave, and names them', () => {
  reset();
  leave = [{ id: 'l1', employeeId: 'emp_2', status: 'approved', startDate: '2026-11-19', endDate: '2026-11-20' }];
  const result = run({ interviewerEmployeeIds: ['emp_1', 'emp_2'], days: 3 }).data;
  assert.ok(!result.slots.some((slot) => ['2026-11-19', '2026-11-20'].includes(slot.date)));
  assert.ok(result.skipped.some((item) => /Alan Turing on leave/.test(item.reason)));
});

test('does not skip a day for leave that is only pending, but says to check', () => {
  reset();
  leave = [{ id: 'l1', employeeId: 'emp_1', status: 'pending', startDate: '2026-11-19', endDate: '2026-11-19' }];
  const result = run({ interviewerEmployeeIds: ['emp_1'], days: 2 });
  assert.ok(result.data.slots.some((slot) => slot.date === '2026-11-19'));
  assert.match(result.output, /still waiting for a decision/);
});

test('keeps clear of interviews the panel already has, with a buffer', () => {
  reset();
  interviews = [
    { id: 'i1', status: 'scheduled', scheduledAt: '2026-11-19T10:00:00.000Z', durationMinutes: 60, interviewerEmployeeIds: ['emp_1'] },
    { id: 'i2', status: 'cancelled', scheduledAt: '2026-11-19T15:00:00.000Z', durationMinutes: 60, interviewerEmployeeIds: ['emp_1'] },
  ];
  const { slots } = run({ interviewerEmployeeIds: ['emp_1'], durationMinutes: 60, days: 1 }).data;
  const morning = slots.find((slot) => slot.time < '13:00');
  // 10:00–11:00 is taken, with 15 minutes either side: nothing may start between 08:46 and 11:14.
  assert.ok(!morning || morning.time >= '11:30' || morning.endTime <= '09:45', JSON.stringify(morning));
  // A cancelled interview holds nobody's time.
  assert.ok(slots.some((slot) => slot.time >= '14:00'));
});

test('another person’s interviews do not matter', () => {
  reset();
  interviews = [{ id: 'i1', status: 'scheduled', scheduledAt: '2026-11-19T10:30:00.000Z', durationMinutes: 60, interviewerEmployeeIds: ['emp_2'] }];
  const { slots } = run({ interviewerEmployeeIds: ['emp_1'], days: 1 }).data;
  assert.ok(slots.some((slot) => slot.time === '10:30'));
});

test('says so when nothing fits, instead of inventing a time', () => {
  reset();
  holidays = [{ id: 'h1', name: 'Closure', date: '2026-11-19', type: 'public', locationIds: [] }];
  const result = run({ interviewerEmployeeIds: ['emp_1'], days: 1 });
  assert.deepEqual(result.data.slots, []);
  assert.match(result.output, /No time found/);
});

test('without a panel it checks only hours and holidays, and says so', () => {
  reset();
  const result = run({ days: 3 });
  assert.equal(result.data.panelChecked, false);
  assert.match(result.output, /only working hours and holidays were checked/);
});

test('only suggests: carries a limitation, sources and no decision, and writes nothing', () => {
  reset();
  const before = JSON.stringify({ holidays, leave, interviews });
  const result = run({ interviewerEmployeeIds: ['emp_1'] });
  assert.equal(JSON.stringify({ holidays, leave, interviews }), before);
  assert.match(result.output, /Nothing has been booked/);
  assert.ok(result.limitation);
  assert.ok(result.sources.length >= 3);
  assert.equal(result.data.decisionAllowed, false);
});

test('refuses an interviewer who does not exist', () => {
  reset();
  assert.throws(() => run({ interviewerEmployeeIds: ['emp_404'] }), /Unknown interviewer: emp_404/);
});

test('keeps the request within sensible limits', () => {
  reset();
  const result = run({ interviewerEmployeeIds: ['emp_1'], days: 999, limit: 999, durationMinutes: 1 });
  assert.ok(result.data.slots.length <= 20);
  assert.ok(result.data.durationMinutes >= 15);
  assert.ok(result.data.window.to <= '2026-12-18', result.data.window.to);
});

if (!process.exitCode) console.log(`interview-slots: ${passed} checks passed`);
