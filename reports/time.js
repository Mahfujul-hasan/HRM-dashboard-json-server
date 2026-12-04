/**
 * Time and leave reports (requirements §5.15): attendance, late arrivals, absences, leave
 * balances, leave approvals and overtime.
 *
 * Attendance reports count the people in scope who are working (active or on probation) and the
 * attendance records in the period. They report what was recorded; a day with no record is not
 * guessed to be an absence.
 */

const {
  average,
  lastDays,
  monthOf,
  nameMap,
  percent,
  periodOf,
  result,
  round,
  rows,
  scopePeople,
} = require('./common');

const WORKING = new Set(['active', 'probation']);
const PRESENT = new Set(['present', 'late', 'work-from-home', 'on-duty', 'half-day']);
const TIME_FILTERS = ['dateRange', 'department', 'designation', 'employmentType', 'location'];

const isLate = (record) => record.status === 'late' || record.lateMinutes > 0;

/** People in scope and their attendance records in the period, with lookups the reports share. */
function attendanceOf(state, filters, period) {
  const people = scopePeople(state, filters, { ignoreStatus: true }).filter((person) => WORKING.has(person.status));
  const ids = new Set(people.map((person) => person.id));
  const records = rows(state.attendance).filter(
    (record) => ids.has(record.employeeId) && record.date >= period.from && record.date <= period.to,
  );
  return { people, records, departments: nameMap(state.departments) };
}

const byEmployee = (records) => {
  const map = new Map();
  for (const record of records) map.set(record.employeeId, [...(map.get(record.employeeId) || []), record]);
  return map;
};

const periodNote = (period) => `Period: ${period.from} to ${period.to}.`;

/* -------------------------------- attendance -------------------------------- */

const attendance = {
  id: 'attendance',
  title: 'Attendance',
  description: 'Attendance by department: days recorded, present, late, absent, on leave and the attendance rate.',
  category: 'time',
  filters: TIME_FILTERS,

  run({ state, filters, asOf }) {
    const period = lastDays(filters, asOf, 30);
    const { people, records, departments } = attendanceOf(state, filters, period);
    const departmentOf = new Map(people.map((person) => [person.id, person.departmentId]));

    const groups = new Map();
    for (const record of records) {
      const name = departments.get(departmentOf.get(record.employeeId)) || 'No department';
      const group = groups.get(name) || { department: name, records: 0, present: 0, late: 0, absent: 0, onLeave: 0, remote: 0 };
      group.records += 1;
      if (PRESENT.has(record.status)) group.present += 1;
      if (isLate(record)) group.late += 1;
      if (record.status === 'absent') group.absent += 1;
      if (record.status === 'leave') group.onLeave += 1;
      if (record.status === 'work-from-home') group.remote += 1;
      groups.set(name, group);
    }

    const data = [...groups.values()]
      .map((group) => ({ ...group, rate: percent(group.present, group.records) }))
      .sort((a, b) => a.department.localeCompare(b.department));
    const total = data.reduce((sum, row) => ({ records: sum.records + row.records, present: sum.present + row.present, late: sum.late + row.late, absent: sum.absent + row.absent }), { records: 0, present: 0, late: 0, absent: 0 });

    return result({
      columns: [
        { key: 'department', label: 'Department', type: 'text' },
        { key: 'records', label: 'Days recorded', type: 'number' },
        { key: 'present', label: 'Present', type: 'number' },
        { key: 'late', label: 'Late', type: 'number' },
        { key: 'absent', label: 'Absent', type: 'number' },
        { key: 'onLeave', label: 'On leave', type: 'number' },
        { key: 'remote', label: 'Working from home', type: 'number' },
        { key: 'rate', label: 'Attendance rate', type: 'percent' },
      ],
      rows: data,
      summary: [
        { label: 'People', value: people.length },
        { label: 'Days recorded', value: total.records },
        { label: 'Attendance rate', value: `${percent(total.present, total.records)}%` },
        { label: 'Late arrivals', value: total.late },
      ],
      chart: { type: 'bar', label: 'Attendance rate by department (%)', data: data.map((row) => ({ label: row.department, value: row.rate })) },
      notes: [periodNote(period), 'Present includes late, working from home, on duty and half days. A day with no record is not counted as absent.'],
    });
  },
};

/* ------------------------------- late arrivals ------------------------------ */

