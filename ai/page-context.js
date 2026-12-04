/**
 * The page HR is looking at, as far as the assistant router is concerned.
 *
 * The browser sends the record on screen as `{ entityType, entityId }` ("employee", "emp_001").
 * Here that becomes the same ids the router pulls out of a sentence, so "summarise this
 * employee" on a profile resolves without naming anyone.
 *
 * What comes in is untrusted: the type must be one we know, the id must look like an id, and
 * the record must exist. Anything else is ignored, never an error, because the page context
 * is a convenience and the question must still be answered without it.
 */

/** Ids are short tokens; this keeps free text out of the router's entity set. */
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

/**
 * How each page record type resolves. `lookup` reads the record, so an id that does not exist
 * resolves to nothing; `entities` turns the record into router entity keys.
 */
const RESOLVERS = {
  employee: { collection: 'employees', entities: (row) => ({ employeeId: row.id }) },
  candidate: {
    collection: 'candidates',
    entities: (row) => ({ candidateId: row.id, ...(row.jobId ? { jobId: row.jobId } : {}) }),
  },
  job: { collection: 'jobs', entities: (row) => ({ jobId: row.id }) },
  // A checklist and a review belong to a person: the tools that answer about them take that person.
  onboarding: { collection: 'onboarding', entities: (row) => (row.employeeId ? { employeeId: row.employeeId } : {}) },
  'performance-review': {
    collection: 'performanceReviews',
    entities: (row) => (row.employeeId ? { employeeId: row.employeeId } : {}),
  },
  survey: { collection: 'surveys', entities: (row) => ({ surveyId: row.id }) },
  training: { collection: 'trainings', entities: (row) => ({ trainingId: row.id }) },
  'leave-request': { collection: 'leaveRequests', entities: (row) => ({ leaveRequestId: row.id }) },
};

/** Record types the page context accepts, for the run's `entityType` as well. */
const ENTITY_TYPES = [...Object.keys(RESOLVERS), 'payroll-period'];

/** The type and id as sent, or nulls when either is not acceptable. */
function sanitizePage(entityType, entityId) {
  if (typeof entityType !== 'string' || typeof entityId !== 'string') return { entityType: null, entityId: null };
  if (!ENTITY_TYPES.includes(entityType)) return { entityType: null, entityId: null };
  const valid = entityType === 'payroll-period' ? MONTH_PATTERN.test(entityId) : ID_PATTERN.test(entityId);
  return valid ? { entityType, entityId } : { entityType: null, entityId: null };
}

/**
 * Router entities for the record on screen. `db` is the read-only view engines get
 * (`byId(collection, id)`); nothing is written.
 */
function pageEntities(db, entityType, entityId) {
  const page = sanitizePage(entityType, entityId);
  if (!page.entityType) return {};

  if (page.entityType === 'payroll-period') return { month: page.entityId };

  const resolver = RESOLVERS[page.entityType];
  const row = db.byId(resolver.collection, page.entityId);
  return row ? resolver.entities(row) : {};
}

module.exports = { pageEntities, sanitizePage, ENTITY_TYPES };
