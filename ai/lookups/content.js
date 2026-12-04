/**
 * Lookups for what has been said to staff and asked of them: announcements, surveys and the
 * document register. Lists and counts; reading a survey's comments or a document's text is the
 * job of the analysis tools.
 */

const { B, label, looked, plural, sentenceAnswer, short, shortYear, tableAnswer, ymd } = require('./kit');

/** What readers can see now, from the status and the dates: the same states the Announcements page shows. */
function announcementState(item, today) {
  if (item.status === 'draft') return 'draft';
  if (item.status === 'unpublished') return 'unpublished';
  if (item.expiryDate && item.expiryDate < today) return 'expired';
  if (item.publishAt && item.publishAt > today) return 'scheduled';
  return 'live';
}

const STATE_WORDS = [
  [/\b(draft|drafts|unpublished drafts)\b/i, 'draft'],
  [/\bunpublished|withdrawn\b/i, 'unpublished'],
  [/\bexpired|ended|old\b/i, 'expired'],
  [/\bscheduled|upcoming|future\b/i, 'scheduled'],
  [/\b(published|live|current|active|out)\b/i, 'live'],
];

const CATEGORY_LABELS = {
  general: 'General',
  'hr-notice': 'HR notice',
  policy: 'Policy update',
  holiday: 'Holiday notice',
  event: 'Event invitation',
  training: 'Training reminder',
  benefits: 'Benefits',
  performance: 'Performance',
  payroll: 'Payroll',
  facility: 'Facilities',
};

/** What every new hire's file should hold, for the "missing documents" question. */
const REQUIRED = ['offer-letter', 'appointment-letter', 'id-proof', 'nda'];

