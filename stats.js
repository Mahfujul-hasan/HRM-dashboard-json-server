/**
 * Dashboard statistics for the mock API.
 *
 *   GET /stats/dashboard?departmentId=&designationId=&employmentType=&locationId=&status=
 *                       &from=YYYY-MM-DD&to=YYYY-MM-DD&asOf=YYYY-MM-DD
 *
 * A real backend would run these as queries; here `buildDashboard` is a pure function over the
 * database state so it can be tested without a server. Nothing is stored: every number is
 * counted from the records each time, so it cannot drift from them.
 *
 * Filters narrow the *people* (department including its sub-teams, designation, employment type,
 * location, status). Everything else — leave, attendance, onboarding, reviews, training,
 * documents, hiring — is then counted for those people, or for the jobs that match. `from`/`to`
 * set the period for the trend charts and for hires and exits; without them the trends cover the
 * last 30 days / 6 months and hires and exits are "this month".
 *
 * Local development only.
 */

const DAY_MS = 86400000;
const WORKING = new Set(['active', 'probation']);
const PRESENT = new Set(['present', 'late', 'work-from-home', 'on-duty', 'half-day']);
const SOON_DAYS = 30;

/**
 * How far ahead each kind of date is flagged, and which reminders are on, from
 * `settings.notifications`. A missing or nonsensical value keeps the old 30 days / on, so a
 * broken settings document changes nothing rather than hiding what needs attention.
 */
function noticeOf(settings) {
  const raw = (settings && settings.notifications) || {};
  const days = (value) => (Number.isInteger(value) && value >= 1 && value <= 365 ? value : SOON_DAYS);
  return {
    documents: days(raw.documentExpiryDays),
    probation: days(raw.probationEndDays),
    contracts: days(raw.contractExpiryDays),
    onboardingOverdue: raw.onboardingOverdue !== false,
    pendingLeaveReminder: raw.pendingLeaveReminder !== false,
  };
}
const MAX_TREND_DAYS = 92;

const FUNNEL = [
  'new',
  'screened',
  'shortlisted',
  'interview-scheduled',
  'interview-completed',
  'selected',
  'offer-sent',
  'offer-accepted',
  'joined',
];

const ymd = (date) => new Date(date).toISOString().slice(0, 10);
const addDays = (date, days) => ymd(new Date(date).getTime() + days * DAY_MS);
const monthOf = (date) => String(date).slice(0, 7);
const percent = (part, total) => (total ? Math.round((part / total) * 100) : 0);
const rows = (list) => (Array.isArray(list) ? list : []);

function addMonths(month, delta) {
  const [year, number] = month.split('-').map(Number);
  const index = year * 12 + (number - 1) + delta;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
}

function monthsBetween(fromMonth, toMonth) {
  const list = [];
  for (let month = fromMonth; month <= toMonth && list.length < 36; month = addMonths(month, 1)) {
    list.push(month);
  }
  return list;
}

function isDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value));
}

/** The department and every department below it. */
function subtree(departments, rootId) {
  const ids = new Set([rootId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const department of departments) {
      if (department.parentId && ids.has(department.parentId) && !ids.has(department.id)) {
        ids.add(department.id);
        grew = true;
      }
    }
  }
  return ids;
}

/** The top-level department a department rolls up into. */
function rootOf(byId, id) {
  let current = byId.get(id);
  const seen = new Set();
  while (current && current.parentId && byId.has(current.parentId) && !seen.has(current.id)) {
    seen.add(current.id);
    current = byId.get(current.parentId);
  }
  return current || null;
}

/** Reads the query string into trusted filters; anything malformed is dropped, not guessed at. */
function readFilters(query = {}) {
  const text = (key) => (typeof query[key] === 'string' && query[key] ? query[key] : undefined);
  return {
    departmentId: text('departmentId'),
    designationId: text('designationId'),
    employmentType: text('employmentType'),
    locationId: text('locationId'),
    status: text('status'),
    from: isDate(query.from) ? query.from : undefined,
    to: isDate(query.to) ? query.to : undefined,
  };
}

