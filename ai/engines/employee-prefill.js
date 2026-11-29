/**
 * "Add a new employee …": reads what HR said and proposes filling the Add employee form with it.
 *
 * Like every engine it only reads. It does not create the employee: the proposal opens the
 * existing form, prefilled, and HR steps through it and saves it there, with the form's own
 * validation, duplicate check and audit. Whatever the sentence did not say is left out, never
 * guessed: the form asks for it.
 */

const { compose, confidenceFrom, source, bullets } = require('../helpers');
const A = require('../actions');
const { toIsoDate } = require('../employee-extraction');

const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]{2,}/g;
const PHONE = /(?:\+\d{1,3}[\s-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}/;
const PERSONAL_DOMAINS = /@(?:gmail|googlemail|yahoo|outlook|hotmail|live|icloud|proton(?:mail)?|aol)\./i;

const MONTH = '(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\\.?';
const JOINING = new RegExp(
  `\\b(?:join(?:s|ing|ed)?|start(?:s|ing|ed)?|from|on)\\b[^\\d]{0,12}(\\d{4}-\\d{2}-\\d{2}|\\d{1,2}\\s+${MONTH},?\\s+\\d{4}|${MONTH}\\s+\\d{1,2},?\\s+\\d{4})`,
  'i',
);

/** The verb phrase before the name: "add a new employee named", "create new hire:". */
const LEAD =
  /^\s*(?:please\s+)?(?:can you\s+|could you\s+)?(?:add|create|register|hire)\s+(?:an?\s+|the\s+)?(?:new\s+)?(?:employee|joiner|hire|staff member|team member|person)?\s*(?:named|called|:|-)?\s*/i;

/** Two to four capitalised words in a row, from the start of the text. */
const NAME = /^(\p{Lu}[\p{L}'’.-]*(?:\s+\p{Lu}[\p{L}'’.-]*){1,3})/u;

const FILLER_WORDS = new Set(['In', 'As', 'At', 'On', 'From', 'For', 'With', 'And', 'To', 'The']);