module.exports = [
  {
    // "documents missing for new joiners", "who has no ID proof on file"
    key: 'documents-missing',
    patterns: [/\b(missing|lacking|without|no|incomplete)\b.{0,30}\b(documents?|offer letters?|appointment letters?|id proofs?|ndas?|paperwork|files?)\b/i, /\b(documents?|paperwork)\b.{0,25}\b(missing|incomplete|outstanding|pending)\b/i],
    run({ db, message, now }) {
      const lower = message.toLowerCase();
      const wanted = REQUIRED.filter((category) => lower.includes(category.replace('-', ' ')) || lower.includes(category));
      const required = wanted.length ? wanted : REQUIRED;
      const today = ymd(now);
      const since = ymd(new Date(now.getTime() - 90 * 86400000));
      const recent = /\b(new joiners?|new hires?|recent|joined)\b/i.test(message);
      const people = db.get('employees').filter((item) => item.status !== 'resigned' && (!recent || (item.joiningDate >= since && item.joiningDate <= today)));
      const have = new Map();
      for (const document of db.get('documents')) {
        if (document.archived || !document.employeeId) continue;
        const set = have.get(document.employeeId) || new Set();
        set.add(document.category);
        have.set(document.employeeId, set);
      }
      const rows = people
        .map((employee) => ({ employee, missing: required.filter((category) => !(have.get(employee.id) || new Set()).has(category)) }))
        .filter((row) => row.missing.length);
      const scope = recent ? 'joined in the last 90 days' : 'current';
      return tableAnswer({
        text: rows.length ? `${plural(rows.length, 'employee')} (${scope}) ${rows.length === 1 ? 'is' : 'are'} missing at least one of: ${required.map(label).join(', ').toLowerCase()}.` : `Every ${scope} employee has: ${required.map(label).join(', ').toLowerCase()}.`,
        title: 'Missing documents',
        columns: [{ label: 'Employee' }, { label: 'Missing' }],
        rows: rows.map(({ employee, missing }) => ({ cells: [employee.fullName, missing.map(label).join(', ')], ref: B.ref.employee(employee.id) })),
        ref: B.ref.page('documents'),
        linkLabel: 'Open Documents',
        sources: [looked('documents', `${db.get('documents').length} documents, ${people.length} employees checked`)],
        data: { count: rows.length, required },
      });
    },
  },

  {
    // "show published announcements", "list draft announcements", "which announcements expire soon"
    key: 'announcements-list',
    patterns: [/\b(announcements?|notices?|company news)\b/i],
    run({ db, message, now }) {
      // Writing, publishing or deleting one is another tool's job.
      if (/\b(write|compose|rewrite|shorter|longer|publish|delete|remove|unpublish|an announcement about|announcement about)\b/i.test(message) && !/\b(list|show|which|how many)\b/i.test(message)) return null;
      const today = ymd(now);
      const lower = message.toLowerCase();
      const soon = /\b(expir(e|es|ing)|ending|end soon|running out)\b/i.test(message);
      let state = (STATE_WORDS.find(([pattern]) => pattern.test(message)) || [])[1];
      if (soon) state = 'live';
      if (!/\b(list|show|which|how many|any|what|are there|see)\b/i.test(message)) return null;

      let rows = db.get('announcements').map((item) => ({ item, state: announcementState(item, today) }));
      let what = 'announcements';
      if (soon) {
        const horizon = ymd(new Date(now.getTime() + 14 * 86400000));
        rows = rows.filter((row) => row.state === 'live' && row.item.expiryDate && row.item.expiryDate <= horizon).sort((a, b) => a.item.expiryDate.localeCompare(b.item.expiryDate));
        what = 'live announcements that expire within 14 days';
      } else if (state) {
        rows = rows.filter((row) => row.state === state);
        what = `${state === 'live' ? 'live' : state} announcements`;
      }
      const category = Object.entries(CATEGORY_LABELS).find(([id, name]) => lower.includes(name.toLowerCase()) || lower.includes(id));
      if (category) {
        rows = rows.filter((row) => row.item.category === category[0]);
        what = `${what} in ${category[1]}`;
      }
      rows = rows.sort((a, b) => String(b.item.updatedAt).localeCompare(String(a.item.updatedAt)));

      return tableAnswer({
        text: rows.length ? `${plural(rows.length, 'announcement')}: ${what}.` : `No ${what}.`,
        title: 'Announcements',
        columns: [{ label: 'Title' }, { label: 'Category' }, { label: 'Now' }, { label: 'Expires' }],
        rows: rows.map(({ item, state: current }) => ({ cells: [item.title, CATEGORY_LABELS[item.category] || label(item.category), label(current), item.expiryDate ? short(item.expiryDate) : '—'] })),
        ref: B.ref.page('announcements', { ...(state && !soon ? { state } : {}), ...(category ? { category: category[0] } : {}) }),
        linkLabel: 'Open Announcements',
        sources: [looked('announcements', `${db.get('announcements').length} announcements`)],
        data: { count: rows.length, state: state || null },
      });
    },
  },

  {
    // "show active surveys", "how many responses did <survey> get", "list surveys"
    key: 'surveys-list',
    patterns: [/\bsurveys?\b/i, /\bresponses?\b/i],
    run({ db, message }) {
      if (/\b(theme|sentiment|comment|concern|analy[sz]e|summar|why|exit interview|action plan|draft|write|results?)\b/i.test(message) && !/\b(list|show|which|how many)\b.{0,15}\b(surveys?|responses?)\b/i.test(message)) return null;
      if (!/\b(list|show|which|how many|any|what|are there|see|open|active|closed|draft)\b/i.test(message)) return null;
      const lower = message.toLowerCase();
      const named = db
        .get('surveys')
        .filter((item) => lower.includes(item.title.toLowerCase()))
        .sort((a, b) => b.title.length - a.title.length)[0];
      const status = (lower.match(/\b(open|active|closed|draft)\b/) || [])[1];
      const wanted = status === 'active' ? 'open' : status;

      let rows = db.get('surveys');
      if (named) rows = [named];
      else if (wanted) rows = rows.filter((item) => item.status === wanted);

      const text = named
        ? `${named.title} (${named.type}, ${named.status}) has ${named.responseCount} responses.`
        : rows.length
          ? `${plural(rows.length, 'survey')}${wanted ? ` ${wanted}` : ''}: ${rows.reduce((sum, item) => sum + (item.responseCount || 0), 0)} responses in all.`
          : `No ${wanted || ''} surveys.`.replace('  ', ' ');
      return tableAnswer({
        text,
        title: 'Surveys',
        columns: [{ label: 'Survey' }, { label: 'Type' }, { label: 'Status' }, { label: 'Responses', align: 'right' }, { label: 'Ends' }],
        rows: rows.map((item) => ({ cells: [item.title, label(item.type), label(item.status), item.responseCount ?? 0, shortYear(item.endDate)], ref: B.ref.survey(item.id) })),
        ref: named ? B.ref.survey(named.id) : B.ref.page('surveys', wanted ? { status: wanted } : {}),
        linkLabel: named ? `Open ${named.title}` : 'Open Surveys',
        sources: [looked('surveys', `${db.get('surveys').length} surveys`)],
        data: { count: rows.length },
      });
    },
  },

  {
    // "how many documents do we have", "documents by category"
    key: 'documents-count',
    patterns: [/\bhow many\b.{0,15}\bdocuments?\b/i, /\bdocuments?\b.{0,20}\b(by|per)\b.{0,10}\b(category|type)\b/i, /\bdocument (count|breakdown|summary)\b/i],
    run({ db, message }) {
      // "missing", "expiring" and "for new joiners" are other questions.
      if (/\b(missing|lacking|expir|new joiners?|for (him|her|them))\b/i.test(message)) return null;
      const documents = db.get('documents').filter((item) => !item.archived);
      const counts = new Map();
      for (const item of documents) counts.set(item.category, (counts.get(item.category) || 0) + 1);
      const rows = [...counts.entries()].sort((a, b) => b[1] - a[1]);
      const confidential = documents.filter((item) => item.confidential).length;
      return tableAnswer({
        text: `${plural(documents.length, 'document')} on file (${db.get('documents').length - documents.length} archived), ${confidential} marked confidential.`,
        title: 'Documents by category',
        columns: [{ label: 'Category' }, { label: 'Documents', align: 'right' }],
        rows: rows.map(([category, count]) => ({ cells: [label(category), count], ref: B.ref.page('documents', { category }) })),
        chart: { title: 'Documents by category', kind: 'bar', unit: 'documents', data: rows.slice(0, 12).map(([category, count]) => ({ label: label(category), value: count })) },
        ref: B.ref.page('documents'),
        linkLabel: 'Open Documents',
        sources: [looked('documents', `${documents.length} documents`)],
        data: { count: documents.length, confidential },
      });
    },
  },
];

