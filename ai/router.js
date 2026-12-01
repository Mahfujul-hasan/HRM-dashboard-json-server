/**
 * Intent router for the assistant chat.
 *
 * The HR user types one question into one box. This turns that sentence into a tool call:
 * it scores the message against each intent, pulls out the entities it needs (an employee, a
 * candidate, a month, a department, a record id), and falls back to the general HR data engine
 * when the question is just a question about the data.
 *
 * Matching is keyword and pattern based, which is good enough to route and is honest about it:
 * the chosen tool, the score and the runner-up are returned so the UI can show what it did and
 * let HR pick a different tool.
 */

const { findEmployees } = require('./engines/assistant');

const MONTH_NAMES = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** Pulls the ids, names, dates and numbers an engine might need out of the message. */
function extractEntities(message, db, now, carried = {}) {
  const text = String(message);
  const lower = text.toLowerCase();
  const entities = { ...carried };

  // Explicit record ids win over anything inferred.
  const idPatterns = {
    employeeId: /\bemp_\d+\b/i,
    candidateId: /\bcan_\d+\b/i,
    jobId: /\bjob_\d+\b/i,
    leaveRequestId: /\blvr_\d+\b/i,
    documentId: /\bdoc_\d+\b/i,
    payrollRunId: /\bpr_\d+\b/i,
    surveyId: /\bsrv_\d+\b/i,
    trainingId: /\btrn_\d+\b/i,
    announcementId: /\bann_\d+\b/i,
  };
  for (const [key, pattern] of Object.entries(idPatterns)) {
    const match = text.match(pattern);
    if (match) entities[key] = match[0].toLowerCase();
  }

  // Employee code, e.g. EMP-0042.
  const code = text.match(/\bEMP-\d{3,}\b/i);
  if (code) {
    const employee = db.get('employees').find((item) => item.employeeId.toLowerCase() === code[0].toLowerCase());
    if (employee) entities.employeeId = employee.id;
  }

  // Names, matched against the real employee and candidate lists.
  if (!entities.employeeId) {
    const matches = findEmployees(db, ` ${text} `);
    if (matches.length) {
      entities.employeeId = matches[0].id;
      entities.employeeName = matches[0].fullName;
      if (matches.length > 1) entities.ambiguousEmployees = matches.map((item) => item.fullName);
    }
  }
  if (!entities.candidateId) {
    const candidate = db
      .get('candidates')
      .find((item) => lower.includes(item.fullName.toLowerCase()));
    if (candidate) {
      entities.candidateId = candidate.id;
      entities.candidateName = candidate.fullName;
      if (!entities.jobId) entities.jobId = candidate.jobId;
    }
  }

  // Department by name.
  const department = db
    .get('departments')
    .find((item) => item.parentId === null && lower.includes(item.name.toLowerCase()));
  if (department) entities.departmentId = department.id;

  // Job by title, when no candidate already fixed one.
  if (!entities.jobId) {
    const job = db.get('jobs').find((item) => lower.includes(item.title.toLowerCase()));
    if (job) entities.jobId = job.id;
  }

  // Designation by title, longest first so "Senior Engineer" is not read as "Engineer".
  if (!entities.designationId) {
    const designation = db
      .get('designations')
      .filter((item) => lower.includes(item.title.toLowerCase()))
      .sort((a, b) => b.title.length - a.title.length)[0];
    if (designation) entities.designationId = designation.id;
  }

  // Announcement by title, longest first so "Holiday Schedule" is not read as "Schedule".
  if (!entities.announcementId) {
    const announcement = db
      .get('announcements')
      .filter((item) => item.title.length > 4 && lower.includes(item.title.toLowerCase()))
      .sort((a, b) => b.title.length - a.title.length)[0];
    if (announcement) entities.announcementId = announcement.id;
  }

  // Survey by title or type.
  if (!entities.surveyId) {
    const survey = db
      .get('surveys')
      .find((item) => lower.includes(item.title.toLowerCase()) || (lower.includes('exit') && item.type === 'exit'));
    if (survey) entities.surveyId = survey.id;
  }

  // Month: "2026-10", "October", "last month", "this month".
  const isoMonth = text.match(/\b(20\d{2})-(0[1-9]|1[0-2])\b/);
  if (isoMonth) entities.month = isoMonth[0];
  else {
    const named = MONTH_NAMES.findIndex((name) => lower.includes(name));
    if (named >= 0) {
      const year = now.getUTCFullYear() - (named > now.getUTCMonth() ? 1 : 0);
      entities.month = `${year}-${String(named + 1).padStart(2, '0')}`;
    } else if (/last month/.test(lower)) {
      const date = new Date(now);
      date.setUTCMonth(date.getUTCMonth() - 1);
      entities.month = date.toISOString().slice(0, 7);
    } else if (/this month|current month/.test(lower)) {
      entities.month = now.toISOString().slice(0, 7);
    }
  }

  // A window in either direction: "last 14 days", "past 3 months", "next 60 days", "within a week".
  const window = lower.match(/(?:last|past|next|coming|within|in)\s+(?:the\s+)?(\d{1,3})\s*(day|week|month)/);
  if (window) {
    const amount = Number(window[1]);
    entities.days = window[2] === 'day' ? amount : window[2] === 'week' ? amount * 7 : amount * 30;
    if (window[2] === 'month') entities.months = amount;
  }

  // Date range for a leave question: "from 2026-12-01 to 2026-12-05".
  const dates = text.match(/\b20\d{2}-\d{2}-\d{2}\b/g);
  if (dates && dates.length >= 2) {
    entities.startDate = dates[0];
    entities.endDate = dates[1];
  } else if (dates && dates.length === 1) {
    entities.startDate = dates[0];
  }

  return entities;
}

