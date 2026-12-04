/* Sign-in rules: attempt limit, lockout, second factor, password strength. Run: node auth-test.js */
const assert = require('assert');
const low = require('lowdb');
const Memory = require('lowdb/adapters/Memory');

const policy = require('./auth-policy');
const { createAuthRoutes, makeToken } = require('./auth');

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`ok  ${name}`);
}

/* ---- policy ---- */

const security = { maxFailedLogins: 3, lockoutMinutes: 10, twoFactorRequired: false, passwordMinLength: 10 };
const NOW = Date.parse('2026-11-20T10:00:00.000Z');

check('settings with nonsense values fall back to safe defaults', () => {
  const secured = policy.securityOf({ security: { maxFailedLogins: 0, lockoutMinutes: -5, passwordMinLength: 'x' } });
  assert.strictEqual(secured.maxFailedLogins, policy.DEFAULTS.maxFailedLogins);
  assert.strictEqual(secured.lockoutMinutes, policy.DEFAULTS.lockoutMinutes);
  assert.strictEqual(secured.passwordMinLength, policy.DEFAULTS.passwordMinLength);
  assert.strictEqual(policy.securityOf(null).twoFactorRequired, false);
});

check('a failed attempt adds a strike; the limit locks the account for the lockout time', () => {
  const one = policy.afterFailure({ failedLoginCount: 0 }, security, NOW);
  assert.deepStrictEqual([one.attempts, one.locked, one.failedLoginCount], [1, false, 1]);

  const last = policy.afterFailure({ failedLoginCount: 2 }, security, NOW);
  assert.strictEqual(last.locked, true);
  assert.strictEqual(last.lockedUntil, new Date(NOW + 10 * 60000).toISOString());
  assert.strictEqual(last.failedLoginCount, 0, 'the count starts again once the lock is set');
});

check('a lock reports the minutes left, rounded up, and ends on time', () => {
  const user = { lockedUntil: new Date(NOW + 90 * 1000).toISOString() };
  assert.deepStrictEqual(policy.lockState(user, NOW).minutesLeft, 2);
  assert.strictEqual(policy.lockState(user, NOW + 91 * 1000).locked, false);
  assert.strictEqual(policy.lockState({ lockedUntil: null }, NOW).locked, false);
});

check('an old lock that ran out does not leave its strikes behind', () => {
  const expired = { failedLoginCount: 2, lockedUntil: new Date(NOW - 1000).toISOString() };
  assert.strictEqual(policy.afterFailure(expired, security, NOW).attempts, 1);
});

check('a second factor is needed for everyone when required, else only for accounts that opted in', () => {
  assert.strictEqual(policy.needsSecondFactor({ twoFactorEnabled: false }, security), false);
  assert.strictEqual(policy.needsSecondFactor({ twoFactorEnabled: true }, security), true);
  assert.strictEqual(policy.needsSecondFactor({ twoFactorEnabled: false }, { ...security, twoFactorRequired: true }), true);
});

check('a new password must meet the configured length, an uppercase letter and a number', () => {
  assert.match(policy.passwordProblem('Short1', security), /at least 10/);
  assert.match(policy.passwordProblem('alllowercase1', security), /uppercase/);
  assert.match(policy.passwordProblem('NoNumbersHere', security), /number/);
  assert.strictEqual(policy.passwordProblem('LongEnough12', security), null);
});

/* ---- routes, over an in-memory database ---- */

function setup({ settings = {}, user = {} } = {}) {
  const db = low(new Memory());
  db.setState({
    settings: { security: { maxFailedLogins: 3, lockoutMinutes: 10, twoFactorRequired: false, passwordMinLength: 8, ...settings } },
    users: [
      { id: 'u_1', name: 'Hana', email: 'hr@x.dev', password: 'secret', role: 'hr-admin', active: true,
        failedLoginCount: 0, lockedUntil: null, twoFactorEnabled: false, ...user },
    ],
    auditLogs: [],
  });
  const handler = createAuthRoutes({ db });
  const call = (method, path, body = {}, headers = {}) => {
    const out = { status: 200, body: undefined };
    const res = {
      status(code) { out.status = code; return res; },
      jsonp(payload) { out.body = payload; return res; },
      end() { return res; },
    };
    handler({ method, path, body, headers }, res, () => { out.status = 'next'; });
    return out;
  };
  const actions = () => db.get('auditLogs').value().map((entry) => entry.action);
  const stored = () => db.get('users').value()[0];
  return { db, call, actions, stored };
}

const login = (call, password = 'secret') => call('POST', '/auth/login', { email: 'hr@x.dev', password });

check('the right password signs in, resets the strikes and is audited', () => {
  const { call, actions, stored } = setup({ user: { failedLoginCount: 2 } });
  const result = login(call);
  assert.strictEqual(result.status, 200);
  assert.ok(result.body.token);
  assert.strictEqual(result.body.user.password, undefined);
  assert.strictEqual(result.body.user.failedLoginCount, undefined, 'lock bookkeeping is not sent to the client');
  assert.strictEqual(stored().failedLoginCount, 0);
  assert.ok(stored().lastLoginAt);
  assert.deepStrictEqual(actions(), ['auth.login']);
});

check('wrong passwords are refused and audited, then the limit locks the account', () => {
  const { call, actions, stored } = setup();
  assert.strictEqual(login(call, 'nope').status, 401);
  assert.strictEqual(login(call, 'nope').status, 401);
  const locking = login(call, 'nope');
  assert.strictEqual(locking.status, 423);
  assert.strictEqual(locking.body.code, 'account_locked');
  assert.strictEqual(locking.body.retryAfterMinutes, 10);
  assert.ok(stored().lockedUntil);
  assert.deepStrictEqual(actions(), [
    'auth.login.failed', 'auth.login.failed', 'auth.login.failed', 'auth.account.locked',
  ]);
});

