/**
 * AI governance (requirements §5.16): how HR actually treats what the AI produces.
 *
 *   GET /ai/governance?from=&to=   per-tool decisions, and the log of "use a different tool" overrides
 *
 * For each tool: how many runs, how many were approved, rejected or are still waiting, how often HR
 * edited the wording or asked for another version, and how sure the AI said it was. Two numbers are
 * read off those: the approval rate (of the runs HR decided) and a flag on tools HR keeps rejecting.
 *
 * Nothing here judges a person or scores the AI by itself; it shows the pattern so HR can decide
 * whether a tool is earning its place. A rejection means HR said no to a draft, not that the tool
 * is broken, and the flag says only "look at this".
 *
 * Pure functions over the rows, so the arithmetic can be tested without a server.
 */

/** Decided runs needed before a rate means anything. */
const MIN_DECIDED = 5;
/** A tool rejected at least this often, once it has enough decisions, is flagged. */
const FLAG_REJECTION_RATE = 0.4;

const inRange = (run, from, to) => {
  const at = String(run.createdAt || '').slice(0, 10);
  return (!from || at >= from) && (!to || at <= to);
};

const percent = (part, whole) => (whole ? Math.round((part / whole) * 100) : null);

const isEdited = (run) => Boolean(run.editedOutput && String(run.editedOutput).trim());

/** Per-tool figures for the runs in range. */
function summariseTools(runs) {
  const byTool = new Map();

  for (const run of runs) {
    const entry =
      byTool.get(run.toolId) ||
      { toolId: run.toolId, module: run.module || null, runs: 0, approved: 0, rejected: 0, awaiting: 0, edited: 0, regenerated: 0, overridden: 0, confidenceSum: 0, lowConfidenceApproved: 0 };

    entry.runs += 1;
    if (run.status === 'approved') entry.approved += 1;
    else if (run.status === 'rejected') entry.rejected += 1;
    else entry.awaiting += 1;

    if (isEdited(run)) entry.edited += 1;
    // A run with a predecessor is what "Regenerate" produced: HR asked for another version.
    if (run.previousRunId) entry.regenerated += 1;
    if (run.routing && run.routing.chosenBy === 'user') entry.overridden += 1;
    entry.confidenceSum += Number(run.confidence) || 0;
    if (run.status === 'approved' && Number(run.confidence) < 0.5) entry.lowConfidenceApproved += 1;

    byTool.set(run.toolId, entry);
  }

  return [...byTool.values()]
    .map(({ confidenceSum, ...entry }) => {
      const decided = entry.approved + entry.rejected;
      const rejectionRate = decided ? entry.rejected / decided : null;
      return {
        ...entry,
        decided,
        approvalRate: percent(entry.approved, decided),
        rejectionRate: rejectionRate === null ? null : Math.round(rejectionRate * 100),
        averageConfidence: entry.runs ? Math.round((confidenceSum / entry.runs) * 100) : null,
        flagged: decided >= MIN_DECIDED && rejectionRate >= FLAG_REJECTION_RATE,
      };
    })
    .sort((a, b) => b.runs - a.runs || a.toolId.localeCompare(b.toolId));
}

/** Every time a person picked a different tool from the one the router chose, newest first. */
function overrideLog(runs) {
  return runs
    .filter((run) => run.routing && run.routing.chosenBy === 'user')
    .map((run) => ({
      runId: run.id,
      at: run.createdAt,
      by: run.createdBy || null,
      toolId: run.toolId,
      replacedToolId: run.routing.overriddenFrom || null,
      status: run.status,
    }))
    .sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

function buildGovernance(runs, { from, to } = {}) {
  const scoped = runs.filter((run) => inRange(run, from, to));
  const tools = summariseTools(scoped);

  const approved = scoped.filter((run) => run.status === 'approved').length;
  const rejected = scoped.filter((run) => run.status === 'rejected').length;
  const overrides = overrideLog(scoped);

  return {
    period: { from: from || null, to: to || null },
    thresholds: { minDecided: MIN_DECIDED, flagRejectionRate: Math.round(FLAG_REJECTION_RATE * 100) },
    totals: {
      runs: scoped.length,
      approved,
      rejected,
      awaiting: scoped.length - approved - rejected,
      approvalRate: percent(approved, approved + rejected),
      edited: scoped.filter(isEdited).length,
      overridden: overrides.length,
      flaggedTools: tools.filter((tool) => tool.flagged).length,
    },
    tools,
    overrides,
  };
}

module.exports = { buildGovernance, summariseTools, overrideLog, MIN_DECIDED, FLAG_REJECTION_RATE };
