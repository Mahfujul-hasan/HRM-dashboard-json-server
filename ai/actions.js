/**
 * Actions: changes the assistant proposes and a person confirms.
 *
 * An engine never writes. When an answer ends in "this could be saved" or "this could be marked
 * done", the engine returns a proposal: a type, its params, a title, a risk. The browser shows it
 * as a card with what will change; HR presses Confirm; the browser runs the owning feature's own
 * hook (the same one the manual page uses), so validation, cache refresh and the audit entry of
 * the write are that page's. The server then records the outcome on the run.
 *
 * A proposal names *what*, never *how*: no URL, no request, no field the page's form would
 * refuse. Each type below says which params it accepts and how risky it is; the browser checks
 * them again with its own schema (`src/features/ai-assistant/schemas/action.schema.ts`) and the
 * handler's, and drops what does not fit. `validateActions` is the same check, run on every
 * result before it is stored, so a bad engine fails in its own test instead of in front of HR.
 */

const crypto = require('crypto');
const { refProblem } = require('./blocks');

const LIMITS = { actions: 5 };

const RISKS = ['low', 'medium', 'high'];
const STATUSES = ['proposed', 'done', 'dismissed'];

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const TYPE = /^[a-z]+(\.[a-z][a-z-]*)+$/;

const ANNOUNCEMENT_CATEGORIES = ['general', 'hr-notice', 'policy', 'holiday', 'event', 'training', 'benefits', 'performance', 'payroll', 'facility'];
const TASK_STATUSES = ['pending', 'in-progress', 'completed'];
const EMPLOYMENT_TYPES = ['full-time', 'part-time', 'contract', 'intern'];
const WORK_MODES = ['on-site', 'hybrid', 'remote'];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE = /^[+\d][\d\s().-]{6,24}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const STORED_NAME = /^[a-f0-9]{24}\.[a-z0-9]{3,4}$/;
const MIME = /^[a-z]+\/[a-z0-9.+-]+$/i;
const GENDERS = ['male', 'female', 'non-binary', 'prefer-not-to-say'];
const MARITAL_STATUSES = ['single', 'married', 'divorced', 'widowed'];
const DOCUMENT_CATEGORIES = [
  'offer-letter', 'appointment-letter', 'contract', 'nda', 'id-proof', 'work-authorization', 'tax-form',
  'education-certificate', 'certification', 'experience-letter', 'resume', 'performance-record', 'policy',
  'template', 'compliance', 'other',
];

function fail(message) {
  throw Object.assign(new Error(message), { status: 400 });
}

function text(value, name, { min = 1, max }) {
  if (typeof value !== 'string') fail(`${name} must be text`);
  const clean = value.trim();
  if (clean.length < min || clean.length > max) fail(`${name} must be ${min}–${max} characters`);
  return clean;
}

function oneOf(value, name, list) {
  if (!list.includes(value)) fail(`${name} must be one of: ${list.join(', ')}`);
  return value;
}

function id(value, name) {
  if (typeof value !== 'string' || !ID.test(value)) fail(`${name} must be a record id`);
  return value;
}

/**
 * Every action type the assistant may propose. `params` returns the cleaned params or throws; it
 * is what keeps an engine's proposal and the browser's handler describing the same thing.
 */
