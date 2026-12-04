/**
 * People reports (requirements §5.15): headcount, department-wise, new hires, attrition.
 */

const {
  average,
  employedOn,
  endOfMonth,
  monthOf,
  monthsApart,
  monthsBetween,
  nameMap,
  percent,
  periodOf,
  result,
  round,
  rows,
  scopePeople,
} = require('./common');

const PEOPLE_FILTERS = ['dateRange', 'department', 'designation', 'employmentType', 'location'];
const WORKING = new Set(['active', 'probation']);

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

/** The top-level department a department rolls up into. */
function rootOf(byId, id) {
  let current = byId.get(id);
  const seen = new Set();
  while (current && current.parentId && byId.has(current.parentId) && !seen.has(current.id)) {
    seen.add(current.id);
    current = byId.get(current.parentId);
  }
  return current || null;
}

const departmentWise = {
  id: 'department-wise',
  title: 'Department-wise employees',
  description: 'Who works in each department: headcount, share, employment types and average time served.',
  category: 'people',
  filters: ['department', 'designation', 'employmentType', 'location'],

  run({ state, filters, asOf }) {
    const people = scopePeople(state, filters, { ignoreStatus: true }).filter((person) => WORKING.has(person.status));
    const byId = new Map(rows(state.departments).map((department) => [department.id, department]));

    const groups = new Map();
    for (const person of people) {
      const root = rootOf(byId, person.departmentId);
      const key = root ? root.id : 'none';
      const group = groups.get(key) || { name: root ? root.name : 'No department', people: [] };
      group.people.push(person);
      groups.set(key, group);
    }

    const total = people.length;
    const data = [...groups.values()]
      .map((group) => ({
        department: group.name,
        headcount: group.people.length,
        share: percent(group.people.length, total),
        fullTime: group.people.filter((person) => person.employmentType === 'full-time').length,
        partTime: group.people.filter((person) => person.employmentType === 'part-time').length,
        contract: group.people.filter((person) => person.employmentType === 'contract').length,
        intern: group.people.filter((person) => person.employmentType === 'intern').length,
        onProbation: group.people.filter((person) => person.status === 'probation').length,
        averageTenure: round(average(group.people.map((person) => monthsApart(person.joiningDate, asOf))) / 12, 1),
      }))
      .sort((a, b) => b.headcount - a.headcount || a.department.localeCompare(b.department));

    return result({
      columns: [
        { key: 'department', label: 'Department', type: 'text' },
        { key: 'headcount', label: 'Headcount', type: 'number' },
        { key: 'share', label: 'Share', type: 'percent' },
        { key: 'fullTime', label: 'Full-time', type: 'number' },
        { key: 'partTime', label: 'Part-time', type: 'number' },
        { key: 'contract', label: 'Contract', type: 'number' },
        { key: 'intern', label: 'Intern', type: 'number' },
        { key: 'onProbation', label: 'On probation', type: 'number' },
        { key: 'averageTenure', label: 'Average years served', type: 'number' },
      ],
      rows: data,
      summary: [
        { label: 'People working', value: total },
        { label: 'Departments', value: data.length },
        { label: 'Largest', value: data[0] ? `${data[0].department} (${data[0].headcount})` : '—' },
      ],
      chart: { type: 'bar', label: 'Headcount by department', data: data.map((row) => ({ label: row.department, value: row.headcount })) },
      notes: ['Counts people who are active or on probation. Teams are counted in the department above them.'],
    });
  },
};

