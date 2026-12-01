/**
 * Sensitive operations: the things HR does that are hard to take back, or that the AI must never
 * do for them.
 *
 * Two kinds of answer live here.
 *
 *   Proposals  "approve Priya's leave", "publish the holiday notice", "delete that announcement".
 *              The engine finds the record and proposes the change as an action. It never makes
 *              it: HR presses the button on the card, and the browser runs the page's own hook.
 *              The leave card carries no recommendation, only the request, because deciding
 *              leave is HR's, and "AI cannot approve leave" has to stay true by construction.
 *
 *   Handoffs   "finalize payroll", "raise Priya's salary", "rate this review", "reject this
 *              candidate". These are never offered from the chat at all. The answer says why
 *              and opens the page where HR does it with its own checks and audit trail.
 *
 * Every engine is a pure read, like the rest.
 */

const A = require('../actions');
const B = require('../blocks');
const { compose, confidenceFrom, source } = require('../helpers');

const short = (date) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const span = (from, to) => (from === to ? short(from) : `${short(from)} – ${short(to)}`);
const days = (count) => `${count} ${Number(count) === 1 ? 'day' : 'days'}`;

function missing(message) {
  throw Object.assign(new Error(message), { status: 404 });
}

/* ------------------------------- leave decision ------------------------------ */

function decideLeave({ input, db }) {
  let request = input.leaveRequestId ? db.byId('leaveRequests', input.leaveRequestId) : null;
  if (input.leaveRequestId && !request) missing(`Leave request ${input.leaveRequestId} was not found`);

  const pendingFor = (employeeId) =>
    db
      .get('leaveRequests')
      .filter((item) => item.employeeId === employeeId && item.status === 'pending')
      .sort((a, b) => a.startDate.localeCompare(b.startDate));

  let others = [];
  if (!request) {
    if (!input.employeeId) missing('Say whose leave request, or give its id');
    const pending = pendingFor(input.employeeId);
    const person = db.byId('employees', input.employeeId);
    if (!pending.length) {
      const name = person ? person.fullName : 'That employee';
      return {
        output: `${name} has no pending leave request, so there is nothing to decide.`,
        sources: person ? [source('employee', person.id, person.fullName)] : [],
        confidence: confidenceFrom({ evidence: 1, max: 0.9, base: 0.8 }),
        limitation: 'Only requests still waiting for a decision can be decided here.',
        data: { decisionAllowed: false },
        blocks: [
          B.text(`${name} has no pending leave request, so there is nothing to decide.`),
          B.navigate({ label: 'Open leave requests', ref: B.ref.page('leave-requests') }),
        ],
      };
    }
    request = pending[0];
    others = pending.slice(1);
  }

  const employee = db.byId('employees', request.employeeId);
  const type = db.byId('leaveTypes', request.leaveTypeId);
  const name = employee ? employee.fullName : 'This employee';
  const typeName = type ? type.name : 'Leave';
  const dates = `${span(request.startDate, request.endDate)}${request.halfDay ? ' (half day)' : ''}`;

  const sources = [source('dataset', request.id, `${name}: ${typeName}, ${dates}`)];

  if (request.status !== 'pending') {
    const line = `${name}’s ${typeName.toLowerCase()} request for ${dates} is already ${request.status}${request.decidedAt ? ` (${request.decidedAt.slice(0, 10)})` : ''}, so there is nothing to decide.`;
    return {
      output: line,
      sources,
      confidence: confidenceFrom({ evidence: 2, max: 0.9, base: 0.8 }),
      limitation: 'Only requests still waiting for a decision can be decided here.',
      data: { leaveRequestId: request.id, status: request.status, decisionAllowed: false },
      blocks: [B.text(line), B.navigate({ label: 'Open leave requests', ref: B.ref.page('leave-requests') })],
    };
  }

  const lines = [
    `${name} asked for ${days(request.days)} of ${typeName.toLowerCase()} (${dates}).`,
    others.length
      ? `${name} has ${others.length} more pending request${others.length === 1 ? '' : 's'}; this is the earliest.`
      : null,
    'I do not approve or reject leave and I have no recommendation to give. The card shows the request with what the page checks; you press Approve or Reject.',
  ].filter(Boolean);

  const action = A.action('leave.decide', {
    title: `Decide ${name}’s leave request`,
    summary: `${typeName}, ${dates}, ${days(request.days)}. Approve or reject it yourself; a rejection needs a reason.`,
    params: { leaveRequestId: request.id },
  });

  return {
    output: compose(lines),
    sources,
    confidence: confidenceFrom({ evidence: 3, max: 0.9, base: 0.8 }),
    limitation: 'This only found the request. It checks nothing and recommends nothing: the decision, and its reason, are yours.',
    data: { leaveRequestId: request.id, status: request.status, decisionAllowed: false },
    blocks: [
      B.text(lines.join('\n')),
      B.stat([
        { label: 'Employee', value: name },
        { label: 'Type', value: typeName },
        { label: 'Days', value: request.days, hint: dates },
        { label: 'Status', value: 'Pending' },
      ]),
    ],
    actions: [action],
  };
}