const lateArrivals = {
  id: 'late-arrivals',
  title: 'Late arrivals',
  description: 'Who arrived late, how often and by how much.',
  category: 'time',
  filters: TIME_FILTERS,

  run({ state, filters, asOf }) {
    const period = lastDays(filters, asOf, 30);
    const { people, records, departments } = attendanceOf(state, filters, period);
    const personById = new Map(people.map((person) => [person.id, person]));

    const data = [...byEmployee(records)]
      .map(([id, list]) => {
        const late = list.filter(isLate);
        const minutes = late.reduce((sum, record) => sum + (record.lateMinutes || 0), 0);
        return {
          employee: personById.get(id).fullName,
          department: departments.get(personById.get(id).departmentId) || null,
          daysRecorded: list.length,
          timesLate: late.length,
          lateShare: percent(late.length, list.length),
          totalMinutes: minutes,
          averageMinutes: late.length ? round(minutes / late.length, 1) : 0,
        };
      })
      .filter((row) => row.timesLate > 0)
      .sort((a, b) => b.timesLate - a.timesLate || b.totalMinutes - a.totalMinutes || a.employee.localeCompare(b.employee));

    const lateTotal = data.reduce((sum, row) => sum + row.timesLate, 0);
    return result({
      columns: [
        { key: 'employee', label: 'Employee', type: 'text' },
        { key: 'department', label: 'Department', type: 'text' },
        { key: 'daysRecorded', label: 'Days recorded', type: 'number' },
        { key: 'timesLate', label: 'Times late', type: 'number' },
        { key: 'lateShare', label: 'Share of days', type: 'percent' },
        { key: 'totalMinutes', label: 'Minutes late', type: 'number' },
        { key: 'averageMinutes', label: 'Average minutes', type: 'number' },
      ],
      rows: data,
      summary: [
        { label: 'People late at least once', value: data.length },
        { label: 'Late arrivals', value: lateTotal },
        { label: 'Minutes late', value: data.reduce((sum, row) => sum + row.totalMinutes, 0) },
        { label: 'Most often late', value: data[0] ? `${data[0].employee} (${data[0].timesLate})` : '—' },
      ],
      chart: { type: 'bar', label: 'Times late, top 10', data: data.slice(0, 10).map((row) => ({ label: row.employee, value: row.timesLate })) },
      notes: [periodNote(period), 'Late means marked late or recorded with late minutes.'],
    });
  },
};

/* ---------------------------------- absences -------------------------------- */

const absences = {
  id: 'absences',
  title: 'Absences',
  description: 'Days people were recorded absent, apart from approved leave.',
  category: 'time',
  filters: TIME_FILTERS,

  run({ state, filters, asOf }) {
    const period = lastDays(filters, asOf, 30);
    const { people, records, departments } = attendanceOf(state, filters, period);
    const personById = new Map(people.map((person) => [person.id, person]));

    const data = [...byEmployee(records)]
      .map(([id, list]) => ({
        employee: personById.get(id).fullName,
        department: departments.get(personById.get(id).departmentId) || null,
        absentDays: list.filter((record) => record.status === 'absent').length,
        halfDays: list.filter((record) => record.status === 'half-day').length,
        leaveDays: list.filter((record) => record.status === 'leave').length,
        daysRecorded: list.length,
      }))
      .filter((row) => row.absentDays > 0)
      .sort((a, b) => b.absentDays - a.absentDays || a.employee.localeCompare(b.employee));

    const perDepartment = new Map();
    for (const row of data) perDepartment.set(row.department || 'No department', (perDepartment.get(row.department || 'No department') || 0) + row.absentDays);

    return result({
      columns: [
        { key: 'employee', label: 'Employee', type: 'text' },
        { key: 'department', label: 'Department', type: 'text' },
        { key: 'absentDays', label: 'Days absent', type: 'number' },
        { key: 'halfDays', label: 'Half days', type: 'number' },
        { key: 'leaveDays', label: 'Days on leave', type: 'number' },
        { key: 'daysRecorded', label: 'Days recorded', type: 'number' },
      ],
      rows: data,
      summary: [
        { label: 'People absent at least once', value: data.length },
        { label: 'Days absent', value: data.reduce((sum, row) => sum + row.absentDays, 0) },
        { label: 'Absence rate', value: `${percent(data.reduce((sum, row) => sum + row.absentDays, 0), records.length)}%` },
      ],
      chart: { type: 'bar', label: 'Days absent by department', data: [...perDepartment].sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label, value })) },
      notes: [periodNote(period), 'Approved leave is shown separately and is not an absence. Absence rate is absent days over days recorded.'],
    });
  },
};

