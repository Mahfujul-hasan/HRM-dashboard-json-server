const fs = require("fs");
const path = require("path");
const jsonServer = require("json-server");
const { createAuthRoutes } = require("./auth");
const { createAuditMiddleware } = require("./audit");
const { createSimulation } = require("./simulate");
const { createUploadRoutes } = require("./uploads");
const { createAiRoutes } = require("./ai");
const { createSearchMiddleware } = require("./search");
const { createLeaveRoutes } = require("./leave");
const { createPayrollRoutes } = require("./payroll");
const { createStatsRoutes } = require("./stats");
const { createReportRoutes } = require("./reports");
const { createSystemRoutes } = require("./system");

// DB_FILE env lets you run against a copy (e.g. to try changes without touching db.json).
const DB_FILE = process.env.DB_FILE || path.join(__dirname, "db.json");

/**
 * json-server 0.17 answers 404 for a collection missing from db.json (even for POST),
 * so every collection the dashboard talks to is created on start-up.
 */
const COLLECTIONS = [
  "users",
  "employees",
  "departments",
  "designations",
  "locations",
  "attendance",
  "leaveTypes",
  "leaveRequests",
  "leaveBalances",
  "holidays",
  "salaryStructures",
  "payrollRuns",
  "payslips",
  "jobs",
  "candidates",
  "interviews",
  "candidateEmails",
  "onboarding",
  "onboardingTasks",
  "performanceCycles",
  "performanceReviews",
  "goals",
  "trainings",
  "trainingEnrollments",
  "documents",
  "announcements",
  "surveys",
  "surveyResponses",
  "notifications",
  "auditLogs",
  "aiRuns",
  "attendanceFlags",
  "aiConversations",
];

/**
 * Single-object resources (json-server serves these at `/settings`).
 * The default comes from the seed generator so a hand-made db.json gets the same shape
 * `npm run seed` produces.
 */
const SINGLETONS = {
  settings: require("./seed/system").buildSettings(),
};

/** The demo login, so a fresh database is usable before anything is seeded. */
const DEFAULT_USER = require("./seed/system").HR_USER;

function ensureShape() {
  // db.json is generated (and git-ignored), so a fresh clone starts with an empty one.
  if (!fs.existsSync(DB_FILE)) {
    fs.writeFileSync(DB_FILE, JSON.stringify({ users: [DEFAULT_USER] }, null, 2) + "\n");
    console.log(`Created ${path.basename(DB_FILE)} — run "npm run seed" to fill it with demo data.`);
  }

  const db = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
  const added = [];

  if (!Array.isArray(db.users) || !db.users.length) db.users = [DEFAULT_USER];

  for (const name of COLLECTIONS) {
    if (!Array.isArray(db[name])) {
      db[name] = [];
      added.push(name);
    }
  }
  for (const [name, value] of Object.entries(SINGLETONS)) {
    if (db[name] === undefined) {
      db[name] = value;
      added.push(name);
    }
  }

  if (!added.length) return;
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2) + "\n");
  console.log(`Created collections: ${added.join(", ")}`);
}

ensureShape();

const server = jsonServer.create();
/**
 * json-server removes "dependent" records when something is deleted, by treating every field
 * that ends in `Id` as a foreign key. A record with a null one — an attendance day with no
 * `leaveRequestId` — makes that check throw, so every DELETE did its work and then answered 500.
 * Nothing here uses json-server's relations (_expand / _embed), and deleting a department should
 * never silently delete people, so the suffix is set to one no field has.
 */
const router = jsonServer.router(DB_FILE, { foreignKeySuffix: "__no_foreign_keys__" });
const middlewares = jsonServer.defaults();

const port = process.env.PORT || 8080;

/**
 * json-server keeps the database in memory and never re-reads the file, so `npm run seed`
 * (or a hand edit) while the server runs would leave it serving stale data — and the next
 * write would overwrite the file with that stale state. Watch the file and reload the
 * in-memory state when it changes on disk. Our own writes leave file == memory, so they are
 * ignored. Set WATCH=off to disable.
 */
function watchDbFile() {
  const dir = path.dirname(DB_FILE);
  const name = path.basename(DB_FILE);
  let timer = null;

  fs.watch(dir, (event, file) => {
    if (file !== name) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      let onDisk;
      try {
        onDisk = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
      } catch (err) {
        // Half-written file (seed still running) — the next change event retries.
        return;
      }
      if (JSON.stringify(onDisk) === JSON.stringify(router.db.getState())) return;
      router.db.setState(onDisk);
      console.log(`${name} changed on disk — reloaded.`);
    }, 500);
  });
}

if (process.env.WATCH !== "off") watchDbFile();

server.use(middlewares);
server.use(jsonServer.bodyParser);
// `?_delay=…` / `?_fail=…` and the SIM_* env vars, for testing loading and error states.
server.use(createSimulation());
// ?q= on /employees searches names of department, designation, location, skills, phones.
server.use(createSearchMiddleware(router));
// Identifies the caller and audits every create/update/delete on a tracked collection.
/**
 * A collection that starts empty would number its first record 1, and a numeric id does not
 * match the string id in the URL, so the audit entry for the next change to it loses the record.
 * Decisions on AI flags are created from the dashboard into such a collection: give them a
 * string id like every other record has.
 */
server.use((req, _res, next) => {
  if (req.method === "POST" && req.path === "/attendanceFlags" && req.body && !req.body.id) {
    req.body.id = `flg_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  }
  next();
});

server.use(createAuditMiddleware(router));
// Mock auth (/auth/login, /auth/logout, /auth/forgot-password, /auth/reset-password,
// /auth/verify-otp, /auth/me) — local development only, see auth.js.
server.use(createAuthRoutes(router));
// /leave/requests/:id/decision — approve, reject or cancel: request, balance and attendance together.
server.use(createLeaveRoutes(router));
// /payroll/preview — the month's pay, calculated and returned without writing anything.
server.use(createPayrollRoutes(router));
// /uploads — multipart upload, listing, download and delete.
server.use(createUploadRoutes(router));
// /ai/* — mock AI gateway: tool catalogue, runs, regenerate and review.
server.use(createAiRoutes(router));
// /stats/dashboard — KPIs, charts and upcoming dates, counted from the records with filters.
server.use(createStatsRoutes(router));
// /reports/definitions and /reports/:id — the report engine: columns, rows, summary and chart.
server.use(createReportRoutes(router));
// /audit/retention and /backups — audit-log retention and backups driven by settings.
server.use(createSystemRoutes(router));
server.use(router);

server.listen(port, "0.0.0.0", () => {
  console.log(`JSON Server running on port ${port}`);
  console.log(`Dashboard env: VITE_API_URL=http://localhost:${port}`);
});
