/**
 * What each role may do with the assistant.
 *
 * Today the dashboard has one role, HR Administrator, and it may do everything the settings allow.
 * The role field exists so a read-only account can be added without touching the assistant, and
 * this is the matrix that account would be held to. It is data, not scattered checks, so a real
 * backend ports one table and one function per question.
 *
 * What is decided here is only *who may ask for what*. The rules that are true for every role stay
 * where they are: the assistant never decides, an action is always confirmed by a person, and
 * AI settings (a tool switched off, confidential documents off) still apply on top.
 *
 *   tool        may the role run it at all (a tool is read or action; some modules are closed to a role)
 *   lookup      may it ask a data question that reads money, access or audit records
 *   decide      may it press Confirm or Dismiss on a proposal
 *   confidential may the assistant read confidential documents on its behalf
 *   sensitive   may an answer include a person's pay, bank or tax details
 */

const ROLES = {
  'hr-admin': {
    label: 'HR Administrator',
    deny: {},
    decide: true,
    confidential: true,
    sensitive: true,
  },

  // A future account that can look but not touch, and cannot see what pay or the audit trail says.
  'read-only': {
    label: 'Read-only',
    deny: {
      kinds: ['action'],
      modules: ['payroll'],
      tools: [],
      lookups: ['payroll-summary', 'payroll-runs', 'no-salary-structure', 'payslips-month', 'audit-recent', 'rating-by-department'],
    },
    decide: false,
    // Confidential documents are shown only to a role that is allowed to see them, whatever the setting says.
    confidential: false,
    sensitive: false,
  },
};

/** A dev server with no signed-in user behaves as the one role there is. A real backend must reject it (401). */
const DEFAULT_ROLE = 'hr-admin';

/** The role of whoever is asking, or null when the role is not one this matrix knows (which means: nothing is allowed). */
function roleOf(user) {
  if (!user) return DEFAULT_ROLE;
  return ROLES[user.role] ? user.role : null;
}

function rulesFor(role) {
  return role && ROLES[role] ? ROLES[role] : null;
}

const refuse = (role, what) => ({
  ok: false,
  reason: role ? `Your role (${ROLES[role].label}) cannot ${what}.` : 'Your account has no role the assistant recognises, so it cannot be used.',
});

/** May this role run this tool? */
function canUseTool(role, tool) {
  const rules = rulesFor(role);
  if (!rules) return refuse(null);
  const deny = rules.deny || {};
  if ((deny.kinds || []).includes(tool.kind || 'read')) return refuse(role, `use ${tool.label}, which proposes changes`);
  if ((deny.modules || []).includes(tool.module)) return refuse(role, `use ${tool.label} (${tool.module})`);
  if ((deny.tools || []).includes(tool.id)) return refuse(role, `use ${tool.label}`);
  return { ok: true };
}

/** May this role ask this data question (a lookup of `hr-data-query`)? */
function canUseLookup(role, key) {
  const rules = rulesFor(role);
  if (!rules) return refuse(null);
  if (((rules.deny || {}).lookups || []).includes(key)) return refuse(role, 'see that information');
  return { ok: true };
}

const canDecide = (role) => Boolean(rulesFor(role) && rulesFor(role).decide);
const canSeeConfidential = (role) => Boolean(rulesFor(role) && rulesFor(role).confidential);
const canSeeSensitive = (role) => Boolean(rulesFor(role) && rulesFor(role).sensitive);

/** The whole matrix as rows, for the handoff document and the tests: role, then what it may not do. */
function matrix(tools) {
  return Object.entries(ROLES).map(([role, rules]) => ({
    role,
    label: rules.label,
    tools: tools.filter((tool) => canUseTool(role, tool).ok).map((tool) => tool.id),
    deniedLookups: (rules.deny || {}).lookups || [],
    decide: rules.decide,
    confidential: rules.confidential,
    sensitive: rules.sensitive,
  }));
}

module.exports = { DEFAULT_ROLE, ROLES, canDecide, canSeeConfidential, canSeeSensitive, canUseLookup, canUseTool, matrix, roleOf };