/* ------------------------------- leave balance ------------------------------ */

const leaveBalance = {
  id: 'leave-balance',
  title: 'Leave balances',
  description: 'What each person is entitled to, has used, has pending and has left, by leave type.',
  category: 'time',
  filters: ['dateRange', 'department', 'designation', 'employmentType', 'location'],

  run({ state, filters, asOf }) {
    // The balance year is the year of the end of the period, today's by default.
    const year = Number((filters.to || asOf).slice(0, 4));
    const people = scopePeople(state, filters, { ignoreStatus: true }).filter((person) => WORKING.has(person.status));
    const personById = new Map(people.map((person) => [person.id, person]));
    const departments = nameMap(state.departments);
    const types = nameMap(state.leaveTypes);

    const data = rows(state.leaveBalances)
      .filter((balance) => balance.year === year && personById.has(balance.employeeId))
      .map((balance) => ({
        employee: personById.get(balance.employeeId).fullName,
        department: departments.get(personById.get(balance.employeeId).departmentId) || null,
        leaveType: types.get(balance.leaveTypeId) || balance.leaveTypeCode || balance.leaveTypeId,
        entitled: balance.entitled,
        carriedForward: balance.carriedForward || 0,
        adjustment: balance.adjustment || 0,
        used: balance.used || 0,
        pending: balance.pending || 0,
        remaining: balance.remaining,
      }))
      .sort((a, b) => a.employee.localeCompare(b.employee) || a.leaveType.localeCompare(b.leaveType));

    const perType = new Map();
    for (const row of data) perType.set(row.leaveType, (perType.get(row.leaveType) || 0) + row.used);

    return result({
      columns: [
        { key: 'employee', label: 'Employee', type: 'text' },
        { key: 'department', label: 'Department', type: 'text' },
        { key: 'leaveType', label: 'Leave type', type: 'text' },
        { key: 'entitled', label: 'Entitled', type: 'number' },
        { key: 'carriedForward', label: 'Carried forward', type: 'number' },
        { key: 'adjustment', label: 'Adjustment', type: 'number' },
        { key: 'used', label: 'Used', type: 'number' },
        { key: 'pending', label: 'Pending', type: 'number' },
        { key: 'remaining', label: 'Remaining', type: 'number' },
      ],
      rows: data,
      summary: [
        { label: 'Year', value: year },
        { label: 'People', value: new Set(data.map((row) => row.employee)).size },
        { label: 'Days used', value: round(data.reduce((sum, row) => sum + row.used, 0), 1) },
        { label: 'Days remaining', value: round(data.reduce((sum, row) => sum + row.remaining, 0), 1) },
      ],
      chart: { type: 'bar', label: 'Days used by leave type', data: [...perType].sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label, value })) },
      notes: [`Balances for ${year}, for people who are working now.`],
    });
  },
};

/* ------------------------------ leave approvals ----------------------------- */

const daysBetween = (from, to) => Math.round((new Date(to) - new Date(from)) / 86400000);

