/**
 * Which times an interview panel could meet, for the interview-slot suggestion tool.
 *
 * Works over plain database rows and never writes: it proposes times, a person books one. A day
 * is dropped when it is not a working day, when it is a holiday where an interviewer works, or
 * when any interviewer is on approved leave, because a panel needs everyone. Within a day, a time
 * is dropped when it falls in the lunch break or too close to an interview someone on the panel
 * already has. Times are wall-clock; interviews store them as UTC (see the frontend's
 * `interview.types.ts`), so comparisons here are done on the same basis.
 */

const { daysOffFor, eachDay, isWorkingDay, weekdayOf, addDays } = require('./leave-model');

const STEP_MINUTES = 30;
const BUFFER_MINUTES = 15;
const LUNCH_START = '13:00';

const toMinutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const toTime = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** Minutes since midnight of `date` for an ISO timestamp, or null if it is on another day. */
function minutesOnDay(iso, date) {
  if (typeof iso !== 'string' || iso.slice(0, 10) !== date) return null;
  return toMinutes(iso.slice(11, 16));
}

function suggestSlots({ interviewers, durationMinutes, from, days, limit, work, holidays, leave, interviews, fallbackLocationId }) {
  const workingDays = work.workingDays || ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
  const dayStart = toMinutes((work.workingHours && work.workingHours.start) || '09:00');
  const dayEnd = toMinutes((work.workingHours && work.workingHours.end) || '18:00');
  const lunchStart = toMinutes(LUNCH_START);
  const lunchEnd = lunchStart + (work.breakMinutes || 60);

  const locations = interviewers.length ? interviewers.map((person) => person.locationId) : [fallbackLocationId];
  const offDays = locations.map((locationId) => daysOffFor(holidays, locationId));
  const panelIds = new Set(interviewers.map((person) => person.id));

  const skipped = [];
  const slots = [];
  const to = addDays(from, days - 1);

  for (const date of eachDay(from, to)) {
    if (!workingDays.includes(weekdayOf(date))) continue;

    const holiday = holidays.find((item) => item.date === date && offDays.some((set) => set.has(date)));
    if (holiday) {
      skipped.push({ date, reason: `${holiday.name} (holiday)` });
      continue;
    }

    const away = interviewers.filter((person) =>
      leave.some((request) => request.status === 'approved' && request.employeeId === person.id && request.startDate <= date && date <= request.endDate),
    );
    if (away.length) {
      skipped.push({ date, reason: `${away.map((person) => person.fullName).join(', ')} on leave` });
      continue;
    }

    // Times already taken on this day by anyone on the panel, with a buffer either side.
    const taken = interviews
      .filter((item) => item.status === 'scheduled' && (item.interviewerEmployeeIds || []).some((id) => panelIds.has(id)))
      .map((item) => {
        const start = minutesOnDay(item.scheduledAt, date);
        return start === null ? null : [start - BUFFER_MINUTES, start + (item.durationMinutes || 60) + BUFFER_MINUTES];
      })
      .filter(Boolean);

    const free = [];
    for (let start = dayStart; start + durationMinutes <= dayEnd; start += STEP_MINUTES) {
      const end = start + durationMinutes;
      const inLunch = start < lunchEnd && end > lunchStart;
      const clashes = taken.some(([busyFrom, busyTo]) => start < busyTo && end > busyFrom);
      if (!inLunch && !clashes) free.push(start);
    }
    if (free.length === 0) {
      skipped.push({ date, reason: 'No free time for the whole panel' });
      continue;
    }

    // One in the morning and one in the afternoon, nearest the middle of each half.
    const morning = free.filter((start) => start < lunchStart);
    const afternoon = free.filter((start) => start >= lunchEnd);
    const nearest = (list, target) => list.slice().sort((a, b) => Math.abs(a - target) - Math.abs(b - target) || a - b)[0];
    for (const pick of [nearest(morning, 10 * 60 + 30), nearest(afternoon, 14 * 60 + 30)]) {
      if (pick === undefined) continue;
      slots.push({ date, weekday: weekdayOf(date), time: toTime(pick), endTime: toTime(pick + durationMinutes) });
    }
  }

  return { slots: slots.slice(0, limit), skipped, window: { from, to }, available: slots.length };
}

module.exports = { suggestSlots, STEP_MINUTES, BUFFER_MINUTES, LUNCH_START };
