/**
 * Talent reports (requirements §5.15): recruitment funnel, time to hire, onboarding completion,
 * training completion and performance ratings.
 *
 * A rating or a hiring figure here is a count of what HR recorded. Nothing is scored or inferred.
 */

const { subtree } = require('../stats');
const {
  average,
  nameMap,
  percent,
  periodOf,
  result,
  round,
  rows,
  scopePeople,
} = require('./common');

const PEOPLE_FILTERS = ['dateRange', 'department', 'designation', 'employmentType', 'location'];

const STAGES = [
  ['new', 'New'],
  ['screened', 'Screened'],
  ['shortlisted', 'Shortlisted'],
  ['interview-scheduled', 'Interview scheduled'],
  ['interview-completed', 'Interview completed'],
  ['selected', 'Selected'],
  ['offer-sent', 'Offer sent'],
  ['offer-accepted', 'Offer accepted'],
  ['joined', 'Joined'],
];
const STAGE_ORDER = STAGES.map(([id]) => id);

const day = (iso) => String(iso).slice(0, 10);
const daysBetween = (from, to) => Math.round((new Date(day(to)) - new Date(day(from))) / 86400000);

/** Jobs the filters select; candidates are then those who applied to them in the period. */
function candidatesOf(state, filters, period) {
  const departments = rows(state.departments);
  const scope = filters.departmentId ? subtree(departments, filters.departmentId) : null;
  const jobs = rows(state.jobs).filter(
    (job) =>
      (!scope || scope.has(job.departmentId)) &&
      (!filters.designationId || job.designationId === filters.designationId) &&
      (!filters.employmentType || job.employmentType === filters.employmentType) &&
      (!filters.locationId || job.locationId === filters.locationId),
  );
  const jobById = new Map(jobs.map((job) => [job.id, job]));
  const candidates = rows(state.candidates).filter(
    (candidate) => jobById.has(candidate.jobId) && day(candidate.appliedAt) >= period.from && day(candidate.appliedAt) <= period.to,
  );
  return { candidates, jobById };
}

/* --------------------------- recruitment funnel --------------------------- */

const recruitmentFunnel = {
  id: 'recruitment-funnel',
  title: 'Recruitment funnel',
  description: 'How many candidates reached each stage, and how many moved on from the one before.',
  category: 'talent',
  filters: PEOPLE_FILTERS,

  run({ state, filters, asOf }) {
    const period = periodOf(filters, asOf, 6);
    const { candidates } = candidatesOf(state, filters, period);
    const live = candidates.filter((candidate) => candidate.stage !== 'rejected');

    const data = STAGES.map(([id, label], index) => {
      const reached = live.filter((candidate) => STAGE_ORDER.indexOf(candidate.stage) >= index).length;
      const before = index === 0 ? null : live.filter((candidate) => STAGE_ORDER.indexOf(candidate.stage) >= index - 1).length;
      return {
        stage: label,
        atStage: candidates.filter((candidate) => candidate.stage === id).length,
        reached,
        conversion: before === null ? null : percent(reached, before),
      };
    });
    const hired = candidates.filter((candidate) => candidate.stage === 'joined').length;

    return result({
      columns: [
        { key: 'stage', label: 'Stage', type: 'text' },
        { key: 'atStage', label: 'There now', type: 'number' },
        { key: 'reached', label: 'Reached this stage', type: 'number' },
        { key: 'conversion', label: 'Moved on from the stage before', type: 'percent' },
      ],
      rows: data,
      summary: [
        { label: 'Applicants', value: candidates.length },
        { label: 'Joined', value: hired },
        { label: 'Rejected', value: candidates.length - live.length },
        { label: 'Applied to joined', value: `${percent(hired, candidates.length)}%` },
      ],
      chart: { type: 'bar', label: 'Candidates who reached each stage', data: data.map((row) => ({ label: row.stage, value: row.reached })) },
      notes: [
        `Candidates who applied from ${period.from} to ${period.to}, for the jobs the filters select.`,
        'A rejected candidate is not counted at any later stage, because the record does not say how far they got.',
      ],
    });
  },
};

