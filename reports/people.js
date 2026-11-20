/**
 * People reports (requirements §5.15): headcount, department-wise, new hires, attrition.
 */

const {
  employedOn,
  endOfMonth,
  monthOf,
  monthsBetween,
  periodOf,
  result,
  scopePeople,
} = require('./common');

const PEOPLE_FILTERS = ['dateRange', 'department', 'designation', 'employmentType', 'location'];

const headcount = {
  id: 'headcount',
  title: 'Employee headcount',
  description: 'Headcount at the end of each month, with who joined and who left.',
  category: 'people',
  filters: PEOPLE_FILTERS,

  run({ state, filters, asOf }) {
    const period = periodOf(filters, asOf, 12);
    // People who have left still count in the months they were here, so status is not filtered.
    const people = scopePeople(state, filters, { ignoreStatus: true });

    const months = monthsBetween(monthOf(period.from), monthOf(period.to));
    const data = months.map((month) => {
      const end = endOfMonth(month) < asOf ? endOfMonth(month) : asOf;
      const joined = people.filter((person) => monthOf(person.joiningDate) === month).length;
      const left = people.filter((person) => person.exit && monthOf(person.exit.lastWorkingDate) === month).length;
      return {
        month,
        headcount: people.filter((person) => employedOn(person, end)).length,
        joiners: joined,
        leavers: left,
        change: joined - left,
      };
    });

    const first = data[0];
    const last = data[data.length - 1];
    return result({
      columns: [
        { key: 'month', label: 'Month', type: 'month' },
        { key: 'headcount', label: 'Headcount', type: 'number' },
        { key: 'joiners', label: 'Joined', type: 'number' },
        { key: 'leavers', label: 'Left', type: 'number' },
        { key: 'change', label: 'Net change', type: 'number' },
      ],
      rows: data,
      summary: [
        { label: 'Headcount now', value: last ? last.headcount : 0 },
        { label: 'Joined in the period', value: data.reduce((sum, row) => sum + row.joiners, 0) },
        { label: 'Left in the period', value: data.reduce((sum, row) => sum + row.leavers, 0) },
        { label: 'Change since the start', value: last && first ? last.headcount - first.headcount + first.leavers - first.joiners : 0 },
      ],
      chart: { type: 'line', label: 'Headcount', data: data.map((row) => ({ label: row.month, value: row.headcount })) },
      notes: [
        'Headcount counts everyone employed on the last day of the month, or today for the current month.',
        'Inactive records are left out: they carry no dates. A person marked active who has an exit date is counted as gone, which can make this a person lower than the dashboard.',
      ],
    });
  },
};

module.exports = [headcount];
