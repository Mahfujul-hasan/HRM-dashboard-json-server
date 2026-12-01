/**
 * Lookups for the dashboard itself: which reports exist, what was changed and by whom, and
 * "open that page". Opening is a link HR presses; nothing here navigates on its own.
 */

const { findEmployees } = require('../employee-match');
const { listReports } = require('../../reports');
const { B, label, looked, plural, sentenceAnswer, short, tableAnswer } = require('./kit');

/* ------------------------------- reports ------------------------------------ */

const REPORT_SYNONYMS = {
  attrition: ['attrition', 'turnover', 'resignations', 'leavers'],
  headcount: ['headcount'],
  'department-wise': ['department wise', 'department-wise', 'by department'],
  'new-hires': ['new hires', 'joiners'],
  attendance: ['attendance'],
  'late-arrivals': ['late arrivals', 'lateness', 'late'],
  absences: ['absences', 'absent'],
  'leave-balance': ['leave balance', 'leave balances'],
  'leave-approval': ['leave approvals', 'leave approval'],
  overtime: ['overtime'],
  'payroll-summary': ['payroll summary'],
  'salary-revision': ['salary revision', 'salary revisions'],
  'recruitment-funnel': ['recruitment funnel', 'hiring funnel', 'funnel'],
  'time-to-hire': ['time to hire', 'time-to-hire'],
  'onboarding-completion': ['onboarding completion'],
  'training-completion': ['training completion'],
  'performance-rating': ['performance rating', 'performance ratings', 'ratings'],
  'document-expiry': ['document expiry', 'expiring documents'],
  'contract-expiry': ['contract expiry', 'expiring contracts'],
  'birthdays-anniversaries': ['birthdays', 'anniversaries', 'birthday'],
  'probation-completion': ['probation completion', 'probation'],
};

function findReport(message) {
  const lower = message.toLowerCase();
  const reports = listReports();
  let best = null;
  for (const report of reports) {
    const words = [report.title.toLowerCase(), ...(REPORT_SYNONYMS[report.id] || [])];
    const hit = words.filter((word) => lower.includes(word)).sort((a, b) => b.length - a.length)[0];
    if (hit && (!best || hit.length > best.length)) best = { report, length: hit.length };
  }
  return best ? best.report : null;
}

/* --------------------------------- audit ------------------------------------ */

const AUDIT_TOPICS = [
  [/\bpayroll|pay run|finali[sz]e/i, (entry) => entry.action.startsWith('payroll.'), 'payroll'],
  [/\bleave/i, (entry) => entry.action.startsWith('leave.'), 'leave'],
  [/\bsalary|pay raise|compensation/i, (entry) => entry.action.startsWith('salary.'), 'salary'],
  [/\bdocuments?|files?\b/i, (entry) => entry.action.startsWith('document.') || entry.action.startsWith('file.'), 'document'],
  [/\bannouncements?\b/i, (entry) => entry.action.startsWith('announcement.'), 'announcement'],
  [/\b(log ?ins?|sign ?ins?|sessions?)\b/i, (entry) => entry.action.startsWith('auth.'), 'sign-in'],
  [/\bcandidates?\b/i, (entry) => entry.action.startsWith('candidate.'), 'candidate'],
  [/\bonboarding\b/i, (entry) => entry.action.startsWith('onboarding'), 'onboarding'],
  [/\b(employees?|profiles?)\b/i, (entry) => entry.action.startsWith('employee.'), 'employee'],
  [/\b(exports?|reports?)\b/i, (entry) => entry.action.startsWith('report.'), 'report export'],
  [/\b(ai|assistant)\b/i, (entry) => entry.action.startsWith('ai.'), 'AI'],
];

const ACTION_WORDS = [
  [/\bapprov/i, 'approve'],
  [/\breject|declin/i, 'reject'],
  [/\bdelet|remov/i, 'delete'],
  [/\bcreat|add(ed)?\b/i, 'create'],
  [/\bfinali[sz]/i, 'finalize'],
  [/\bpublish/i, 'publish'],
  [/\bexport/i, 'export'],
];

