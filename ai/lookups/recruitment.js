/**
 * Lookups for hiring: where the candidates are in the pipeline, who applied for what, and which
 * interviews are coming. Reads only; selecting or rejecting a candidate is HR's, on the page.
 */

const { B, label, looked, period, plural, sentenceAnswer, short, shortYear, tableAnswer } = require('./kit');

const STAGES = [
  'new',
  'screened',
  'shortlisted',
  'interview-scheduled',
  'interview-completed',
  'selected',
  'offer-sent',
  'offer-accepted',
  'joined',
  'rejected',
];

/** Words HR uses for a stage, longest phrase first. */
const STAGE_WORDS = [
  [/\binterview(s)? (is |are )?scheduled\b/i, 'interview-scheduled'],
  [/\binterview(s)? (is |are )?(done|completed)\b|\binterviewed\b/i, 'interview-completed'],
  [/\boffers? (is |are )?(pending|out|sent|outstanding)\b|\bpending offers?\b|\boffer sent\b/i, 'offer-sent'],
  [/\boffers? (is |are )?accepted\b|\baccepted (the )?offers?\b/i, 'offer-accepted'],
  [/\bshortlisted\b/i, 'shortlisted'],
  [/\bscreened\b/i, 'screened'],
  [/\bselected\b/i, 'selected'],
  [/\brejected\b/i, 'rejected'],
  [/\bjoined\b|\bhired\b/i, 'joined'],
  [/\bnew (candidates?|applicants?|applications?)\b/i, 'new'],
];

const jobTitle = (db, id) => {
  const job = db.byId('jobs', id);
  return job ? job.title : '—';
};