const newHires = {
  id: 'new-hires',
  title: 'New hires',
  description: 'Everyone who joined in the period, newest first.',
  category: 'people',
  filters: PEOPLE_FILTERS,

  run({ state, filters, asOf }) {
    const period = periodOf(filters, asOf, 3);
    const departments = nameMap(state.departments);
    const designations = nameMap(state.designations, 'title');

    const hires = scopePeople(state, filters, { ignoreStatus: true })
      .filter((person) => person.joiningDate >= period.from && person.joiningDate <= period.to)
      .sort((a, b) => b.joiningDate.localeCompare(a.joiningDate) || a.fullName.localeCompare(b.fullName));

    const perMonth = monthsBetween(monthOf(period.from), monthOf(period.to)).map((month) => ({
      label: month,
      value: hires.filter((person) => monthOf(person.joiningDate) === month).length,
    }));
    const byType = {};
    for (const person of hires) byType[person.employmentType] = (byType[person.employmentType] || 0) + 1;

    return result({
      columns: [
        { key: 'employee', label: 'Employee', type: 'text' },
        { key: 'code', label: 'Employee ID', type: 'text' },
        { key: 'department', label: 'Department', type: 'text' },
        { key: 'designation', label: 'Designation', type: 'text' },
        { key: 'employmentType', label: 'Type', type: 'text' },
        { key: 'joined', label: 'Joined', type: 'date' },
        { key: 'status', label: 'Status', type: 'text' },
      ],
      rows: hires.map((person) => ({
        employee: person.fullName,
        code: person.employeeId || null,
        department: departments.get(person.departmentId) || null,
        designation: designations.get(person.designationId) || null,
        employmentType: person.employmentType,
        joined: person.joiningDate,
        status: person.status,
      })),
      summary: [
        { label: 'New hires', value: hires.length },
        ...Object.entries(byType)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 3)
          .map(([type, count]) => ({ label: `Joined as ${type}`, value: count })),
      ],
      chart: { type: 'bar', label: 'New hires per month', data: perMonth },
      notes: ['Includes people who have since left. Defaults to the last three months.'],
    });
  },
};

const attrition = {
  id: 'attrition',
  title: 'Attrition and resignations',
  description: 'Who left in the period and why, with the attrition rate.',
  category: 'people',
  filters: PEOPLE_FILTERS,

  run({ state, filters, asOf }) {
    const period = periodOf(filters, asOf, 12);
    const departments = nameMap(state.departments);
    const people = scopePeople(state, filters, { ignoreStatus: true });

    const leavers = people
      .filter((person) => person.exit && person.exit.lastWorkingDate >= period.from && person.exit.lastWorkingDate <= period.to)
      .sort((a, b) => b.exit.lastWorkingDate.localeCompare(a.exit.lastWorkingDate));

    const start = people.filter((person) => employedOn(person, period.from)).length;
    const end = people.filter((person) => employedOn(person, period.to)).length;
    const averageHeadcount = (start + end) / 2;

    const reasons = new Map();
    for (const person of leavers) {
      const reason = person.exit.reason || 'Not recorded';
      reasons.set(reason, (reasons.get(reason) || 0) + 1);
    }
    const ranked = [...reasons.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

    return result({
      columns: [
        { key: 'employee', label: 'Employee', type: 'text' },
        { key: 'department', label: 'Department', type: 'text' },
        { key: 'joined', label: 'Joined', type: 'date' },
        { key: 'left', label: 'Last working day', type: 'date' },
        { key: 'tenure', label: 'Months served', type: 'number' },
        { key: 'reason', label: 'Reason', type: 'text' },
        { key: 'status', label: 'Status', type: 'text' },
      ],
      rows: leavers.map((person) => ({
        employee: person.fullName,
        department: departments.get(person.departmentId) || null,
        joined: person.joiningDate,
        left: person.exit.lastWorkingDate,
        tenure: monthsApart(person.joiningDate, person.exit.lastWorkingDate),
        reason: person.exit.reason || null,
        status: person.status,
      })),
      summary: [
        { label: 'Exits', value: leavers.length },
        { label: 'Attrition rate', value: `${percent(leavers.length, averageHeadcount)}%` },
        { label: 'Average headcount', value: round(averageHeadcount, 1) },
        { label: 'Most common reason', value: ranked[0] ? `${ranked[0][0]} (${ranked[0][1]})` : '—' },
      ],
      chart: { type: 'bar', label: 'Exits by reason', data: ranked.slice(0, 8).map(([label, value]) => ({ label, value })) },
      notes: [
        'Attrition rate is exits in the period over the average of headcount at the start and at the end.',
        'Reasons are as recorded on the way out, which is rarely the whole story.',
      ],
    });
  },
};

module.exports = [headcount, departmentWise, newHires, attrition];
