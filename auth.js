/**
 * Mock auth for the HR dashboard.
 *
 * Local development only: passwords live in db.json in plain text and the token is
 * a base64 blob with no signature. Never deploy this server or reuse these routes
 * against real data.
 *
 * The sign-in rules are real, though: attempt limit, lockout, second factor and password
 * strength come from `settings.security` (see auth-policy.js), and every sign-in, failure,
 * lock and sign-out is written to the audit log.
 */

const policy = require("./auth-policy");

const TOKEN_TTL_MS = 12 * 60 * 60 * 1000; // 12h, matching a long HR working day
const CHALLENGE_TTL_MS = 5 * 60 * 1000; // the time to read a code from an authenticator app

/** Strips the password before a user is sent to the client. */
function toPublicUser(user) {
  const { password, resetToken, otpCode, failedLoginCount, lockedUntil, ...rest } = user;
  return rest;
}

function encode(payload) {
  return Buffer.from(JSON.stringify(payload)).toString("base64url");
}

function makeToken(user) {
  return encode({ sub: user.id, email: user.email, exp: Date.now() + TOKEN_TTL_MS });
}

/** Proof that the password was right, good only for the second-factor step. */
function makeChallenge(user) {
  return encode({ sub: user.id, kind: "otp", exp: Date.now() + CHALLENGE_TTL_MS });
}

