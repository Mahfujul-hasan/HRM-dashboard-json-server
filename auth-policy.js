/**
 * Sign-in rules (requirements §5.1): attempt limit, lockout, second factor, password strength.
 *
 * Pure functions over a user record and the `security` section of settings, so the rules can be
 * tested without a server. `auth.js` applies them to real requests.
 *
 * Settings win over these defaults, but a settings document with a missing or nonsensical value
 * (0 attempts, a negative lockout) falls back to the default instead of locking everyone out or
 * switching the protection off by accident.
 */

const DEFAULTS = {
  sessionTimeoutMinutes: 60,
  maxFailedLogins: 5,
  lockoutMinutes: 15,
  twoFactorRequired: false,
  passwordMinLength: 8,
};

const positive = (value, fallback) => (Number.isFinite(value) && value > 0 ? value : fallback);

/** The security settings as numbers and booleans this module can rely on. */
function securityOf(settings) {
  const raw = (settings && settings.security) || {};
  return {
    sessionTimeoutMinutes: positive(raw.sessionTimeoutMinutes, DEFAULTS.sessionTimeoutMinutes),
    maxFailedLogins: positive(raw.maxFailedLogins, DEFAULTS.maxFailedLogins),
    lockoutMinutes: positive(raw.lockoutMinutes, DEFAULTS.lockoutMinutes),
    twoFactorRequired: raw.twoFactorRequired === true,
    passwordMinLength: positive(raw.passwordMinLength, DEFAULTS.passwordMinLength),
  };
}

/** Whether the account is locked at `now`, and for how much longer. */
function lockState(user, now = Date.now()) {
  const until = user && user.lockedUntil ? new Date(user.lockedUntil).getTime() : 0;
  if (!Number.isFinite(until) || until <= now) return { locked: false, until: null, minutesLeft: 0 };
  return {
    locked: true,
    until: new Date(until).toISOString(),
    minutesLeft: Math.max(1, Math.ceil((until - now) / 60000)),
  };
}

/**
 * What a failed attempt does to the account: one more strike, and a lock once the limit is hit.
 * A lock that has already run out starts the count again from zero, so one slip after a long
 * quiet spell is not the last strike of an old streak.
 */
function afterFailure(user, security, now = Date.now()) {
  const expired = user.lockedUntil && !lockState(user, now).locked;
  const before = expired ? 0 : Number(user.failedLoginCount) || 0;
  const count = before + 1;
  const locked = count >= security.maxFailedLogins;
  return {
    failedLoginCount: locked ? 0 : count,
    lockedUntil: locked ? new Date(now + security.lockoutMinutes * 60000).toISOString() : null,
    locked,
    attempts: count,
  };
}

/** A clean slate after a successful sign-in or a password reset. */
function afterSuccess(now = Date.now()) {
  return { failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date(now).toISOString() };
}

/** Everyone when the company requires it, otherwise only accounts that turned it on. */
function needsSecondFactor(user, security) {
  return security.twoFactorRequired === true || (user && user.twoFactorEnabled === true);
}

/** The reason a new password is refused, or null when it is acceptable. */
function passwordProblem(password, security) {
  const value = String(password || '');
  if (value.length < security.passwordMinLength) {
    return `Use at least ${security.passwordMinLength} characters`;
  }
  if (!/[A-Z]/.test(value)) return 'Add an uppercase letter';
  if (!/[0-9]/.test(value)) return 'Add a number';
  return null;
}

module.exports = {
  DEFAULTS,
  securityOf,
  lockState,
  afterFailure,
  afterSuccess,
  needsSecondFactor,
  passwordProblem,
};