check('a locked account refuses the right password, and says it is locked', () => {
  const { call, actions } = setup({ user: { lockedUntil: new Date(Date.now() + 5 * 60000).toISOString() } });
  const result = login(call);
  assert.strictEqual(result.status, 423);
  assert.match(result.body.message, /Try again in/);
  assert.deepStrictEqual(actions(), ['auth.login.failed']);
});

check('once the lock has run out the right password works again', () => {
  const { call, stored } = setup({ user: { lockedUntil: new Date(Date.now() - 1000).toISOString() } });
  assert.strictEqual(login(call).status, 200);
  assert.strictEqual(stored().lockedUntil, null);
});

check('an address with no account is refused the same way and audited, with nothing to lock', () => {
  const { call, actions } = setup();
  const result = call('POST', '/auth/login', { email: 'ghost@x.dev', password: 'x' });
  assert.strictEqual(result.status, 401);
  assert.strictEqual(result.body.message, 'Email or password is incorrect');
  assert.deepStrictEqual(actions(), ['auth.login.failed']);
});

check('a deactivated account cannot sign in', () => {
  const { call } = setup({ user: { active: false } });
  assert.strictEqual(login(call).status, 401);
});

check('the limit is whatever settings say', () => {
  const { call } = setup({ settings: { maxFailedLogins: 2 } });
  assert.strictEqual(login(call, 'x').status, 401);
  assert.strictEqual(login(call, 'x').status, 423);
});

check('when 2FA is required, the password alone gets a challenge, not a session', () => {
  const { call, actions } = setup({ settings: { twoFactorRequired: true } });
  const result = login(call);
  assert.strictEqual(result.status, 202);
  assert.strictEqual(result.body.twoFactorRequired, true);
  assert.ok(result.body.challenge);
  assert.strictEqual(result.body.token, undefined);
  assert.deepStrictEqual(actions(), [], 'the sign-in is only audited once it completes');
});

check('a valid code with the challenge completes the sign-in', () => {
  const { call, actions } = setup({ settings: { twoFactorRequired: true } });
  const { challenge } = login(call).body;
  const result = call('POST', '/auth/verify-otp', { challenge, code: '123456' });
  assert.strictEqual(result.status, 200);
  assert.ok(result.body.token);
  assert.deepStrictEqual(actions(), ['auth.login']);
});

check('a bad code is audited, counts toward the lock, and 000000 is always bad', () => {
  const { call, actions } = setup({ user: { twoFactorEnabled: true } });
  const { challenge } = login(call).body;
  assert.strictEqual(call('POST', '/auth/verify-otp', { challenge, code: '000000' }).status, 400);
  assert.strictEqual(call('POST', '/auth/verify-otp', { challenge, code: 'abc' }).status, 400);
  assert.strictEqual(call('POST', '/auth/verify-otp', { challenge, code: '000000' }).status, 423);
  assert.deepStrictEqual(actions().filter((a) => a === 'auth.otp.failed').length, 3);
  assert.ok(actions().includes('auth.account.locked'));
});

check('a session token is not a challenge, and a missing challenge is refused', () => {
  const { call, stored } = setup({ user: { twoFactorEnabled: true } });
  assert.strictEqual(call('POST', '/auth/verify-otp', { code: '123456' }).status, 401);
  const session = makeToken(stored());
  assert.strictEqual(call('POST', '/auth/verify-otp', { challenge: session, code: '123456' }).status, 401);
});

check('sign-out is audited, and an idle sign-out is told apart', () => {
  const { call, stored, actions } = setup();
  const headers = { authorization: `Bearer ${makeToken(stored())}` };
  assert.strictEqual(call('POST', '/auth/logout', {}, headers).status, 204);
  assert.strictEqual(call('POST', '/auth/logout', { reason: 'idle' }, headers).status, 204);
  assert.strictEqual(call('POST', '/auth/logout', {}).status, 204, 'no token, nothing to audit');
  assert.deepStrictEqual(actions(), ['auth.logout', 'auth.session.expired']);
});

check('a password reset follows the configured strength and lifts a lock', () => {
  const { db, call, stored } = setup({
    settings: { passwordMinLength: 12 },
    user: { resetToken: 'tok', lockedUntil: new Date(Date.now() + 60000).toISOString(), failedLoginCount: 2 },
  });
  const weak = call('POST', '/auth/reset-password', { token: 'tok', password: 'Short1' });
  assert.strictEqual(weak.status, 400);
  assert.match(weak.body.message, /at least 12/);
  assert.strictEqual(call('POST', '/auth/reset-password', { token: 'tok', password: 'LongEnough123' }).status, 204);
  assert.strictEqual(stored().lockedUntil, null);
  assert.strictEqual(stored().failedLoginCount, 0);
  assert.strictEqual(stored().password, 'LongEnough123');
  assert.ok(db.get('auditLogs').value().some((entry) => entry.action === 'auth.password.reset'));
});

check('/auth/me needs a live session token', () => {
  const { call, stored } = setup();
  assert.strictEqual(call('GET', '/auth/me').status, 401);
  const ok = call('GET', '/auth/me', {}, { authorization: `Bearer ${makeToken(stored())}` });
  assert.strictEqual(ok.status, 200);
  assert.strictEqual(ok.body.email, 'hr@x.dev');
});

check('other paths pass through', () => {
  const { call } = setup();
  assert.strictEqual(call('GET', '/employees').status, 'next');
});

console.log(`\n${passed} checks passed`);