module.exports = [
  {
    // "how many candidates are in each stage", "pipeline summary"
    key: 'pipeline-stages',
    patterns: [
      /\b(candidates?|applicants?|pipeline)\b.{0,40}\b(each|per|by|every)\b.{0,10}\bstage\b/i,
      /\bstage\b.{0,20}\b(counts?|breakdown|split)\b/i,
      /\b(pipeline|funnel)\b.{0,15}\b(summary|overview|status|breakdown)\b/i,
    ],
    run({ db }) {
      const candidates = db.get('candidates');
      const counts = STAGES.map((stage) => ({ stage, count: candidates.filter((item) => item.stage === stage).length }));
      const live = candidates.filter((item) => !['rejected', 'joined'].includes(item.stage)).length;
      return tableAnswer({
        text: `${plural(candidates.length, 'candidate')} on file, ${live} still in the pipeline.`,
        title: 'Candidates by stage',
        columns: [{ label: 'Stage' }, { label: 'Candidates', align: 'right' }],
        rows: counts.map((item) => ({ cells: [label(item.stage), item.count], ref: B.ref.page('candidates', { stage: item.stage }) })),
        chart: { title: 'Candidates by stage', kind: 'bar', unit: 'candidates', data: counts.filter((item) => item.count).map((item) => ({ label: label(item.stage), value: item.count })) },
        ref: B.ref.page('candidates'),
        linkLabel: 'Open Candidates',
        sources: [looked('candidates', `${candidates.length} candidates`)],
        data: { total: candidates.length, live },
      });
    },
  },

  {
    // "candidates for <job>", "list shortlisted candidates", "how many offers are pending"
    key: 'candidate-list',
    patterns: [/\b(candidates?|applicants?|applications?|offers?)\b/i],
    run({ db, message, now }) {
      const lower = message.toLowerCase();
      const stage = (STAGE_WORDS.find(([pattern]) => pattern.test(message)) || [])[1];
      const job = db
        .get('jobs')
        .filter((item) => lower.includes(item.title.toLowerCase()))
        .sort((a, b) => b.title.length - a.title.length)[0];
      const source = db
        .get('candidates')
        .map((item) => item.source)
        .filter((value, index, all) => value && all.indexOf(value) === index)
        .find((value) => lower.includes(String(value).toLowerCase()));
      const applied = /\b(applied|applications?|new)\b.{0,25}\b(this|last|next|today|yesterday)\b/i.test(message) ? period(message, now) : null;

      if (!stage && !job && !source && !applied) return null;
      // Asking to score, screen or draft is another tool's job.
      if (/\b(score|screen|match|draft|write|email|analy[sz]e|summar)/i.test(message)) return null;

      let rows = db.get('candidates');
      const filters = [];
      let page = {};
      if (stage) {
        rows = rows.filter((item) => item.stage === stage);
        filters.push(`at ${label(stage).toLowerCase()}`);
        page = { stage };
      }
      if (job) {
        rows = rows.filter((item) => item.jobId === job.id);
        filters.push(`for ${job.title}`);
        page = { ...page, jobId: job.id };
      }
      if (source) {
        rows = rows.filter((item) => String(item.source).toLowerCase() === String(source).toLowerCase());
        filters.push(`from ${source}`);
        page = { ...page, source };
      }
      if (applied) {
        rows = rows.filter((item) => item.appliedAt && item.appliedAt.slice(0, 10) >= applied.from && item.appliedAt.slice(0, 10) <= applied.to);
        filters.push(`who applied ${applied.label}`);
      }
      rows = [...rows].sort((a, b) => String(b.appliedAt).localeCompare(String(a.appliedAt)));

      const text = rows.length ? `${plural(rows.length, 'candidate')} ${filters.join(', ')}.` : `No candidate ${filters.join(', ')}.`;
      return tableAnswer({
        text,
        title: 'Candidates',
        columns: [{ label: 'Name' }, { label: 'Job' }, { label: 'Stage' }, { label: 'Applied' }],
        rows: rows.map((item) => ({ cells: [item.fullName, jobTitle(db, item.jobId), label(item.stage), short(item.appliedAt)], ref: B.ref.candidate(item.id) })),
        ref: B.ref.page('candidates', page),
        linkLabel: 'Open Candidates',
        sources: [looked('candidates', `${db.get('candidates').length} candidates`)],
        data: { count: rows.length, filters },
      });
    },
  },

  {
    // "show candidate Lina Casper"
    key: 'candidate-lookup',
    patterns: [/\b(candidate|applicant)\b/i],
    run({ db, message }) {
      const lower = message.toLowerCase();
      const found = db.get('candidates').find((item) => lower.includes(item.fullName.toLowerCase()));
      if (!found) return null;
      if (/\b(score|screen|match|draft|write|email|analy[sz]e|summar|reject|select|hire|shortlist)/i.test(message)) return null;
      return sentenceAnswer({
        text: `${found.fullName} applied for ${jobTitle(db, found.jobId)} on ${shortYear(found.appliedAt)} and is at the ${label(found.stage).toLowerCase()} stage.`,
        ref: B.ref.candidate(found.id),
        linkLabel: `Open ${found.fullName}`,
        stats: [
          { label: 'Stage', value: label(found.stage) },
          { label: 'Job', value: jobTitle(db, found.jobId) },
          { label: 'Source', value: found.source || '—' },
          { label: 'Experience', value: `${found.experienceYears ?? '—'} years` },
        ],
        sources: [looked('candidates', found.fullName)],
        data: { candidateId: found.id },
      });
    },
  },

  {
    // "upcoming interviews this week", "interviews tomorrow"
    key: 'interviews-upcoming',
    patterns: [/\binterviews?\b/i],
    run({ db, message, now }) {
      if (/\b(draft|write|email|invit|slots?|questions?|schedule an?|book|score|feedback)\b/i.test(message)) return null;
      const range = /\b(today|tomorrow|this week|next week|last week|this month|next month|last month|next \d+|last \d+)\b/i.test(message)
        ? period(message, now)
        : { from: now.toISOString().slice(0, 10), to: new Date(now.getTime() + 14 * 86400000).toISOString().slice(0, 10), label: 'the next 14 days' };
      const rows = db
        .get('interviews')
        .filter((item) => item.scheduledAt && item.scheduledAt.slice(0, 10) >= range.from && item.scheduledAt.slice(0, 10) <= range.to)
        .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
      const text = rows.length ? `${plural(rows.length, 'interview')} ${range.label === 'the next 14 days' ? 'in' : ''} ${range.label}.`.replace('  ', ' ') : `No interviews are scheduled in ${range.label}.`;
      return tableAnswer({
        text,
        title: 'Interviews',
        columns: [{ label: 'When' }, { label: 'Candidate' }, { label: 'Job' }, { label: 'Round' }, { label: 'Mode' }],
        rows: rows.map((item) => {
          const candidate = db.byId('candidates', item.candidateId);
          return {
            cells: [`${short(item.scheduledAt)} ${item.scheduledAt.slice(11, 16)}`, candidate ? candidate.fullName : '—', jobTitle(db, item.jobId), item.roundName || `Round ${item.round}`, label(item.mode)],
            ...(candidate ? { ref: B.ref.candidate(candidate.id) } : {}),
          };
        }),
        ref: B.ref.page('candidates', { stage: 'interview-scheduled' }),
        linkLabel: 'Open Candidates',
        sources: [looked('interviews', `${db.get('interviews').length} interviews`)],
        data: { count: rows.length, from: range.from, to: range.to },
      });
    },
  },

  {
    // "which jobs have no candidates", "jobs closing soon", "closed jobs", "draft jobs"
    key: 'jobs-overview',
    patterns: [/\bjobs?\b.{0,30}\b(no candidates|without candidates|no applicants|closing|closes|expir|closed|draft|on hold|on-hold)\b/i, /\b(closed|draft|on-hold|on hold) (jobs?|vacancies|positions)\b/i],
    run({ db, message, now }) {
      const lower = message.toLowerCase();
      const today = now.toISOString().slice(0, 10);
      let rows = db.get('jobs');
      let what;
      if (/no candidates|without candidates|no applicants/.test(lower)) {
        const counts = new Map();
        for (const candidate of db.get('candidates')) counts.set(candidate.jobId, (counts.get(candidate.jobId) || 0) + 1);
        rows = rows.filter((item) => item.status === 'open' && !counts.get(item.id));
        what = 'open jobs with no candidates';
      } else if (/clos(ing|es)|expir/.test(lower)) {
        rows = rows.filter((item) => item.status === 'open' && item.closingDate && item.closingDate >= today).sort((a, b) => a.closingDate.localeCompare(b.closingDate));
        what = 'open jobs, by closing date';
      } else {
        const status = (lower.match(/\b(closed|draft|on[- ]hold)\b/) || [])[1];
        if (!status) return null;
        const wanted = status.replace(' ', '-');
        rows = rows.filter((item) => item.status === wanted);
        what = `${wanted} jobs`;
      }
      const text = rows.length ? `${plural(rows.length, 'job')}: ${what}.` : `No ${what}.`;
      return tableAnswer({
        text,
        title: 'Jobs',
        columns: [{ label: 'Job' }, { label: 'Status' }, { label: 'Openings', align: 'right' }, { label: 'Closes' }],
        rows: rows.map((item) => ({ cells: [item.title, label(item.status), item.openings, item.closingDate ? short(item.closingDate) : '—'], ref: B.ref.job(item.id) })),
        ref: B.ref.page('jobs'),
        linkLabel: 'Open Recruitment',
        sources: [looked('jobs', `${db.get('jobs').length} jobs`)],
        data: { count: rows.length },
      });
    },
  },
];
