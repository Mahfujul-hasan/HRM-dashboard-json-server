/**
 * Announcement drafting and rewriting (requirements §5.13).
 *
 * One engine, two jobs: write a first draft from a topic and the facts HR gives, or rewrite text
 * HR already has to be shorter, longer, more formal or friendlier. Like every engine it only
 * reads, and anything it does not know (a date, a place, a name) is left as a visible
 * placeholder for HR instead of being invented. The result is a draft: it is never published by
 * this, and the announcement stays blocked from publishing until a person has reviewed it.
 */

const { compose, confidenceFrom, source } = require('../helpers');
const A = require('../actions');

const KINDS = ['general', 'hr-notice', 'policy', 'holiday', 'event', 'training'];
const TONES = ['neutral', 'formal', 'friendly', 'urgent'];
const LENGTHS = ['short', 'standard', 'long'];
const ADJUSTMENTS = ['shorter', 'longer', 'more-formal', 'friendlier'];

/** A detail the AI must not make up: HR fills it in before publishing. */
const PENDING = (what) => `[${what} — HR to confirm]`;

const TITLE_PREFIX = {
  general: '',
  'hr-notice': 'HR notice: ',
  policy: 'Policy update: ',
  holiday: 'Holiday notice: ',
  event: 'You are invited: ',
  training: 'Training reminder: ',
};

function greeting(tone, audienceLabel) {
  const who = audienceLabel || 'everyone';
  if (tone === 'formal') return `Dear colleagues (${who}),`;
  if (tone === 'friendly') return `Hi ${who},`;
  if (tone === 'urgent') return `Attention ${who}:`;
  return `Hello ${who},`;
}

function closing(tone) {
  if (tone === 'formal') return 'Thank you for your attention.\n\nHuman Resources';
  if (tone === 'friendly') return 'Thanks so much!\n\nYour HR team';
  if (tone === 'urgent') return 'Please act on this as soon as you can.\n\nHuman Resources';
  return 'Thank you.\n\nHuman Resources';
}