/** The payload of a token, or null when it is malformed or has run out. */
function readToken(token) {
  try {
    const payload = JSON.parse(Buffer.from(String(token || ""), "base64url").toString("utf8"));
    if (!payload || typeof payload.exp !== "number" || payload.exp <= Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

function bearer(req) {
  const header = String((req.headers && req.headers.authorization) || "");
  return header.startsWith("Bearer ") ? header.slice(7) : null;
}

function findUser(db, email) {
  const users = db.get("users").value() || [];
  return users.find((user) => String(user.email).toLowerCase() === String(email).toLowerCase());
}

function findUserById(db, id) {
  return (db.get("users").value() || []).find((user) => user.id === id);
}

function recordAudit(db, action, user, details) {
  const who = user ? user.email : details && details.email ? details.email : null;
  const entry = {
    id: `al_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    action,
    entity: "session",
    entityId: null,
    entityLabel: who,
    userId: user ? user.id : null,
    userEmail: who,
    details: details || null,
    createdAt: new Date().toISOString(),
  };
  db.get("auditLogs").push(entry).write();
}

function currentSecurity(db) {
  return policy.securityOf(db.get("settings").value());
}

function save(db, user, changes) {
  db.get("users").find({ id: user.id }).assign(changes).write();
  Object.assign(user, changes);
}

function lockedReply(res, state) {
  return res.status(423).jsonp({
    code: "account_locked",
    message: `Too many failed attempts. Try again in ${state.minutesLeft} minute${state.minutesLeft === 1 ? "" : "s"}.`,
    lockedUntil: state.until,
    retryAfterMinutes: state.minutesLeft,
  });
}

/**
 * Counts a failed attempt against a real account and locks it at the limit.
 * Returns the response to send: a plain refusal, or the lock notice once the limit is reached.
 */
function failAttempt(db, res, user, security, { action, message, details, status = 401 }) {
  const result = policy.afterFailure(user, security);
  save(db, user, { failedLoginCount: result.failedLoginCount, lockedUntil: result.lockedUntil });
  recordAudit(db, action, user, { ...details, attempts: result.attempts, locked: result.locked });
  if (!result.locked) return res.status(status).jsonp({ message });

  recordAudit(db, "auth.account.locked", user, {
    reason: `${security.maxFailedLogins} failed attempts`,
    lockedUntil: result.lockedUntil,
  });
  return lockedReply(res, policy.lockState(user));
}

/** Signs the user in for real: clears the strikes, stamps the time, audits it, issues the token. */
function completeSignIn(db, res, user) {
  save(db, user, policy.afterSuccess());
  recordAudit(db, "auth.login", user, null);
  return res.jsonp({ user: toPublicUser(user), token: makeToken(user) });
}

/**
 * Express middleware with the endpoints `src/features/auth/api` calls.
 * Mount before the json-server router.
 */
function createAuthRoutes(router) {
  const db = router.db;

  return (req, res, next) => {
    if (!req.path.startsWith("/auth/")) return next();

    const body = req.body || {};

    if (req.method === "POST" && req.path === "/auth/login") {
      const security = currentSecurity(db);
      const user = findUser(db, body.email);
      const usable = user && user.active !== false;

      // A locked account refuses even the right password, and says why: otherwise someone with
      // the password sees "incorrect" and keeps trying while the account is locked.
      const lock = usable ? policy.lockState(user) : null;
      if (lock && lock.locked) {
        recordAudit(db, "auth.login.failed", user, { email: body.email, reason: "locked" });
        return lockedReply(res, lock);
      }

      if (!usable || user.password !== body.password) {
        // An address with no account is audited too, but has no counter to advance.
        if (!usable) {
          recordAudit(db, "auth.login.failed", user, { email: body.email, reason: "unknown-account" });
          return res.status(401).jsonp({ message: "Email or password is incorrect" });
        }
        return failAttempt(db, res, user, security, {
          action: "auth.login.failed",
          message: "Email or password is incorrect",
          details: { email: body.email, reason: "bad-password" },
        });
      }

      if (policy.needsSecondFactor(user, security)) {
        return res.status(202).jsonp({ twoFactorRequired: true, challenge: makeChallenge(user) });
      }
      return completeSignIn(db, res, user);
    }

    if (req.method === "POST" && req.path === "/auth/logout") {
      const payload = readToken(bearer(req));
      const user = payload ? findUserById(db, payload.sub) : null;
      if (user) {
        // `reason` tells an idle sign-out from a deliberate one.
        const reason = body.reason === "idle" ? "idle" : "user";
        recordAudit(db, reason === "idle" ? "auth.session.expired" : "auth.logout", user, { reason });
      }
      return res.status(204).end();
    }

    if (req.method === "POST" && req.path === "/auth/forgot-password") {
      const user = findUser(db, body.email);
      // Always 204: never reveal whether an address has an account.
      if (user) {
        const resetToken = makeToken(user);
        db.get("users").find({ id: user.id }).assign({ resetToken }).write();
        console.log(`Password reset link: /reset-password?token=${resetToken}`);
      }
      return res.status(204).end();
    }

    if (req.method === "POST" && req.path === "/auth/reset-password") {
      const users = db.get("users").value() || [];
      const user = users.find((item) => item.resetToken && item.resetToken === body.token);
      if (!user) return res.status(400).jsonp({ message: "This reset link is invalid or expired" });

      const problem = policy.passwordProblem(body.password, currentSecurity(db));
      if (problem) return res.status(400).jsonp({ message: problem });

      // A reset also lifts a lock: the person has proved they own the address.
      save(db, user, { password: body.password, resetToken: null, failedLoginCount: 0, lockedUntil: null });
      recordAudit(db, "auth.password.reset", user, null);
      return res.status(204).end();
    }

    if (req.method === "POST" && req.path === "/auth/verify-otp") {
      const security = currentSecurity(db);
      const payload = readToken(body.challenge);
      const user = payload && payload.kind === "otp" ? findUserById(db, payload.sub) : null;
      if (!user) {
        return res.status(401).jsonp({ message: "This verification has expired. Sign in again." });
      }

      const lock = policy.lockState(user);
      if (lock.locked) return lockedReply(res, lock);

      // Mock second factor: any 6-digit code works, and 000000 is rejected so the
      // error path stays testable.
      const code = String(body.code || "");
      if (!/^\d{6}$/.test(code) || code === "000000") {
        return failAttempt(db, res, user, security, {
          action: "auth.otp.failed",
          message: "That code is not valid",
          // 400, not 401: the person is still signed in as far as this step goes, and a 401
          // elsewhere means "the session is gone".
          status: 400,
          details: { email: user.email },
        });
      }
      return completeSignIn(db, res, user);
    }

    if (req.method === "GET" && req.path === "/auth/me") {
      const payload = readToken(bearer(req));
      const user = payload && !payload.kind ? findUserById(db, payload.sub) : null;
      if (!user || user.active === false) return res.status(401).jsonp({ message: "Not signed in" });
      return res.jsonp(toPublicUser(user));
    }

    return res.status(404).jsonp({ message: `No auth route for ${req.method} ${req.path}` });
  };
}

module.exports = { createAuthRoutes, toPublicUser, makeToken, makeChallenge, readToken };
