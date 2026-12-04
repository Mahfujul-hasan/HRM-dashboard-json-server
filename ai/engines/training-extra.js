/**
 * Learning paths, training feedback summaries and internal mobility (requirements §5.11).
 *
 * Like every engine these only read. Each result is a draft for HR: a learning path is an order
 * to discuss with the employee and manager, a feedback summary describes what participants wrote,
 * and the internal candidates are people to talk to — nobody is moved, enrolled or chosen by it.
 */

const {
  addDays,
  average,
  bullets,
  compose,
  confidenceFrom,
  matchSkills,
  money,
  percent,
  round,
  sentimentOf,
  source,
  themesOf,
  ymd,
} = require('../helpers');

const LEFT_STATUSES = new Set(['resigned', 'terminated', 'retired']);

function need(db, collection, id, message) {
  const record = id ? db.byId(collection, id) : null;
  if (!record) throw Object.assign(new Error(message), { status: 400 });
  return record;
}

/** Skills a person has recorded, plus those from programs they completed. */
function ownedSkills(db, employee) {
  const trainings = db.get('trainings');
  const completed = db
    .get('trainingEnrollments')
    .filter((item) => item.employeeId === employee.id && item.status === 'completed');
  const trained = completed.flatMap((item) => {
    const training = trainings.find((entry) => entry.id === item.trainingId);
    return training ? training.skillsCovered : [];
  });
  return [...new Set([...(employee.skills || []), ...trained])];
}