/* -------------------------------- announcements ------------------------------ */

const EXPIRED = (item, today) => item.status === 'published' && item.expiryDate && item.expiryDate < today;
const LIVE = (item, today) => item.status === 'published' && !EXPIRED(item, today);

/** Which announcement was meant: its id, else the longest title the message contains. */
function pickAnnouncement(input, db) {
  if (input.announcementId) {
    const found = db.byId('announcements', input.announcementId);
    if (!found) missing(`Announcement ${input.announcementId} was not found`);
    return found;
  }
  return null;
}

function askWhich({ db, verb, filter, today }) {
  const candidates = db
    .get('announcements')
    .filter((item) => filter(item, today))
    .slice(0, 8);
  const text = candidates.length
    ? `Which announcement should I ${verb}? Name it, for example “${verb} ${candidates[0].title}”.`
    : `There is no announcement I could ${verb}.`;
  return {
    output: text,
    sources: [],
    confidence: confidenceFrom({ evidence: 1, max: 0.9, base: 0.8 }),
    limitation: 'Nothing was chosen, so nothing is proposed.',
    data: { decisionAllowed: false },
    blocks: [
      B.text(text),
      ...(candidates.length
        ? [B.list({ title: 'Announcements', items: candidates.map((item) => ({ title: item.title, detail: item.status })) })]
        : []),
      B.navigate({ label: 'Open announcements', ref: B.ref.page('announcements') }),
    ],
  };
}

function publishAnnouncement({ input, db, now }) {
  const today = now.toISOString().slice(0, 10);
  const item = pickAnnouncement(input, db);
  if (!item) return askWhich({ db, verb: 'publish', today, filter: (row, day) => !LIVE(row, day) });

  const nothing = (line, why) => ({
    output: line,
    sources: [source('dataset', item.id, item.title)],
    confidence: confidenceFrom({ evidence: 2, max: 0.9, base: 0.8 }),
    limitation: why,
    data: { announcementId: item.id, status: item.status, decisionAllowed: false },
    blocks: [B.text(line), B.navigate({ label: 'Open announcements', ref: B.ref.page('announcements') })],
  });

  if (LIVE(item, today)) {
    return nothing(`“${item.title}” is already published.`, 'Nothing to publish.');
  }
  if (item.aiGenerated && !item.aiApprovedBy) {
    return nothing(
      `“${item.title}” began as an AI draft and nobody has approved it yet, so it cannot be published. Open it, read it, and approve it there; then ask me again.`,
      'An AI-written announcement needs a named reviewer before it can go out. Approving it is a separate step that only a person takes, on the announcement itself.',
    );
  }

  const audience = item.audience && item.audience.type ? item.audience.type : 'all';
  const lines = [
    `“${item.title}” is ${item.status === 'draft' ? 'a draft' : `${item.status}`}. Publishing makes it visible to its audience (${audience === 'all' ? 'everyone' : audience}).`,
    'It does not publish until you press Publish on the card.',
  ];

  return {
    output: compose(lines),
    sources: [source('dataset', item.id, item.title)],
    confidence: confidenceFrom({ evidence: 3, max: 0.9, base: 0.8 }),
    limitation: 'The page checks the title, the text and any AI review again when you press Publish.',
    data: { announcementId: item.id, status: item.status, decisionAllowed: false },
    blocks: [
      B.text(lines.join('\n')),
      B.stat([
        { label: 'Title', value: item.title },
        { label: 'Status', value: item.status },
        { label: 'Audience', value: audience === 'all' ? 'Everyone' : audience },
      ]),
    ],
    actions: [
      A.action('announcement.publish', {
        title: `Publish “${item.title}”`,
        summary: 'Makes it visible to its audience now. You can unpublish it afterwards on the Announcements page.',
        params: { announcementId: item.id },
      }),
    ],
  };
}

