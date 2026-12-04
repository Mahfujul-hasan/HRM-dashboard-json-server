/**
 * "Open it where it lives": the link under an answer that carries no blocks of its own.
 *
 * Most tools were built before answers had blocks. Rather than rewrite each, a tool's answer gets
 * one link: to the person it is about when it names one, otherwise to the module's page. The
 * answer's text is untouched, and a tool that built its own blocks is left alone.
 */

const B = require('./blocks');

const MODULE_PAGE = {
  employees: 'employees',
  recruitment: 'jobs',
  onboarding: 'onboarding',
  attendance: 'attendance',
  leave: 'leave-requests',
  payroll: 'payroll',
  performance: 'performance',
  training: 'training',
  documents: 'documents',
  announcements: 'announcements',
  surveys: 'surveys',
  reports: 'reports',
  dashboard: 'dashboard',
  'data-quality': 'employees',
};

const PAGE_LABEL = {
  employees: 'Employees',
  jobs: 'Recruitment',
  onboarding: 'Onboarding',
  attendance: 'Attendance',
  'leave-requests': 'Leave requests',
  payroll: 'Payroll',
  performance: 'Performance',
  training: 'Training',
  documents: 'Documents',
  announcements: 'Announcements',
  surveys: 'Surveys',
  reports: 'Reports',
  dashboard: 'the Dashboard',
};

/** A navigate block for an answer that has none, or null when there is nowhere better to send HR. */
function openInPage(engine, result) {
  const person = (result.sources || []).find((item) => item.kind === 'employee' && /^[A-Za-z0-9_-]{1,64}$/.test(item.id || ''));
  if (person) return B.navigate({ label: `Open ${person.label || 'the employee'}`, ref: B.ref.employee(person.id) });
  const page = MODULE_PAGE[engine.module];
  return page ? B.navigate({ label: `Open ${PAGE_LABEL[page]}`, ref: B.ref.page(page) }) : null;
}

module.exports = { openInPage };
