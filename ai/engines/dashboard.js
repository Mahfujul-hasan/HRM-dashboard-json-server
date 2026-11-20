/**
 * The dashboard's AI daily summary (requirements §5.2).
 *
 * One run reads the same numbers as the dashboard cards (`stats.js`) and turns them into a short
 * paragraph plus one insight per area HR watches: leave, onboarding, expiring documents,
 * attendance, payroll data, the hiring pipeline and workforce planning. Counts are taken from the
 * records, never estimated; what the engine adds is a fixed threshold that decides which of them
 * deserve a flag. It reads only: it flags, it never approves, assigns or changes anything.
 */

const { buildDashboard } = require('../../stats');
const { bullets, compose, confidenceFrom, daysBetween, percent, source, ymd } = require('../helpers');

const FILTER_KEYS = ['departmentId', 'designationId', 'employmentType', 'locationId', 'status'];

/** Three people off in one department at once is a gap worth a look. */
const CONFLICT_PEOPLE = 3;
const LATE_SHARE_FLAG = 15;
const REPEAT_LATE_DAYS = 14;
const REPEAT_LATE_TIMES = 3;
const STALE_CANDIDATE_DAYS = 14;
const EARLY_STAGES = ['new', 'screened', 'shortlisted', 'interview-scheduled', 'interview-completed'];

const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

function insight(key, title, severity, count, text, extra = {}) {
  return { key, title, severity, count, text, ...extra };
}

/** Pending leave that lands on days when other people of the same department are already off. */
function leaveConflicts(requests, employees, departments, asOf) {
  const departmentOf = new Map(employees.map((person) => [person.id, person.departmentId]));
  const nameOf = new Map(departments.map((department) => [department.id, department.name]));
  const live = requests.filter(
    (request) => ['approved', 'pending'].includes(request.status) && request.endDate >= asOf,
  );

  const conflicts = [];
  for (const request of live.filter((item) => item.status === 'pending')) {
    const department = departmentOf.get(request.employeeId);
    if (!department) continue;
    const overlapping = live.filter(
      (other) =>
        departmentOf.get(other.employeeId) === department &&
        other.startDate <= request.endDate &&
        other.endDate >= request.startDate,
    );
    const people = new Set(overlapping.map((other) => other.employeeId));
    if (people.size >= CONFLICT_PEOPLE) {
      conflicts.push({
        requestId: request.id,
        department: nameOf.get(department) || department,
        startDate: request.startDate,
        endDate: request.endDate,
        people: people.size,
      });
    }
  }
  return conflicts;
}

/** People late at least REPEAT_LATE_TIMES times in the last two weeks. */
function repeatedLateness(attendance, asOf) {
  const from = ymd(new Date(asOf).getTime() - REPEAT_LATE_DAYS * 86400000);
  const counts = new Map();
  for (const record of attendance) {
    if (record.date < from || record.date > asOf) continue;
    if (record.status === 'late' || record.lateMinutes > 0) {
      counts.set(record.employeeId, (counts.get(record.employeeId) || 0) + 1);
    }
  }
  return [...counts.values()].filter((times) => times >= REPEAT_LATE_TIMES).length;
}

/** Payroll records with missing attendance, from the validation the payroll tool already runs. */
function payrollIssues({ db, settings, now }) {
  try {
    const { get } = require('../registry');
    const result = get('payroll-validation').run({ input: {}, db, settings, now });
    const findings = (result.data && result.data.findings) || [];
    const missing = findings.filter((item) => item.code === 'missing-attendance');
    return {
      month: result.data.month,
      total: findings.length,
      blocking: result.data.blockingCount,
      missingAttendance: missing.length,
    };
  } catch {
    // No month to validate, or the payroll tool is off: say nothing rather than guess.
    return null;
  }
}

