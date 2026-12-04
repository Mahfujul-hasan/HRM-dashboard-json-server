/**
 * Blocks: what an answer carries besides its text.
 *
 * A stat row, a table, a chart, a list, a link to a page. The text stays — it is what the audit
 * trail, the usage log and an edit work on — and the blocks are what the assistant panel shows.
 *
 * Blocks name records by reference ({ kind: 'employee', id }), never by URL. The browser works
 * the route out from its own route table, so an engine, or later a model, cannot send HR anywhere
 * the app does not already go.
 *
 * The browser (`src/features/ai-assistant/schemas/block.schema.ts`) checks every block again and
 * drops what does not fit. `validateBlocks` is the same check here, run on every result before it
 * is stored, so a bad engine fails in its own test instead of in front of HR.
 */

const LIMITS = { blocks: 12, rows: 50, columns: 6, points: 24, items: 30, stats: 6 };

const RECORD_KINDS = ['employee', 'candidate', 'job', 'onboarding', 'training', 'survey', 'performance-review', 'report'];
const PAGES = [
  'employees',
  'departments',
  'candidates',
  'jobs',
  'onboarding',
  'attendance',
  'leave-requests',
  'payroll',
  'performance',
  'training',
  'documents',
  'announcements',
  'surveys',
  'reports',
  'dashboard',
  'audit-log',
  'settings',
];

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/* --------------------------------- references ------------------------------ */

const ref = {
  employee: (id) => ({ kind: 'employee', id }),
  candidate: (id) => ({ kind: 'candidate', id }),
  job: (id) => ({ kind: 'job', id }),
  onboarding: (id) => ({ kind: 'onboarding', id }),
  training: (id) => ({ kind: 'training', id }),
  survey: (id) => ({ kind: 'survey', id }),
  performanceReview: (id) => ({ kind: 'performance-review', id }),
  report: (id) => ({ kind: 'report', id }),
  payrollRun: (month) => ({ kind: 'payroll-run', month }),
  /** A list page, with the filters it reads from its URL (the browser keeps only the ones it knows). */
  page: (page, filters) => {
    const clean = Object.fromEntries(Object.entries(filters || {}).filter(([, value]) => value));
    return Object.keys(clean).length ? { kind: 'page', page, filters: clean } : { kind: 'page', page };
  },
};

/* --------------------------------- builders -------------------------------- */

