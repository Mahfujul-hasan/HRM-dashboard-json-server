/**
 * "Here is a file": reads what was attached to the chat and says what it is and what could be done.
 *
 * It does not file anything. For each attached file it works out the type, whether it is usually
 * confidential, the dates it states, and (for a CV, an ID, a letter) the values the Add employee form
 * asks for, each with the line it came from. Then it proposes, and only proposes:
 *
 *   - "Add to Documents"        the file is already stored; HR confirms and Documents' own hook records it
 *   - "Add <name> in the form"  the Add employee form opens prefilled, and HR finishes it there
 *
 * A person's document is only offered for the register when the employee is known (named in the
 * message): it is never attached to someone on a guess.
 */

const A = require('../actions');
const B = require('../blocks');
const { compose, confidenceFrom, source } = require('../helpers');
const { CONFIDENTIAL_BY_CATEGORY, classifyText, suggestDates } = require('../document-signals');
const { extractEmployeeProposals } = require('../employee-extraction');

/** Documents that say who a person is, so the Add employee form can be started from them. */
const FORM_SOURCES = new Set(['resume', 'id-proof', 'offer-letter', 'appointment-letter']);
/** Documents that belong to the company, not to a person: fine to register with no employee. */
const COMPANY_CATEGORIES = new Set(['policy', 'template', 'compliance', 'nda', 'other']);

/** What the Add employee form can take from a document; the rest of what was found is only shown. */
const FORM_FIELDS = [
  'firstName',
  'lastName',
  'officialEmail',
  'personalEmail',
  'phone',
  'dateOfBirth',
  'gender',
  'maritalStatus',
  'nationality',
  'presentAddress',
  'permanentAddress',
  'experienceYears',
  'skills',
];

const FIELD_LABELS = {
  firstName: 'First name',
  lastName: 'Last name',
  officialEmail: 'Official email',
  personalEmail: 'Personal email',
  phone: 'Phone',
  dateOfBirth: 'Date of birth',
  gender: 'Gender',
  maritalStatus: 'Marital status',
  nationality: 'Nationality',
  presentAddress: 'Present address',
  permanentAddress: 'Permanent address',
  experienceYears: 'Years of experience',
  skills: 'Skills',
};

