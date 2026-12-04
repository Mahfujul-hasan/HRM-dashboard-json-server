/**
 * Which employees a sentence names. Shared by the router and the data lookups, so "show Priya's
 * profile" and "who reports to Priya" mean the same Priya.
 */

/** Employees whose name appears in the text. */
function findEmployees(db, text) {
  const haystack = String(text).toLowerCase();
  return db
    .get('employees')
    .filter((employee) => {
      const full = employee.fullName.toLowerCase();
      if (haystack.includes(full)) return true;
      if (employee.employeeId && haystack.includes(employee.employeeId.toLowerCase())) return true;
      // A distinctive single name is enough, as long as it is not a very short token.
      return employee.lastName.length > 3 && haystack.includes(` ${employee.lastName.toLowerCase()}`);
    })
    .slice(0, 5);
}

module.exports = { findEmployees };
