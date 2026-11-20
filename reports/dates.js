/**
 * Dates and documents reports (requirements §5.15): document expiry, birthdays and work
 * anniversaries, contract expiry and probation completion.
 *
 * Documents are listed by their title, category and expiry date only: the content is never read
 * here. Birthdays show the day and month and no year, so no one's age is on the page.
 */

const { subtree } = require('../stats');
const {
  addDays,
  nameMap,
  periodOf,
  result,
  rows,
  scopePeople,
} = require('./common');

const PEOPLE_FILTERS = ['dateRange', 'department', 'designation', 'employmentType', 'location'];
const WORKING = new Set(['active', 'probation']);
const SOON = 30;

const daysBetween = (from, to) => Math.round((new Date(to) - new Date(from)) / 86400000);

/** From today to `ahead` days on, unless the filters give a period. */
const comingUp = (filters, asOf, ahead) => ({
  from: filters.from || asOf,
  to: filters.to || addDays(asOf, ahead),
});

const hasPeopleFilter = (filters) =>
  Boolean(filters.departmentId || filters.designationId || filters.employmentType || filters.locationId);

/** Documents with an expiry date that belong to the people in scope (or to the company, when unfiltered). */
function documentsOf(state, filters, period, { category } = {}) {
  const people = scopePeople(state, filters, { ignoreStatus: true });
  const personById = new Map(people.map((person) => [person.id, person]));
  const everyone = !hasPeopleFilter(filters);

  const documents = rows(state.documents)
    .filter(
      (document) =>
        !document.archived &&
        document.expiryDate &&
        document.expiryDate >= period.from &&
        document.expiryDate <= period.to &&
        (!category || document.category === category) &&
        (document.employeeId ? personById.has(document.employeeId) : everyone),
    )
    .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate) || a.title.localeCompare(b.title));
  return { documents, personById };
}

/* ----------------------------- document expiry ----------------------------- */

const documentExpiry = {
  id: 'document-expiry',
  title: 'Document expiry',
  description: 'Documents that have expired or will expire, soonest first.',
  category: 'dates',
  filters: PEOPLE_FILTERS,

  run({ state, filters, asOf }) {
    // Default: the last 90 days (what has lapsed) and the next 90 (what is coming).
    const period = { from: filters.from || addDays(asOf, -90), to: filters.to || addDays(asOf, 90) };
    const { documents, personById } = documentsOf(state, filters, period);
    const departments = nameMap(state.departments);

    const data = documents.map((document) => {
      const person = document.employeeId ? personById.get(document.employeeId) : null;
      const left = daysBetween(asOf, document.expiryDate);
      return {
        document: document.title,
        category: document.category,
        employee: person ? person.fullName : 'Company',
        department: person ? departments.get(person.departmentId) || null : null,
        expires: document.expiryDate,
        daysLeft: left,
        status: left < 0 ? 'Expired' : left <= SOON ? 'Expiring soon' : 'Upcoming',
      };
    });

    const byCategory = new Map();
    for (const row of data) byCategory.set(row.category, (byCategory.get(row.category) || 0) + 1);

    return result({
      columns: [
        { key: 'document', label: 'Document', type: 'text' },
        { key: 'category', label: 'Category', type: 'text' },
        { key: 'employee', label: 'Belongs to', type: 'text' },
        { key: 'department', label: 'Department', type: 'text' },
        { key: 'expires', label: 'Expires', type: 'date' },
        { key: 'daysLeft', label: 'Days left', type: 'number' },
        { key: 'status', label: 'Status', type: 'text' },
      ],
      rows: data,
      summary: [
        { label: 'Documents', value: data.length },
        { label: 'Expired', value: data.filter((row) => row.status === 'Expired').length },
        { label: `Expiring within ${SOON} days`, value: data.filter((row) => row.status === 'Expiring soon').length },
        { label: 'Categories', value: byCategory.size },
      ],
      chart: { type: 'bar', label: 'Documents by category', data: [...byCategory].sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label, value })) },
      notes: [
        `Documents expiring from ${period.from} to ${period.to}. A negative number of days left means it has already expired.`,
        'Archived documents are left out. Company documents are listed only when no person filter is set.',
      ],
    });
  },
};

