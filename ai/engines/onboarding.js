/**
 * Onboarding plan generator (requirements §5.6).
 *
 * Produces a 30/60/90-day checklist tailored to the department, designation, employment type
 * and work mode of a new hire. HR edits and approves the plan before any task is created.
 */

const { addDays, bullets, compose, confidenceFrom, source, ymd } = require('../helpers');

/** `day` is the offset from the joining date. */
const CORE_TASKS = [
  { day: -3, title: 'Collect the signed offer letter', category: 'documentation' },
  { day: 0, title: 'Collect ID proof and address proof', category: 'documentation' },
  { day: 0, title: 'Create the company email account', category: 'it-setup' },
  { day: 0, title: 'Issue laptop and accessories', category: 'asset' },
  { day: 0, title: 'First-day orientation session', category: 'orientation' },
  { day: 1, title: 'Sign the NDA and policy acknowledgement', category: 'compliance' },
  { day: 1, title: 'Grant access to the tools the role needs', category: 'it-setup' },
  { day: 1, title: 'Introduce to the team and assign a buddy', category: 'orientation' },
  { day: 2, title: 'Collect educational and experience certificates', category: 'documentation' },
  { day: 3, title: 'Add to payroll and benefits', category: 'payroll' },
  { day: 5, title: 'Agree 30-day goals with the manager', category: 'goal-setting' },
  { day: 30, title: '30-day check-in', category: 'review' },
  { day: 60, title: '60-day check-in', category: 'review' },
  { day: 90, title: 'Probation review', category: 'review' },
];

/** Extra tasks by department name. */
const DEPARTMENT_TASKS = {
  Engineering: [
    { day: 2, title: 'Set up the development environment and repository access', category: 'it-setup' },
    { day: 7, title: 'Ship a first small change with a reviewer', category: 'ramp-up' },
    { day: 21, title: 'On-call or support rotation walkthrough', category: 'ramp-up' },
  ],
  Sales: [
    { day: 2, title: 'CRM access and territory assignment', category: 'it-setup' },
    { day: 7, title: 'Product and pitch training', category: 'ramp-up' },
    { day: 30, title: 'First pipeline review with the manager', category: 'review' },
  ],
  'Human Resources': [
    { day: 2, title: 'HRIS access and confidentiality briefing', category: 'compliance' },
    { day: 10, title: 'Walk through the HR policy set', category: 'ramp-up' },
  ],
  Finance: [
    { day: 2, title: 'Finance systems access and approval limits', category: 'compliance' },
    { day: 10, title: 'Month-end close walkthrough', category: 'ramp-up' },
  ],
  'Customer Support': [
    { day: 2, title: 'Ticketing system access and macros', category: 'it-setup' },
    { day: 5, title: 'Shadow a senior on live tickets', category: 'ramp-up' },
  ],
  Design: [{ day: 2, title: 'Design tool licences and design system walkthrough', category: 'it-setup' }],
  Product: [{ day: 5, title: 'Roadmap and discovery process walkthrough', category: 'ramp-up' }],
  Marketing: [{ day: 3, title: 'Brand guidelines and campaign tooling access', category: 'it-setup' }],
};

const A = require('../actions');
const B = require('../blocks');

const TASK_STATUSES = ['pending', 'in-progress', 'completed'];
const STATUS_LABEL = { pending: 'Pending', 'in-progress': 'In progress', completed: 'Completed' };

/** What the person asked for, from their words: "done" is the common case. */
function statusFromRequest(request) {
  if (/\b(re-?open|not (yet )?(done|finished|complete)|undo|pending)\b/i.test(request)) return 'pending';
  if (/\b(start(ed)?|in progress|working on|begun|began)\b/i.test(request)) return 'in-progress';
  return 'completed';
}

const FILLER = new Set(
  'mark set tick off flag the this that task tasks item items checklist onboarding as is was are done complete completed completing finish finished finishing status for of to on in a an please can you progress started start pending reopen reopened undo not yet and his her their its from now'.split(' '),
);