const ACTION_TYPES = {
  /** A new announcement, saved as a draft. Nothing is published; AI-written drafts need a reviewer before they can be. */
  'announcement.save-draft': {
    risk: 'low',
    params: (params) => ({
      title: text(params.title, 'title', { max: 120 }),
      body: text(params.body, 'body', { max: 5000 }),
      category: oneOf(params.category, 'category', ANNOUNCEMENT_CATEGORIES),
    }),
  },

  /**
   * The Add employee form, opened with values for some of its fields. It saves nothing: HR steps
   * through the form and saves it there. Only fields the form already has can be named.
   */
  'employee.prefill-form': {
    risk: 'low',
    params: (params) => {
      const clean = {
        firstName: text(params.firstName, 'firstName', { max: 60 }),
        lastName: text(params.lastName, 'lastName', { max: 60 }),
        ...optional(params, 'officialEmail', (v, k) => matching(v, k, EMAIL, 'an email address')),
        ...optional(params, 'personalEmail', (v, k) => matching(v, k, EMAIL, 'an email address')),
        ...optional(params, 'phone', (v, k) => matching(v, k, PHONE, 'a phone number')),
        ...optional(params, 'departmentId', id),
        ...optional(params, 'teamId', id),
        ...optional(params, 'designationId', id),
        ...optional(params, 'locationId', id),
        ...optional(params, 'employmentType', (v, k) => oneOf(v, k, EMPLOYMENT_TYPES)),
        ...optional(params, 'workMode', (v, k) => oneOf(v, k, WORK_MODES)),
        ...optional(params, 'joiningDate', (v, k) => matching(v, k, ISO_DATE, 'a date as YYYY-MM-DD')),
        // What a CV, an ID or an offer letter can say about the person.
        ...optional(params, 'dateOfBirth', (v, k) => matching(v, k, ISO_DATE, 'a date as YYYY-MM-DD')),
        ...optional(params, 'gender', (v, k) => oneOf(v, k, GENDERS)),
        ...optional(params, 'maritalStatus', (v, k) => oneOf(v, k, MARITAL_STATUSES)),
        ...optional(params, 'nationality', (v, k) => text(v, k, { max: 60 })),
        ...optional(params, 'presentAddress', (v, k) => text(v, k, { max: 200 })),
        ...optional(params, 'permanentAddress', (v, k) => text(v, k, { max: 200 })),
        ...optional(params, 'experienceYears', (v, k) => number(v, k, { min: 0, max: 60 })),
        ...optional(params, 'skills', (v, k) => words(v, k, { count: 40, max: 40 })),
      };
      return clean;
    },
  },

  /**
   * A file that is already stored (it was attached to the chat and uploaded) recorded in the
   * Documents register. The file is not uploaded again; `fileName` is what `/uploads` named it.
   * `employeeId` is present only when HR named the employee: a document is never given to a guess.
   */
  'document.register': {
    risk: 'low',
    params: (params) => {
      const fileName = matching(params.fileName, 'fileName', STORED_NAME, 'a stored file name');
      return {
        fileName,
        originalName: text(params.originalName, 'originalName', { max: 200 }),
        mimeType: matching(params.mimeType, 'mimeType', MIME, 'a media type'),
        sizeBytes: number(params.sizeBytes, 'sizeBytes', { min: 1, max: 100 * 1024 * 1024 }),
        title: text(params.title, 'title', { max: 120 }),
        category: oneOf(params.category, 'category', DOCUMENT_CATEGORIES),
        confidential: typeof params.confidential === 'boolean' ? params.confidential : fail('confidential must be true or false'),
        ...optional(params, 'issueDate', (v, k) => matching(v, k, ISO_DATE, 'a date as YYYY-MM-DD')),
        ...optional(params, 'expiryDate', (v, k) => matching(v, k, ISO_DATE, 'a date as YYYY-MM-DD')),
        ...optional(params, 'employeeId', id),
      };
    },
  },

  /**
   * A pending leave request, for a person to approve or reject. The proposal carries only which
   * request: the decision is the person's, made with the button they press on the card, and the
   * card shows no recommendation. Cancelling an approved request is not offered from the chat.
   */
  'leave.decide': {
    risk: 'high',
    params: (params) => ({ leaveRequestId: id(params.leaveRequestId, 'leaveRequestId') }),
  },

  /** An announcement that is ready (and, if the AI wrote it, already approved by a reviewer) made visible. */
  'announcement.publish': {
    risk: 'medium',
    params: (params) => ({ announcementId: id(params.announcementId, 'announcementId') }),
  },

  /** An announcement removed for good. Asked twice, because there is no undo. */
  'announcement.delete': {
    risk: 'high',
    params: (params) => ({ announcementId: id(params.announcementId, 'announcementId') }),
  },

  /** One onboarding task moved to another status. The browser rewrites the record's progress itself. */
  'onboarding.set-task-status': {
    risk: 'low',
    params: (params) => ({
      onboardingId: id(params.onboardingId, 'onboardingId'),
      taskId: id(params.taskId, 'taskId'),
      status: oneOf(params.status, 'status', TASK_STATUSES),
    }),
  },
};

/** Keeps a field only if it is there, and checks it the way the form's own field would. */
function optional(params, key, check) {
  return params[key] === undefined || params[key] === '' ? {} : { [key]: check(params[key], key) };
}

function matching(value, name, pattern, what) {
  if (typeof value !== 'string' || !pattern.test(value.trim())) fail(`${name} must be ${what}`);
  return value.trim();
}

