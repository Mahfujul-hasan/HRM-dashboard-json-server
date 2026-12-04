/**
 * Lookups for performance and training: where the review cycle stands, who has not finished,
 * which goals are behind, who is on which course. Ratings are shown only as an average for a group:
 * the assistant never gives or suggests a rating for a person.
 */

const { B, departmentName, label, looked, nameOf, plural, sentenceAnswer, short, shortYear, tableAnswer, ymd } = require('./kit');

const average = (values) => (values.length ? Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 100) / 100 : null);

module.exports = [
  {
    // "show the current appraisal cycle", "review cycles"
    key: 'appraisal-cycles',
    patterns: [/\b(appraisal|review|performance) cycles?\b/i, /\bcurrent (appraisal|review|cycle)\b/i],
    run({ db }) {
      const cycles = [...db.get('performanceCycles')].sort((a, b) => b.periodStart.localeCompare(a.periodStart));
      const reviews = db.get('performanceReviews');
      const progress = (cycle) => {
        const mine = reviews.filter((item) => item.cycleId === cycle.id);
        const done = mine.filter((item) => item.status === 'completed').length;
        return { total: mine.length, done };
      };
      const active = cycles.find((item) => item.status === 'active');
      const lead = active
        ? `${active.name} is the active cycle: ${progress(active).done} of ${progress(active).total} reviews are complete, and reviews are due by ${shortYear(active.reviewDeadline)}.`
        : 'No appraisal cycle is active right now.';
      return tableAnswer({
        text: lead,
        title: 'Appraisal cycles',
        columns: [{ label: 'Cycle' }, { label: 'Status' }, { label: 'Period' }, { label: 'Deadline' }, { label: 'Reviews done', align: 'right' }],
        rows: cycles.map((item) => {
          const { done, total } = progress(item);
          return { cells: [item.name, label(item.status), `${short(item.periodStart)} – ${shortYear(item.periodEnd)}`, short(item.reviewDeadline), `${done}/${total}`] };
        }),
        ref: B.ref.page('performance'),
        linkLabel: 'Open Performance',
        sources: [looked('performanceCycles', `${cycles.length} cycles`)],
        data: { cycles: cycles.length, activeCycleId: active ? active.id : null },
      });
    },
  },

  {
    // "who has not completed their review", "reviews still pending"
    key: 'reviews-pending',
    patterns: [/\b(not|yet to|haven['’]?t|hasn['’]?t|incomplete|unfinished|outstanding|overdue|pending)\b.{0,30}\b(reviews?|appraisals?)\b/i, /\b(reviews?|appraisals?)\b.{0,20}\b(pending|outstanding|overdue|incomplete|not (done|completed|finished))\b/i],
    run({ db, now }) {
      const today = ymd(now);
      const active = db.get('performanceCycles').find((item) => item.status === 'active');
      if (!active) {
        return sentenceAnswer({
          text: 'No appraisal cycle is active, so no review is pending.',
          ref: B.ref.page('performance'),
          linkLabel: 'Open Performance',
          sources: [looked('performanceCycles', 'cycles')],
          data: { count: 0 },
        });
      }
      const rows = db.get('performanceReviews').filter((item) => item.cycleId === active.id && item.status !== 'completed');
      const late = active.reviewDeadline < today;
      return tableAnswer({
        text: `${plural(rows.length, 'review')} in ${active.name} ${rows.length === 1 ? 'is' : 'are'} not complete${late ? `, and the deadline (${shortYear(active.reviewDeadline)}) has passed` : `; they are due by ${shortYear(active.reviewDeadline)}`}.`,
        title: `Reviews not complete in ${active.name}`,
        columns: [{ label: 'Employee' }, { label: 'Department' }, { label: 'Status' }],
        rows: rows.map((item) => {
          const employee = db.byId('employees', item.employeeId);
          return { cells: [nameOf(db, item.employeeId), employee ? departmentName(db, employee.departmentId) : '—', label(item.status)], ref: B.ref.performanceReview(item.id) };
        }),
        ref: B.ref.page('performance', { status: 'pending' }),
        linkLabel: 'Open Performance',
        sources: [looked('performanceReviews', `${rows.length} open reviews in ${active.name}`)],
        data: { count: rows.length, cycleId: active.id },
      });
    },
  },

  {
    // "show goals that are behind", "which goals are overdue"
    key: 'goals-behind',
    patterns: [/\bgoals?\b.{0,30}\b(behind|late|overdue|off track|at risk|slipping|missed)\b/i, /\b(behind|overdue|late)\b.{0,15}\bgoals?\b/i],
    run({ db, now }) {
      const today = ymd(now);
      const rows = db
        .get('goals')
        .filter((item) => item.status === 'in-progress' && item.dueDate && item.dueDate < today)
        .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
      return tableAnswer({
        text: rows.length ? `${plural(rows.length, 'goal')} still in progress ${rows.length === 1 ? 'is' : 'are'} past the due date.` : 'No in-progress goal is past its due date.',
        title: 'Goals past due',
        columns: [{ label: 'Employee' }, { label: 'Goal' }, { label: 'Due' }, { label: 'Progress', align: 'right' }],
        rows: rows.map((item) => ({ cells: [nameOf(db, item.employeeId), item.title, short(item.dueDate), `${item.progress}%`], ref: B.ref.employee(item.employeeId) })),
        ref: B.ref.page('performance'),
        linkLabel: 'Open Performance',
        sources: [looked('goals', `${db.get('goals').length} goals`)],
        data: { count: rows.length },
      });
    },
  },

  {
    // "average rating by department": a group average, never a person's rating
    key: 'rating-by-department',
    patterns: [/\b(average|avg|mean)\b.{0,20}\bratings?\b/i, /\bratings?\b.{0,20}\b(by|per|across)\b.{0,10}\b(department|team)\b/i],
    run({ db }) {
      const rated = db.get('performanceReviews').filter((item) => item.status === 'completed' && typeof item.rating === 'number');
      if (!rated.length) {
        return sentenceAnswer({
          text: 'No completed review has a rating yet.',
          ref: B.ref.page('performance'),
          linkLabel: 'Open Performance',
          sources: [looked('performanceReviews', 'completed reviews')],
          data: { count: 0 },
        });
      }
      const groups = new Map();
      for (const item of rated) {
        const employee = db.byId('employees', item.employeeId);
        if (!employee) continue;
        const list = groups.get(employee.departmentId) || [];
        list.push(item.rating);
        groups.set(employee.departmentId, list);
      }
      const rows = [...groups.entries()]
        .filter(([, values]) => values.length >= 3)
        .map(([id, values]) => ({ id, avg: average(values), n: values.length }))
        .sort((a, b) => b.avg - a.avg);
      return tableAnswer({
        text: `Across ${rated.length} completed reviews the average rating is ${average(rated.map((item) => item.rating))}. Departments with fewer than 3 rated reviews are left out, so no one person's rating can be read from an average.`,
        title: 'Average rating by department',
        columns: [{ label: 'Department' }, { label: 'Average', align: 'right' }, { label: 'Reviews', align: 'right' }],
        rows: rows.map((item) => ({ cells: [departmentName(db, item.id), item.avg, item.n] })),
        chart: rows.length ? { title: 'Average rating', kind: 'bar', unit: 'rating', data: rows.slice(0, 12).map((item) => ({ label: departmentName(db, item.id), value: item.avg })) } : undefined,
        ref: B.ref.page('performance'),
        linkLabel: 'Open Performance',
        sources: [looked('performanceReviews', `${rated.length} rated reviews`)],
        data: { count: rated.length },
      });
    },
  },

  {
    // "show upcoming trainings", "trainings this month"
    key: 'trainings-upcoming',
    patterns: [/\btrainings?\b.{0,30}\b(upcoming|scheduled|next|coming|this month|next month|planned)\b/i, /\b(upcoming|scheduled|planned|next)\b.{0,15}\b(trainings?|courses?|programs?)\b/i, /\b(show|list|which)\b.{0,15}\b(trainings?|courses?)\b/i],
    run({ db, now }) {
      const today = ymd(now);
      const upcoming = db.get('trainings').filter((item) => item.startDate >= today && item.status !== 'cancelled').sort((a, b) => a.startDate.localeCompare(b.startDate));
      const enrolled = (id) => db.get('trainingEnrollments').filter((item) => item.trainingId === id && item.status !== 'dropped').length;
      if (!upcoming.length) {
        const recent = [...db.get('trainings')].sort((a, b) => b.startDate.localeCompare(a.startDate)).slice(0, 8);
        return tableAnswer({
          text: `No training is scheduled to start from today on. Here are the ${recent.length} most recent programs.`,
          title: 'Most recent training programs',
          columns: [{ label: 'Program' }, { label: 'Started' }, { label: 'Status' }, { label: 'Enrolled', align: 'right' }],
          rows: recent.map((item) => ({ cells: [item.title, short(item.startDate), label(item.status), `${enrolled(item.id)}/${item.capacity}`], ref: B.ref.training(item.id) })),
          ref: B.ref.page('training'),
          linkLabel: 'Open Training',
          sources: [looked('trainings', `${db.get('trainings').length} programs`)],
          data: { count: 0 },
        });
      }
      return tableAnswer({
        text: `${plural(upcoming.length, 'training program')} start from today on.`,
        title: 'Upcoming training',
        columns: [{ label: 'Program' }, { label: 'Starts' }, { label: 'Mode' }, { label: 'Enrolled', align: 'right' }],
        rows: upcoming.map((item) => ({ cells: [item.title, short(item.startDate), label(item.mode), `${enrolled(item.id)}/${item.capacity}`], ref: B.ref.training(item.id) })),
        ref: B.ref.page('training'),
        linkLabel: 'Open Training',
        sources: [looked('trainings', `${db.get('trainings').length} programs`)],
        data: { count: upcoming.length },
      });
    },
  },

  {
    // "who is enrolled in <program>", "enrollment for <program>"
    key: 'training-enrollment',
    patterns: [/\b(enrol+(ed|ment|ments)?|attendees?|participants?|signed up|registered)\b/i],
    run({ db, message }) {
      const lower = message.toLowerCase();
      const training = db
        .get('trainings')
        .filter((item) => lower.includes(item.title.toLowerCase()))
        .sort((a, b) => b.title.length - a.title.length)[0];
      if (!training) {
        // No program named: how the enrollments stand, program by program.
        const all = db.get('trainingEnrollments');
        const by = (status) => all.filter((item) => item.status === status).length;
        const perProgram = db
          .get('trainings')
          .map((item) => ({ item, rows: all.filter((entry) => entry.trainingId === item.id) }))
          .filter(({ rows }) => rows.length)
          .sort((a, b) => b.rows.length - a.rows.length);
        return tableAnswer({
          text: `${plural(all.length, 'enrollment')} across ${perProgram.length} programs: ${by('completed')} completed, ${by('in-progress')} in progress, ${by('dropped')} dropped.`,
          title: 'Enrollments by program',
          columns: [{ label: 'Program' }, { label: 'Enrolled', align: 'right' }, { label: 'Completed', align: 'right' }],
          rows: perProgram.map(({ item, rows }) => ({ cells: [item.title, rows.length, rows.filter((entry) => entry.status === 'completed').length], ref: B.ref.training(item.id) })),
          ref: B.ref.page('training'),
          linkLabel: 'Open Training',
          sources: [looked('trainingEnrollments', `${all.length} enrollments`)],
          data: { count: all.length },
        });
      }
      const enrollments = db.get('trainingEnrollments').filter((item) => item.trainingId === training.id);
      const count = (status) => enrollments.filter((item) => item.status === status).length;
      return tableAnswer({
        text: `${training.title}: ${enrollments.length} enrolled (${count('completed')} completed, ${count('in-progress')} in progress, ${count('dropped')} dropped), against a capacity of ${training.capacity}.`,
        title: `Enrolled in ${training.title}`,
        columns: [{ label: 'Employee' }, { label: 'Status' }, { label: 'Attendance', align: 'right' }],
        rows: enrollments.map((item) => ({ cells: [nameOf(db, item.employeeId), label(item.status), `${item.attendancePercent ?? 0}%`], ref: B.ref.employee(item.employeeId) })),
        ref: B.ref.training(training.id),
        linkLabel: `Open ${training.title}`,
        sources: [looked('trainingEnrollments', `${enrollments.length} enrollments`)],
        data: { trainingId: training.id, count: enrollments.length },
      });
    },
  },
];