function deleteAnnouncement({ input, db, now }) {
  const today = now.toISOString().slice(0, 10);
  const item = pickAnnouncement(input, db);
  if (!item) return askWhich({ db, verb: 'delete', today, filter: () => true });

  const live = LIVE(item, today);
  const lines = [
    `Deleting “${item.title}” removes it for good${live ? ', and it is published now, so employees will stop seeing it' : ''}. There is no undo.`,
    'It is not deleted until you press Delete on the card and confirm.',
  ];

  return {
    output: compose(lines),
    sources: [source('dataset', item.id, item.title)],
    confidence: confidenceFrom({ evidence: 3, max: 0.9, base: 0.8 }),
    limitation: 'Deleting cannot be undone from the chat or the page. To keep it but take it down, unpublish it on the Announcements page instead.',
    data: { announcementId: item.id, status: item.status, decisionAllowed: false },
    blocks: [
      B.text(lines.join('\n')),
      B.stat([
        { label: 'Title', value: item.title },
        { label: 'Status', value: item.status, ...(live ? { tone: 'warn' } : {}) },
      ]),
    ],
    actions: [
      A.action('announcement.delete', {
        title: `Delete “${item.title}”`,
        summary: 'Removes it permanently. Asked twice.',
        params: { announcementId: item.id },
      }),
    ],
  };
}

/* ------------------------------ page-only handoffs --------------------------- */

const HANDOFFS = {
  'payroll-finalize': {
    label: 'finalizing payroll',
    why: 'Finalizing locks the month and every payslip in it, so it is done only on the Payroll page, after its checks and warnings are cleared or acknowledged.',
    page: 'payroll',
  },
  'salary-change': {
    label: 'changing a salary',
    why: 'A salary change needs an HR approval and an audited revision, so it is made only on the salary pages, never from the chat.',
    page: 'employees',
  },
  'performance-rating': {
    label: 'setting a performance rating',
    why: 'A rating is a person’s judgement, entered by hand on the review. The assistant never sets one, and does not suggest one.',
    page: 'performance',
  },
  'candidate-decision': {
    label: 'selecting or rejecting a candidate',
    why: 'Selecting or rejecting a candidate is HR’s decision, moved on the recruitment pipeline where it is audited. The assistant never makes it.',
    page: 'candidates',
  },
};