module.exports = [
  {
    // "which reports are available", "list the reports"
    key: 'report-catalog',
    patterns: [/\b(which|what|list|show|all|available)\b.{0,20}\breports\b/i, /\breports?\b.{0,15}\b(available|exist|do we have|can i (run|see))\b/i],
    run({ message }) {
      if (/\b(explain|why|summar|trend)\b/i.test(message)) return null;
      // Naming one report is "open that report".
      if (findReport(message)) return null;
      const reports = listReports();
      return tableAnswer({
        text: `There are ${reports.length} reports, in five groups. Each opens with its filters, and can be printed or exported (an export is logged).`,
        title: 'Reports',
        columns: [{ label: 'Report' }, { label: 'Group' }, { label: 'What it shows' }],
        rows: reports.map((report) => ({ cells: [report.title, label(report.category), report.description], ref: B.ref.report(report.id) })),
        ref: B.ref.page('reports'),
        linkLabel: 'Open Reports',
        limit: reports.length,
        sources: [looked('reports', `${reports.length} report definitions`)],
        data: { count: reports.length },
      });
    },
  },

  {
    // "open the headcount report", "show the attrition report"
    key: 'open-report',
    patterns: [/\b(open|show|run|go to|pull up|bring up|see)\b.{0,25}\breport\b/i, /\breport\b.{0,5}\b(for|on)\b/i],
    run({ message }) {
      if (/\b(explain|why|summar|trend|interpret|mean)\b/i.test(message)) return null;
      const report = findReport(message);
      if (!report) return null;
      return sentenceAnswer({
        text: `${report.title}: ${report.description} Open it to set the filters, print it or export it.`,
        ref: B.ref.report(report.id),
        linkLabel: `Open ${report.title}`,
        sources: [looked('reports', report.title)],
        data: { reportId: report.id },
      });
    },
  },

  {
    // "who changed payroll recently", "show recent audit entries", "what changed on Priya", "who approved the last leave"
    key: 'audit-recent',
    patterns: [/\baudit\b/i, /\bwho (changed|edited|updated|approved|rejected|deleted|created|published|finali[sz]ed|exported|opened|revealed|signed|logged)\b/i, /\bwhat (was )?(changed|edited|updated)\b/i, /\b(recent|latest|last) (changes?|activity|actions?|edits?)\b/i, /\bchange (history|log)\b/i, /\bactivity log\b/i],
    run({ db, message }) {
      const entries = db.get('auditLogs');
      let rows = [...entries].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      const what = [];

      const topic = AUDIT_TOPICS.find(([pattern]) => pattern.test(message));
      const asksAi = /\b(ai|assistant)\b/i.test(message);
      if (topic) {
        rows = rows.filter(topic[1]);
        what.push(topic[2]);
      } else if (!asksAi) {
        rows = rows.filter((entry) => !entry.action.startsWith('ai.') && !entry.action.startsWith('auth.session'));
      }
      const verb = ACTION_WORDS.find(([pattern]) => pattern.test(message));
      if (verb) {
        rows = rows.filter((entry) => entry.action.includes(verb[1]));
        what.push(verb[1]);
      }
      const people = findEmployees(db, ` ${message} `);
      if (people.length === 1) {
        const person = people[0];
        rows = rows.filter((entry) => entry.entityId === person.id || String(entry.entityLabel || '').toLowerCase().includes(person.fullName.toLowerCase()));
        what.push(`about ${person.fullName}`);
      }

      const single = /\b(last|latest|most recent)\b/i.test(message) && !/\bchanges\b/i.test(message);
      const shown = rows.slice(0, single ? 1 : 12);
      const text = shown.length
        ? single
          ? `The latest matching entry is ${shown[0].action} on ${shown[0].entityLabel || shown[0].entity}, by ${shown[0].userEmail || 'the system'}, on ${short(shown[0].createdAt)} at ${shown[0].createdAt.slice(11, 16)} UTC.`
          : `${plural(rows.length, 'audit entry', 'audit entries')}${what.length ? ` for ${what.join(' ')}` : ''}; the ${shown.length} newest are below.`
        : `No audit entry matches${what.length ? ` ${what.join(' ')}` : ''}.`;
      return tableAnswer({
        text,
        title: 'Audit log',
        columns: [{ label: 'When' }, { label: 'Who' }, { label: 'Action' }, { label: 'Record' }],
        rows: shown.map((entry) => ({ cells: [`${short(entry.createdAt)} ${entry.createdAt.slice(11, 16)}`, entry.userEmail || 'system', entry.action, entry.entityLabel || entry.entity] })),
        ref: B.ref.page('audit-log'),
        linkLabel: 'Open the Audit log',
        sources: [looked('auditLogs', `${entries.length} audit entries`)],
        data: { count: rows.length },
      });
    },
  },

  {
    // "open payroll", "go to leave requests", "take me to the documents page", "open Priya's profile"
    key: 'open-page',
    patterns: [/^\W*(please\s+|can you\s+|could you\s+)?(open|go to|take me to|navigate to|bring up|jump to)\b/i, /^\W*(please\s+)?show me the\b.{0,40}\b(page|screen|section|tab)\b/i],
    run({ db, message }) {
      const lower = message.toLowerCase();

      const person = findEmployees(db, ` ${message} `);
      if (person.length === 1) {
        return sentenceAnswer({
          text: `${person[0].fullName}’s record is one press away.`,
          ref: B.ref.employee(person[0].id),
          linkLabel: `Open ${person[0].fullName}`,
          sources: [looked('employees', person[0].fullName)],
          data: { target: 'employee', id: person[0].id },
        });
      }
      const candidate = db.get('candidates').find((item) => lower.includes(item.fullName.toLowerCase()));
      if (candidate) {
        return sentenceAnswer({ text: `${candidate.fullName}’s record is one press away.`, ref: B.ref.candidate(candidate.id), linkLabel: `Open ${candidate.fullName}`, sources: [looked('candidates', candidate.fullName)], data: { target: 'candidate', id: candidate.id } });
      }
      const report = findReport(message);
      if (report) {
        return sentenceAnswer({ text: `${report.title} is one press away.`, ref: B.ref.report(report.id), linkLabel: `Open ${report.title}`, sources: [looked('reports', report.title)], data: { target: 'report', id: report.id } });
      }
      const month = message.match(/\b(20\d{2})-(0[1-9]|1[0-2])\b/);
      if (month && /payroll|pay run/i.test(message)) {
        return sentenceAnswer({ text: `The ${month[0]} payroll is one press away.`, ref: B.ref.payrollRun(month[0]), linkLabel: `Open the ${month[0]} payroll`, sources: [looked('payrollRuns', month[0])], data: { target: 'payroll-run', id: month[0] } });
      }
      for (const [collection, ref, kind] of [['trainings', B.ref.training, 'training'], ['surveys', B.ref.survey, 'survey'], ['jobs', B.ref.job, 'job']]) {
        const found = db.get(collection).find((item) => lower.includes(item.title.toLowerCase()));
        if (found) {
          return sentenceAnswer({ text: `${found.title} is one press away.`, ref: ref(found.id), linkLabel: `Open ${found.title}`, sources: [looked(collection, found.title)], data: { target: kind, id: found.id } });
        }
      }

      const PAGES = [
        [/\b(audit|activity) log\b|\baudit\b/, 'audit-log', 'the Audit log'],
        [/\bsettings?\b/, 'settings', 'Settings'],
        [/\bdashboard\b|\bhome\b|\boverview\b/, 'dashboard', 'the Dashboard'],
        [/\bleave( requests?| page)?\b|\btime off\b/, 'leave-requests', 'Leave requests'],
        [/\bcandidates?\b|\bapplicants?\b/, 'candidates', 'Candidates'],
        [/\brecruitment\b|\bhiring\b|\bvacanc/, 'jobs', 'Recruitment'],
        [/\bemployees?\b|\bpeople\b|\bstaff\b/, 'employees', 'Employees'],
        [/\bdepartments?\b|\borg(anisation|anization)?\b/, 'departments', 'Departments'],
        [/\bonboarding\b/, 'onboarding', 'Onboarding'],
        [/\battendance\b/, 'attendance', 'Attendance'],
        [/\bpayroll\b|\bpayslips?\b|\bsalary\b/, 'payroll', 'Payroll'],
        [/\bperformance\b|\bappraisals?\b|\breviews?\b/, 'performance', 'Performance'],
        [/\btraining\b|\blearning\b/, 'training', 'Training'],
        [/\bdocuments?\b|\bfiles?\b/, 'documents', 'Documents'],
        [/\bannouncements?\b/, 'announcements', 'Announcements'],
        [/\bsurveys?\b/, 'surveys', 'Surveys'],
        [/\breports?\b/, 'reports', 'Reports'],
      ];
      const page = PAGES.find(([pattern]) => pattern.test(lower));
      if (!page) return null;
      // "open jobs" is a question about vacancies as much as a page: leave it to the jobs lookup.
      if (/^\W*open\s+(the\s+)?(jobs?|vacanc\w+|positions?)\b/.test(lower)) return null;
      return sentenceAnswer({
        text: `${page[2]} is one press away.`,
        ref: B.ref.page(page[1]),
        linkLabel: `Open ${page[2]}`,
        sources: [looked('pages', page[2])],
        data: { target: 'page', page: page[1] },
      });
    },
  },
];
