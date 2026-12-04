/**
 * Lookups for attendance, leave and the holiday calendar.
 *
 * Counted from the day-by-day attendance records and the leave requests as they stand. A person
 * who was on approved leave is not counted as absent, and a day nobody recorded is not guessed.
 */

const { findEmployees } = require('../employee-match');
const { B, addDays, departmentName, label, looked, nameOf, period, plural, sentenceAnswer, short, shortYear, tableAnswer, ymd } = require('./kit');

const ATTENDED = new Set(['present', 'late', 'half-day', 'work-from-home', 'on-duty']);

const hours = (minutes) => `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;

const inPeriod = (record, range) => record.date >= range.from && record.date <= range.to;

module.exports = [
  {
    // "show Priya's attendance this month", "was Priya late last week"
    key: 'attendance-person',
    patterns: [/\b(attendance|late|absent|absence|present|check-?ins?|worked|punctual)\b/i],
    run({ db, message, now }) {
      const found = findEmployees(db, ` ${message} `);
      if (found.length !== 1) return null;
      const employee = found[0];
      const range = period(message, now, 'this month');
      const rows = db.get('attendance').filter((item) => item.employeeId === employee.id && inPeriod(item, range));
      if (!rows.length) {
        return sentenceAnswer({
          text: `There are no attendance records for ${employee.fullName} for ${range.label}.`,
          ref: B.ref.page('attendance'),
          linkLabel: 'Open Attendance',
          sources: [looked('attendance', `${employee.fullName}, ${range.label}`)],
          data: { employeeId: employee.id, count: 0 },
        });
      }
      const byStatus = new Map();
      for (const item of rows) byStatus.set(item.status, (byStatus.get(item.status) || 0) + 1);
      const late = rows.reduce((sum, item) => sum + (item.lateMinutes || 0), 0);
      const worked = rows.reduce((sum, item) => sum + (item.workedMinutes || 0), 0);
      const overtime = rows.reduce((sum, item) => sum + (item.overtimeMinutes || 0), 0);
      const attended = rows.filter((item) => ATTENDED.has(item.status)).length;
      return tableAnswer({
        text: `${employee.fullName}, ${range.label}: ${attended} of ${plural(rows.length, 'recorded day')} attended, ${byStatus.get('absent') || 0} absent, ${byStatus.get('late') || 0} late.`,
        title: `${employee.fullName}: attendance, ${range.label}`,
        columns: [{ label: 'Status' }, { label: 'Days', align: 'right' }],
        rows: [...byStatus.entries()].sort((a, b) => b[1] - a[1]).map(([status, count]) => ({ cells: [label(status), count], ref: B.ref.employee(employee.id) })),
        stats: [
          { label: 'Hours worked', value: hours(worked) },
          { label: 'Late by', value: hours(late), tone: late ? 'warn' : 'good' },
          { label: 'Overtime', value: hours(overtime) },
        ],
        ref: B.ref.employee(employee.id),
        linkLabel: `Open ${employee.fullName}`,
        sources: [looked('attendance', `${rows.length} records, ${range.label}`)],
        data: { employeeId: employee.id, days: rows.length, attended },
      });
    },
  },

  {
    // "attendance rate last month", "what is our attendance percentage"
    key: 'attendance-rate',
    patterns: [/\battendance\b.{0,20}\b(rate|percentage|percent|%)\b/i, /\b(rate|percentage)\b.{0,15}\battendance\b/i, /\bhow (good|well|is)\b.{0,15}\battendance\b/i],
    run({ db, message, now }) {
      const range = period(message, now, 'last month');
      const records = db.get('attendance').filter((item) => inPeriod(item, range) && item.status !== 'leave');
      if (!records.length) {
        return sentenceAnswer({
          text: `There are no attendance records for ${range.label}.`,
          ref: B.ref.page('attendance'),
          linkLabel: 'Open Attendance',
          sources: [looked('attendance', range.label)],
          data: { count: 0 },
        });
      }
      const attended = records.filter((item) => ATTENDED.has(item.status)).length;
      const rate = Math.round((attended / records.length) * 1000) / 10;

      const people = new Map();
      for (const item of records) {
        const employee = db.byId('employees', item.employeeId);
        if (!employee) continue;
        const entry = people.get(employee.departmentId) || { all: 0, attended: 0 };
        entry.all += 1;
        if (ATTENDED.has(item.status)) entry.attended += 1;
        people.set(employee.departmentId, entry);
      }
      const rows = [...people.entries()]
        .map(([id, entry]) => ({ id, rate: Math.round((entry.attended / entry.all) * 1000) / 10 }))
        .sort((a, b) => a.rate - b.rate);

      return tableAnswer({
        text: `Attendance for ${range.label} was ${rate}%: ${attended} of ${records.length} working days were attended (leave days are not counted).`,
        title: 'Attendance rate by department, lowest first',
        columns: [{ label: 'Department' }, { label: 'Rate', align: 'right' }],
        rows: rows.map((item) => ({ cells: [departmentName(db, item.id), `${item.rate}%`], ref: B.ref.page('attendance', { departmentId: item.id }) })),
        stats: [{ label: 'Attendance rate', value: `${rate}%`, hint: range.label, tone: rate >= 90 ? 'good' : 'warn' }],
        ref: B.ref.page('attendance'),
        linkLabel: 'Open Attendance',
        sources: [looked('attendance', `${records.length} records, ${range.label}`)],
        data: { rate, days: records.length },
      });
    },
  },

  {
    // "who has missing check-outs", "overtime this month"
    key: 'attendance-exceptions',
    patterns: [/\b(missing|no|without)\b.{0,10}\bcheck-?outs?\b/i, /\bforgot(ten)? to (check|clock) ?out\b/i, /\bovertime\b/i],
    run({ db, message, now }) {
      if (/\b(rule|policy|pay|rate|paid|allowed)\b/i.test(message)) return null;
      const missing = /check-?outs?|clock ?out/i.test(message);
      const range = period(message, now, 'this month');
      const records = db.get('attendance').filter((item) => inPeriod(item, range));

      if (missing) {
        const rows = records.filter((item) => item.checkIn && !item.checkOut).sort((a, b) => b.date.localeCompare(a.date));
        return tableAnswer({
          text: rows.length ? `${plural(rows.length, 'day')} with a check-in and no check-out in ${range.label}.` : `Every check-in in ${range.label} has a check-out.`,
          title: 'Missing check-outs',
          columns: [{ label: 'Employee' }, { label: 'Date' }, { label: 'Checked in' }],
          rows: rows.map((item) => ({ cells: [nameOf(db, item.employeeId), short(item.date), item.checkIn], ref: B.ref.employee(item.employeeId) })),
          ref: B.ref.page('attendance', rows[0] ? { date: rows[0].date } : {}),
          linkLabel: 'Open Attendance',
          sources: [looked('attendance', `${records.length} records, ${range.label}`)],
          data: { count: rows.length },
        });
      }

      const totals = new Map();
      for (const item of records) if (item.overtimeMinutes > 0) totals.set(item.employeeId, (totals.get(item.employeeId) || 0) + item.overtimeMinutes);
      const rows = [...totals.entries()].sort((a, b) => b[1] - a[1]);
      const all = rows.reduce((sum, [, minutes]) => sum + minutes, 0);
      return tableAnswer({
        text: rows.length ? `${plural(rows.length, 'person', 'people')} worked overtime in ${range.label}: ${hours(all)} in all.` : `Nobody has recorded overtime in ${range.label}.`,
        title: 'Overtime, most first',
        columns: [{ label: 'Employee' }, { label: 'Overtime', align: 'right' }],
        rows: rows.map(([id, minutes]) => ({ cells: [nameOf(db, id), hours(minutes)], ref: B.ref.employee(id) })),
        ref: B.ref.page('attendance'),
        linkLabel: 'Open Attendance',
        sources: [looked('attendance', `${records.length} records, ${range.label}`)],
        data: { people: rows.length, minutes: all },
      });
    },
  },

  {
    // "upcoming holidays", "is Friday a holiday", "company holidays"
    key: 'holidays-upcoming',
    patterns: [/\bholidays?\b/i, /\bpublic holiday\b/i, /\bdays? off\b/i],
    run({ db, now }) {
      const today = ymd(now);
      const rows = db
        .get('holidays')
        .filter((item) => item.date >= today)
        .sort((a, b) => a.date.localeCompare(b.date))
        .slice(0, 12);
      if (!rows.length) {
        return sentenceAnswer({
          text: 'No upcoming holidays are on the calendar.',
          ref: B.ref.page('settings'),
          linkLabel: 'Open Settings',
          sources: [looked('holidays', 'holiday calendar')],
          data: { count: 0 },
        });
      }
      return tableAnswer({
        text: `The next holiday is ${rows[0].name} on ${shortYear(rows[0].date)}. ${plural(rows.length, 'holiday')} are listed below.`,
        title: 'Upcoming holidays',
        columns: [{ label: 'Holiday' }, { label: 'Date' }, { label: 'Type' }],
        rows: rows.map((item) => ({ cells: [item.name, shortYear(item.date), label(item.type)] })),
        ref: B.ref.page('settings'),
        linkLabel: 'Open Settings',
        sources: [looked('holidays', `${db.get('holidays').length} holidays`)],
        data: { count: rows.length },
      });
    },
  },

  {
    // "how many leave days were taken this year", "leave used by type"
    key: 'leave-taken',
    patterns: [/\bleave\b.{0,30}\b(taken|used|consumed|spent)\b/i, /\b(taken|used)\b.{0,20}\bleave\b/i, /\bhow many\b.{0,20}\bleave days?\b/i],
    run({ db, message, now }) {
      if (/\b(left|remaining|balance|available)\b/i.test(message)) return null;
      const range = period(message, now, 'this year');
      const requests = db.get('leaveRequests').filter((item) => item.status === 'approved' && item.startDate <= range.to && item.endDate >= range.from);
      const totals = new Map();
      for (const item of requests) totals.set(item.leaveTypeId, (totals.get(item.leaveTypeId) || 0) + item.days);
      const rows = [...totals.entries()].sort((a, b) => b[1] - a[1]);
      const all = rows.reduce((sum, [, days]) => sum + days, 0);
      const typeName = (id) => (db.byId('leaveTypes', id) || {}).name || 'Other';
      return tableAnswer({
        text: requests.length ? `${all} days of approved leave fall in ${range.label}, across ${plural(requests.length, 'request')}.` : `No approved leave falls in ${range.label}.`,
        title: `Approved leave, ${range.label}`,
        columns: [{ label: 'Leave type' }, { label: 'Days', align: 'right' }],
        rows: rows.map(([id, days]) => ({ cells: [typeName(id), days], ref: B.ref.page('leave-requests', { status: 'approved', leaveTypeId: id }) })),
        chart: rows.length ? { title: 'Days by leave type', kind: 'bar', unit: 'days', data: rows.map(([id, days]) => ({ label: typeName(id), value: days })) } : undefined,
        ref: B.ref.page('leave-requests', { status: 'approved' }),
        linkLabel: 'Open Leave requests',
        sources: [looked('leaveRequests', `${requests.length} approved requests, ${range.label}`)],
        data: { days: all, requests: requests.length },
      });
    },
  },

  {
    // "who is away next week", "leave calendar for next month", "who is off tomorrow"
    key: 'leave-calendar',
    patterns: [/\b(who|which|anyone|anybody)\b.{0,15}\b(is|are|will be)\b.{0,10}\b(away|off|out|on leave)\b/i, /\bleave calendar\b/i, /\b(away|on leave|off)\b.{0,15}\b(next week|this week|tomorrow|next month|this month|last week)\b/i],
    run({ db, message, now }) {
      const range = period(message, now, 'this week');
      // "today" is the on-leave lookup's own answer.
      if (range.from === range.to && range.from === ymd(now)) return null;
      const rows = db
        .get('leaveRequests')
        .filter((item) => item.status === 'approved' && item.startDate <= range.to && item.endDate >= range.from)
        .sort((a, b) => a.startDate.localeCompare(b.startDate));
      const typeName = (id) => (db.byId('leaveTypes', id) || {}).name || 'Leave';
      return tableAnswer({
        text: rows.length ? `${plural(rows.length, 'person', 'people')} on approved leave ${range.label}.` : `Nobody has approved leave ${range.label}.`,
        title: `Away ${range.label}`,
        columns: [{ label: 'Employee' }, { label: 'From' }, { label: 'To' }, { label: 'Type' }],
        rows: rows.map((item) => ({ cells: [nameOf(db, item.employeeId), short(item.startDate), short(item.endDate), typeName(item.leaveTypeId)], ref: B.ref.employee(item.employeeId) })),
        ref: B.ref.page('leave-requests', { status: 'approved' }),
        linkLabel: 'Open Leave requests',
        sources: [looked('leaveRequests', `approved leave, ${range.label}`)],
        data: { count: rows.length, from: range.from, to: range.to },
      });
    },
  },

  {
    // "which leave types exist", "how many days of sick leave do we give"
    key: 'leave-types-list',
    patterns: [/\bleave types?\b/i, /\b(types|kinds) of leave\b/i, /\bwhich leaves?\b.{0,15}\b(exist|do we (have|offer|give))\b/i],
    run({ db }) {
      const types = db.get('leaveTypes').filter((item) => item.active !== false);
      return tableAnswer({
        text: `${plural(types.length, 'leave type')} in use: ${types.map((item) => item.name).join(', ')}.`,
        title: 'Leave types',
        columns: [{ label: 'Type' }, { label: 'Days a year', align: 'right' }, { label: 'Paid' }, { label: 'Carry forward' }],
        rows: types.map((item) => ({ cells: [item.name, item.annualQuota, item.paid ? 'Yes' : 'No', item.carryForward ? `up to ${item.maxCarryForward}` : 'No'] })),
        ref: B.ref.page('settings'),
        linkLabel: 'Open Settings',
        sources: [looked('leaveTypes', `${types.length} active leave types`)],
        data: { count: types.length },
      });
    },
  },
];

