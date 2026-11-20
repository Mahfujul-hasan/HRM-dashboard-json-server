/* Audit retention and backups driven by settings. Run: node system-test.js */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const low = require('lowdb');
const Memory = require('lowdb/adapters/Memory');

const system = require('./system');

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`ok  ${name}`);
}

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-11-20T10:00:00.000Z');
const ago = (days) => new Date(NOW.getTime() - days * DAY).toISOString();
const log = (id, days) => ({ id, action: 'x', createdAt: ago(days) });

function store(state = {}) {
  const db = low(new Memory());
  db.setState({
    auditLogs: [],
    settings: { audit: { retentionDays: 365 }, backup: { enabled: false, frequency: 'weekly', lastBackupAt: null } },
    employees: [{ id: 'e1' }],
    ...state,
  });
  return db;
}
const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hrm-backup-'));

/* ------------------------------- audit retention -------------------------- */

check('audit retention uses the setting, and falls back when it is missing or too short to be a trail', () => {
  assert.strictEqual(system.auditRetentionDays({ audit: { retentionDays: 365 } }), 365);
  assert.strictEqual(system.auditRetentionDays({}), 730);
  assert.strictEqual(system.auditRetentionDays({ audit: { retentionDays: 5 } }), 730);
  assert.strictEqual(system.auditRetentionDays({ audit: { retentionDays: 90 } }), 90);
});

check('the plan counts what is past retention without deleting it', () => {
  const db = store({ auditLogs: [log('a', 400), log('b', 10), log('c', 366)] });
  const plan = system.auditPlan(db, db.get('settings').value(), NOW);
  assert.deepStrictEqual([plan.total, plan.expired, plan.retentionDays], [3, 2, 365]);
  assert.strictEqual(db.get('auditLogs').value().length, 3);
});

check('a sweep deletes old entries, keeps the rest and leaves one entry saying what it did', () => {
  const db = store({ auditLogs: [log('old', 400), log('new', 10)] });
  const result = system.auditSweep(db, db.get('settings').value(), NOW);
  assert.strictEqual(result.deleted, 1);

  const left = db.get('auditLogs').value();
  assert.deepStrictEqual(left.map((entry) => entry.id).slice(0, 1), ['new']);
  const note = left.at(-1);
  assert.strictEqual(note.action, 'audit.retention.purge');
  assert.strictEqual(note.details.deleted, 1);
  assert.strictEqual(note.details.retentionDays, 365);
});

check('a sweep with nothing to delete writes nothing', () => {
  const db = store({ auditLogs: [log('new', 10)] });
  assert.strictEqual(system.auditSweep(db, db.get('settings').value(), NOW).deleted, 0);
  assert.strictEqual(db.get('auditLogs').value().length, 1);
});

/* ---------------------------------- backups ------------------------------- */

check('a backup is due only when switched on and older than its frequency', () => {
  const on = (backup) => system.backupDue({ backup: { enabled: true, frequency: 'weekly', lastBackupAt: null, ...backup } }, NOW);
  assert.strictEqual(system.backupDue({ backup: { enabled: false, lastBackupAt: null } }, NOW), false);
  assert.strictEqual(system.backupDue({}, NOW), false);
  assert.strictEqual(on({}), true, 'never backed up');
  assert.strictEqual(on({ lastBackupAt: ago(3) }), false);
  assert.strictEqual(on({ lastBackupAt: ago(8) }), true);
  assert.strictEqual(on({ frequency: 'daily', lastBackupAt: ago(2) }), true);
  assert.strictEqual(on({ frequency: 'monthly', lastBackupAt: ago(20) }), false);
  assert.strictEqual(on({ frequency: 'monthly', lastBackupAt: ago(31) }), true);
});