const label = (category) => {
  const spaced = String(category).replace(/-/g, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

/** "Jane_Doe-CV.final.pdf" → "Jane Doe CV final". */
function titleFrom(fileName) {
  const base = String(fileName).replace(/\.[^.]+$/, '').replace(/[_\s]+/g, ' ').replace(/-+/g, ' ').trim();
  return (base || 'Document').slice(0, 120);
}

const shown = (value) => (Array.isArray(value) ? value.join(', ') : String(value));

function reviewFile(file, employee) {
  const text = file.text || '';
  const title = titleFrom(file.name);
  const verdict = classifyText({ text, title });
  const dates = text ? suggestDates(text) : { issueDate: null, expiryDate: null, consistent: true, dates: [] };
  const category = verdict.category;
  const confidential = CONFIDENTIAL_BY_CATEGORY[category] ?? false;
  const expiryDate = dates.consistent ? dates.expiryDate : null;

  const proposals = text && FORM_SOURCES.has(category) ? extractEmployeeProposals(text) : [];
  const usable = proposals.filter((item) => FORM_FIELDS.includes(item.field));
  const hasName = usable.some((item) => item.field === 'firstName') && usable.some((item) => item.field === 'lastName');

  const actions = [];

  // Registering: only for a company document, or one for a person HR named. Never a guess.
  const canRegister = employee || COMPANY_CATEGORIES.has(category);
  if (canRegister) {
    actions.push(
      A.action('document.register', {
        title: `Add “${title}” to Documents`,
        summary: employee
          ? `Saved to ${employee.fullName}’s documents as ${label(category).toLowerCase()}.`
          : `Saved as a company document (${label(category).toLowerCase()}).`,
        params: {
          fileName: file.fileName,
          originalName: file.name,
          mimeType: file.mimeType,
          sizeBytes: file.sizeBytes,
          title,
          category,
          confidential,
          ...(dates.issueDate ? { issueDate: dates.issueDate } : {}),
          ...(expiryDate ? { expiryDate } : {}),
          ...(employee ? { employeeId: employee.id } : {}),
        },
      }),
    );
  }

  if (hasName) {
    const params = {};
    for (const item of usable) params[item.field] = item.value;
    actions.push(
      A.action('employee.prefill-form', {
        title: `Add ${params.firstName} ${params.lastName} in the employee form`,
        summary: `Opens the Add employee form with ${usable.length} value${usable.length === 1 ? '' : 's'} read from ${file.name}. Nothing is saved until you save it.`,
        params,
      }),
    );
  }

  return { file, title, verdict, dates, category, confidential, expiryDate, usable, hasName, canRegister, actions, text };
}

module.exports = [
  {
    id: 'review-document',
    module: 'documents',
    label: 'Review Attached Document',
    purpose: 'Reads a file attached to the chat, says what it is, and proposes what could be done with it',
    kind: 'action',
    risk: 'low',
    ui: 'confirm',
    input: {
      files: 'array — the attached files: { uploadId, fileName, name, mimeType, sizeBytes, text? } (required, at most 2)',
      question: 'string — what HR said alongside the files (optional)',
      employeeId: 'string — the employee the files are for, when HR named one (optional)',
    },
    inputSchema: {
      type: 'object',
      properties: {
        files: {
          type: 'array',
          maxItems: 2,
          items: {
            type: 'object',
            properties: {
              uploadId: { type: 'string' },
              fileName: { type: 'string' },
              name: { type: 'string' },
              mimeType: { type: 'string' },
              sizeBytes: { type: 'integer' },
              text: { type: 'string', description: 'The text read from the file in the browser.' },
            },
            required: ['uploadId', 'fileName', 'name', 'mimeType', 'sizeBytes'],
          },
        },
        question: { type: 'string' },
        employeeId: { type: 'string' },
      },
      required: ['files'],
      additionalProperties: false,
    },
    prompt: (input) => `Review ${Array.isArray(input.files) ? input.files.length : 0} attached file(s)`,

    run({ input, db }) {
      const files = Array.isArray(input.files) ? input.files : [];
      if (!files.length) throw Object.assign(new Error('Attach a file to review'), { status: 400 });

      const employee = input.employeeId ? db.byId('employees', input.employeeId) : null;
      const reviews = files.map((file) => reviewFile(file, employee));

      const blocks = [];
      const sections = [];
      for (const review of reviews) {
        const { file, verdict, dates, category, confidential, usable, canRegister, hasName } = review;
        const percent = Math.round(verdict.confidence * 100);
        const headline = `${file.name}: looks like ${/^[aeiou]/i.test(label(category)) ? 'an' : 'a'} ${label(category).toLowerCase()} (${percent}% sure)`;

        const notes = [
          review.text ? null : 'No text was read from the file, so only its name was used.',
          file.ocr ? 'Read by OCR from an image: names and numbers can be wrong, so check them against the file.' : null,
          file.truncated ? 'Only the first part of a very long file was read.' : null,
          file.warning || null,
        ].filter(Boolean);

        // What was found and what was left out, said where HR reads it: the panel shows the blocks.
        const lines = [headline, ...notes];
        if (usable.length) lines.push(`Found ${usable.length} value${usable.length === 1 ? '' : 's'} for the employee form.`);
        if (FORM_SOURCES.has(category) && usable.length && !hasName) {
          lines.push('There is no clear first and last name in it, so I did not offer to start the employee form.');
        }
        if (!canRegister) {
          lines.push(
            `I did not offer to add it to Documents: a ${label(category).toLowerCase()} belongs to one person, and you have not said whose. Tell me the employee and I will.`,
          );
        }
        sections.push(lines.join('\n'));

        blocks.push(B.text(lines.join('\n')));
        blocks.push(
          B.stat([
            { label: 'Type', value: label(category), hint: `${percent}% sure`, tone: percent >= 60 ? 'good' : 'warn' },
            { label: 'Confidential', value: confidential ? 'Yes' : 'No' },
            ...(dates.issueDate ? [{ label: 'Issue date', value: dates.issueDate }] : []),
            ...(review.expiryDate ? [{ label: 'Expiry date', value: review.expiryDate }] : []),
          ]),
        );

        if (usable.length) {
          blocks.push(
            B.table({
              title: `Found for the employee form in ${file.name}`,
              columns: [{ label: 'Field' }, { label: 'Value' }, { label: 'Sure', align: 'right' }, { label: 'Found in' }],
              rows: usable.map((item) => ({
                cells: [FIELD_LABELS[item.field], shown(item.value), `${Math.round(item.confidence * 100)}%`, item.evidence],
              })),
            }),
          );
        }

      }

      const actions = reviews.flatMap((review) => review.actions);
      const anyText = reviews.some((review) => review.text);

      return {
        output: compose([
          ...sections,
          actions.length ? 'Nothing has been saved. Choose what to do with it below.' : 'Nothing has been saved.',
        ]),
        sources: reviews.map((review) => source('document', review.file.uploadId, review.file.name)),
        confidence: confidenceFrom({
          evidence: reviews.reduce((sum, review) => sum + review.usable.length + (review.verdict.signals.length ? 1 : 0), 0) + 1,
          max: anyText ? 0.75 : 0.4,
          base: anyText ? 0.5 : 0.3,
        }),
        limitation: anyText
          ? 'Phrase matching, not understanding: a letter that mentions a contract can look like one. Check the type, the dates and every value against the file before you save.'
          : 'Only the file names were read, so the types are weak guesses.',
        data: {
          files: reviews.map((review) => ({
            uploadId: review.file.uploadId,
            category: review.category,
            confidence: review.verdict.confidence,
            confidential: review.confidential,
            issueDate: review.dates.issueDate,
            expiryDate: review.expiryDate,
            fieldsFound: review.usable.map((item) => item.field),
          })),
          decisionAllowed: false,
        },
        blocks: [...blocks, ...(actions.length ? [] : [B.navigate({ label: 'Open Documents', ref: B.ref.page('documents') })])],
        ...(actions.length ? { actions } : {}),
      };
    },
  },
];