module.exports = [
  {
    id: 'learning-path',
    module: 'training',
    label: 'Learning Path',
    purpose: 'Orders training into a path towards a role',
    input: {
      employeeId: 'string (required)',
      targetDesignationId: 'string — plan towards another role instead of the current one (optional)',
    },
    prompt: (input) => `Build a learning path for employee ${input.employeeId}`,

    run({ input, db, now }) {
      const employee = need(db, 'employees', input.employeeId, 'employeeId is required and must exist');
      const current = db.byId('designations', employee.designationId);
      const target = input.targetDesignationId ? db.byId('designations', input.targetDesignationId) : current;
      if (!target) throw Object.assign(new Error('No designation to plan towards'), { status: 404 });

      const owned = ownedSkills(db, employee);
      const { missing } = matchSkills(target.requiredSkills, owned);
      const taken = new Set(
        db
          .get('trainingEnrollments')
          .filter((item) => item.employeeId === employee.id && item.status !== 'dropped')
          .map((item) => item.trainingId),
      );

      const today = ymd(now);
      const in30 = ymd(addDays(now, 30));
      const in90 = ymd(addDays(now, 90));

      const candidates = db
        .get('trainings')
        .filter((training) => training.status !== 'cancelled' && training.status !== 'completed')
        .filter((training) => !taken.has(training.id))
        .map((training) => ({
          training,
          closes: training.skillsCovered.filter((skill) =>
            missing.some((gap) => gap.toLowerCase() === skill.toLowerCase()),
          ),
        }))
        .filter((item) => item.closes.length > 0 || item.training.mandatory)
        // Mandatory first, then the most gaps closed, then the soonest.
        .sort(
          (a, b) =>
            Number(b.training.mandatory) - Number(a.training.mandatory) ||
            b.closes.length - a.closes.length ||
            a.training.startDate.localeCompare(b.training.startDate),
        );

      const phaseOf = (training) => {
        if (training.status === 'in-progress' || training.startDate <= in30) return 'Now (next 30 days)';
        if (training.startDate <= in90) return 'Next (30 to 90 days)';
        return 'Later (after 90 days)';
      };
      const phaseNames = ['Now (next 30 days)', 'Next (30 to 90 days)', 'Later (after 90 days)'];
      const phases = phaseNames
        .map((name) => ({
          name,
          items: candidates
            .filter((item) => phaseOf(item.training) === name)
            .map((item) => ({
              trainingId: item.training.id,
              title: item.training.title,
              closes: item.closes,
              mandatory: item.training.mandatory,
              startDate: item.training.startDate,
              hours: item.training.durationHours,
              cost: item.training.cost,
            })),
        }))
        .filter((phase) => phase.items.length > 0);

      const covered = new Set(candidates.flatMap((item) => item.closes.map((skill) => skill.toLowerCase())));
      const uncovered = missing.filter((skill) => !covered.has(skill.toLowerCase()));
      const all = phases.flatMap((phase) => phase.items);
      const totalHours = all.reduce((sum, item) => sum + item.hours, 0);
      const totalCost = all.reduce((sum, item) => sum + item.cost, 0);

      return {
        output: compose([
          `Learning path — ${employee.fullName} towards ${target.title}${input.targetDesignationId ? ' (target role)' : ''}`,
          missing.length ? `Skills to build: ${missing.join(', ')}.` : 'No open skill gaps against this role.',
          ...phases.map(
            (phase) =>
              `${phase.name}\n${bullets(
                phase.items.map(
                  (item) =>
                    `${item.title} — ${item.hours}h, starts ${item.startDate}${item.closes.length ? `, closes ${item.closes.join(', ')}` : ''}${item.mandatory ? ', mandatory' : ''}`,
                ),
              )}`,
          ),
          all.length
            ? `Total: ${all.length} program(s), ${totalHours} hours, ${money(totalCost)}.`
            : 'No scheduled program covers the open gaps yet.',
          uncovered.length ? `No program covers: ${uncovered.join(', ')}. Consider adding one.` : null,
          'This is an order to discuss with the employee and their manager. It does not know their workload, interests or budget approval, and nothing is enrolled by it.',
        ]),
        sources: [
          source('employee', employee.id, employee.fullName),
          source('dataset', target.id, `Designation: ${target.title}`),
          ...all.slice(0, 3).map((item) => source('dataset', item.trainingId, `Training: ${item.title}`)),
        ],
        confidence: confidenceFrom({ evidence: all.length * 2 + missing.length, max: 0.66 }),
        limitation:
          'Built from skill names and program dates only. A skill the employee holds but never recorded shows as a gap, and the order does not reflect prerequisites between programs.',
        data: { missing, uncovered, phases, totalHours, totalCost, targetDesignationId: target.id, asOf: today },
      };
    },
  },

  {
    id: 'training-feedback-summary',
    module: 'training',
    label: 'Training Feedback Summary',
    purpose: 'Summarises participant feedback and completion for a program',
    input: {
      trainingId: 'string — one program; leave out to summarise every program (optional)',
      departmentId: 'string — limit the programs to one department (optional)',
    },
    prompt: (input) =>
      input.trainingId ? `Summarise feedback for training ${input.trainingId}` : 'Summarise training feedback',

    run({ input, db }) {
      let trainings = db.get('trainings');
      let subject = 'all programs';
      if (input.trainingId) {
        const training = need(db, 'trainings', input.trainingId, 'trainingId must exist');
        trainings = [training];
        subject = training.title;
      } else if (input.departmentId) {
        trainings = trainings.filter(
          (training) => training.departmentIds.length === 0 || training.departmentIds.includes(input.departmentId),
        );
        const department = db.byId('departments', input.departmentId);
        subject = department ? `programs open to ${department.name}` : 'the chosen programs';
      }

      const ids = new Set(trainings.map((training) => training.id));
      const enrollments = db.get('trainingEnrollments').filter((item) => ids.has(item.trainingId));
      if (!enrollments.length) {
        throw Object.assign(new Error('No enrolments to summarise'), { status: 404 });
      }

      const active = enrollments.filter((item) => item.status !== 'dropped');
      const completed = enrollments.filter((item) => item.status === 'completed');
      const dropped = enrollments.filter((item) => item.status === 'dropped');
      const ratings = enrollments.map((item) => item.rating).filter((rating) => rating !== null);
      const feedback = enrollments.map((item) => item.feedback).filter(Boolean);

      const themeCounts = new Map();
      for (const text of feedback) {
        for (const theme of themesOf(text)) themeCounts.set(theme, (themeCounts.get(theme) || 0) + 1);
      }
      const themes = [...themeCounts.entries()].sort((a, b) => b[1] - a[1]).map(([theme, count]) => ({ theme, count }));
      const sentiments = feedback.map((text) => sentimentOf(text).label);
      const count = (label) => sentiments.filter((item) => item === label).length;

      const completionRate = percent(completed.length, active.length);
      const averageRating = ratings.length ? round(average(ratings), 1) : null;
      const averageAttendance = active.length ? round(average(active.map((item) => item.attendancePercent)), 0) : null;
      const withoutCertificate = completed.filter((item) => !item.certificateUrl).length;

      return {
        output: compose([
          `Training feedback summary — ${subject}`,
          bullets([
            `${enrollments.length} enrolment(s): ${completed.length} completed, ${dropped.length} dropped, ${active.length - completed.length} still open.`,
            `Completion rate ${completionRate}% of those who stayed.`,
            averageAttendance === null ? null : `Average attendance ${averageAttendance}%.`,
            averageRating === null ? 'No participant ratings recorded.' : `Average rating ${averageRating} out of 5 from ${ratings.length} response(s).`,
            withoutCertificate ? `${withoutCertificate} completed enrolment(s) have no certificate on file.` : null,
          ]),
          feedback.length
            ? `What participants wrote (${feedback.length} comment(s): ${count('positive')} positive, ${count('negative')} negative, ${count('neutral')} neutral)\n${bullets(
                themes.length
                  ? themes.slice(0, 5).map((item) => `${item.theme} — mentioned ${item.count} time(s)`)
                  : ['No recurring theme stands out.'],
              )}`
            : 'No written feedback recorded.',
          dropped.length && percent(dropped.length, enrollments.length) >= 20
            ? `${percent(dropped.length, enrollments.length)}% dropped out, which is worth asking about.`
            : null,
          'Themes come from keyword matching and the sentiment labels from a short word list; read the comments themselves before acting.',
        ]),
        sources: [
          ...trainings.slice(0, 3).map((training) => source('dataset', training.id, `Training: ${training.title}`)),
          source('dataset', 'trainingEnrollments', `${enrollments.length} enrolment record(s)`),
        ],
        confidence: confidenceFrom({ evidence: feedback.length + ratings.length, max: 0.65 }),
        limitation:
          'Keyword themes and a simple word-list sentiment over a small number of comments. People who dropped out rarely leave feedback, so it leans towards those who finished.',
        data: {
          enrolments: enrollments.length,
          completionRate,
          averageRating,
          averageAttendance,
          dropped: dropped.length,
          withoutCertificate,
          themes: themes.map((item) => item.theme),
          themeCounts: themes,
          sentiment: { positive: count('positive'), negative: count('negative'), neutral: count('neutral') },
        },
      };
    },
  },

  {
    id: 'internal-mobility',
    module: 'training',
    label: 'Internal Mobility',
    purpose: 'Suggests internal people to talk to about a future role',
    input: {
      designationId: 'string (required) — the role to fill',
      limit: 'number — how many to suggest, default 5',
    },
    prompt: (input) => `Suggest internal candidates for designation ${input.designationId}`,

    run({ input, db }) {
      const role = need(db, 'designations', input.designationId, 'designationId is required and must exist');
      const limit = Number(input.limit || 5);
      const required = role.requiredSkills || [];

      const latestRating = (employeeId) =>
        db
          .get('performanceReviews')
          .filter((item) => item.employeeId === employeeId && item.status === 'completed' && item.rating !== null)
          .sort((a, b) => String(b.ratedAt).localeCompare(String(a.ratedAt)))[0];

      const ranked = db
        .get('employees')
        .filter((employee) => !LEFT_STATUSES.has(employee.status) && employee.designationId !== role.id)
        .map((employee) => {
          const { matched, missing } = matchSkills(required, ownedSkills(db, employee));
          const rating = latestRating(employee.id);
          const experienceShort = Math.max(0, (role.minExperienceYears || 0) - (employee.experienceYears || 0));
          const coverage = percent(matched.length, required.length || 1);
          // Skills carry the most weight; a recent strong review and enough experience nudge it.
          const score = coverage + (rating ? (rating.rating - 3) * 5 : 0) - experienceShort * 3;
          return { employee, matched, missing, rating, experienceShort, coverage, score };
        })
        .filter((item) => item.matched.length > 0)
        .sort((a, b) => b.score - a.score || a.employee.fullName.localeCompare(b.employee.fullName))
        .slice(0, limit);

      const lines = ranked.map((item) => {
        const current = db.byId('designations', item.employee.designationId);
        return `${item.employee.fullName}${current ? ` (${current.title})` : ''} — ${item.coverage}% of required skills${
          item.missing.length ? `, missing ${item.missing.join(', ')}` : ''
        }${item.rating ? `, last rating ${item.rating.rating}/5` : ', no rated review'}${
          item.experienceShort ? `, ${item.experienceShort} year(s) short on experience` : ''
        }`;
      });

      return {
        output: compose([
          `Internal candidates to talk to — ${role.title}`,
          required.length ? `The role asks for: ${required.join(', ')}.` : 'This role lists no required skills, so nothing can be matched.',
          ranked.length ? `People to consider\n${bullets(lines)}` : 'No current employee has any of the required skills on record.',
          'This is a starting list from recorded skills and ratings. It does not know who wants to move, their manager’s view or their current workload, and nobody is selected by it — HR and the hiring manager decide who to approach.',
        ]),
        sources: [
          source('dataset', role.id, `Designation: ${role.title}`),
          ...ranked.slice(0, 3).map((item) => source('employee', item.employee.id, item.employee.fullName)),
        ],
        confidence: confidenceFrom({ evidence: ranked.length + required.length, max: 0.62 }),
        limitation:
          'Skill names are matched exactly and only what is recorded counts. It cannot judge potential, interest or fit.',
        data: {
          designationId: role.id,
          selectionAllowed: false,
          candidates: ranked.map((item) => ({
            employeeId: item.employee.id,
            name: item.employee.fullName,
            coverage: item.coverage,
            matched: item.matched,
            missing: item.missing,
            lastRating: item.rating ? item.rating.rating : null,
            experienceShort: item.experienceShort,
          })),
        },
      };
    },
  },
];