function nameFrom(message) {
  const rest = message.replace(LEAD, '');
  const match = NAME.exec(rest);
  if (!match) return null;
  // "Jane Doe In Engineering" is a name followed by a capitalised preposition: cut at the first one.
  const words = [];
  for (const word of match[1].split(/\s+/)) {
    if (FILLER_WORDS.has(word)) break;
    words.push(word);
  }
  return words.length >= 2 ? words : null;
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A name as a whole word or phrase: not inside a longer word, and not case-sensitive. */
const wholeName = (name) => new RegExp(`(?<![\\p{L}\\d])${escapeRegExp(String(name))}(?![\\p{L}\\d])`, 'iu');

/**
 * The record a name in the sentence points at, and the sentence without that name. Whole words only,
 * longest name first ("Senior Engineer" is not "Engineer"), and what was matched is taken out, so
 * "Chief Executive Officer" cannot also be read as the Executive department.
 */
function takeMention(rows, field, text) {
  const found = rows
    .filter((row) => row[field])
    .sort((a, b) => String(b[field]).length - String(a[field]).length)
    .find((row) => wholeName(row[field]).test(text));
  if (!found) return { row: null, rest: text };
  return { row: found, rest: text.replace(wholeName(found[field]), ' ') };
}

function employmentType(lower) {
  if (/\bpart[\s-]?time\b/.test(lower)) return 'part-time';
  if (/\bfull[\s-]?time\b/.test(lower)) return 'full-time';
  if (/\bintern(?:ship)?\b/.test(lower)) return 'intern';
  if (/\bcontract(?:or)?\b/.test(lower)) return 'contract';
  return null;
}

function workMode(lower) {
  if (/\bhybrid\b/.test(lower)) return 'hybrid';
  if (/\bremote(?:ly)?\b/.test(lower)) return 'remote';
  if (/\bon[\s-]?site\b|\bin[\s-]?office\b/.test(lower)) return 'on-site';
  return null;
}

const LABELS = {
  firstName: 'First name',
  lastName: 'Last name',
  officialEmail: 'Official email',
  personalEmail: 'Personal email',
  phone: 'Phone',
  departmentId: 'Department',
  teamId: 'Team',
  designationId: 'Designation',
  locationId: 'Work location',
  employmentType: 'Employment type',
  workMode: 'Work mode',
  joiningDate: 'Joining date',
};

/** What the form still has to ask for, in the order the form asks. */
const STILL_NEEDED = ['date of birth', 'nationality', 'addresses', 'emergency contact', 'pay'];

module.exports = [
  {
    id: 'prefill-employee-form',
    module: 'employees',
    label: 'Prefill Employee Form',
    purpose: 'Reads what HR said about a new employee and proposes filling the Add employee form with it',
    kind: 'action',
    risk: 'low',
    ui: 'prefill',
    input: {
      request: 'string — what HR said, e.g. "add a new employee Jane Doe, jane@acme.com, Engineering, Senior Engineer" (required)',
    },
    inputSchema: {
      type: 'object',
      properties: {
        request: { type: 'string', description: 'What HR said about the new employee, in their words.' },
      },
      required: ['request'],
      additionalProperties: false,
    },
    prompt: () => 'Prefill the Add employee form from what HR said',

    run({ input, db }) {
      const message = String(input.request || '').trim();
      if (!message) throw Object.assign(new Error('request is required'), { status: 400 });
      const lower = message.toLowerCase();

      const evidence = source('dataset', 'employee-request', 'What you told the assistant');
      const words = nameFrom(message);
      if (!words) {
        return {
          output: compose([
            'I need the new employee’s first and last name before I can fill the form.',
            'For example: “Add a new employee Jane Doe, jane@company.com, Engineering, joining 2026-12-01”.',
          ]),
          sources: [evidence],
          confidence: 0.5,
          limitation: 'Nothing was filled in and nothing was saved.',
          data: { filled: [], formAllowed: false },
        };
      }

      const fields = { firstName: words.slice(0, -1).join(' '), lastName: words[words.length - 1] };

      // Emails: a public mail domain is a personal address, anything else is taken as the official one.
      const emails = [...new Set(message.match(EMAIL) || [])];
      for (const email of emails) {
        const key = PERSONAL_DOMAINS.test(email) ? 'personalEmail' : 'officialEmail';
        if (!fields[key]) fields[key] = email;
      }

      // A person with this email is already on the books: stop, never propose a second record.
      const taken = emails
        .map((email) =>
          db
            .get('employees')
            .find((employee) => [employee.officialEmail, employee.personalEmail].some((own) => own && own.toLowerCase() === email.toLowerCase())),
        )
        .find(Boolean);
      if (taken) {
        return {
          output: compose([
            `${taken.fullName} (${taken.employeeId}) already uses that email, so I did not fill a new form.`,
            'Open their profile to change it, or give a different email.',
          ]),
          sources: [evidence, source('employee', taken.id, `${taken.fullName} (${taken.employeeId})`)],
          confidence: 0.9,
          limitation: 'Nothing was filled in and nothing was saved.',
          data: { filled: [], formAllowed: false, duplicateOf: taken.id },
        };
      }

      const phone = PHONE.exec(message.replace(EMAIL, ' '));
      if (phone) fields.phone = phone[0].trim();

      // Most specific first: a designation or a place can contain a department's name.
      const withoutEmails = message.replace(EMAIL, ' ');
      const designation = takeMention(db.get('designations'), 'title', withoutEmails);
      if (designation.row) fields.designationId = designation.row.id;
      const location = takeMention(db.get('locations'), 'name', designation.rest);
      if (location.row) fields.locationId = location.row.id;
      const department = takeMention(db.get('departments'), 'name', location.rest);
      // The form's department is a top-level one; a team inside it has its own field.
      if (department.row) {
        fields.departmentId = department.row.parentId || department.row.id;
        if (department.row.parentId) fields.teamId = department.row.id;
      }

      const type = employmentType(lower);
      if (type) fields.employmentType = type;
      const mode = workMode(lower);
      if (mode) fields.workMode = mode;

      const joining = JOINING.exec(message);
      const date = joining && toIsoDate(joining[1]);
      // An ambiguous written date is left for HR rather than guessed.
      if (date && !date.ambiguous) fields.joiningDate = date.iso;

      const filled = Object.keys(fields).map((key) => LABELS[key]);
      const missing = [
        ...(fields.departmentId ? [] : ['department']),
        ...(fields.designationId ? [] : ['designation']),
        ...(fields.locationId ? [] : ['work location']),
        ...(fields.joiningDate ? [] : ['joining date']),
        ...(fields.officialEmail ? [] : ['official email']),
        ...STILL_NEEDED,
      ];

      return {
        output: compose([
          `I can start the Add employee form for ${fields.firstName} ${fields.lastName} with:`,
          bullets(filled.map((label) => `${label}`)),
          `The form will still ask for: ${missing.join(', ')}.`,
          'Nothing is saved until you step through the form and save it.',
        ]),
        sources: [evidence],
        confidence: confidenceFrom({ evidence: Object.keys(fields).length, max: 0.8, base: 0.5 }),
        limitation:
          'Read from your sentence and matched to departments, designations and locations by name. Check every step: nothing was guessed for what you did not say.',
        data: { filled, formAllowed: true },
        actions: [
          A.action('employee.prefill-form', {
            title: `Add ${fields.firstName} ${fields.lastName} in the employee form`,
            summary: 'Opens the Add employee form with what you told me. Nothing is saved until you save it.',
            params: fields,
          }),
        ],
      };
    },
  },
];
