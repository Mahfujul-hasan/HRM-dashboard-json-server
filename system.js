/**
 * System upkeep driven by settings (requirements §5.17): audit-log retention and backups.
 *
 *   GET  /audit/retention   what the audit retention setting would delete right now
 *   GET  /backups           the backups on disk, newest first
 *   POST /backups           take a backup now (attributed to the signed-in person, audited)
 *
 * The mock has no scheduler, so a throttled check on incoming requests stands in for one: it
 * deletes audit entries past `settings.audit.retentionDays` and takes a scheduled backup when
 * `settings.backup` says one is due. A real backend replaces this with jobs; the settings and
 * the audit entries they write stay as they are.
 *
 * A backup is a copy of the whole database file, which in this mock includes plain-text passwords
 * and salaries. It stays in the server's own `backups/` folder and is never served over HTTP.
 */

const fs = require('fs');
const path = require('path');

const DAY_MS = 24 * 60 * 60 * 1000;
const SWEEP_EVERY_MS = 60 * 1000;
const DEFAULT_AUDIT_RETENTION_DAYS = 730;
/** Audit history is the trail of who did what; anything shorter than this is not a trail. */
const MIN_AUDIT_RETENTION_DAYS = 90;
const KEEP_BACKUPS = 10;
const FREQUENCY_MS = { daily: DAY_MS, weekly: 7 * DAY_MS, monthly: 30 * DAY_MS };
const BACKUP_NAME = /^backup-\d{8}-\d{6}\.json$/;

/* ------------------------------ audit retention ----------------------------- */

function auditRetentionDays(settings) {
  const days = settings && settings.audit && settings.audit.retentionDays;
  return Number.isFinite(days) && days >= MIN_AUDIT_RETENTION_DAYS ? Math.floor(days) : DEFAULT_AUDIT_RETENTION_DAYS;
}

const auditCutoff = (settings, now) => new Date(now.getTime() - auditRetentionDays(settings) * DAY_MS);

function auditPlan(db, settings, now = new Date()) {
  const cutoff = auditCutoff(settings, now).getTime();
  const logs = db.get('auditLogs').value() || [];
  return {
    retentionDays: auditRetentionDays(settings),
    cutoff: new Date(cutoff).toISOString(),
    total: logs.length,
    expired: logs.filter((entry) => new Date(entry.createdAt).getTime() < cutoff).length,
  };
}

/** Deletes audit entries past retention and leaves one entry saying how many, and by what rule. */
function auditSweep(db, settings, now = new Date()) {
  const cutoff = auditCutoff(settings, now).getTime();
  const logs = db.get('auditLogs').value() || [];
  const kept = logs.filter((entry) => !(new Date(entry.createdAt).getTime() < cutoff));
  const deleted = logs.length - kept.length;
  if (!deleted) return { deleted: 0, retentionDays: auditRetentionDays(settings) };

  kept.push({
    id: `aud_${now.getTime().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    action: 'audit.retention.purge',
    entity: 'auditLog',
    entityId: null,
    entityLabel: 'Audit retention',
    userId: null,
    userEmail: null,
    oldValue: null,
    newValue: null,
    details: { deleted, retentionDays: auditRetentionDays(settings), cutoff: new Date(cutoff).toISOString() },
    createdAt: now.toISOString(),
  });
  db.set('auditLogs', kept).value();
  return { deleted, retentionDays: auditRetentionDays(settings) };
}

/* --------------------------------- backups --------------------------------- */

const stamp = (date) => date.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, '').replace('T', '-');

function listBackups(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => BACKUP_NAME.test(name))
    .map((name) => {
      const info = fs.statSync(path.join(dir, name));
      return { name, sizeBytes: info.size, createdAt: info.mtime.toISOString() };
    })
    .sort((a, b) => b.name.localeCompare(a.name));
}

/** Whether a scheduled backup is due: switched on, and the last one is older than the frequency. */
function backupDue(settings, now = new Date()) {
  const backup = settings && settings.backup;
  if (!backup || backup.enabled !== true) return false;
  const every = FREQUENCY_MS[backup.frequency] || FREQUENCY_MS.weekly;
  if (!backup.lastBackupAt) return true;
  const last = new Date(backup.lastBackupAt).getTime();
  return !Number.isFinite(last) || now.getTime() - last >= every;
}

/** Writes a copy of the database, trims old copies, stamps `lastBackupAt` and audits it. */
function takeBackup(db, dir, { now = new Date(), user = null, trigger = 'manual' } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const name = `backup-${stamp(now)}.json`;
  const state = db.getState();
  const text = JSON.stringify(state);
  fs.writeFileSync(path.join(dir, name), text);

  for (const old of listBackups(dir).slice(KEEP_BACKUPS)) fs.unlinkSync(path.join(dir, old.name));

  const settings = db.get('settings').value();
  if (settings) {
    settings.backup = { ...(settings.backup || {}), lastBackupAt: now.toISOString() };
  }

  const auditLogs = db.get('auditLogs');
  if (auditLogs.value()) {
    auditLogs
      .push({
        id: `aud_${now.getTime().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
        action: 'backup.run',
        entity: 'backup',
        entityId: name,
        entityLabel: name,
        userId: user ? user.id : null,
        userEmail: user ? user.email : null,
        oldValue: null,
        newValue: null,
        details: { trigger, sizeBytes: Buffer.byteLength(text), collections: Object.keys(state).length },
        createdAt: now.toISOString(),
      })
      .value();
  }
  return { name, sizeBytes: Buffer.byteLength(text), createdAt: now.toISOString() };
}

/* ----------------------------------- routes ---------------------------------- */

function createSystemRoutes(router, options = {}) {
  const db = router.db;
  const dir = options.backupDir || path.join(__dirname, 'backups');
  let lastCheck = 0;

  /** Throttled upkeep: audit retention and a scheduled backup. */
  function upkeep(now = new Date()) {
    if (now.getTime() - lastCheck < SWEEP_EVERY_MS) return;
    lastCheck = now.getTime();
    const settings = db.get('settings').value() || {};
    let changed = false;
    if (auditSweep(db, settings, now).deleted) changed = true;
    if (backupDue(settings, now)) {
      takeBackup(db, dir, { now, trigger: 'schedule' });
      changed = true;
    }
    if (changed) db.write();
  }

  const handler = (req, res, next) => {
    const watched = /^\/(auditLogs|settings|audit|backups)(\/|$)/.test(req.path);
    if (watched) upkeep();

    if (req.method === 'GET' && req.path === '/audit/retention') {
      return res.jsonp(auditPlan(db, db.get('settings').value() || {}));
    }
    if (req.method === 'GET' && req.path === '/backups') {
      return res.jsonp(listBackups(dir));
    }
    if (req.method === 'POST' && req.path === '/backups') {
      if (!req.auditUser) return res.status(401).jsonp({ message: 'Sign in before taking a backup' });
      const made = takeBackup(db, dir, { user: req.auditUser });
      db.write();
      return res.status(201).jsonp(made);
    }
    return next();
  };
  handler.upkeep = upkeep;
  handler.resetClock = () => {
    lastCheck = 0;
  };
  return handler;
}

module.exports = {
  createSystemRoutes,
  auditRetentionDays,
  auditPlan,
  auditSweep,
  backupDue,
  takeBackup,
  listBackups,
  KEEP_BACKUPS,
  MIN_AUDIT_RETENTION_DAYS,
};