const leaveApproval = {
  id: 'leave-approval',
  title: 'Leave approvals',
  description: 'Leave requests applied for in the period, how each was decided and how quickly.',
  category: 'time',
  filters: TIME_FILTERS,

  run({ state, filters, asOf }) {
    const period = periodOf(filters, asOf, 3);
    const people = scopePeople(state, filters, { ignoreStatus: true });
    const personById = new Map(people.map((person) => [person.id, person]));
    const types = nameMap(state.leaveTypes);

    const requests = rows(state.leaveRequests)
      .filter((request) => personById.has(request.employeeId) && request.appliedOn >= period.from && request.appliedOn <= period.to)
      .sort((a, b) => b.appliedOn.localeCompare(a.appliedOn) || a.id.localeCompare(b.id));

    const decided = requests.filter((request) => request.decidedAt);
    const turnaround = decided.map((request) => Math.max(0, daysBetween(request.appliedOn, request.decidedAt.slice(0, 10))));
    const count = (status) => requests.filter((request) => request.status === status).length;

    return result({
      columns: [
        { key: 'employee', label: 'Employee', type: 'text' },
        { key: 'leaveType', label: 'Leave type', type: 'text' },
        { key: 'applied', label: 'Applied', type: 'date' },
        { key: 'start', label: 'From', type: 'date' },
        { key: 'end', label: 'To', type: 'date' },
        { key: 'days', label: 'Days', type: 'number' },
        { key: 'status', label: 'Status', type: 'text' },
        { key: 'decided', label: 'Decided', type: 'date' },
        { key: 'daysToDecide', label: 'Days to decide', type: 'number' },
      ],
      rows: requests.map((request) => ({
        employee: personById.get(request.employeeId).fullName,
        leaveType: types.get(request.leaveTypeId) || request.leaveTypeId,
        applied: request.appliedOn,
        start: request.startDate,
        end: request.endDate,
        days: request.days,
        status: request.status,
        decided: request.decidedAt ? request.decidedAt.slice(0, 10) : null,
        daysToDecide: request.decidedAt ? Math.max(0, daysBetween(request.appliedOn, request.decidedAt.slice(0, 10))) : null,
      })),
      summary: [
        { label: 'Requests', value: requests.length },
        { label: 'Approved', value: count('approved') },
        { label: 'Rejected', value: count('rejected') },
        { label: 'Waiting', value: count('pending') },
        { label: 'Approval rate', value: `${percent(count('approved'), count('approved') + count('rejected'))}%` },
        { label: 'Average days to decide', value: round(average(turnaround), 1) },
      ],
      chart: {
        type: 'donut',
        label: 'Requests by status',
        data: ['approved', 'rejected', 'pending', 'cancelled'].map((status) => ({ label: status, value: count(status) })),
      },
      notes: [periodNote(period), 'Approval rate is approved over approved plus rejected; cancelled and waiting requests are left out of it.'],
    });
  },
};

/* ---------------------------------- overtime -------------------------------- */

const overtime = {
  id: 'overtime',
  title: 'Overtime',
  description: 'Overtime hours by person, from the attendance records.',
  category: 'time',
  filters: TIME_FILTERS,

  run({ state, filters, asOf }) {
    const period = lastDays(filters, asOf, 30);
    const { people, records, departments } = attendanceOf(state, filters, period);
    const personById = new Map(people.map((person) => [person.id, person]));

    const data = [...byEmployee(records.filter((record) => record.overtimeMinutes > 0))]
      .map(([id, list]) => {
        const minutes = list.reduce((sum, record) => sum + record.overtimeMinutes, 0);
        return {
          employee: personById.get(id).fullName,
          department: departments.get(personById.get(id).departmentId) || null,
          daysWithOvertime: list.length,
          hours: round(minutes / 60, 1),
          averageHoursPerDay: round(minutes / 60 / list.length, 1),
        };
      })
      .sort((a, b) => b.hours - a.hours || a.employee.localeCompare(b.employee));

    const perDepartment = new Map();
    for (const row of data) perDepartment.set(row.department || 'No department', round((perDepartment.get(row.department || 'No department') || 0) + row.hours, 1));
    const monthly = new Set(records.filter((record) => record.overtimeMinutes > 0).map((record) => monthOf(record.date)));

    return result({
      columns: [
        { key: 'employee', label: 'Employee', type: 'text' },
        { key: 'department', label: 'Department', type: 'text' },
        { key: 'daysWithOvertime', label: 'Days with overtime', type: 'number' },
        { key: 'hours', label: 'Overtime hours', type: 'number' },
        { key: 'averageHoursPerDay', label: 'Average hours a day', type: 'number' },
      ],
      rows: data,
      summary: [
        { label: 'People with overtime', value: data.length },
        { label: 'Overtime hours', value: round(data.reduce((sum, row) => sum + row.hours, 0), 1) },
        { label: 'Most overtime', value: data[0] ? `${data[0].employee} (${data[0].hours} h)` : '—' },
      ],
      chart: { type: 'bar', label: 'Overtime hours by department', data: [...perDepartment].sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label, value })) },
      notes: [periodNote(period), monthly.size > 1 ? 'The period spans more than one month.' : 'Overtime is as recorded on each attendance record; it is not recalculated here.'],
    });
  },
};

module.exports = [attendance, lateArrivals, absences, leaveBalance, leaveApproval, overtime];
