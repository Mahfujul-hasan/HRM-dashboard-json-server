/**
 * Small tools every lookup uses: a period read from a sentence, names for ids, and the shapes of
 * answer a lookup gives (a short sentence, the blocks the panel shows, a link to the page).
 *
 * A lookup is a pure read of the records. It never invents a number: when nothing matches it says
 * so, and every answer names where it looked.
 */

const B = require('../blocks');
const { source } = require('../helpers');

const DAY = 86400000;
const ymd = (date) => date.toISOString().slice(0, 10);
const utc = (value) => new Date(`${value}T00:00:00Z`);
const addDays = (value, days) => ymd(new Date(utc(value).getTime() + days * DAY));

function monthBounds(year, monthIndex) {
  return { from: ymd(new Date(Date.UTC(year, monthIndex, 1))), to: ymd(new Date(Date.UTC(year, monthIndex + 1, 0))) };
}

/**
 * The period a sentence is about: "today", "this week", "next week", "last month", "this year",
 * "next 14 days", "last 30 days". `fallback` names what to use when it says nothing.
 */
function period(message, now, fallback = 'this month') {
  const lower = String(message).toLowerCase();
  const today = ymd(now);
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const monday = addDays(today, -((now.getUTCDay() + 6) % 7));

  const counted = lower.match(/\b(next|coming|last|past)\s+(\d{1,3})\s*(day|week|month)s?\b/);
  if (counted) {
    const amount = Number(counted[2]) * { day: 1, week: 7, month: 30 }[counted[3]];
    return /^(next|coming)/.test(counted[1])
      ? { from: today, to: addDays(today, amount), label: `the next ${counted[2]} ${counted[3]}${counted[2] === '1' ? '' : 's'}` }
      : { from: addDays(today, -amount), to: today, label: `the last ${counted[2]} ${counted[3]}${counted[2] === '1' ? '' : 's'}` };
  }

  const named = {
    today: { from: today, to: today, label: 'today' },
    tomorrow: { from: addDays(today, 1), to: addDays(today, 1), label: 'tomorrow' },
    yesterday: { from: addDays(today, -1), to: addDays(today, -1), label: 'yesterday' },
    'this week': { from: monday, to: addDays(monday, 6), label: 'this week' },
    'next week': { from: addDays(monday, 7), to: addDays(monday, 13), label: 'next week' },
    'last week': { from: addDays(monday, -7), to: addDays(monday, -1), label: 'last week' },
    'this month': { ...monthBounds(year, month), label: 'this month' },
    'last month': { ...monthBounds(year, month - 1), label: 'last month' },
    'next month': { ...monthBounds(year, month + 1), label: 'next month' },
    'this year': { from: `${year}-01-01`, to: `${year}-12-31`, label: 'this year' },
    'last year': { from: `${year - 1}-01-01`, to: `${year - 1}-12-31`, label: 'last year' },
  };
  for (const [phrase, found] of Object.entries(named)) {
    if (lower.includes(phrase)) return found;
  }

  const iso = lower.match(/\b(20\d{2})-(0[1-9]|1[0-2])\b/);
  if (iso) return { ...monthBounds(Number(iso[1]), Number(iso[2]) - 1), label: iso[0] };

  return named[fallback];
}

/** How many of `rows` to show in a table; the answer says how many there were. */
const SHOWN = 15;

const plural = (count, word, many) => `${count} ${count === 1 ? word : many || `${word}s`}`;

const nameOf = (db, id) => {
  const employee = db.byId('employees', id);
  return employee ? employee.fullName : 'Unknown';
};
const departmentName = (db, id) => {
  const department = db.byId('departments', id);
  return department ? department.name : '—';
};
const designationTitle = (db, id) => {
  const designation = db.byId('designations', id);
  return designation ? designation.title : '—';
};

const short = (date) =>
  date ? new Date(`${String(date).slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : '—';
const shortYear = (date) =>
  date ? new Date(`${String(date).slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : '—';

/** The word for a stored value: "interview-scheduled" → "Interview scheduled". */
function label(value) {
  const spaced = String(value ?? '').replace(/[-_]/g, ' ').trim();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : '—';
}

/** Where the answer looked, as a source. */
const looked = (collection, text) => source('dataset', collection, text);

/**
 * A table answer: one sentence, a table of the first rows (each linking to its record when it has
 * one) and a link to the page that lists the rest.
 */
function tableAnswer({ text, title, columns, rows, ref, linkLabel, stats, sources, evidence, data, chart, limit = SHOWN }) {
  const blocks = [B.text(text)];
  if (stats && stats.length) blocks.push(B.stat(stats));
  if (chart) blocks.push(B.chart(chart));
  if (rows.length) {
    const block = B.table({ title, columns, rows: rows.slice(0, limit) });
    // Say how many there are when only the first are shown: the panel reads it as "Showing 15 of 27".
    if (rows.length > limit) block.total = rows.length;
    blocks.push(block);
  }
  if (ref) blocks.push(B.navigate({ label: linkLabel, ref }));
  return { text, sources, blocks, evidence: evidence ?? Math.max(3, rows.length), data };
}

/** A sentence and a link, for "nothing matched" and "here it is". */
function sentenceAnswer({ text, ref, linkLabel, stats, sources, evidence, data }) {
  const blocks = [B.text(text)];
  if (stats && stats.length) blocks.push(B.stat(stats));
  if (ref) blocks.push(B.navigate({ label: linkLabel, ref }));
  return { text, sources, blocks, evidence: evidence ?? 3, data };
}

module.exports = {
  B,
  DAY,
  SHOWN,
  addDays,
  departmentName,
  designationTitle,
  label,
  looked,
  monthBounds,
  nameOf,
  period,
  plural,
  sentenceAnswer,
  short,
  shortYear,
  tableAnswer,
  utc,
  ymd,
};