const clip = (value, max) => {
  const text = String(value);
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

const text = (value) => ({ type: 'text', text: clip(value, 4000) });

const stat = (items) => ({
  type: 'stat',
  items: items.slice(0, LIMITS.stats).map((item) => ({
    label: clip(item.label, 60),
    value: typeof item.value === 'number' ? item.value : clip(item.value, 40),
    ...(item.hint ? { hint: clip(item.hint, 100) } : {}),
    ...(item.tone ? { tone: item.tone } : {}),
  })),
});

/**
 * `rows` are `{ cells, ref? }`; only the first `LIMITS.rows` are kept and `total` says how many
 * there were, so the panel can say "Showing 20 of 27".
 */
const table = ({ title, columns, rows }) => ({
  type: 'table',
  ...(title ? { title: clip(title, 120) } : {}),
  columns: columns.slice(0, LIMITS.columns).map((column) => ({
    label: clip(column.label, 40),
    ...(column.align ? { align: column.align } : {}),
  })),
  rows: rows.slice(0, LIMITS.rows).map((row) => ({
    // A record with no value for a column (no check-in time, say) is an empty cell, not "undefined".
    cells: row.cells.map((cell) => {
      if (cell === undefined || cell === null) return null;
      return typeof cell === 'number' ? cell : clip(cell, 200);
    }),
    ...(row.ref ? { ref: row.ref } : {}),
  })),
  ...(rows.length > LIMITS.rows ? { total: rows.length } : {}),
});

const chart = ({ title, kind, unit, data }) => ({
  type: 'chart',
  ...(title ? { title: clip(title, 120) } : {}),
  kind,
  ...(unit ? { unit: clip(unit, 20) } : {}),
  data: data.slice(0, LIMITS.points).map((point) => ({
    label: clip(point.label, 60),
    value: point.value,
    ...(point.ref ? { ref: point.ref } : {}),
  })),
});

const list = ({ title, items }) => ({
  type: 'list',
  ...(title ? { title: clip(title, 120) } : {}),
  items: items.slice(0, LIMITS.items).map((item) => ({
    title: clip(item.title, 120),
    ...(item.detail ? { detail: clip(item.detail, 200) } : {}),
    ...(item.ref ? { ref: item.ref } : {}),
  })),
});

const navigate = ({ label, description, ref: target }) => ({
  type: 'navigate',
  label: clip(label, 80),
  ...(description ? { description: clip(description, 200) } : {}),
  ref: target,
});

/* -------------------------------- validation ------------------------------- */

const isString = (value, min, max) => typeof value === 'string' && value.length >= min && value.length <= max;
const isCell = (value) => value === null || typeof value === 'number' || isString(value, 0, 200);

function refProblem(target, where) {
  if (!target || typeof target !== 'object') return `${where}: reference is missing`;
  if (RECORD_KINDS.includes(target.kind)) return ID.test(target.id) ? null : `${where}: bad id`;
  if (target.kind === 'payroll-run') return MONTH.test(target.month) ? null : `${where}: bad month`;
  if (target.kind === 'page') {
    if (!PAGES.includes(target.page)) return `${where}: unknown page ${target.page}`;
    const filters = target.filters;
    if (filters === undefined) return null;
    const ok = filters && typeof filters === 'object' && Object.entries(filters).every(([key, value]) => isString(key, 1, 40) && isString(value, 0, 80));
    return ok ? null : `${where}: bad filters`;
  }
  return `${where}: unknown reference kind ${target.kind}`;
}

function blockProblem(block, index) {
  const at = `block ${index} (${block && block.type})`;
  if (!block || typeof block !== 'object') return `${at}: not an object`;

  switch (block.type) {
    case 'text':
      return isString(block.text, 1, 4000) ? null : `${at}: bad text`;

    case 'stat':
      if (!Array.isArray(block.items) || !block.items.length || block.items.length > LIMITS.stats) return `${at}: needs 1-${LIMITS.stats} items`;
      return block.items.every((item) => item && isString(item.label, 1, 60) && (typeof item.value === 'number' || isString(item.value, 0, 40)))
        ? null
        : `${at}: bad item`;

    case 'table': {
      if (!Array.isArray(block.columns) || !block.columns.length || block.columns.length > LIMITS.columns) return `${at}: needs 1-${LIMITS.columns} columns`;
      if (!Array.isArray(block.rows) || block.rows.length > LIMITS.rows) return `${at}: more than ${LIMITS.rows} rows`;
      if (!block.columns.every((column) => column && isString(column.label, 1, 40))) return `${at}: bad column`;
      for (const [rowIndex, row] of block.rows.entries()) {
        if (!row || !Array.isArray(row.cells) || row.cells.length !== block.columns.length) return `${at}: row ${rowIndex} needs one cell per column`;
        if (!row.cells.every(isCell)) return `${at}: row ${rowIndex} has a bad cell`;
        const problem = row.ref === undefined ? null : refProblem(row.ref, `${at} row ${rowIndex}`);
        if (problem) return problem;
      }
      return null;
    }

    case 'chart': {
      if (!['bar', 'donut'].includes(block.kind)) return `${at}: kind must be bar or donut`;
      if (!Array.isArray(block.data) || !block.data.length || block.data.length > LIMITS.points) return `${at}: needs 1-${LIMITS.points} points`;
      for (const point of block.data) {
        if (!point || !isString(point.label, 1, 60) || typeof point.value !== 'number' || !Number.isFinite(point.value) || point.value < 0) return `${at}: bad point`;
        const problem = point.ref === undefined ? null : refProblem(point.ref, at);
        if (problem) return problem;
      }
      return null;
    }

    case 'list': {
      if (!Array.isArray(block.items) || !block.items.length || block.items.length > LIMITS.items) return `${at}: needs 1-${LIMITS.items} items`;
      for (const item of block.items) {
        if (!item || !isString(item.title, 1, 120)) return `${at}: bad item`;
        const problem = item.ref === undefined ? null : refProblem(item.ref, at);
        if (problem) return problem;
      }
      return null;
    }

    case 'navigate':
      return isString(block.label, 1, 80) ? refProblem(block.ref, at) : `${at}: bad label`;

    default:
      return `${at}: unknown block type`;
  }
}

/** What is wrong with a result's blocks, in words; an empty list means they are fine. */
function validateBlocks(blocks) {
  if (!Array.isArray(blocks)) return ['blocks must be an array'];
  if (blocks.length > LIMITS.blocks) return [`more than ${LIMITS.blocks} blocks`];
  return blocks.map(blockProblem).filter(Boolean);
}

module.exports = { LIMITS, RECORD_KINDS, PAGES, ref, refProblem, text, stat, table, chart, list, navigate, validateBlocks };