/**
 * Intents, in priority order. `score` counts how many patterns hit, and `requires` lets an
 * intent step aside when the entity it needs is missing.
 */
/** The period an attendance question is about: a named month, else the last N days. */
function attendancePeriod(entities) {
  const input = { departmentId: entities.departmentId, employeeId: entities.employeeId };
  if (entities.month) {
    const [year, month] = entities.month.split('-').map(Number);
    input.from = `${entities.month}-01`;
    input.to = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  } else {
    input.days = entities.days || 30;
  }
  return input;
}

/**
 * Things the assistant never does from the chat. Each is a handoff to the page where HR does it
 * with that page's own checks and audit trail, so the answer explains and opens the page.
 */
const HANDOFF_TOPICS = [
  ['payroll-finalize', /\b(finali[sz]e|lock|approve|submit|process|release|disburse)\b.{0,40}\b(payroll|pay ?run|payslips?)\b|\b(payroll|pay ?run)\b.{0,30}\b(finali[sz]e|lock)\b/i],
  ['salary-change', /\b(raise|increase|increment|revise|change|update|set|give|cut|reduce|adjust|approve)\b.{0,40}\b(salary|compensation|wage)\b|\b(salary|pay) (raise|hike|increase|revision|change)\b/i],
  ['performance-rating', /\b(rate|rating|score)\b.{0,40}\b(performance|review|appraisal)\b|\b(give|set|enter|assign|change|update)\b.{0,30}\brating\b/i],
  ['candidate-decision', /\b(select|reject|hire|turn down)\b.{0,40}\bcandidate\b|\bcandidate\b.{0,40}\b(select|reject|hire)\b/i],
];
const NOT_A_DECISION = /\b(why|explain|compare|variance|report|summar[a-z]*|draft|write|compose|email|mail|letter|screen|match|validate|check|forecast|how (do|to|does|is))\b/i;