function number(value, name, { min, max }) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) fail(`${name} must be a number from ${min} to ${max}`);
  return value;
}

function words(value, name, { count, max }) {
  if (!Array.isArray(value) || value.length > count) fail(`${name} must be a list of at most ${count}`);
  return value.map((item) => text(item, name, { max }));
}

/** A proposal an engine returns. Throws on a type that does not exist or params that do not fit. */
function action(type, { title, summary, params }) {
  const spec = ACTION_TYPES[type];
  if (!spec) fail(`Unknown action type: ${type}`);

  return {
    id: `act_${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`,
    type,
    title: text(title, 'title', { max: 120 }),
    ...(summary ? { summary: text(summary, 'summary', { max: 300 }) } : {}),
    risk: spec.risk,
    params: spec.params(params || {}),
    status: 'proposed',
    result: null,
    decidedBy: null,
    decidedAt: null,
  };
}

/** What is wrong with a list of actions, or an empty list when it is fine. */
function validateActions(actions) {
  const problems = [];
  if (!Array.isArray(actions)) return ['actions must be an array'];
  if (actions.length > LIMITS.actions) problems.push(`at most ${LIMITS.actions} actions`);

  const seen = new Set();
  actions.forEach((item, index) => {
    const at = `actions[${index}]`;
    if (!item || typeof item !== 'object') return problems.push(`${at} must be an object`);
    if (typeof item.id !== 'string' || !ID.test(item.id)) problems.push(`${at}.id is not a valid id`);
    else if (seen.has(item.id)) problems.push(`${at}.id repeats`);
    else seen.add(item.id);
    if (typeof item.type !== 'string' || !TYPE.test(item.type)) problems.push(`${at}.type is not a valid type`);
    const spec = ACTION_TYPES[item.type];
    if (!spec) problems.push(`${at}.type is not a known action`);
    if (typeof item.title !== 'string' || !item.title || item.title.length > 120) problems.push(`${at}.title must be 1–120 characters`);
    if (!RISKS.includes(item.risk)) problems.push(`${at}.risk is not a risk`);
    else if (spec && item.risk !== spec.risk) problems.push(`${at}.risk does not match what ${item.type} is`);
    if (!STATUSES.includes(item.status)) problems.push(`${at}.status is not a status`);
    if (!item.params || typeof item.params !== 'object' || Array.isArray(item.params)) problems.push(`${at}.params must be an object`);
    else if (spec) {
      try {
        spec.params(item.params);
      } catch (error) {
        problems.push(`${at}.params: ${error.message}`);
      }
    }
  });
  return problems;
}

/**
 * Records a person's decision on one proposal and returns the changed list. A proposal is decided
 * once: a second decision is refused, so a double click cannot make a second draft.
 */
function decide(actions, actionId, body, { user, now }) {
  const index = (actions || []).findIndex((item) => item.id === actionId);
  if (index < 0) throw Object.assign(new Error('That proposal does not exist'), { status: 404 });

  const current = actions[index];
  if (current.status !== 'proposed') {
    throw Object.assign(new Error(`That proposal was already ${current.status}`), { status: 409 });
  }

  const outcome = body && body.outcome;
  if (outcome !== 'done' && outcome !== 'dismissed') fail('outcome must be "done" or "dismissed"');

  let result = null;
  if (outcome === 'done') {
    const given = (body && body.result) || {};
    result = { summary: text(given.summary, 'result.summary', { max: 200 }) };
    if (given.ref !== undefined) {
      const problem = refProblem(given.ref, 'result.ref');
      if (problem) fail(problem);
      result.ref = given.ref;
    }
  }

  const next = {
    ...current,
    status: outcome,
    result,
    decidedBy: user ? user.id : null,
    decidedAt: now.toISOString(),
  };
  return { actions: actions.map((item, at) => (at === index ? next : item)), decided: next, previous: current };
}

/** What `/ai/tools` says about a tool, from the engine's own declaration. */
function describeTool(engine) {
  const kind = engine.kind || 'read';
  return {
    kind,
    risk: engine.risk || 'none',
    ui: engine.ui || (kind === 'action' ? 'confirm' : 'answer'),
    ...(engine.inputSchema ? { inputSchema: engine.inputSchema } : {}),
  };
}

module.exports = { ACTION_TYPES, LIMITS, RISKS, STATUSES, action, decide, describeTool, validateActions };