/* ------------------------------- time to hire ------------------------------ */

const timeToHire = {
  id: 'time-to-hire',
  title: 'Time to hire',
  description: 'Days from application to joining, for each person hired.',
  category: 'talent',
  filters: PEOPLE_FILTERS,

  run({ state, filters, asOf }) {
    const period = periodOf(filters, asOf, 12);
    const { candidates, jobById } = candidatesOf(state, filters, period);
    const employees = new Map(rows(state.employees).map((employee) => [employee.id, employee]));
    const departments = nameMap(state.departments);

    const data = candidates
      .filter((candidate) => candidate.stage === 'joined')
      .map((candidate) => {
        const job = jobById.get(candidate.jobId);
        const hired = employees.get(candidate.convertedEmployeeId);
        const joined = hired && hired.joiningDate ? hired.joiningDate : day(candidate.updatedAt);
        return {
          candidate: candidate.fullName,
          job: job.title,
          department: departments.get(job.departmentId) || null,
          source: candidate.source || null,
          applied: day(candidate.appliedAt),
          joined,
          days: Math.max(0, daysBetween(candidate.appliedAt, joined)),
        };
      })
      .sort((a, b) => b.joined.localeCompare(a.joined) || a.candidate.localeCompare(b.candidate));

    const perDepartment = new Map();
    for (const row of data) {
      const key = row.department || 'No department';
      perDepartment.set(key, [...(perDepartment.get(key) || []), row.days]);
    }
    const days = data.map((row) => row.days);

    return result({
      columns: [
        { key: 'candidate', label: 'Candidate', type: 'text' },
        { key: 'job', label: 'Job', type: 'text' },
        { key: 'department', label: 'Department', type: 'text' },
        { key: 'source', label: 'Source', type: 'text' },
        { key: 'applied', label: 'Applied', type: 'date' },
        { key: 'joined', label: 'Joined', type: 'date' },
        { key: 'days', label: 'Days to hire', type: 'number' },
      ],
      rows: data,
      summary: [
        { label: 'People hired', value: data.length },
        { label: 'Average days', value: round(average(days), 1) },
        { label: 'Fastest', value: days.length ? Math.min(...days) : '—' },
        { label: 'Slowest', value: days.length ? Math.max(...days) : '—' },
      ],
      chart: {
        type: 'bar',
        label: 'Average days to hire by department',
        data: [...perDepartment].map(([label, list]) => ({ label, value: round(average(list), 1) })).sort((a, b) => b.value - a.value),
      },
      notes: [
        `Candidates who applied from ${period.from} to ${period.to} and have joined.`,
        'The joining date is the hired employee\'s, or the date the candidate was last updated when they are not linked to one.',
      ],
    });
  },
};

/* --------------------------- onboarding completion -------------------------- */