check('taking a backup writes the whole database, stamps the time and audits who did it', () => {
  const dir = tempDir();
  const db = store();
  const made = system.takeBackup(db, dir, { now: NOW, user: { id: 'u_1', email: 'hr@x.dev' } });

  assert.match(made.name, /^backup-20261120-100000\.json$/);
  const copy = JSON.parse(fs.readFileSync(path.join(dir, made.name), 'utf8'));
  assert.deepStrictEqual(copy.employees, [{ id: 'e1' }]);
  assert.strictEqual(db.get('settings').value().backup.lastBackupAt, NOW.toISOString());

  const entry = db.get('auditLogs').value().at(-1);
  assert.strictEqual(entry.action, 'backup.run');
  assert.strictEqual(entry.userId, 'u_1');
  assert.strictEqual(entry.details.trigger, 'manual');
  assert.ok(!JSON.stringify(entry).includes('"employees"'), 'the audit entry never holds the data');
});

check('only the newest backups are kept', () => {
  const dir = tempDir();
  const db = store();
  for (let index = 0; index < system.KEEP_BACKUPS + 3; index += 1) {
    system.takeBackup(db, dir, { now: new Date(NOW.getTime() + index * 1000) });
  }
  const names = system.listBackups(dir).map((item) => item.name);
  assert.strictEqual(names.length, system.KEEP_BACKUPS);
  assert.ok(names[0] > names.at(-1), 'newest first');
  assert.ok(names[0].endsWith('100012.json'), 'the latest one survived');
});

check('listing ignores files that are not backups, and an empty or missing folder is an empty list', () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
  assert.deepStrictEqual(system.listBackups(dir), []);
  assert.deepStrictEqual(system.listBackups(path.join(dir, 'nope')), []);
});

/* ---------------------------------- routes -------------------------------- */

function routes(db, dir) {
  const handler = system.createSystemRoutes({ db }, { backupDir: dir });
  const call = (method, route, user = { id: 'u_1', email: 'hr@x.dev' }) => {
    const out = { status: 200, body: undefined, passed: false };
    const res = {
      status(code) { out.status = code; return res; },
      jsonp(value) { out.body = value; return res; },
    };
    handler({ method, path: route, auditUser: user }, res, () => { out.passed = true; });
    return out;
  };
  return { call, handler };
}

check('the routes list backups, take one on request, and pass everything else on', () => {
  const dir = tempDir();
  const db = store();
  const { call } = routes(db, dir);

  assert.deepStrictEqual(call('GET', '/backups').body, []);
  const made = call('POST', '/backups');
  assert.strictEqual(made.status, 201);
  assert.strictEqual(call('GET', '/backups').body.length, 1);
  assert.strictEqual(call('GET', '/employees').passed, true);
});

check('a backup needs a signed-in person', () => {
  const dir = tempDir();
  const { call } = routes(store(), dir);
  assert.strictEqual(call('POST', '/backups', null).status, 401);
  assert.deepStrictEqual(system.listBackups(dir), []);
});

check('the retention route reports the plan from the saved setting', () => {
  const db = store({ auditLogs: [log('old', 4000)] });
  const { call } = routes(db, tempDir());
  const { body } = call('GET', '/audit/retention');
  assert.strictEqual(body.retentionDays, 365);
  assert.ok(body.expired >= 0);
});

check('upkeep takes a scheduled backup when one is due, once, and purges old audit entries', () => {
  const dir = tempDir();
  const db = store({
    auditLogs: [log('ancient', 5000)],
    settings: { audit: { retentionDays: 365 }, backup: { enabled: true, frequency: 'daily', lastBackupAt: null } },
  });
  db.write = () => {};
  const { handler } = routes(db, dir);

  handler.upkeep(new Date());
  assert.strictEqual(system.listBackups(dir).length, 1);
  assert.strictEqual(db.get('auditLogs').value().some((entry) => entry.id === 'ancient'), false);
  assert.strictEqual(db.get('auditLogs').value().find((entry) => entry.action === 'backup.run').details.trigger, 'schedule');

  handler.upkeep(new Date());
  assert.strictEqual(system.listBackups(dir).length, 1, 'throttled, and no longer due');
});

console.log(`\n${passed} checks passed`);