const INTENTS = [
  {
    toolId: 'page-only-handoff',
    patterns: HANDOFF_TOPICS.map(([, pattern]) => pattern),
    except: [NOT_A_DECISION],
    boost: 3,
    build: (entities, message) => {
      const topic = (HANDOFF_TOPICS.find(([, pattern]) => pattern.test(message)) || HANDOFF_TOPICS[0])[0];
      return { topic, month: entities.month, employeeId: entities.employeeId, candidateId: entities.candidateId };
    },
  },
  {
    // "Approve Priya's leave": a card HR presses. "Should I approve it?" is a question and goes to the check.
    toolId: 'decide-leave',
    patterns: [
      /^\W*(please\s+|(can|could|would) you\s+)?(approve|reject|decline|deny)\b.{0,60}\b(leave|time off)\b/i,
      /\b(approve|reject|decline|deny)\b.{0,40}\b(leave|time off) (request|application)\b/i,
      /\b(approve|reject|decline|deny)\b.{0,30}\blvr_\d+\b/i,
    ],
    except: [/\b(email|mail|letter|draft|write|compose|check|conflict|should|whether|can i|could i|would it|is it (ok|okay|safe|fine))\b/i],
    boost: 3,
    requiresAny: ['leaveRequestId', 'employeeId'],
    build: (entities) => ({ leaveRequestId: entities.leaveRequestId, employeeId: entities.employeeId }),
  },
  {
    toolId: 'publish-announcement',
    patterns: [/\bpublish\b/i],
    except: [/\b(unpublish|draft|write|compose|rewrite|shorter|longer|should|whether|how (do|to)|can i|jobs?|vacanc(y|ies)|surveys?|reports?|payslips?)\b/i],
    boost: 2,
    build: (entities) => ({ announcementId: entities.announcementId }),
  },
  {
    toolId: 'delete-announcement',
    // Both must be there: a word for removing, and the thing removed.
    patterns: [/\b(delete|remove|discard|trash|get rid of)\b/i, /\b(announcements?|notices?|ann_\d+)\b/i],
    all: true,
    except: [/\b(how (do|to)|should|whether|can i|draft|write|compose)\b/i],
    boost: 2,
    build: (entities) => ({ announcementId: entities.announcementId }),
  },
  {
    toolId: 'candidate-match-score',
    patterns: [/match score/i, /how good a (fit|match)/i, /\bscore\b.*candidate/i, /candidate.*\bscore\b/i, /suitab(le|ility)/i, /\bfit\b.*role/i],
    requires: ['candidateId'],
    build: (entities) => ({ candidateId: entities.candidateId, jobId: entities.jobId }),
  },
  {
    toolId: 'suggest-interview-slots',
    patterns: [/interview (slots?|times?|availability)/i, /(suggest|find|propose).*(slots?|times?).*interview/i, /when can (we|i) (interview|schedule)/i, /schedule.*interview/i, /available.*interview/i],
    build: (entities) => ({
      candidateId: entities.candidateId,
      jobId: entities.jobId,
      interviewerEmployeeIds: entities.employeeId ? [entities.employeeId] : [],
    }),
  },
  {
    toolId: 'analyze-candidate-cv',
    patterns: [/\bcv\b/i, /\bresume\b/i, /summar(y|ise|ize).*candidate/i, /candidate.*summar/i],
    requires: ['candidateId'],
    build: (entities, message, extra) => ({ candidateId: entities.candidateId, cvText: extra.text || '' }),
  },
  {
    toolId: 'generate-job-description',
    patterns: [/job description/i, /\bjd\b/i, /write.*(job post|vacancy)/i, /draft.*job/i],
    build: (entities) => ({ jobId: entities.jobId, departmentId: entities.departmentId }),
  },
  {
    toolId: 'generate-interview-questions',
    patterns: [/interview questions?/i, /questions? (to|for) ask/i, /what should i ask/i],
    build: (entities) => ({ jobId: entities.jobId }),
  },
  {
    toolId: 'draft-hr-email',
    patterns: [/welcome (email|mail|message)/i, /draft.*(email|mail|letter|invitation|reply)/i, /write.*(email|mail)/i, /send.*(invitation|rejection|offer)/i, /\boffer letter\b/i],
    build: (entities, message) => {
      const lower = message.toLowerCase();
      const kind = /welcome/.test(lower)
        ? 'welcome'
        : /reject/.test(lower)
          ? 'rejection'
        : /offer/.test(lower)
          ? 'offer'
          : /invit|schedule|interview/.test(lower)
            ? 'interview-invitation'
            : /approv/.test(lower) && /leave/.test(lower)
              ? 'leave-approval'
              : /leave/.test(lower)
                ? 'leave-rejection'
                : 'follow-up';
      return { kind, candidateId: entities.candidateId, employeeId: entities.employeeId };
    },
  },
  {
    toolId: 'leave-conflict-check',
    patterns: [
      /leave.*(conflict|clash|coverage|check)/i,
      /check.*leave/i,
      /can .* take leave/i,
      // "approve the leave for X" is still routed here: the check runs, the decision stays with HR.
      /(approve|reject|decline).*leave/i,
      /leave request (for|from)/i,
      /enough (leave )?balance/i,
    ],
    build: (entities) => ({
      leaveRequestId: entities.leaveRequestId,
      employeeId: entities.employeeId,
      startDate: entities.startDate,
      endDate: entities.endDate,
    }),
    requiresAny: ['leaveRequestId', 'employeeId'],
  },
  {
    toolId: 'leave-decision-email',
    patterns: [
      /leave.{0,60}(email|mail|letter)|(email|mail|letter).{0,60}leave/i,
      /(approv|reject|declin|cancel).{0,40}leave|leave.{0,40}(approv|reject|declin|cancel)/i,
      /\b(draft|write|prepare|compose)\b/i,
    ],
    build: (entities, message, extra, db) => {
      const lower = message.toLowerCase();
      const kind = /reject|declin|turn down/.test(lower)
        ? 'rejection'
        : /cancel/.test(lower)
          ? 'cancellation'
          : /approv/.test(lower)
            ? 'approval'
            : undefined;
      let leaveRequestId = entities.leaveRequestId;
      // Named a person rather than a request: their pending request, else their latest.
      if (!leaveRequestId && entities.employeeId && db) {
        const theirs = db.get('leaveRequests').filter((item) => item.employeeId === entities.employeeId);
        const pending = theirs.filter((item) => item.status === 'pending').sort((a, b) => a.startDate.localeCompare(b.startDate))[0];
        const latest = [...theirs].sort((a, b) => b.startDate.localeCompare(a.startDate))[0];
        leaveRequestId = (pending || latest || {}).id;
      }
      return { leaveRequestId, kind };
    },
    requiresAny: ['leaveRequestId', 'employeeId'],
  },
  {
    toolId: 'leave-trend-explainer',
    patterns: [
      /leave (trend|pattern|usage)s?/i,
      /(trend|pattern|usage)s?.{0,25}\bleave\b/i,
      /explain.{0,30}\bleave\b/i,
      /why.{0,30}(\bleave\b|time off)/i,
      /\bleave\b.{0,30}(more|less|higher|lower|increas|decreas|chang|spike|drop)/i,
    ],
    build: (entities) => ({ ...attendancePeriod({ ...entities, days: entities.days || 90 }), employeeId: undefined }),
  },
  {
    toolId: 'payroll-validation',
    patterns: [/validate.*payroll/i, /payroll.*(check|validation|issues?|problems?|warnings?)/i, /before (i )?finali[sz]e/i, /payroll ready/i],
    build: (entities) => ({ payrollRunId: entities.payrollRunId, month: entities.month }),
  },
  {
    toolId: 'payroll-variance-explainer',
    patterns: [
      /payroll.{0,40}(variance|variation|differ|change[sd]?|increase[sd]?|decrease[sd]?|higher|lower|rose|fell|moved|\b(up|down)\b)/i,
      /(variance|variation).{0,30}(payroll|pay run|payslips?)/i,
      /why.{0,40}(payroll|pay run|payslips?|salary (cost|bill))/i,
      /(explain|compare).{0,40}(payroll|pay run)/i,
      /(what|how).{0,20}(changed|moved|differs?).{0,30}(payroll|pay run|payslips?)/i,
    ],
    build: (entities) => ({ payrollRunId: entities.payrollRunId, month: entities.month }),
  },
  {
    toolId: 'payroll-communication',
    patterns: [
      /(email|mail|message|notice|announcement|letter|note).{0,60}(payslips?|payroll|salary|pay run)/i,
      /(payslips?|payroll|salary|pay run).{0,60}(email|mail|message|notice|announcement|letter)/i,
      /\b(draft|write|prepare|compose)\b.{0,40}(payslips?|payroll|salary)/i,
    ],
    build: (entities, message) => {
      const lower = message.toLowerCase();
      const kind = /delay|late\b|postpone|behind schedule/.test(lower)
        ? 'payroll-delay'
        : /attendance/.test(lower)
          ? 'attendance-query'
          : /bank|account/.test(lower)
            ? 'bank-details-request'
            : /correct|mistake|wrong|error|reissue|re-issue/.test(lower)
              ? 'payslip-correction'
              : 'payslip-available';
      // Fresh entities only, so a message to everyone does not inherit the last person asked about.
      return { kind, payrollRunId: entities.payrollRunId, month: entities.month, employeeId: entities.employeeId };
    },
  },
  {
    toolId: 'attendance-trend-explainer',
    patterns: [/attendance trends?/i, /explain (the )?attendance (trend|change|pattern)s?/i, /trends?.{0,30}attendance|attendance.{0,30}trends?/i, /explain (the )?(change|trend|difference|drop|rise|dip).{0,40}attendance/i, /why .*(attendance|absen|late)/i, /attendance.*(better|worse|improv|declin|dropp|chang)/i],
    build: (entities) => attendancePeriod(entities),
  },
  {
    toolId: 'attendance-data-check',
    patterns: [/attendance (data|record)s? (check|quality|issues?|errors?|gaps?)/i, /(check|validate|verify).*attendance (data|records)/i, /attendance.*ready.*report/i, /missing attendance/i, /before.*attendance report/i],
    build: (entities) => attendancePeriod(entities),
  },
  {
    toolId: 'attendance-insight',
    patterns: [/attendance (anomal|pattern|insight|issue|problem)/i, /who (is|has been) (coming )?late/i, /absenteeism/i, /overtime (pattern|trend|too much)/i, /unusual.*attendance/i],
    build: (entities) => attendancePeriod(entities),
  },
  {
    // Opens the Add employee form with what HR said; the form does the saving.
    toolId: 'prefill-employee-form',
    patterns: [
      /\b(add|create|register)\b.{0,25}\b(new )?(employee|joiner|staff member|team member|new hire)\b/i,
      /\bnew (employee|joiner|hire)\b.{0,40}\b(named|called)\b/i,
      /\b(hire|onboard)\b.{0,12}\b(new )?(employee|joiner)\b.{0,5}\p{Lu}/iu,
    ],
    build: (entities, message) => ({ request: message }),
  },
  {
    // Proposes a status change for one task; the person confirms it in the chat.
    toolId: 'onboarding-task-update',
    patterns: [
      /\b(mark|set|tick|check off|flag)\b.{0,80}\b(task|checklist|onboarding)\b/i,
      /\b(task|checklist item)\b.{0,60}\b(done|completed?|finished)\b/i,
      /\b(complete|finish)\b.{0,40}\b(onboarding )?task\b/i,
    ],
    requires: ['employeeId'],
    build: (entities, message) => ({ employeeId: entities.employeeId, request: message }),
  },
  {
    toolId: 'onboarding-document-checklist',
    patterns: [/onboarding documents?/i, /documents? (needed|required|outstanding|missing) .*(new|joiner|hire|onboard)/i, /document checklist/i, /what documents? .*(new|joiner|hire)/i],
    requires: ['employeeId'],
    build: (entities) => ({ employeeId: entities.employeeId }),
  },
  {
    toolId: 'onboarding-overdue-followup',
    patterns: [/overdue.*onboarding/i, /onboarding.*overdue/i, /onboarding (follow.?up|reminders?)/i, /chase.*onboarding/i, /late onboarding/i],
    build: (entities) => ({ employeeId: entities.employeeId }),
  },
  {
    toolId: 'generate-onboarding-plan',
    patterns: [/onboarding plan/i, /30.?60.?90/i, /checklist for .*(new|joiner|hire)/i, /plan.*onboard/i],
    requires: ['employeeId'],
    build: (entities) => ({ employeeId: entities.employeeId }),
  },
  {
    toolId: 'performance-feedback-summary',
    patterns: [/(performance|appraisal) (summary|draft|review) (for|of)/i, /draft.*(review|appraisal)/i, /summar(y|ise|ize).*(feedback|performance)/i],
    requires: ['employeeId'],
    build: (entities) => ({ employeeId: entities.employeeId }),
  },
  {
    toolId: 'skill-gap-analyzer',
    patterns: [/skill gap/i, /what skills? .* (missing|need)/i, /ready for promotion/i, /compare.*skills/i],
    requires: ['employeeId'],
    build: (entities) => ({ employeeId: entities.employeeId }),
  },
  {
    toolId: 'training-recommendation',
    patterns: [/recommend.*training/i, /which (training|course)/i, /training for/i],
    requires: ['employeeId'],
    build: (entities) => ({ employeeId: entities.employeeId }),
  },
  {
    toolId: 'learning-path',
    patterns: [/learning path/i, /development (plan|path)/i, /career path/i, /path (to|towards) /i],
    requires: ['employeeId'],
    build: (entities) => ({ employeeId: entities.employeeId, targetDesignationId: entities.designationId }),
  },
  {
    toolId: 'training-feedback-summary',
    patterns: [/training feedback/i, /feedback (on|for|about) .*(training|course|program)/i, /how (was|did|were) .*(training|course|program)/i, /training (results?|completion|evaluation)/i],
    build: (entities) => ({ trainingId: entities.trainingId, departmentId: entities.trainingId ? undefined : entities.departmentId }),
  },
  {
    toolId: 'internal-mobility',
    patterns: [/internal (candidates?|mobility|hires?|moves?)/i, /who (could|can|might) (fill|step into|take over|move into)/i, /succession/i, /promote (from within|internally)/i],
    requires: ['designationId'],
    build: (entities) => ({ designationId: entities.designationId }),
  },
  {
    toolId: 'daily-workforce-summary',
    patterns: [
      /(daily|today'?s?|morning) (workforce |hr )?(summary|briefing|overview|update)/i,
      /(workforce|hr) (summary|briefing)/i,
      /summari[sz]e (today|the day)/i,
      /what needs (my |hr'?s? )?attention/i,
      /\b(show|any|what|list)\b.{0,15}\b(alerts?|warnings?|flags?)\b(?!.*\b(payroll|attendance|data|survey)\b)/i,
      /what'?s (happening|going on) (today|right now)/i,
    ],
    build: (entities) => ({ departmentId: entities.departmentId }),
  },
  {
    toolId: 'draft-announcement',
    patterns: [/(draft|write|create|compose|prepare|word).*(announcement|notice)/i, /announce (that|the|a|our)/i, /(holiday|policy|event|training) (notice|announcement)/i],
    build: (entities, message) => {
      const lower = message.toLowerCase();
      const kind = /holiday/.test(lower)
        ? 'holiday'
        : /polic/.test(lower)
          ? 'policy'
          : /training|course/.test(lower)
            ? 'training'
            : /event|invit|party|picnic/.test(lower)
              ? 'event'
              : /hr notice/.test(lower)
                ? 'hr-notice'
                : 'general';
      const topic = message
        .replace(/^(please\s+)?(can you\s+)?(draft|write|create|compose|prepare)\s+(me\s+)?(an?\s+|the\s+)?/i, '')
        .replace(/^(announcement|notice)\s*(about|on|for|regarding|that)?\s*/i, '')
        .replace(/[?.!]+$/, '')
        .trim();
      return { kind, topic: topic || message.trim() };
    },
  },
  {
    toolId: 'analyze-exit-interview',
    patterns: [/exit interview/i, /why are people leaving/i, /exit (reason|analysis|pattern)/i],
    build: (entities) => ({ surveyId: entities.surveyId, months: entities.months || 12 }),
  },
  {
    toolId: 'analyze-survey-feedback',
    patterns: [/survey/i, /employee feedback/i, /sentiment/i, /engagement (result|score|analysis)/i, /what are people saying/i],
    build: (entities, message, extra, db) => ({
      surveyId: entities.surveyId || (db.get('surveys').find((item) => item.type === 'engagement') || {}).id,
      departmentId: entities.departmentId,
    }),
  },
  {
    toolId: 'classify-document',
    patterns: [/classif(y|ication)/i, /what (type|kind) of document/i, /categori[sz]e (this|the) (document|file)/i],
    build: (entities, message, extra) => ({ text: extra.text || '', documentId: entities.documentId }),
    requiresText: true,
  },
  {
    toolId: 'ask-document',
    patterns: [/\b(in|from|according to) (this|the) (document|file|contract|letter|policy)\b/i, /(does|what does) (this|the) (document|contract|letter) (say|state|mention)/i],
    build: (entities, message, extra) => ({ question: message, text: extra.text || '', documentId: entities.documentId }),
    requiresText: true,
  },
  {
    toolId: 'search-documents',
    patterns: [
      /\b(find|search|look(ing)? for|locate|show me|list|get me|pull up)\b.*\b(documents?|files?|contracts?|offer letters?|appointment letters?|visas?|work permits?|passports?|id proofs?|policies|policy|certificates?|certifications?|resumes?|cvs?|ndas?|tax forms?|handbooks?)\b/i,
      /\b(do we have|is there|are there|does .* have)\b.*\b(documents?|contracts?|visas?|work permits?|passports?|certificates?|resumes?|ndas?)\b/i,
      /\b(documents?|files?) (for|of|from|about|with|that)\b/i,
    ],
    build: (entities, message) => ({ question: message }),
  },
  {
    toolId: 'document-expiry-assistant',
    patterns: [/expir(e|ing|y)/i, /renewal/i, /documents? .*(due|expire)/i, /visa|certificate.*expire/i],
    build: (entities) => ({ withinDays: entities.days || 30, employeeId: entities.employeeId }),
  },
  {
    toolId: 'extract-document-data',
    patterns: [/extract.*(data|fields?|information)/i, /read this document/i, /fill (in )?the form/i],
    build: (entities, message, extra) => ({ text: extra.text || '', target: /candidate/i.test(message) ? 'candidate' : 'employee' }),
    requiresText: true,
  },
  {
    toolId: 'summarize-employee-profile',
    patterns: [
      /summar(y|ise|ize).*(profile|employee|record)/i,
      /(profile|record) summary/i,
      /(overview|rundown|brief(ing)?) (of|on|for) /i,
      /tell me about (this )?(employee|person)/i,
      /\b(show|open|pull up|get|see)\b.{0,25}\b(profile|record|details)\b/i,
    ],
    requires: ['employeeId'],
    build: (entities) => ({ employeeId: entities.employeeId }),
  },
  {
    toolId: 'summarize-document',
    patterns: [/summar(y|ise|ize).*(document|contract|policy|letter|file)/i, /what does this document say/i, /tl;?dr/i],
    build: (entities, message, extra) => ({ documentId: entities.documentId, text: extra.text || '' }),
  },
  {
    toolId: 'data-quality-checker',
    patterns: [/data (quality|issues?|problems?|errors?)/i, /duplicate/i, /missing (fields?|data|information)/i, /incomplete records?/i, /clean.*data/i],
    build: (entities) => ({ employeeId: entities.employeeId }),
  },
  {
    toolId: 'workforce-forecasting',
    patterns: [/forecast/i, /predict/i, /how many .*(will|need to) hire/i, /staffing (gap|need|plan)/i, /next quarter/i],
    build: (entities) => ({ months: entities.months || 12, horizon: 3 }),
  },
  {
    toolId: 'report-explainer',
    patterns: [/explain/i, /\bwhy (did|has|is|are)\b/i, /\btrend\b/i, /what does .*(report|chart|number) mean/i, /interpret/i],
    build: (entities, message) => {
      const lower = message.toLowerCase();
      const reportType = /attrition|turnover|leaving|resign/.test(lower)
        ? 'attrition'
        : /attendance|late|absent/.test(lower)
          ? 'attendance'
          : /leave/.test(lower)
            ? 'leave'
            : /recruit|hiring|candidate|pipeline/.test(lower)
              ? 'recruitment'
              : /payroll|salary|cost/.test(lower)
                ? 'payroll'
                : /performance|rating|appraisal/.test(lower)
                  ? 'performance'
                  : /training|course|learning/.test(lower)
                    ? 'training'
                    : 'headcount';
      return { reportType, months: entities.months || 6, departmentId: entities.departmentId, question: message };
    },
  },
  {
    toolId: 'ask-hr-policy',
    patterns: [/policy/i, /\bsandwich\b/i, /\baccru(e|al)/i, /\bleave year\b/i, /how (is|are|does|do) .{0,20}leave (calculated|counted|charged|work)/i, /\bam i allowed\b/i, /what(?:'s| is) the rule/i, /how many .*(entitled|allowed)/i, /carry forward/i, /notice period/i, /probation period/i, /working hours/i, /\bovertime rule/i],
    build: (entities, message) => ({ question: message }),
  },
];

/**
 * Picks a tool for the message.
 * Returns the chosen tool, the input to run it with, the runner-up, and the entities found.
 */
/** A message that refers back to someone without naming them. */
const REFERS_BACK = /\b(his|her|their|them|this (employee|person|candidate)|that (employee|person|candidate)|the same)\b/i;

/**
 * Questions that name a tool's subject but ask for a list or a count, not for the tool's work:
 * "list draft announcements" is not "draft an announcement", "find the offer letter" is not
 * "write an offer letter". They go to the data lookups instead.
 */
const LISTING_GUARDS = {
  'draft-hr-email': [/^\W*(find|show|list|where|open|get|locate|pull up)\b/i],
  'summarize-employee-profile': [/^\W*(open|go to|take me to|navigate to|jump to|bring up)\b/i],
  'draft-announcement': [/^\W*(list|show|which|how many|what|are there)\b/i],
  'document-expiry-assistant': [/\bannouncements?\b/i],
  'analyze-survey-feedback': [
    /\bhow many\b.{0,25}\bresponses?\b/i,
    /\b(list|show|which|how many)\b.{0,20}\b(surveys?)\b(?!.*\b(results?|themes?|sentiment|comments?|feedback|analysis)\b)/i,
  ],
};

function route({ message, db, now, context = {}, extra = {} }) {
  // Entities named in this message, and the fuller set including what the conversation carries.
  // Fresh always wins: naming someone new must replace whoever the thread was about.
  const fresh = extractEntities(message, db, now, {});
  const carried = { ...context, ...fresh };

  // The words of a title are not instructions: "publish AI draft launch" is about a title that says
  // "draft", so the guards that step aside for "draft" must not read it.
  const named = fresh.announcementId ? db.byId('announcements', fresh.announcementId) : null;
  const instruction = named ? message.toLowerCase().split(named.title.toLowerCase()).join(' ') : message;

  const scored = INTENTS.map((intent) => {
    if (intent.except && intent.except.some((pattern) => pattern.test(instruction))) return null;
    if ((LISTING_GUARDS[intent.toolId] || []).some((pattern) => pattern.test(instruction))) return null;
    const matched = intent.patterns.filter((pattern) => pattern.test(message)).length;
    if (!matched || (intent.all && matched < intent.patterns.length)) return null;
    // A boost lets a rule that must not lose to a loose keyword (a decision, a delete) win.
    const hits = matched + (intent.boost || 0);

    /**
     * Carried entities are only used where they are meant to be: by a tool that needs a
     * subject, or when the sentence points back at one ("what is *her* skill gap?").
     * Otherwise "are there duplicate records?" would silently inherit the employee from the
     * previous question and check one record instead of all of them.
     */
    const needsSubject = Boolean(intent.requires || intent.requiresAny);
    const entities = needsSubject || REFERS_BACK.test(message) ? carried : fresh;

    // An intent that needs an entity it cannot find steps aside.
    if (intent.requires && intent.requires.some((key) => !entities[key])) {
      return { intent, score: 0, blockedBy: intent.requires.filter((key) => !entities[key]) };
    }
    if (intent.requiresAny && !intent.requiresAny.some((key) => entities[key])) {
      return { intent, score: 0, blockedBy: intent.requiresAny };
    }
    if (intent.requiresText && !extra.text) {
      return { intent, score: 0, blockedBy: ['document text'] };
    }

    return { intent, score: hits, entities };
  }).filter(Boolean);

  const runnable = scored.filter((item) => item.score > 0).sort((a, b) => b.score - a.score);
  const blocked = scored.filter((item) => item.score === 0);

  const hasFiles = Array.isArray(extra.attachments) && extra.attachments.length > 0;

  /** The attached files, reviewed. Only the employee named in this very message counts as theirs. */
  function reviewFiles(others) {
    return {
      toolId: 'review-document',
      input: { files: extra.attachments, question: message, ...(fresh.employeeId ? { employeeId: fresh.employeeId } : {}) },
      entities: fresh,
      score: 1,
      blocked: blocked.map((item) => ({ toolId: item.intent.toolId, missing: item.blockedBy })),
      alternatives: others.slice(0, 3).map((item) => item.intent.toolId),
      reason: 'You attached a file, so I reviewed it.',
    };
  }

  if (!runnable.length && hasFiles) return reviewFiles([]);

  if (!runnable.length) {
    return {
      toolId: 'hr-data-query',
      input: { question: message },
      entities: fresh,
      score: 0,
      blocked: blocked.map((item) => ({ toolId: item.intent.toolId, missing: item.blockedBy })),
      alternatives: [],
      reason: blocked.length
        ? `Routed to the general data engine — ${blocked[0].intent.toolId} would fit but needs ${blocked[0].blockedBy.join(', ')}.`
        : 'Routed to the general data engine.',
    };
  }

  const best = runnable[0];

  // A file came with the message. Anything specific about it (summarise, classify, a question) was
  // matched above and now has its text; otherwise, or when HR asked to add a person, the files are
  // reviewed and each way forward is offered.
  if (hasFiles && best.intent.toolId === 'prefill-employee-form') return reviewFiles(runnable.slice(1));

  const input = best.intent.build(best.entities, message, extra, db) || {};

  return {
    toolId: best.intent.toolId,
    input,
    entities: best.entities,
    score: best.score,
    blocked: blocked.map((item) => ({ toolId: item.intent.toolId, missing: item.blockedBy })),
    alternatives: runnable.slice(1, 4).map((item) => item.intent.toolId),
    reason: `Matched ${best.score} pattern(s) for ${best.intent.toolId}.`,
  };
}

/**
 * The same message sent to a tool the person chose instead of the one the router picked.
 *
 * The router's own intent for that tool is used to build its input from the message, so a tool
 * that needs a subject still needs one: "the leave decision email" with no request named is
 * refused with what is missing, not run on a guess. A tool with no way to be built from a
 * message cannot be chosen from the chat.
 */
function routeToTool({ toolId, message, db, now, context = {}, extra = {} }) {
  const fresh = extractEntities(message, db, now, {});
  const entities = { ...context, ...fresh };

  if (toolId === 'hr-data-query') {
    return { toolId, input: { question: message }, entities: fresh, score: 0, blocked: [], alternatives: [], reason: 'Chosen by you.' };
  }

  const intent = INTENTS.find((item) => item.toolId === toolId);
  if (!intent) {
    throw Object.assign(new Error(`${toolId} cannot be run from a chat message. Open it where it is used.`), { status: 400 });
  }

  const missing = [
    ...(intent.requires || []).filter((key) => !entities[key]),
    ...(intent.requiresAny && !intent.requiresAny.some((key) => entities[key]) ? [intent.requiresAny.join(' or ')] : []),
    ...(intent.requiresText && !extra.text ? ['document text'] : []),
  ];
  if (missing.length) {
    throw Object.assign(new Error(`${toolId} needs ${missing.join(', ')}. Name it in your message and try again.`), { status: 400 });
  }

  return {
    toolId,
    input: intent.build(entities, message, extra, db) || {},
    entities,
    score: 0,
    blocked: [],
    alternatives: [],
    reason: 'Chosen by you.',
  };
}

module.exports = { route, routeToTool, extractEntities, INTENTS };