const onboardingCompletion = {
  id: 'onboarding-completion',
  title: 'Onboarding completion',
  description: 'How far each new hire is through onboarding, and what is overdue.',
  category: 'talent',
  filters: PEOPLE_FILTERS,

  run({ state, filters, asOf }) {
    const period = periodOf(filters, asOf, 12);
    const people = scopePeople(state, filters, { ignoreStatus: true });
    const personById = new Map(people.map((person) => [person.id, person]));
    const departments = nameMap(state.departments);

    const data = rows(state.onboarding)
      .filter((item) => personById.has(item.employeeId) && item.startDate >= period.from && item.startDate <= period.to)
      .sort((a, b) => b.startDate.localeCompare(a.startDate) || a.id.localeCompare(b.id))
      .map((item) => ({
        employee: personById.get(item.employeeId).fullName,
        department: departments.get(personById.get(item.employeeId).departmentId) || null,
        startDate: item.startDate,
        status: item.status,
        completion: item.completionPercent,
        tasks: item.taskCount,
        completed: item.completedTaskCount,
        overdue: item.overdueTaskCount,
        template: item.template || null,
      }));

    const byStatus = new Map();
    for (const row of data) byStatus.set(row.status, (byStatus.get(row.status) || 0) + 1);

    return result({
      columns: [
        { key: 'employee', label: 'Employee', type: 'text' },
        { key: 'department', label: 'Department', type: 'text' },
        { key: 'startDate', label: 'Started', type: 'date' },
        { key: 'status', label: 'Status', type: 'text' },
        { key: 'completion', label: 'Complete', type: 'percent' },
        { key: 'tasks', label: 'Tasks', type: 'number' },
        { key: 'completed', label: 'Done', type: 'number' },
        { key: 'overdue', label: 'Overdue', type: 'number' },
        { key: 'template', label: 'Plan', type: 'text' },
      ],
      rows: data,
      summary: [
        { label: 'Onboardings', value: data.length },
        { label: 'Average completion', value: `${round(average(data.map((row) => row.completion || 0)), 1)}%` },
        { label: 'Finished', value: data.filter((row) => row.status === 'completed').length },
        { label: 'With overdue tasks', value: data.filter((row) => row.overdue > 0).length },
      ],
      chart: { type: 'donut', label: 'Onboardings by status', data: [...byStatus].map(([label, value]) => ({ label, value })) },
      notes: [`Onboardings that started from ${period.from} to ${period.to}.`],
    });
  },
};

/* ---------------------------- training completion --------------------------- */

const trainingCompletion = {
  id: 'training-completion',
  title: 'Training completion',
  description: 'For each program: who was assigned, who finished, scores and ratings.',
  category: 'talent',
  filters: PEOPLE_FILTERS,

  run({ state, filters, asOf }) {
    const period = periodOf(filters, asOf, 12);
    const people = scopePeople(state, filters, { ignoreStatus: true });
    const ids = new Set(people.map((person) => person.id));
    const titles = nameMap(state.trainings, 'title');

    const enrollments = rows(state.trainingEnrollments).filter(
      (item) => ids.has(item.employeeId) && day(item.assignedAt) >= period.from && day(item.assignedAt) <= period.to,
    );

    const groups = new Map();
    for (const item of enrollments) groups.set(item.trainingId, [...(groups.get(item.trainingId) || []), item]);

    const data = [...groups]
      .map(([trainingId, list]) => {
        const done = list.filter((item) => item.status === 'completed');
        const dropped = list.filter((item) => item.status === 'dropped').length;
        const scores = done.map((item) => item.score).filter((value) => typeof value === 'number');
        const ratings = done.map((item) => item.rating).filter((value) => typeof value === 'number');
        return {
          training: titles.get(trainingId) || trainingId,
          enrolled: list.length,
          completed: done.length,
          inProgress: list.filter((item) => item.status === 'in-progress').length,
          dropped,
          completionRate: percent(done.length, list.length - dropped),
          averageScore: scores.length ? round(average(scores), 1) : null,
          averageRating: ratings.length ? round(average(ratings), 1) : null,
        };
      })
      .sort((a, b) => b.enrolled - a.enrolled || a.training.localeCompare(b.training));

    const completed = data.reduce((sum, row) => sum + row.completed, 0);
    const dropped = data.reduce((sum, row) => sum + row.dropped, 0);
    return result({
      columns: [
        { key: 'training', label: 'Program', type: 'text' },
        { key: 'enrolled', label: 'Assigned', type: 'number' },
        { key: 'completed', label: 'Completed', type: 'number' },
        { key: 'inProgress', label: 'In progress', type: 'number' },
        { key: 'dropped', label: 'Dropped', type: 'number' },
        { key: 'completionRate', label: 'Completion rate', type: 'percent' },
        { key: 'averageScore', label: 'Average score', type: 'number' },
        { key: 'averageRating', label: 'Average rating', type: 'number' },
      ],
      rows: data,
      summary: [
        { label: 'Assignments', value: enrollments.length },
        { label: 'Completed', value: completed },
        { label: 'Completion rate', value: `${percent(completed, enrollments.length - dropped)}%` },
        { label: 'Dropped', value: dropped },
      ],
      chart: { type: 'bar', label: 'Completion rate by program (%)', data: data.slice(0, 10).map((row) => ({ label: row.training, value: row.completionRate })) },
      notes: [`Programs assigned from ${period.from} to ${period.to}.`, 'Completion rate leaves out people who dropped out.'],
    });
  },
};

