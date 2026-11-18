/* Which action name an audit entry is stored under. Run: node audit-test.js */
const assert = require('assert');
const { resolveAction } = require('./audit');

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`ok  ${name}`);
}

check('a plain update keeps entity.method', () => {
  assert.strictEqual(resolveAction('employee', 'update', { oldValue: { a: 1 }, newValue: { a: 2 } }), 'employee.update');
});

check('a leave approval keeps its status action', () => {
  assert.strictEqual(
    resolveAction('leaveRequest', 'update', { oldValue: { status: 'pending' }, newValue: { status: 'approved' } }),
    'leave.approve',
  );
});

check('filling in approvedBy on a salary structure is an approval', () => {
  assert.strictEqual(
    resolveAction('salaryStructure', 'update', { oldValue: { approvedBy: null }, newValue: { approvedBy: 'u_1' } }),
    'salary.approve',
  );
});

check('retiring a structure is not an approval', () => {
  assert.strictEqual(
    resolveAction('salaryStructure', 'update', { oldValue: { isCurrent: true }, newValue: { isCurrent: false } }),
    'salaryStructure.update',
  );
});

check('changing an already-approved structure is not a fresh approval', () => {
  assert.strictEqual(
    resolveAction('salaryStructure', 'update', { oldValue: { approvedBy: 'u_1' }, newValue: { approvedBy: 'u_2' } }),
    'salaryStructure.update',
  );
});

check('a structure that replaces another is a revision', () => {
  assert.strictEqual(
    resolveAction('salaryStructure', 'create', { oldValue: null, newValue: { previousStructureId: 'sal_1' } }),
    'salary.revise',
  );
});

check('a first structure is a plain create', () => {
  assert.strictEqual(
    resolveAction('salaryStructure', 'create', { oldValue: null, newValue: { previousStructureId: null } }),
    'salaryStructure.create',
  );
});

console.log(`\n${passed} checks passed`);