const stem = (word) => word.replace(/(ing|ed|es|s)$/, '');

/** The words that say which task: what is left once the employee's name and the filler are gone. */
function queryTokens(request, employee) {
  const name = new Set(String(employee.fullName).toLowerCase().split(/\s+/).map(stem));
  return [
    ...new Set(
      String(request)
        .toLowerCase()
        .replace(/'s\b/g, '')
        // "check off" is a verb here, not the word of a task called "check-in".
        .replace(/\bcheck(ed)? off\b/g, ' ')
        .split(/[^a-z0-9]+/)
        .filter((word) => (word.length > 2 || /^\d+$/.test(word)) && !FILLER.has(word) && !name.has(stem(word)) && !/^(emp|onb|obt)\d*$/.test(word))
        .map(stem),
    ),
  ];
}

/** How many of the named words appear in the task's title or category. */
function matchScore(tokens, task) {
  const words = new Set(`${task.title} ${task.category}`.toLowerCase().split(/[^a-z0-9]+/).map(stem));
  return tokens.filter((token) => words.has(token)).length;
}

module.exports = [
  {
    id: 'generate-onboarding-plan',
    module: 'onboarding',
    label: 'Generate Onboarding Plan',
    purpose: 'Creates a 30/60/90-day onboarding checklist',
    input: {
      employeeId: 'string — the new hire (required)',
      startDate: 'string — overrides the joining date (optional)',
    },
    prompt: (input) => `Generate an onboarding plan for employee ${input.employeeId}`,

    run({ input, db }) {
      const employee = db.byId('employees', input.employeeId);
      if (!employee) throw Object.assign(new Error('employeeId is required and must exist'), { status: 400 });

      const department = db.byId('departments', employee.departmentId);
      const designation = db.byId('designations', employee.designationId);
      const location = db.byId('locations', employee.locationId);
      const manager = employee.reportingManagerId ? db.byId('employees', employee.reportingManagerId) : null;

      const startDate = new Date(`${input.startDate || employee.joiningDate}T00:00:00Z`);

      const tasks = [...CORE_TASKS, ...((department && DEPARTMENT_TASKS[department.name]) || [])];

      if (employee.workMode === 'remote') {
        tasks.push({ day: -1, title: 'Ship equipment to the home address and confirm delivery', category: 'asset' });
        tasks.push({ day: 1, title: 'Remote working setup and communication norms', category: 'orientation' });
      }
      if (employee.employmentType === 'contract') {
        tasks.push({ day: 0, title: 'Confirm contract end date and renewal owner', category: 'compliance' });
      }
      if (employee.employmentType === 'intern') {
        tasks.push({ day: 5, title: 'Assign a mentor and agree the learning plan', category: 'ramp-up' });
      }
      if (designation && ['lead', 'executive', 'principal'].includes(designation.level)) {
        tasks.push({ day: 10, title: 'Meet each direct report one to one', category: 'ramp-up' });
        tasks.push({ day: 20, title: 'Review team goals and budget', category: 'ramp-up' });
      }

      const withDates = tasks
        .sort((a, b) => a.day - b.day)
        .map((task) => ({ ...task, dueDate: ymd(addDays(startDate, task.day)) }));

      const phase = (from, to) => withDates.filter((task) => task.day >= from && task.day <= to);
      const render = (list) => bullets(list.map((task) => `${task.dueDate} — ${task.title} (${task.category})`));

      return {
        output: compose([
          `Onboarding plan — ${employee.fullName}, ${designation ? designation.title : ''}${department ? `, ${department.name}` : ''}`,
          `Start date ${ymd(startDate)}${location ? ` · ${location.name}` : ''}${manager ? ` · reports to ${manager.fullName}` : ''}`,
          `Before and first week\n${render(phase(-10, 7))}`,
          `Days 8–30\n${render(phase(8, 30))}`,
          `Days 31–60\n${render(phase(31, 60))}`,
          `Days 61–90\n${render(phase(61, 120))}`,
          `${withDates.length} tasks in total. Edit the list before the tasks are created — due dates do not yet account for public holidays.`,
        ]),
        sources: [
          source('employee', employee.id, employee.fullName),
          department ? source('dataset', department.id, `Department: ${department.name}`) : null,
          designation ? source('dataset', designation.id, `Designation: ${designation.title}`) : null,
        ].filter(Boolean),
        confidence: confidenceFrom({ evidence: withDates.length, max: 0.75, base: 0.55 }),
        limitation: 'A template assembled from the employee record; it does not know about team-specific steps or public holidays.',
        data: { taskCount: withDates.length, tasks: withDates, startDate: ymd(startDate) },
      };
    },
  },

  {
    id: 'onboarding-document-checklist',
    module: 'onboarding',
    label: 'Onboarding Document Checklist',
    purpose: 'Lists the documents a new hire has to provide and which are still missing',
    input: { employeeId: 'string — the new hire (required)' },
    prompt: (input) => `List the onboarding documents needed for employee ${input.employeeId}`,

    run({ input, db }) {
      const employee = db.byId('employees', input.employeeId);
      if (!employee) throw Object.assign(new Error('employeeId is required and must exist'), { status: 400 });

      const type = employee.employmentType;
      const required = [
        { category: 'id-proof', label: 'ID proof and address proof' },
        type === 'contract' || type === 'intern'
          ? { category: 'contract', label: type === 'intern' ? 'Signed internship agreement' : 'Signed contract' }
          : { category: 'appointment-letter', label: 'Signed appointment letter' },
        { category: 'nda', label: 'Signed NDA and policy acknowledgement' },
        { category: 'tax-form', label: 'Tax form' },
        { category: 'education-certificate', label: 'Education certificates' },
      ];
      // Someone who has worked before is asked for proof of it; an intern may not have.
      if (type !== 'intern' && Number(employee.experienceYears) >= 1) {
        required.push({ category: 'experience-letter', label: 'Experience or relieving letter from the last employer' });
      }

      const held = db.get('documents').filter((document) => document.employeeId === employee.id && !document.archived);
      const items = required.map((item) => {
        const found = held.find((document) => document.category === item.category);
        return { ...item, status: found ? 'received' : 'missing', documentId: found ? found.id : null };
      });
      const missing = items.filter((item) => item.status === 'missing');

      return {
        output: compose([
          `Document checklist — ${employee.fullName} (${type})`,
          `Received (${items.length - missing.length} of ${items.length})\n${bullets(items.filter((item) => item.status === 'received').map((item) => item.label)) || '- None yet'}`,
          missing.length ? `Still needed\n${bullets(missing.map((item) => item.label))}` : 'Nothing is outstanding.',
          'Based on the documents filed against this employee. A document filed under another category, or not yet uploaded, shows as missing.',
        ]),
        sources: [
          source('employee', employee.id, employee.fullName),
          source('dataset', 'documents', `Documents filed for ${employee.fullName}`),
        ],
        confidence: confidenceFrom({ evidence: items.length + held.length, max: 0.8, base: 0.55 }),
        limitation: 'A standard list for the type of employment. It does not know country-specific or role-specific requirements, such as a work permit or a licence.',
        data: { employeeId: employee.id, items, missingCount: missing.length, decisionAllowed: false },
      };
    },
  },

  {
    id: 'onboarding-overdue-followup',
    module: 'onboarding',
    label: 'Onboarding Overdue Follow-up',
    purpose: 'Finds overdue onboarding tasks and suggests who to chase and how',
    input: {
      onboardingId: 'string — one record (optional)',
      employeeId: 'string — one new hire (optional); with neither, every record in progress',
    },
    prompt: (input) =>
      `Follow up overdue onboarding tasks${input.onboardingId ? ` for record ${input.onboardingId}` : input.employeeId ? ` for employee ${input.employeeId}` : ''}`,

    run({ input, db, now }) {
      const today = ymd(now);
      let records = db.get('onboarding').filter((record) => record.status !== 'completed');
      if (input.onboardingId) records = records.filter((record) => record.id === input.onboardingId);
      if (input.employeeId) records = records.filter((record) => record.employeeId === input.employeeId);

      const items = [];
      for (const record of records) {
        const employee = db.byId('employees', record.employeeId);
        for (const task of db.get('onboardingTasks').filter((item) => item.onboardingId === record.id)) {
          if (task.status === 'completed' || task.dueDate >= today) continue;
          const daysLate = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${task.dueDate}T00:00:00Z`)) / 86400000);
          const owner = task.ownerEmployeeId ? db.byId('employees', task.ownerEmployeeId) : null;
          const blocksWork = ['it-setup', 'asset'].includes(task.category) && record.startDate <= today;
          const action =
            daysLate > 7
              ? 'Escalate to their manager and agree a new date.'
              : daysLate > 3
                ? 'Ask the owner what is blocking it and for a firm date.'
                : 'Send a reminder.';
          items.push({
            taskId: task.id,
            onboardingId: record.id,
            employeeId: record.employeeId,
            employeeName: employee ? employee.fullName : record.employeeId,
            title: task.title,
            owner: owner ? owner.fullName : task.ownerRole,
            daysLate,
            action: blocksWork ? `${action} The new hire cannot work properly without it.` : action,
          });
        }
      }
      items.sort((a, b) => b.daysLate - a.daysLate || a.employeeName.localeCompare(b.employeeName));

      const byOwner = new Map();
      for (const item of items) byOwner.set(item.owner, [...(byOwner.get(item.owner) || []), item]);

      return {
        output: compose([
          items.length
            ? `${items.length} overdue onboarding task(s) across ${new Set(items.map((item) => item.employeeId)).size} new hire(s)`
            : 'No onboarding task is overdue.',
          ...[...byOwner.entries()].map(
            ([owner, list]) =>
              `${owner} (${list.length})\n${bullets(list.map((item) => `${item.employeeName}: ${item.title} — ${item.daysLate} day(s) late. ${item.action}`))}`,
          ),
          items.length ? 'These are suggestions. Nobody has been contacted and no task has been changed.' : null,
        ]),
        sources: records.length
          ? records.slice(0, 5).map((record) => source('dataset', record.id, `Onboarding record ${record.id}`))
          : [source('dataset', 'onboarding', 'Onboarding records')],
        confidence: confidenceFrom({ evidence: records.length + items.length, max: 0.85, base: 0.6 }),
        limitation: 'Based on the due dates and statuses recorded. A task finished but not marked done will show as overdue.',
        data: { total: items.length, items, decisionAllowed: false },
      };
    },
  },

  {
    id: 'onboarding-task-update',
    module: 'onboarding',
    label: 'Onboarding Task Update',
    purpose: 'Finds the onboarding task HR means and proposes a new status for it, for HR to confirm',
    kind: 'action',
    risk: 'low',
    ui: 'confirm',
    input: {
      employeeId: 'string — the new hire (required)',
      request: 'string — what HR said, e.g. "mark the laptop task done" (required)',
      status: `optional: ${TASK_STATUSES.join(', ')}; otherwise read from the request`,
    },
    inputSchema: {
      type: 'object',
      properties: {
        employeeId: { type: 'string', description: 'The new hire whose checklist it is.' },
        request: { type: 'string', description: 'What HR asked for, in their words.' },
        status: { type: 'string', enum: TASK_STATUSES, description: 'The status to move the task to.' },
      },
      required: ['employeeId', 'request'],
      additionalProperties: false,
    },
    prompt: (input) => `Propose an onboarding task status change for ${input.employeeId || 'an employee'}`,

    run({ input, db }) {
      const employee = input.employeeId ? db.byId('employees', input.employeeId) : null;
      if (!employee) throw Object.assign(new Error('employeeId must be an employee'), { status: 400 });

      const request = String(input.request || '');
      const status = TASK_STATUSES.includes(input.status) ? input.status : statusFromRequest(request);
      const employeeSource = source('employee', employee.id, `${employee.fullName} (${employee.employeeId})`);

      // The record in progress; a completed one has nothing left to tick.
      const records = db
        .get('onboarding')
        .filter((record) => record.employeeId === employee.id)
        .sort((a, b) => b.startDate.localeCompare(a.startDate));
      const record = records.find((item) => item.status !== 'completed') || records[0];
      if (!record) {
        return {
          output: `${employee.fullName} has no onboarding record, so there is no task to change.`,
          sources: [employeeSource],
          confidence: 0.9,
          limitation: 'Nothing was changed.',
          data: { matches: [], changeAllowed: false },
        };
      }

      const tasks = db.get('onboardingTasks').filter((task) => task.onboardingId === record.id);
      const named = queryTokens(request, employee);
      const scored = tasks
        .map((task) => ({ task, score: matchScore(named, task) }))
        .filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score || a.task.order - b.task.order);

      const link = B.navigate({ label: `Open ${employee.fullName}'s onboarding`, ref: B.ref.onboarding(record.id) });
      const recordSource = source('dataset', record.id, `Onboarding record ${record.id}`);
      const label = (task) => `${task.title} (${STATUS_LABEL[task.status]}, due ${task.dueDate})`;

      // Nothing to go on, or two tasks fit equally: ask, never guess which one HR meant.
      const best = scored[0];
      const tied = best ? scored.filter((item) => item.score === best.score) : [];
      if (!best || tied.length > 1) {
        const open = (tied.length > 1 ? tied.map((item) => item.task) : tasks.filter((task) => task.status !== status)).slice(0, 8);
        return {
          output: compose([
            best
              ? `More than one of ${employee.fullName}'s tasks fits that. Say which:`
              : `I could not tell which of ${employee.fullName}'s onboarding tasks you mean. These could be changed:`,
            open.length ? bullets(open.map(label)) : 'Every task is already in that status.',
            'Nothing has been changed.',
          ]),
          sources: [employeeSource, recordSource],
          confidence: 0.5,
          limitation: 'Nothing was changed. Name the task as it is written on the checklist.',
          data: { matches: open.map((task) => task.id), changeAllowed: false },
          blocks: [
            ...(open.length
              ? [B.list({ title: 'Which task?', items: open.map((task) => ({ title: task.title, detail: `${STATUS_LABEL[task.status]} · due ${task.dueDate}` })) })]
              : []),
            link,
          ],
        };
      }

      const task = best.task;
      if (task.status === status) {
        return {
          output: `${employee.fullName}’s task “${task.title}” is already ${STATUS_LABEL[status].toLowerCase()}. Nothing to change.`,
          sources: [employeeSource, recordSource],
          confidence: 0.9,
          limitation: 'Nothing was changed.',
          data: { matches: [task.id], changeAllowed: false },
          blocks: [link],
        };
      }

      return {
        output: compose([
          `${employee.fullName}: “${task.title}” is ${STATUS_LABEL[task.status].toLowerCase()} (due ${task.dueDate}).`,
          `You can move it to ${STATUS_LABEL[status].toLowerCase()}. It changes only when you confirm below.`,
        ]),
        sources: [employeeSource, recordSource],
        confidence: 0.85,
        limitation: 'Nothing has been changed yet. Check it is the task you meant before you confirm; the checklist figures are updated by the page when you do.',
        data: { matches: [task.id], changeAllowed: true },
        blocks: [link],
        actions: [
          A.action('onboarding.set-task-status', {
            title: `Mark “${task.title}” as ${STATUS_LABEL[status].toLowerCase()}`,
            summary: `${employee.fullName}’s onboarding checklist.`,
            params: { onboardingId: record.id, taskId: task.id, status },
          }),
        ],
      };
    },
  },
];