/* --------------------------- performance ratings --------------------------- */

const performanceRating = {
  id: 'performance-rating',
  title: 'Performance ratings',
  description: 'How completed reviews were rated, by department.',
  category: 'talent',
  filters: PEOPLE_FILTERS,

  run({ state, filters, asOf }) {
    const period = periodOf(filters, asOf, 24);
    const people = scopePeople(state, filters, { ignoreStatus: true });
    const personById = new Map(people.map((person) => [person.id, person]));
    const departments = nameMap(state.departments);
    const cycles = new Map(rows(state.performanceCycles).map((cycle) => [cycle.id, cycle]));

    const reviews = rows(state.performanceReviews).filter((review) => personById.has(review.employeeId));
    const dateOf = (review) => (review.ratedAt ? day(review.ratedAt) : cycles.get(review.cycleId)?.periodEnd || null);
    const rated = reviews.filter(
      (review) => typeof review.rating === 'number' && dateOf(review) && dateOf(review) >= period.from && dateOf(review) <= period.to,
    );
    const pending = reviews.filter((review) => review.status !== 'completed').length;

    const groups = new Map();
    for (const review of rated) {
      const name = departments.get(personById.get(review.employeeId).departmentId) || 'No department';
      groups.set(name, [...(groups.get(name) || []), review.rating]);
    }
    const count = (list, value) => list.filter((rating) => rating === value).length;

    const data = [...groups]
      .map(([department, list]) => ({
        department,
        rated: list.length,
        averageRating: round(average(list), 2),
        rating1: count(list, 1),
        rating2: count(list, 2),
        rating3: count(list, 3),
        rating4: count(list, 4),
        rating5: count(list, 5),
        high: percent(list.filter((rating) => rating >= 4).length, list.length),
      }))
      .sort((a, b) => a.department.localeCompare(b.department));

    const all = rated.map((review) => review.rating);
    return result({
      columns: [
        { key: 'department', label: 'Department', type: 'text' },
        { key: 'rated', label: 'Rated', type: 'number' },
        { key: 'averageRating', label: 'Average rating', type: 'number' },
        { key: 'rating1', label: '1', type: 'number' },
        { key: 'rating2', label: '2', type: 'number' },
        { key: 'rating3', label: '3', type: 'number' },
        { key: 'rating4', label: '4', type: 'number' },
        { key: 'rating5', label: '5', type: 'number' },
        { key: 'high', label: 'Rated 4 or 5', type: 'percent' },
      ],
      rows: data,
      summary: [
        { label: 'Reviews rated', value: all.length },
        { label: 'Average rating', value: round(average(all), 2) },
        { label: 'Rated 4 or 5', value: `${percent(all.filter((rating) => rating >= 4).length, all.length)}%` },
        { label: 'Reviews not yet completed', value: pending },
      ],
      chart: { type: 'bar', label: 'Reviews by rating', data: [1, 2, 3, 4, 5].map((value) => ({ label: String(value), value: count(all, value) })) },
      notes: [
        `Reviews rated from ${period.from} to ${period.to}. Every rating was set by HR; nothing here is scored automatically.`,
        'Ratings run from 1 (lowest) to 5 (highest). Reviews without a rating are not counted as rated.',
      ],
    });
  },
};

module.exports = [recruitmentFunnel, timeToHire, onboardingCompletion, trainingCompletion, performanceRating];
