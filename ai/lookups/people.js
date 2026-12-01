/**
 * Lookups for employees, reporting lines, departments and designations.
 *
 * Each handler answers one kind of question from the records and steps aside (returns null) when
 * the sentence does not name what it needs, so a general question reaches the next handler instead
 * of being answered about the wrong person.
 */

const { findEmployees } = require('../employee-match');
const {
  B,
  departmentName,
  designationTitle,
  label,
  looked,
  nameOf,
  plural,
  sentenceAnswer,
  shortYear,
  tableAnswer,
} = require('./kit');

const personRow = (db, employee, extra = []) => ({
  cells: [employee.fullName, designationTitle(db, employee.designationId), departmentName(db, employee.departmentId), ...extra],
  ref: B.ref.employee(employee.id),
});

const PEOPLE_COLUMNS = [{ label: 'Name' }, { label: 'Designation' }, { label: 'Department' }];

const ATTRIBUTES = [
  { key: 'designation', words: /\b(designation|job title|title|role|position)\b/i, say: (db, e) => `${e.fullName} is ${designationTitle(db, e.designationId)}.` },
  { key: 'department', words: /\bdepartment\b/i, say: (db, e) => `${e.fullName} works in ${departmentName(db, e.departmentId)}.` },
  {
    key: 'manager',
    words: /\b(manager|reports? to|boss|supervisor)\b/i,
    say: (db, e) => (e.reportingManagerId ? `${e.fullName} reports to ${nameOf(db, e.reportingManagerId)}.` : `${e.fullName} has no reporting manager recorded.`),
  },
  { key: 'email', words: /\be-?mail\b/i, say: (db, e) => `${e.fullName}’s official email is ${e.officialEmail}.` },
  { key: 'phone', words: /\b(phone|mobile|number|contact)\b/i, say: (db, e) => `${e.fullName}’s phone number is ${e.phone}.` },
  { key: 'joining', words: /\b(joining date|joined|start date|hire date|when did .* join)\b/i, say: (db, e) => `${e.fullName} joined on ${shortYear(e.joiningDate)}.` },
  { key: 'status', words: /\b(status|still (here|employed|active))\b/i, say: (db, e) => `${e.fullName} is ${e.status}.` },
  { key: 'work-mode', words: /\b(work mode|remote|hybrid|on-?site|work from home)\b/i, say: (db, e) => `${e.fullName} works ${e.workMode}.` },
  {
    key: 'location',
    words: /\b(location|office|based|where does)\b/i,
    say: (db, e) => {
      const place = db.byId('locations', e.locationId);
      return `${e.fullName} is based at ${place ? place.name : 'an unknown location'}.`;
    },
  },
  { key: 'employment-type', words: /\b(employment type|full-?time|part-?time|contract|intern)\b/i, say: (db, e) => `${e.fullName} is ${label(e.employmentType).toLowerCase()}.` },
];

const named = (db, message) => {
  const found = findEmployees(db, ` ${message} `);
  return found.length === 1 ? found[0] : null;
};

