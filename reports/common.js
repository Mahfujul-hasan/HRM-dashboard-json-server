/**
 * Shared pieces for the report definitions.
 *
 * A report is a pure function of the database state and a set of filters, so each one can be
 * tested with a handful of records. This file holds what they have in common: reading the filters,
 * narrowing the people, and the date arithmetic reports lean on.
 */

const { subtree } = require('../stats');

const DAY_MS = 86400000;

const ymd = (value) => new Date(value).toISOString().slice(0, 10);
const addDays = (date, days) => ymd(new Date(date).getTime() + days * DAY_MS);
const monthOf = (date) => String(date).slice(0, 7);
const rows = (list) => (Array.isArray(list) ? list : []);
const percent = (part, total) => (total ? Math.round((part / total) * 1000) / 10 : 0);
const round = (value, places = 1) => Math.round(value * 10 ** places) / 10 ** places;
const average = (values) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0);

function isDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value));
}

function addMonths(month, delta) {
  const [year, number] = month.split('-').map(Number);
  const index = year * 12 + (number - 1) + delta;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
}

/** `YYYY-MM` for every month from `from` to `to`, at most 36. */
function monthsBetween(from, to) {
  const list = [];
  for (let month = from; month <= to && list.length < 36; month = addMonths(month, 1)) list.push(month);
  return list;
}

/** Last day of a `YYYY-MM` month. */
function endOfMonth(month) {
  const [year, number] = month.split('-').map(Number);
  return ymd(Date.UTC(year, number, 0));
}

/** Whole months from one date to another, never negative. */
function monthsApart(from, to) {
  const a = new Date(from);
  const b = new Date(to);
  const months = (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + (b.getUTCMonth() - a.getUTCMonth());
  return Math.max(0, b.getUTCDate() < a.getUTCDate() ? months - 1 : months);
}

/** Reads the query string into trusted filters; anything malformed is dropped, not guessed at. */
function readFilters(query = {}) {
  const text = (key) => (typeof query[key] === 'string' && query[key] ? query[key] : undefined);
  return {
    from: isDate(query.from) ? query.from : undefined,
    to: isDate(query.to) ? query.to : undefined,
    departmentId: text('departmentId'),
    designationId: text('designationId'),
    status: text('status'),
    employmentType: text('employmentType'),
    locationId: text('locationId'),
  };
}

/**
 * The people a report is about: the department filter includes the teams below it. Status is left
 * out of the narrowing when `ignoreStatus` is set, for reports that must see people who have left.
 */
function scopePeople(state, filters, { ignoreStatus = false } = {}) {
  const departments = rows(state.departments);
  const scope = filters.departmentId ? subtree(departments, filters.departmentId) : null;
  return rows(state.employees).filter(
    (employee) =>
      (!scope || scope.has(employee.departmentId) || scope.has(employee.teamId)) &&
      (!filters.designationId || employee.designationId === filters.designationId) &&
      (!filters.employmentType || employee.employmentType === filters.employmentType) &&
      (!filters.locationId || employee.locationId === filters.locationId) &&
      (ignoreStatus || !filters.status || employee.status === filters.status),
  );
}

/** The period of a report: the filters, else the `fallbackMonths` months up to today. */
function periodOf(filters, asOf, fallbackMonths = 12) {
  const to = filters.to || asOf;
  const from = filters.from || `${addMonths(monthOf(to), -(fallbackMonths - 1))}-01`;
  return { from, to };
}

/** A period of the last `days` days up to `to` (today by default), unless the filters give one. */
function lastDays(filters, asOf, days = 30) {
  const to = filters.to || asOf;
  const from = filters.from || addDays(to, -(days - 1));
  return { from, to };
}

/**
 * Whether the person was working here on that day: joined by then, not yet gone, and not an
 * inactive record (those carry no dates, so no month can say when they stopped).
 */
function employedOn(employee, date) {
  if (employee.status === 'inactive') return false;
  if (employee.joiningDate > date) return false;
  return !(employee.exit && employee.exit.lastWorkingDate <= date);
}

const nameMap = (list, key = 'name') => new Map(rows(list).map((item) => [item.id, item[key]]));

/** What every definition returns, with the parts it did not fill in left empty. */
function result({ columns, rows: data, summary = [], chart = null, notes = [] }) {
  return { columns, rows: data, summary, chart, notes };
}

module.exports = {
  DAY_MS,
  addDays,
  addMonths,
  average,
  employedOn,
  endOfMonth,
  isDate,
  lastDays,
  monthOf,
  monthsApart,
  monthsBetween,
  nameMap,
  percent,
  periodOf,
  readFilters,
  result,
  round,
  rows,
  scopePeople,
  ymd,
};