function buildDashboard(state, rawFilters = {}, asOfInput) {
  const filters = { ...readFilters({}), ...rawFilters };
  const asOf = isDate(asOfInput) ? asOfInput : ymd(Date.now());
  const departments = rows(state.departments);
  const departmentById = new Map(departments.map((department) => [department.id, department]));

  /* ---- who is in scope ------------------------------------------------ */
  const scopeDepartments = filters.departmentId ? subtree(departments, filters.departmentId) : null;
  const people = rows(state.employees).filter(
    (employee) =>
      (!scopeDepartments || scopeDepartments.has(employee.departmentId) || scopeDepartments.has(employee.teamId)) &&
      (!filters.designationId || employee.designationId === filters.designationId) &&
      (!filters.employmentType || employee.employmentType === filters.employmentType) &&
      (!filters.locationId || employee.locationId === filters.locationId) &&
      (!filters.status || employee.status === filters.status),
  );
  const ids = new Set(people.map((employee) => employee.id));
  const working = people.filter((employee) => WORKING.has(employee.status));
  const workingIds = new Set(working.map((employee) => employee.id));

  /* ---- the period ------------------------------------------------------ */
  const monthStart = `${monthOf(asOf)}-01`;
  const periodFrom = filters.from || monthStart;
  const periodTo = filters.to || asOf;
  const trendTo = filters.to || asOf;
  const trendFrom = filters.from || addDays(trendTo, -(SOON_DAYS - 1));
  const notice = noticeOf(state.settings);

  /* ---- people --------------------------------------------------------- */
  const newHires = people.filter((employee) => employee.joiningDate >= periodFrom && employee.joiningDate <= periodTo);
  const exits = people.filter(
    (employee) => employee.exit && employee.exit.lastWorkingDate >= periodFrom && employee.exit.lastWorkingDate <= periodTo,
  );
  const yearAgo = addDays(asOf, -365);
  const exitsYear = people.filter(
    (employee) => employee.exit && employee.exit.lastWorkingDate >= yearAgo && employee.exit.lastWorkingDate <= asOf,
  );

  /* ---- leave and attendance ------------------------------------------- */
  const leave = rows(state.leaveRequests).filter((request) => ids.has(request.employeeId));
  const onLeave = new Set(
    leave
      .filter((request) => workingIds.has(request.employeeId))
      .filter((request) => request.status === 'approved' && request.startDate <= asOf && request.endDate >= asOf)
      .map((request) => request.employeeId),
  );

  const attendance = rows(state.attendance).filter((record) => ids.has(record.employeeId));
  // The latest day that has records, up to today: a mock database may not reach today.
  let attendanceDate = null;
  for (const record of attendance) {
    if (record.date <= asOf && (!attendanceDate || record.date > attendanceDate)) attendanceDate = record.date;
  }
  const todayRecords = attendance.filter((record) => record.date === attendanceDate && workingIds.has(record.employeeId));

  const dayCounts = new Map();
  for (const record of attendance) {
    if (record.date < trendFrom || record.date > trendTo) continue;
    const day = dayCounts.get(record.date) || { date: record.date, present: 0, late: 0, absent: 0, leave: 0 };
    if (PRESENT.has(record.status)) day.present += 1;
    if (record.status === 'late' || record.lateMinutes > 0) day.late += 1;
    if (record.status === 'absent') day.absent += 1;
    if (record.status === 'leave') day.leave += 1;
    dayCounts.set(record.date, day);
  }
  const attendanceTrend = [...dayCounts.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-MAX_TREND_DAYS);

  const leaveToMonth = monthOf(filters.to || asOf);
  const leaveFromMonth = filters.from ? monthOf(filters.from) : addMonths(leaveToMonth, -5);
  const leaveTrend = monthsBetween(leaveFromMonth, leaveToMonth).map((month) => {
    const inMonth = leave.filter((request) => request.status === 'approved' && monthOf(request.startDate) === month);
    return { month, days: inMonth.reduce((sum, request) => sum + (Number(request.days) || 0), 0), requests: inMonth.length };
  });

  /* ---- onboarding, reviews, training ---------------------------------- */
  const tasks = rows(state.onboardingTasks).filter((task) => ids.has(task.employeeId));
  const openTasks = tasks.filter((task) => task.status !== 'completed');
  const overdueTasks = openTasks.filter((task) => task.dueDate && task.dueDate < asOf);

  const reviews = rows(state.performanceReviews).filter((review) => ids.has(review.employeeId));
  const pendingReviews = reviews.filter((review) => review.status !== 'completed');

  const enrollments = rows(state.trainingEnrollments).filter((enrollment) => ids.has(enrollment.employeeId));
  const counted = enrollments.filter((enrollment) => enrollment.status !== 'dropped');
  const completed = counted.filter((enrollment) => enrollment.status === 'completed');

  /* ---- dates that are coming up --------------------------------------- */
  const probation = working
    .filter((employee) => employee.status === 'probation' && employee.probationEndDate)
    .filter((employee) => employee.probationEndDate >= asOf && employee.probationEndDate <= addDays(asOf, notice.probation))
    .sort((a, b) => a.probationEndDate.localeCompare(b.probationEndDate));

  const documents = rows(state.documents).filter(
    (document) => !document.archived && document.expiryDate && (!document.employeeId || ids.has(document.employeeId)),
  );
  const within = (document, days) => document.expiryDate >= asOf && document.expiryDate <= addDays(asOf, days);
  const contracts = documents.filter((document) => document.category === 'contract' && within(document, notice.contracts));
  const otherExpiring = documents.filter((document) => document.category !== 'contract' && within(document, notice.documents));
  const expired = documents.filter((document) => document.expiryDate < asOf);

  const nameOf = new Map(rows(state.employees).map((employee) => [employee.id, employee.fullName]));
  const expiryItem = (document) => ({
    id: document.id,
    title: document.title,
    category: document.category,
    employeeId: document.employeeId || null,
    employeeName: document.employeeId ? nameOf.get(document.employeeId) || null : null,
    expiryDate: document.expiryDate,
  });

  /* ---- hiring --------------------------------------------------------- */
  const jobs = rows(state.jobs).filter(
    (job) =>
      (!scopeDepartments || scopeDepartments.has(job.departmentId)) &&
      (!filters.designationId || job.designationId === filters.designationId) &&
      (!filters.employmentType || job.employmentType === filters.employmentType) &&
      (!filters.locationId || job.locationId === filters.locationId),
  );
  const jobIds = new Set(jobs.map((job) => job.id));
  const openJobs = jobs.filter((job) => job.status === 'open');
  const candidates = rows(state.candidates).filter((candidate) => jobIds.has(candidate.jobId));
  const activeCandidates = candidates.filter((candidate) => !['rejected', 'joined'].includes(candidate.stage));

  const recruitmentFunnel = FUNNEL.map((stage, index) => {
    const reached = candidates.filter((candidate) => FUNNEL.indexOf(candidate.stage) >= index).length;
    return { stage, count: candidates.filter((candidate) => candidate.stage === stage).length, reached };
  });

  /* ---- distribution --------------------------------------------------- */
  const distribution = new Map();
  for (const employee of working) {
    const root = rootOf(departmentById, employee.departmentId);
    const key = root ? root.id : 'unassigned';
    const entry = distribution.get(key) || { departmentId: key, name: root ? root.name : 'No department', count: 0 };
    entry.count += 1;
    distribution.set(key, entry);
  }
  const departmentDistribution = [...distribution.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  return {
    asOf,
    attendanceDate,
    filters,
    period: { from: periodFrom, to: periodTo },
    /** The look-ahead behind "expiring" and "ending", and which reminders are switched on. */
    windows: { documents: notice.documents, probation: notice.probation, contracts: notice.contracts },
    reminders: { onboardingOverdue: notice.onboardingOverdue, pendingLeaveReminder: notice.pendingLeaveReminder },
    kpis: {
      activeEmployees: working.length,
      newHires: newHires.length,
      exits: exits.length,
      onLeaveToday: onLeave.size,
      presentToday: todayRecords.filter((record) => PRESENT.has(record.status)).length,
      lateToday: todayRecords.filter((record) => record.status === 'late' || record.lateMinutes > 0).length,
      pendingLeaveRequests: leave.filter((request) => request.status === 'pending').length,
      pendingOnboardingTasks: openTasks.length,
      overdueOnboardingTasks: overdueTasks.length,
      probationEnding: probation.length,
      contractsExpiring: contracts.length,
      documentsExpiring: otherExpiring.length,
      documentsExpired: expired.length,
      pendingReviews: pendingReviews.length,
      openVacancies: openJobs.reduce((sum, job) => sum + (Number(job.openings) || 1), 0),
      openJobs: openJobs.length,
      activeCandidates: activeCandidates.length,
      trainingCompletionRate: percent(completed.length, counted.length),
      attritionRate: percent(exitsYear.length, working.length + exitsYear.length),
    },
    charts: { departmentDistribution, attendanceTrend, leaveTrend, recruitmentFunnel },
    upcoming: {
      probationEnds: probation.slice(0, 10).map((employee) => ({
        employeeId: employee.id,
        name: employee.fullName,
        date: employee.probationEndDate,
      })),
      contractExpiries: contracts.sort((a, b) => a.expiryDate.localeCompare(b.expiryDate)).slice(0, 10).map(expiryItem),
      documentExpiries: otherExpiring.sort((a, b) => a.expiryDate.localeCompare(b.expiryDate)).slice(0, 10).map(expiryItem),
    },
  };
}

function createStatsRoutes(router, options = {}) {
  const db = router.db;
  const today = options.today || (() => ymd(Date.now()));

  return (req, res, next) => {
    if (req.method !== 'GET' || req.path !== '/stats/dashboard') return next();
    const state = db.getState();
    const filters = readFilters(req.query);
    return res.json(buildDashboard(state, filters, isDate(req.query.asOf) ? req.query.asOf : today()));
  };
}

module.exports = { buildDashboard, noticeOf, createStatsRoutes, readFilters, subtree };