module.exports = [
  {
    // "what is Priya's designation", "who is Priya's manager", "what's his email": one fact, with a link.
    key: 'employee-fact',
    patterns: [/\b(what|who|which|when|where)\b.{0,60}\b(designation|job title|title|role|position|department|manager|e-?mail|phone|mobile|joining date|joined|status|work mode|location|employment type)\b/i, /['’]s (designation|job title|title|role|department|manager|e-?mail|phone|joining date|status|work mode|location)\b/i],
    run({ db, message }) {
      const employee = named(db, message);
      if (!employee) return null;
      const attribute = ATTRIBUTES.find((item) => item.words.test(message));
      if (!attribute) return null;
      return sentenceAnswer({
        text: attribute.say(db, employee),
        ref: B.ref.employee(employee.id),
        linkLabel: `Open ${employee.fullName}`,
        stats: [
          { label: 'Employee', value: employee.fullName, hint: employee.employeeId },
          { label: 'Designation', value: designationTitle(db, employee.designationId) },
          { label: 'Department', value: departmentName(db, employee.departmentId) },
        ],
        sources: [looked('employees', `${employee.fullName}, ${employee.employeeId}`)],
        data: { employeeId: employee.id, attribute: attribute.key },
      });
    },
  },

  {
    // "who reports to Priya", "Priya's direct reports"
    key: 'direct-reports',
    patterns: [/\b(reports? to|reporting to|direct reports?|who works (for|under)|team (of|under)|manages?|managed by)\b/i],
    run({ db, message }) {
      const manager = named(db, message);
      if (!manager) return null;
      const reports = db.get('employees').filter((item) => item.reportingManagerId === manager.id && item.status !== 'resigned');
      if (!reports.length) {
        return sentenceAnswer({
          text: `Nobody reports to ${manager.fullName} in the records.`,
          ref: B.ref.employee(manager.id),
          linkLabel: `Open ${manager.fullName}`,
          sources: [looked('employees', 'reporting lines')],
          data: { managerId: manager.id, count: 0 },
        });
      }
      return tableAnswer({
        text: `${plural(reports.length, 'person', 'people')} report${reports.length === 1 ? 's' : ''} to ${manager.fullName}.`,
        title: `Reports to ${manager.fullName}`,
        columns: PEOPLE_COLUMNS,
        rows: reports.map((item) => personRow(db, item)),
        ref: B.ref.employee(manager.id),
        linkLabel: `Open ${manager.fullName}`,
        sources: [looked('employees', 'reporting lines')],
        data: { managerId: manager.id, count: reports.length },
      });
    },
  },

  {
    // Lists by what the employee record says: status, no manager, skill, type, work mode, location.
    key: 'employee-list',
    patterns: [/\b(list|show|which|who|find|get|how many|any)\b.{0,50}\b(employees?|people|staff|everyone|anyone)\b/i, /\b(employees?|people|staff)\b.{0,40}\b(without|with|who|that|in)\b/i],
    run({ db, message }) {
      const lower = message.toLowerCase();
      const filters = [];
      let rows = db.get('employees');
      let page = {};

      const status = lower.match(/\b(inactive|resigned|terminated|retired|active|on probation|probation)\b/);
      if (status && !/\bon probation\b|\bprobation\b/.test(status[0])) {
        rows = rows.filter((item) => item.status === status[0]);
        filters.push(status[0]);
        page = { status: status[0] };
      }
      if (/\b(without|no) (a )?(reporting )?manager\b/.test(lower)) {
        rows = rows.filter((item) => !item.reportingManagerId && item.status !== 'resigned');
        filters.push('with no reporting manager');
      }
      const skill = lower.match(/\b(?:with|who (?:know|knows|have|has)|skilled in|skills? (?:in|like)|knowing)\s+([a-z0-9+#.\- ]{2,30}?)(?:\s+skills?|\s+experience|\?|$)/);
      if (skill) {
        const wanted = skill[1].trim();
        rows = rows.filter((item) => (item.skills || []).some((entry) => String(entry.name || entry).toLowerCase().includes(wanted)));
        filters.push(`with ${wanted} skills`);
      }
      const type = lower.match(/\b(full-time|part-time|contract|intern)\b/);
      if (type) {
        rows = rows.filter((item) => item.employmentType === type[1]);
        filters.push(type[1]);
        page = { ...page, employmentType: type[1] };
      }
      const mode = lower.match(/\b(remote|hybrid|on-site)\b/);
      if (mode) {
        rows = rows.filter((item) => item.workMode === mode[1]);
        filters.push(`working ${mode[1]}`);
      }
      const place = db.get('locations').find((item) => lower.includes(item.name.toLowerCase()));
      if (place) {
        rows = rows.filter((item) => item.locationId === place.id);
        filters.push(`at ${place.name}`);
        page = { ...page, locationId: place.id };
      }
      const designation = db
        .get('designations')
        .filter((item) => lower.includes(item.title.toLowerCase()))
        .sort((a, b) => b.title.length - a.title.length)[0];
      if (designation) {
        rows = rows.filter((item) => item.designationId === designation.id);
        filters.push(`as ${designation.title}`);
        page = { ...page, designationId: designation.id };
      }

      // Nothing here narrowed the list: it is not this lookup's question.
      if (!filters.length) return null;

      const text = rows.length
        ? `${plural(rows.length, 'employee')} ${filters.join(', ')}.`
        : `No employee matches: ${filters.join(', ')}.`;
      return tableAnswer({
        text,
        title: 'Employees',
        columns: [...PEOPLE_COLUMNS, { label: 'Status' }],
        rows: rows.map((item) => personRow(db, item, [label(item.status)])),
        ref: B.ref.page('employees', page),
        linkLabel: 'Open Employees',
        sources: [looked('employees', `${db.get('employees').length} employee records`)],
        data: { count: rows.length, filters },
      });
    },
  },

  {
    // "which department is the biggest", "list all departments", "how many departments"
    key: 'departments-overview',
    patterns: [/\b(list|show|all|which|how many|biggest|largest|smallest)\b.{0,30}\bdepartments?\b/i, /\bdepartments?\b.{0,30}\b(biggest|largest|smallest|most|least)\b/i],
    run({ db, message }) {
      if (/\b(in|of|from|under|within) (the )?[a-z]/i.test(message) && db.get('departments').some((item) => message.toLowerCase().includes(item.name.toLowerCase()))) return null;
      const top = db.get('departments').filter((item) => item.parentId === null);
      const active = db.get('employees').filter((item) => item.status !== 'resigned');
      const parentOf = (id) => {
        const department = db.byId('departments', id);
        return department && department.parentId ? department.parentId : id;
      };
      const counts = new Map(top.map((item) => [item.id, 0]));
      for (const employee of active) {
        const root = parentOf(employee.departmentId);
        if (counts.has(root)) counts.set(root, counts.get(root) + 1);
      }
      const ordered = [...top].sort((a, b) => counts.get(b.id) - counts.get(a.id));
      const biggest = /\b(biggest|largest|most)\b/i.test(message);
      const smallest = /\b(smallest|least)\b/i.test(message);
      const lead = ordered[0];
      const tail = ordered[ordered.length - 1];
      const text = biggest
        ? `${lead.name} is the biggest department, with ${plural(counts.get(lead.id), 'person', 'people')}.`
        : smallest
          ? `${tail.name} is the smallest department, with ${plural(counts.get(tail.id), 'person', 'people')}.`
          : `There are ${top.length} departments. ${lead.name} is the biggest, with ${plural(counts.get(lead.id), 'person', 'people')}.`;
      return tableAnswer({
        text,
        title: 'Departments, by headcount (teams counted in their department)',
        columns: [{ label: 'Department' }, { label: 'Head' }, { label: 'People', align: 'right' }],
        rows: ordered.map((item) => ({
          cells: [item.name, item.headEmployeeId ? nameOf(db, item.headEmployeeId) : '—', counts.get(item.id)],
          ref: B.ref.page('employees', { departmentId: item.id }),
        })),
        chart: { title: 'People by department', kind: 'bar', unit: 'people', data: ordered.slice(0, 12).map((item) => ({ label: item.name, value: counts.get(item.id) })) },
        ref: B.ref.page('departments'),
        linkLabel: 'Open Departments',
        sources: [looked('departments', `${top.length} departments, ${active.length} people`)],
        data: { departments: top.length },
      });
    },
  },

  {
    // "who heads Engineering", "head of Sales", "who leads the finance department"
    key: 'department-head',
    patterns: [/\b(who|which)\b.{0,15}\b(heads?|leads?|runs?|manages?|is (the )?(head|lead|manager|director))\b/i, /\b(head|lead|manager|director) of\b/i],
    run({ db, message }) {
      const lower = message.toLowerCase();
      const department = db
        .get('departments')
        .filter((item) => lower.includes(item.name.toLowerCase()))
        .sort((a, b) => b.name.length - a.name.length)[0];
      if (!department) return null;
      if (!department.headEmployeeId) {
        return sentenceAnswer({
          text: `${department.name} has no head recorded.`,
          ref: B.ref.page('departments'),
          linkLabel: 'Open Departments',
          sources: [looked('departments', department.name)],
          data: { departmentId: department.id },
        });
      }
      const head = db.byId('employees', department.headEmployeeId);
      return sentenceAnswer({
        text: `${nameOf(db, department.headEmployeeId)} heads ${department.name}.`,
        ref: head ? B.ref.employee(head.id) : B.ref.page('departments'),
        linkLabel: head ? `Open ${head.fullName}` : 'Open Departments',
        sources: [looked('departments', department.name)],
        data: { departmentId: department.id, headEmployeeId: department.headEmployeeId },
      });
    },
  },

  {
    // "show teams in Engineering", "sub-departments of Sales"
    key: 'teams-in-department',
    patterns: [/\b(teams?|sub-?departments?|units?)\b.{0,25}\b(in|of|under|within)\b/i],
    run({ db, message }) {
      const lower = message.toLowerCase();
      const department = db
        .get('departments')
        .filter((item) => lower.includes(item.name.toLowerCase()))
        .sort((a, b) => b.name.length - a.name.length)[0];
      if (!department) return null;
      const teams = db.get('departments').filter((item) => item.parentId === department.id);
      if (!teams.length) {
        return sentenceAnswer({
          text: `${department.name} has no teams under it.`,
          ref: B.ref.page('departments'),
          linkLabel: 'Open Departments',
          sources: [looked('departments', department.name)],
          data: { departmentId: department.id, count: 0 },
        });
      }
      const staff = (id) => db.get('employees').filter((item) => item.departmentId === id && item.status !== 'resigned').length;
      return tableAnswer({
        text: `${department.name} has ${plural(teams.length, 'team')}.`,
        title: `Teams in ${department.name}`,
        columns: [{ label: 'Team' }, { label: 'Head' }, { label: 'People', align: 'right' }],
        rows: teams.map((item) => ({
          cells: [item.name, item.headEmployeeId ? nameOf(db, item.headEmployeeId) : '—', staff(item.id)],
          ref: B.ref.page('employees', { departmentId: item.id }),
        })),
        ref: B.ref.page('departments'),
        linkLabel: 'Open Departments',
        sources: [looked('departments', department.name)],
        data: { departmentId: department.id, count: teams.length },
      });
    },
  },

  {
    // "which designations exist", "list job titles"
    key: 'designations-list',
    patterns: [/\b(designations?|job titles?|positions|roles)\b.{0,20}\b(exist|are there|do we have|available|list)\b/i, /\b(list|show|all|which)\b.{0,15}\b(designations?|job titles?)\b/i],
    run({ db }) {
      const designations = db.get('designations');
      const staff = (id) => db.get('employees').filter((item) => item.designationId === id && item.status !== 'resigned').length;
      const rows = [...designations]
        .map((item) => ({ item, people: staff(item.id) }))
        .sort((a, b) => b.people - a.people);
      return tableAnswer({
        text: `There are ${designations.length} designations. ${rows[0].item.title} has the most people (${rows[0].people}).`,
        title: 'Designations, by people',
        columns: [{ label: 'Designation' }, { label: 'Department' }, { label: 'Level' }, { label: 'People', align: 'right' }],
        rows: rows.map(({ item, people }) => ({
          cells: [item.title, departmentName(db, item.departmentId), label(item.level), people],
          ref: B.ref.page('employees', { designationId: item.id }),
        })),
        ref: B.ref.page('departments'),
        linkLabel: 'Open Departments',
        sources: [looked('designations', `${designations.length} designations`)],
        data: { count: designations.length },
      });
    },
  },
];