/* ------------------------------ contract expiry ----------------------------- */

const contractExpiry = {
  id: 'contract-expiry',
  title: 'Contract expiry',
  description: 'Employment contracts that end in the period, soonest first.',
  category: 'dates',
  filters: PEOPLE_FILTERS,

  run({ state, filters, asOf }) {
    const period = comingUp(filters, asOf, 90);
    const { documents, personById } = documentsOf(state, filters, period, { category: 'contract' });
    const departments = nameMap(state.departments);
    const designations = nameMap(state.designations, 'title');

    const data = documents
      .filter((document) => document.employeeId)
      .map((document) => {
        const person = personById.get(document.employeeId);
        return {
          employee: person.fullName,
          department: departments.get(person.departmentId) || null,
          designation: designations.get(person.designationId) || null,
          employmentType: person.employmentType,
          contract: document.title,
          expires: document.expiryDate,
          daysLeft: daysBetween(asOf, document.expiryDate),
        };
      });

    return result({
      columns: [
        { key: 'employee', label: 'Employee', type: 'text' },
        { key: 'department', label: 'Department', type: 'text' },
        { key: 'designation', label: 'Designation', type: 'text' },
        { key: 'employmentType', label: 'Type', type: 'text' },
        { key: 'contract', label: 'Contract', type: 'text' },
        { key: 'expires', label: 'Ends', type: 'date' },
        { key: 'daysLeft', label: 'Days left', type: 'number' },
      ],
      rows: data,
      summary: [
        { label: 'Contracts ending', value: data.length },
        { label: `Within ${SOON} days`, value: data.filter((row) => row.daysLeft <= SOON).length },
        { label: 'Next to end', value: data[0] ? `${data[0].employee} (${data[0].expires})` : '—' },
      ],
      chart: {
        type: 'bar',
        label: 'Contracts ending per month',
        data: [...data.reduce((map, row) => map.set(row.expires.slice(0, 7), (map.get(row.expires.slice(0, 7)) || 0) + 1), new Map())].map(([label, value]) => ({ label, value })),
      },
      notes: [`Contracts ending from ${period.from} to ${period.to}. A contract is a document in the contract category with an end date.`],
    });
  },
};

/* ---------------------- birthdays and work anniversaries -------------------- */

/** The date of a month and day in a year; 29 February falls on the 28th in a year without one. */
function occurrence(year, monthDay) {
  const [month, day] = monthDay.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1) return new Date(Date.UTC(year, month - 1, day - 1)).toISOString().slice(0, 10);
  return date.toISOString().slice(0, 10);
}

const birthdaysAnniversaries = {
  id: 'birthdays-anniversaries',
  title: 'Birthdays and work anniversaries',
  description: 'Who has a birthday or a work anniversary in the period.',
  category: 'dates',
  filters: PEOPLE_FILTERS,

  run({ state, filters, asOf }) {
    const period = comingUp(filters, asOf, 30);
    const people = scopePeople(state, filters, { ignoreStatus: true }).filter((person) => WORKING.has(person.status));
    const departments = nameMap(state.departments);

    const fromYear = Number(period.from.slice(0, 4));
    const toYear = Number(period.to.slice(0, 4));
    const data = [];
    for (let year = fromYear; year <= toYear; year += 1) {
      for (const person of people) {
        const base = { employee: person.fullName, department: departments.get(person.departmentId) || null };
        if (person.dateOfBirth) {
          const date = occurrence(year, person.dateOfBirth.slice(5));
          if (date >= period.from && date <= period.to) data.push({ ...base, occasion: 'Birthday', date, years: null });
        }
        if (person.joiningDate) {
          const served = year - Number(person.joiningDate.slice(0, 4));
          const date = occurrence(year, person.joiningDate.slice(5));
          if (served >= 1 && date >= period.from && date <= period.to) data.push({ ...base, occasion: 'Work anniversary', date, years: served });
        }
      }
    }
    data.sort((a, b) => a.date.localeCompare(b.date) || a.occasion.localeCompare(b.occasion) || a.employee.localeCompare(b.employee));

    const birthdays = data.filter((row) => row.occasion === 'Birthday').length;
    return result({
      columns: [
        { key: 'date', label: 'Date', type: 'date' },
        { key: 'employee', label: 'Employee', type: 'text' },
        { key: 'department', label: 'Department', type: 'text' },
        { key: 'occasion', label: 'Occasion', type: 'text' },
        { key: 'years', label: 'Years of service', type: 'number' },
      ],
      rows: data,
      summary: [
        { label: 'Birthdays', value: birthdays },
        { label: 'Work anniversaries', value: data.length - birthdays },
      ],
      chart: {
        type: 'donut',
        label: 'Occasions',
        data: [
          { label: 'Birthdays', value: birthdays },
          { label: 'Work anniversaries', value: data.length - birthdays },
        ],
      },
      notes: [
        `From ${period.from} to ${period.to}, for people who are working now.`,
        'Birthdays show the day and month only. A first-year joiner has no anniversary yet.',
      ],
    });
  },
};