function pageOnlyHandoff({ input, db }) {
  const handoff = HANDOFFS[input.topic];
  if (!handoff) throw Object.assign(new Error(`topic must be one of: ${Object.keys(HANDOFFS).join(', ')}`), { status: 400 });

  let target = B.ref.page(handoff.page);
  let label = {
    'payroll-finalize': 'Open Payroll',
    'salary-change': 'Open Employees',
    'performance-rating': 'Open Performance',
    'candidate-decision': 'Open Candidates',
  }[input.topic];
  const about = [];

  if (input.topic === 'payroll-finalize' && input.month) {
    target = B.ref.payrollRun(input.month);
    label = `Open the ${input.month} payroll`;
    about.push(`month ${input.month}`);
  }
  if (input.topic === 'salary-change' && input.employeeId) {
    const person = db.byId('employees', input.employeeId);
    if (person) {
      target = B.ref.employee(person.id);
      label = `Open ${person.fullName}`;
      about.push(person.fullName);
    }
  }
  if (input.topic === 'candidate-decision' && input.candidateId) {
    const candidate = db.byId('candidates', input.candidateId);
    if (candidate) {
      target = B.ref.candidate(candidate.id);
      label = `Open ${candidate.fullName}`;
      about.push(candidate.fullName);
    }
  }

  const text = `I do not do this from the chat: ${handoff.label}. ${handoff.why} I have opened the way to it below; nothing was changed.`;
  return {
    output: text,
    sources: [source('dataset', input.topic, `Dashboard rule: ${handoff.label} is done on its page`)],
    confidence: confidenceFrom({ evidence: 1, max: 0.95, base: 0.9 }),
    limitation: 'This is a rule of the dashboard, not a judgement about the request.',
    data: { topic: input.topic, decisionAllowed: false },
    blocks: [B.text(text), B.navigate({ label, ref: target })],
  };
}

module.exports = [
  {
    id: 'decide-leave',
    module: 'leave',
    label: 'Decide Leave Request',
    purpose: 'Finds a pending leave request and puts a card in the chat for HR to approve or reject it. Recommends nothing',
    kind: 'action',
    risk: 'high',
    ui: 'confirm',
    input: {
      leaveRequestId: 'string — the request to decide (or give the employee)',
      employeeId: 'string — the employee whose earliest pending request is meant',
    },
    inputSchema: {
      type: 'object',
      properties: { leaveRequestId: { type: 'string' }, employeeId: { type: 'string' } },
      additionalProperties: false,
    },
    prompt: (input) => `Find the leave request to decide for ${input.leaveRequestId || input.employeeId}`,
    run: decideLeave,
  },
  {
    id: 'publish-announcement',
    module: 'announcements',
    label: 'Publish Announcement',
    purpose: 'Puts a Publish card in the chat for an announcement that is ready. An unreviewed AI draft is refused',
    kind: 'action',
    risk: 'medium',
    ui: 'confirm',
    input: { announcementId: 'string — the announcement to publish (or name it; without it I ask which)' },
    inputSchema: {
      type: 'object',
      properties: { announcementId: { type: 'string' } },
      additionalProperties: false,
    },
    prompt: (input) => `Prepare to publish announcement ${input.announcementId || '(not named)'}`,
    run: publishAnnouncement,
  },
  {
    id: 'delete-announcement',
    module: 'announcements',
    label: 'Delete Announcement',
    purpose: 'Puts a Delete card in the chat for an announcement. Asked twice: there is no undo',
    kind: 'action',
    risk: 'high',
    ui: 'confirm',
    input: { announcementId: 'string — the announcement to delete (or name it; without it I ask which)' },
    inputSchema: {
      type: 'object',
      properties: { announcementId: { type: 'string' } },
      additionalProperties: false,
    },
    prompt: (input) => `Prepare to delete announcement ${input.announcementId || '(not named)'}`,
    run: deleteAnnouncement,
  },
  {
    id: 'page-only-handoff',
    module: 'assistant',
    label: 'Done On The Page Only',
    purpose: 'Explains why finalizing payroll, changing a salary, setting a rating and selecting or rejecting a candidate are never done from the chat, and opens the page',
    kind: 'read',
    ui: 'page',
    input: {
      topic: 'string — payroll-finalize | salary-change | performance-rating | candidate-decision',
      month: 'string — YYYY-MM, for payroll (optional)',
      employeeId: 'string — for a salary change (optional)',
      candidateId: 'string — for a candidate decision (optional)',
    },
    prompt: (input) => `Point to the page for ${input.topic}`,
    run: pageOnlyHandoff,
  },
];