module.exports = [
  {
    id: 'daily-workforce-summary',
    module: 'dashboard',
    label: 'Daily Workforce Summary',
    purpose: 'Summarises today across leave, onboarding, expiry, attendance, payroll, hiring and planning',
    input: {
      departmentId: 'string — narrow to a department and its teams (optional)',
      designationId: 'string (optional)',
      employmentType: 'string (optional)',
      locationId: 'string (optional)',
      status: 'string (optional)',
    },
    prompt: () => 'Summarise today across the workforce',

    run({ input, db, settings, now }) {
      const asOf = ymd(now);
      const filters = {};
      for (const key of FILTER_KEYS) if (input[key]) filters[key] = String(input[key]);

      const employees = db.get('employees');
      const departments = db.get('departments');
      const attendance = db.get('attendance');
      const leaveRequests = db.get('leaveRequests');
      const candidates = db.get('candidates');
      const jobs = db.get('jobs');

      const state = {
        employees,
        departments,
        attendance,
        leaveRequests,
        onboardingTasks: db.get('onboardingTasks'),
        performanceReviews: db.get('performanceReviews'),
        trainingEnrollments: db.get('trainingEnrollments'),
        documents: db.get('documents'),
        jobs,
        candidates,
      };
      const stats = buildDashboard(state, filters, asOf);
      const { kpis, windows } = stats;

      const scoped = new Set(
        employees
          .filter((person) => ['active', 'probation'].includes(person.status))
          .map((person) => person.id),
      );
      const inScope = (record) => scoped.has(record.employeeId);

      /* ---- the insights ------------------------------------------------ */
      const insights = [];

      const conflicts = leaveConflicts(leaveRequests.filter(inScope), employees, departments, asOf);
      insights.push(
        insight(
          'leave',
          'Leave',
          conflicts.length ? 'medium' : 'ok',
          conflicts.length,
          `${plural(kpis.onLeaveToday, 'person is', 'people are')} on leave today and ${plural(kpis.pendingLeaveRequests, 'request is', 'requests are')} waiting for a decision.` +
            (conflicts.length
              ? ` ${plural(conflicts.length, 'pending request')} would leave ${CONFLICT_PEOPLE}+ people of one department off at once: ${conflicts
                  .slice(0, 3)
                  .map((item) => `${item.department} (${item.startDate} to ${item.endDate})`)
                  .join(', ')}.`
              : ' No pending request overlaps enough leave in one department to be a gap.'),
          { conflicts: conflicts.slice(0, 10) },
        ),
      );

      insights.push(
        insight(
          'onboarding',
          'Onboarding',
          kpis.overdueOnboardingTasks ? 'high' : 'ok',
          kpis.overdueOnboardingTasks,
          kpis.overdueOnboardingTasks
            ? `${plural(kpis.overdueOnboardingTasks, 'onboarding task is', 'onboarding tasks are')} overdue out of ${kpis.pendingOnboardingTasks} still open.`
            : `${plural(kpis.pendingOnboardingTasks, 'onboarding task')} open, none overdue.`,
        ),
      );

      const expiryCount = kpis.contractsExpiring + kpis.documentsExpiring + kpis.documentsExpired;
      insights.push(
        insight(
          'expiry',
          'Contracts and documents',
          kpis.documentsExpired ? 'high' : expiryCount ? 'medium' : 'ok',
          expiryCount,
          expiryCount
            ? `${plural(kpis.contractsExpiring, 'contract')} (next ${windows.contracts} days) and ${plural(kpis.documentsExpiring, 'other document')} (next ${windows.documents} days) expire; ${plural(kpis.documentsExpired, 'document has', 'documents have')} already expired.`
            : 'Nothing is about to expire and nothing has expired.',
        ),
      );

      const lateShare = percent(kpis.lateToday, Math.max(1, kpis.presentToday));
      const repeaters = repeatedLateness(attendance.filter(inScope), stats.attendanceDate || asOf);
      const attendanceFlags = (lateShare >= LATE_SHARE_FLAG ? 1 : 0) + (repeaters > 0 ? 1 : 0);
      insights.push(
        insight(
          'attendance',
          'Attendance',
          attendanceFlags ? 'medium' : 'ok',
          attendanceFlags,
          stats.attendanceDate
            ? `On ${stats.attendanceDate}, ${kpis.presentToday} were present and ${kpis.lateToday} late (${lateShare}%).` +
                (repeaters
                  ? ` ${plural(repeaters, 'person was', 'people were')} late ${REPEAT_LATE_TIMES}+ times in the last ${REPEAT_LATE_DAYS} days.`
                  : '') +
                (lateShare >= LATE_SHARE_FLAG ? ` The late share is at or above ${LATE_SHARE_FLAG}%.` : '')
            : 'No attendance has been recorded yet.',
        ),
      );

      const payroll = payrollIssues({ db, settings, now });
      if (payroll) {
        insights.push(
          insight(
            'payroll',
            'Payroll data',
            payroll.missingAttendance ? 'high' : payroll.blocking ? 'medium' : 'ok',
            payroll.missingAttendance,
            payroll.total
              ? `${payroll.month}: ${plural(payroll.missingAttendance, 'payroll record is', 'payroll records are')} missing attendance data; ${plural(payroll.total, 'finding')} in all, ${payroll.blocking} to resolve before finalising.`
              : `${payroll.month}: the payroll checks found nothing to resolve.`,
          ),
        );
      }

      const open = jobs.filter((job) => job.status === 'open');
      const openIds = new Set(open.map((job) => job.id));
      const live = candidates.filter((candidate) => openIds.has(candidate.jobId));
      const stale = live.filter(
        (candidate) =>
          EARLY_STAGES.includes(candidate.stage) &&
          candidate.updatedAt &&
          daysBetween(candidate.updatedAt, asOf) > STALE_CANDIDATE_DAYS,
      );
      const noApplicants = open.filter((job) => !live.some((candidate) => candidate.jobId === job.id));
      const offersOut = live.filter((candidate) => candidate.stage === 'offer-sent').length;
      insights.push(
        insight(
          'pipeline',
          'Recruitment pipeline',
          stale.length || noApplicants.length ? 'medium' : 'ok',
          stale.length + noApplicants.length,
          `${plural(kpis.openJobs, 'open job')} for ${plural(kpis.openVacancies, 'vacancy', 'vacancies')}, ${plural(kpis.activeCandidates, 'active candidate')}, ${plural(offersOut, 'offer')} out.` +
            (stale.length
              ? ` ${plural(stale.length, 'candidate has', 'candidates have')} had no movement for over ${STALE_CANDIDATE_DAYS} days.`
              : '') +
            (noApplicants.length ? ` ${plural(noApplicants.length, 'open job has', 'open jobs have')} no applicants.` : ''),
        ),
      );

      insights.push(
        insight(
          'planning',
          'Workforce planning',
          kpis.attritionRate >= 15 ? 'medium' : 'ok',
          kpis.probationEnding,
          `${plural(kpis.activeEmployees, 'person', 'people')} working, attrition ${kpis.attritionRate}% over the last 12 months, ${plural(kpis.probationEnding, 'probation ends', 'probations end')} in the next ${windows.probation} days to review, ${plural(kpis.openVacancies, 'vacancy', 'vacancies')} open.` +
            (kpis.attritionRate >= 15 ? ' Attrition is high enough to look at where people are leaving from.' : ''),
        ),
      );

      /* ---- the headline ------------------------------------------------ */
      const headline = [
        kpis.onLeaveToday ? `${plural(kpis.onLeaveToday, 'employee is', 'employees are')} on leave today` : null,
        kpis.overdueOnboardingTasks ? `${plural(kpis.overdueOnboardingTasks, 'onboarding task is', 'onboarding tasks are')} overdue` : null,
        kpis.contractsExpiring ? `${plural(kpis.contractsExpiring, 'contract expires', 'contracts expire')} in the next ${windows.contracts} days` : null,
        payroll && payroll.missingAttendance
          ? `${plural(payroll.missingAttendance, 'payroll record is', 'payroll records are')} missing attendance data`
          : null,
      ].filter(Boolean);
      const sentence = headline.length
        ? `${headline.slice(0, -1).join(', ')}${headline.length > 1 ? ', and ' : ''}${headline[headline.length - 1]}.`
        : 'Nothing needs urgent attention today.';

      const flagged = insights.filter((item) => item.severity !== 'ok');

      return {
        output: compose([
          `Workforce summary for ${asOf}${Object.keys(filters).length ? ' (filtered)' : ''}`,
          sentence.charAt(0).toUpperCase() + sentence.slice(1),
          `Insights\n${bullets(insights.map((item) => `${item.title}${item.severity === 'ok' ? '' : ` [${item.severity}]`}: ${item.text}`))}`,
          flagged.length
            ? `${plural(flagged.length, 'area')} flagged for a look: ${flagged.map((item) => item.title.toLowerCase()).join(', ')}.`
            : 'No area crossed a flag threshold.',
          'These are counts from the records with fixed thresholds for what to flag. Decide what to do about them yourself; nothing has been changed.',
        ]),
        sources: [
          source('dataset', 'employees', `${kpis.activeEmployees} working employees`),
          source('dataset', 'attendance', stats.attendanceDate ? `Attendance for ${stats.attendanceDate}` : 'Attendance'),
          source('dataset', 'leaveRequests', 'Leave requests'),
          source('dataset', 'onboardingTasks', 'Onboarding tasks'),
          source('dataset', 'documents', 'Documents with expiry dates'),
          source('dataset', 'jobs', 'Jobs and candidates'),
          payroll ? source('dataset', 'payroll', `Payroll checks for ${payroll.month}`) : null,
        ].filter(Boolean),
        confidence: confidenceFrom({ evidence: kpis.activeEmployees, max: 0.8, base: 0.6 }),
        limitation:
          'Counts come straight from the records; which areas are flagged depends on fixed thresholds. Confidential documents are left out unless AI settings allow them, so expiry counts can be lower than the dashboard cards. Attendance is from the latest day recorded.',
        data: {
          asOf,
          attendanceDate: stats.attendanceDate,
          filters,
          insights,
          kpis: {
            activeEmployees: kpis.activeEmployees,
            onLeaveToday: kpis.onLeaveToday,
            overdueOnboardingTasks: kpis.overdueOnboardingTasks,
            contractsExpiring: kpis.contractsExpiring,
          },
        },
      };
    },
  },
];