/* --------------------------- probation completion -------------------------- */

const probationCompletion = {
  id: 'probation-completion',
  title: 'Probation completion',
  description: 'Probation periods that end in the period, and whether each was confirmed.',
  category: 'dates',
  filters: PEOPLE_FILTERS,

  run({ state, filters, asOf }) {
    const period = { from: filters.from || addDays(asOf, -30), to: filters.to || addDays(asOf, 60) };
    const people = scopePeople(state, filters, { ignoreStatus: true });
    const departments = nameMap(state.departments);
    const designations = nameMap(state.designations, 'title');

    const data = people
      .filter((person) => person.probationEndDate && person.probationEndDate >= period.from && person.probationEndDate <= period.to)
      .sort((a, b) => a.probationEndDate.localeCompare(b.probationEndDate) || a.fullName.localeCompare(b.fullName))
      .map((person) => {
        const stillOn = person.status === 'probation';
        const outcome = !stillOn && person.confirmationDate ? 'Confirmed' : stillOn && person.probationEndDate < asOf ? 'Overdue' : stillOn ? 'On probation' : 'Left or changed';
        return {
          employee: person.fullName,
          department: departments.get(person.departmentId) || null,
          designation: designations.get(person.designationId) || null,
          joined: person.joiningDate,
          probationEnds: person.probationEndDate,
          daysLeft: daysBetween(asOf, person.probationEndDate),
          confirmed: person.confirmationDate || null,
          outcome,
        };
      });

    const count = (outcome) => data.filter((row) => row.outcome === outcome).length;
    return result({
      columns: [
        { key: 'employee', label: 'Employee', type: 'text' },
        { key: 'department', label: 'Department', type: 'text' },
        { key: 'designation', label: 'Designation', type: 'text' },
        { key: 'joined', label: 'Joined', type: 'date' },
        { key: 'probationEnds', label: 'Probation ends', type: 'date' },
        { key: 'daysLeft', label: 'Days left', type: 'number' },
        { key: 'confirmed', label: 'Confirmed on', type: 'date' },
        { key: 'outcome', label: 'Outcome', type: 'text' },
      ],
      rows: data,
      summary: [
        { label: 'Probations ending', value: data.length },
        { label: 'Confirmed', value: count('Confirmed') },
        { label: 'Still on probation', value: count('On probation') },
        { label: 'Overdue for a decision', value: count('Overdue') },
      ],
      chart: {
        type: 'donut',
        label: 'Outcomes',
        data: ['Confirmed', 'On probation', 'Overdue', 'Left or changed'].map((label) => ({ label, value: count(label) })),
      },
      notes: [
        `Probation periods ending from ${period.from} to ${period.to}.`,
        'Overdue means the probation end date has passed and the person is still marked on probation: a decision is due from HR.',
      ],
    });
  },
};

module.exports = [documentExpiry, contractExpiry, birthdaysAnniversaries, probationCompletion];

// `subtree` is not needed here; people filters go through scopePeople.
void subtree;