function sentences(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/** The facts the draft is built from, taken from what HR gave and what the data already holds. */
function factsFor(kind, input, db) {
  const facts = [];
  const refs = [];
  const topic = String(input.topic || '').trim();
  const details = String(input.details || '').trim();

  if (kind === 'holiday') {
    const today = new Date().toISOString().slice(0, 10);
    const upcoming = db
      .get('holidays')
      .filter((holiday) => holiday.date >= today)
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(0, 3);
    for (const holiday of upcoming) {
      facts.push(`${holiday.name} falls on ${holiday.date}.`);
      refs.push(source('dataset', holiday.id, `Holiday: ${holiday.name}`));
    }
  }
  if (kind === 'training') {
    const next = db
      .get('trainings')
      .filter((training) => training.status === 'scheduled')
      .sort((a, b) => a.startDate.localeCompare(b.startDate))[0];
    if (next && (!topic || next.title.toLowerCase().includes(topic.toLowerCase()))) {
      facts.push(`${next.title} starts on ${next.startDate} and runs ${next.durationHours} hours (${next.mode}).`);
      refs.push(source('dataset', next.id, `Training: ${next.title}`));
    }
  }
  if (details) facts.push(...sentences(details));
  return { facts, refs, topic };
}

function composeDraft({ kind, tone, length, audienceLabel, topic, facts }) {
  const subject = topic || PENDING('topic');
  const opening = {
    general: `We would like to share an update about ${subject}.`,
    'hr-notice': `This is a notice from HR about ${subject}.`,
    policy: `We have updated our policy on ${subject}.`,
    holiday: `Please note the following about ${subject}.`,
    event: `We would like to invite you to ${subject}.`,
    training: `This is a reminder about ${subject}.`,
  }[kind];

  const what = facts.length ? facts : [`${PENDING('key details')}`];
  const needsDate = kind === 'event' && !facts.some((fact) => /\d{4}|\d{1,2}[:/]/.test(fact));
  const placeholders = needsDate ? [`When and where: ${PENDING('date, time and place')}`] : [];

  const impact = {
    general: 'Please read it and share it with your team where it applies.',
    'hr-notice': 'Please read it carefully and follow the steps described.',
    policy: 'Please review the change and plan accordingly. The updated policy applies from the date stated above.',
    holiday: 'Please plan your work and any leave around these dates.',
    event: 'We hope you can join us.',
    training: 'Please make time for it, and let your manager know if there is a clash.',
  }[kind];

  const questions = `If you have questions, contact HR at ${PENDING('HR contact')}.`;

  const paragraphs = [greeting(tone, audienceLabel), opening];
  paragraphs.push(...what, ...placeholders);

  if (length === 'short') {
    return compose([paragraphs.slice(0, 3).join('\n'), closing(tone)]);
  }
  paragraphs.push(impact);
  if (length === 'long') {
    paragraphs.push(
      'Why this matters: keeping everyone informed in good time helps teams plan and avoids last-minute surprises.',
      'What happens next: we will share any further changes through this channel as soon as they are confirmed.',
    );
  }
  paragraphs.push(questions);
  return compose([paragraphs.join('\n\n'), closing(tone)]);
}

function adjust(text, change, audienceLabel) {
  const parts = sentences(text);
  switch (change) {
    case 'shorter': {
      const body = parts.slice(0, Math.max(2, Math.ceil(parts.length / 2))).join(' ');
      return compose([body, 'Thank you.']);
    }
    case 'longer':
      return compose([
        text.trim(),
        'Why this matters: keeping everyone informed in good time helps teams plan and avoids last-minute surprises.',
        `What happens next: further updates will be shared with ${audienceLabel || 'everyone'} as soon as they are confirmed.`,
      ]);
    case 'more-formal':
      return text
        .replace(/\bHi\b/g, 'Dear')
        .replace(/\bThanks so much!?/g, 'Thank you for your attention.')
        .replace(/\bHello\b/g, 'Dear colleagues,')
        .replace(/\bdon't\b/gi, 'do not')
        .replace(/\bcan't\b/gi, 'cannot')
        .replace(/\bwe'll\b/gi, 'we will')
        .replace(/!/g, '.');
    case 'friendlier':
      return text
        .replace(/\bDear colleagues[^,]*,/g, 'Hi everyone,')
        .replace(/\bHello\b/g, 'Hi')
        .replace(/\bThank you for your attention\./g, 'Thanks so much!')
        .replace(/\bPlease read it carefully and follow/g, 'Please have a read and follow');
    default:
      return text;
  }
}

module.exports = [
  {
    id: 'draft-announcement',
    module: 'announcements',
    label: 'Draft Announcement',
    purpose: 'Drafts or rewrites an announcement for HR to review',
    // A new draft comes with a proposal to save it; saving is unpublished and a person still reviews it.
    kind: 'action',
    risk: 'low',
    ui: 'confirm',
    input: {
      kind: `one of ${KINDS.join(', ')} (default general)`,
      topic: 'string — what it is about (required unless rewriting)',
      details: 'string — the facts to include, such as dates and places (optional)',
      tone: `one of ${TONES.join(', ')} (default neutral)`,
      length: `one of ${LENGTHS.join(', ')} (default standard)`,
      audienceLabel: 'string — who it is for, in words (optional)',
      existingText: 'string — text to rewrite instead of writing a new draft (optional)',
      adjustment: `with existingText: one of ${ADJUSTMENTS.join(', ')}`,
    },
    prompt: (input) =>
      input.existingText
        ? `Rewrite the announcement (${input.adjustment || 'adjust'})`
        : `Draft a ${input.kind || 'general'} announcement about ${input.topic || 'a topic'}`,

    run({ input, db }) {
      const kind = KINDS.includes(input.kind) ? input.kind : 'general';
      const tone = TONES.includes(input.tone) ? input.tone : 'neutral';
      const length = LENGTHS.includes(input.length) ? input.length : 'standard';
      const audienceLabel = String(input.audienceLabel || '').trim();

      if (input.existingText) {
        if (!ADJUSTMENTS.includes(input.adjustment)) {
          throw Object.assign(new Error(`adjustment must be one of ${ADJUSTMENTS.join(', ')}`), { status: 400 });
        }
        const text = adjust(String(input.existingText), input.adjustment, audienceLabel);
        return {
          output: text,
          sources: [source('dataset', 'announcement-text', 'The announcement text HR supplied')],
          confidence: confidenceFrom({ evidence: sentences(input.existingText).length, max: 0.7 }),
          limitation:
            'A mechanical rewrite of the wording you gave it. It does not check facts, and shortening may drop details — read it through before using it.',
          data: { title: null, body: text, tone, length, adjustment: input.adjustment, publishAllowed: false },
        };
      }

      const topic = String(input.topic || '').trim();
      if (!topic) throw Object.assign(new Error('topic is required'), { status: 400 });

      const { facts, refs } = factsFor(kind, input, db);
      const body = composeDraft({ kind, tone, length, audienceLabel, topic, facts });
      const title = `${TITLE_PREFIX[kind]}${topic}`.slice(0, 120);
      const placeholders = (body.match(/\[[^\]]+HR to confirm\]/g) || []).length;

      return {
        output: `${title}\n\n${body}`,
        sources: [
          source('dataset', 'announcement-brief', `Your brief: ${topic}`),
          ...refs,
        ],
        confidence: confidenceFrom({ evidence: facts.length + 1, max: 0.68 }),
        limitation: placeholders
          ? `${placeholders} detail(s) are left in square brackets because they were not given. Fill them in before publishing.`
          : 'Built from your brief and the records named as sources. Check every date and name before publishing.',
        data: { title, body, kind, tone, length, placeholders, publishAllowed: false },
        actions: [
          A.action('announcement.save-draft', {
            title: 'Save as a draft announcement',
            summary: 'Saved unpublished for everyone to start with. Nothing goes out until a person reviews and publishes it.',
            params: { title, body, category: kind },
          }),
        ],
      };
    },
  },
];
