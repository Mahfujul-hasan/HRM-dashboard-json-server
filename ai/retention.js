/**
 * AI data retention (requirements §5.17 "AI prompt and output retention settings").
 *
 * `settings.ai.retentionDays` is how long what the AI was asked and what it answered may be kept:
 * runs, and the chat threads that quote them. Past that, it is deleted. `settings.ai.logPrompts`
 * off means the text of what was asked is not kept at all, which also covers runs stored before
 * it was switched off.
 *
 * What is NOT deleted: the audit log. It records that a run happened, by whom, with which tool and
 * what was decided, never the prompt or the answer, and it has its own retention
 * (`settings.audit.retentionDays`). A deleted run therefore still leaves a trace that it existed.
 *
 * Pure functions over a lowdb handle, so the rules can be tested without a server.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_RETENTION_DAYS = 90;
/** A sweep at most this often: nothing here is urgent, and each one reads two collections. */
const SWEEP_EVERY_MS = 60 * 1000;

function retentionDaysOf(settings) {
  const days = settings && settings.ai && settings.ai.retentionDays;
  return Number.isFinite(days) && days > 0 ? Math.floor(days) : DEFAULT_RETENTION_DAYS;
}

function logsPrompts(settings) {
  return !settings || !settings.ai || settings.ai.logPrompts !== false;
}

const cutoffOf = (settings, now) => new Date(now.getTime() - retentionDaysOf(settings) * DAY_MS);

const olderThan = (cutoff) => (row) => {
  const at = new Date(row.createdAt || row.updatedAt || 0).getTime();
  return Number.isFinite(at) && at < cutoff.getTime();
};

/** What a sweep would do right now, without doing it. */
function plan(db, settings, now = new Date()) {
  const cutoff = cutoffOf(settings, now);
  const runs = db.get('aiRuns').value() || [];
  const conversations = db.get('aiConversations').value() || [];
  const expired = olderThan(cutoff);

  const keptPrompts = !logsPrompts(settings)
    ? runs.filter((run) => !expired(run) && (run.prompt !== null || run.input !== null)).length
    : 0;

  const expiredMessages = conversations.reduce(
    (count, conversation) => count + (conversation.messages || []).filter(expired).length,
    0,
  );

  return {
    retentionDays: retentionDaysOf(settings),
    cutoff: cutoff.toISOString(),
    totalRuns: runs.length,
    expiredRuns: runs.filter(expired).length,
    expiredMessages,
    promptsToScrub: keptPrompts,
  };
}

/**
 * Deletes what is past retention and scrubs prompts when logging is off. Writes one audit entry
 * (counts only) when anything changed. Returns what was done.
 */
function sweep(db, settings, { now = new Date(), user = null } = {}) {
  const found = plan(db, settings, now);
  const cutoff = new Date(found.cutoff);
  const expired = olderThan(cutoff);

  const runs = db.get('aiRuns').value() || [];
  const kept = runs.filter((run) => !expired(run));
  if (kept.length !== runs.length) db.set('aiRuns', kept).value();

  let scrubbed = 0;
  if (!logsPrompts(settings)) {
    for (const run of kept) {
      if (run.prompt !== null || run.input !== null) {
        run.prompt = null;
        run.input = null;
        scrubbed += 1;
      }
    }
  }

  const conversations = db.get('aiConversations').value() || [];
  let removedMessages = 0;
  const trimmed = [];
  for (const conversation of conversations) {
    const messages = (conversation.messages || []).filter((message) => !expired(message));
    removedMessages += (conversation.messages || []).length - messages.length;
    // A thread with nothing left in it is not worth keeping a title for.
    if (messages.length || !(conversation.messages || []).length) {
      trimmed.push(messages.length === (conversation.messages || []).length ? conversation : { ...conversation, messages });
    }
  }
  if (removedMessages || trimmed.length !== conversations.length) db.set('aiConversations', trimmed).value();

  const result = {
    retentionDays: found.retentionDays,
    cutoff: found.cutoff,
    deletedRuns: runs.length - kept.length,
    deletedMessages: removedMessages,
    deletedConversations: conversations.length - trimmed.length,
    scrubbedPrompts: scrubbed,
  };

  if (result.deletedRuns || result.deletedMessages || result.scrubbedPrompts) {
    const auditLogs = db.get('auditLogs');
    if (auditLogs.value()) {
      auditLogs
        .push({
          id: `aud_${now.getTime().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
          action: 'ai.retention.purge',
          entity: 'aiRun',
          entityId: null,
          entityLabel: 'AI retention',
          userId: user ? user.id : null,
          userEmail: user ? user.email : null,
          oldValue: null,
          newValue: null,
          details: { ...result, manual: Boolean(user) },
          createdAt: now.toISOString(),
        })
        .value();
    }
  }
  return result;
}

let lastSweep = 0;

/** Sweeps if one has not run in the last minute. The mock has no scheduler; requests are the clock. */
function sweepIfDue(db, now = new Date()) {
  if (now.getTime() - lastSweep < SWEEP_EVERY_MS) return null;
  lastSweep = now.getTime();
  const settings = db.get('settings').value() || {};
  const result = sweep(db, settings, { now });
  if (result.deletedRuns || result.deletedMessages || result.scrubbedPrompts) db.write();
  return result;
}

/** For tests: forget when the last sweep was. */
function resetSweepClock() {
  lastSweep = 0;
}

module.exports = {
  DEFAULT_RETENTION_DAYS,
  retentionDaysOf,
  plan,
  sweep,
  sweepIfDue,
  resetSweepClock,
};
