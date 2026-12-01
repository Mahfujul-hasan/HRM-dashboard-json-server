/**
 * Checks for files attached to the chat. Run: `node ai/documents-chat-test.js`.
 *
 * What matters: an attachment is only what `/uploads` returned, the words of a file are used for
 * the answer and never kept on the message, the review reads and proposes but writes nothing, a
 * person's document is never given to someone HR did not name, and what the review proposes is
 * valid for the browser's handlers.
 */
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const jsonServer = require('json-server');
const A = require('./actions');
const { LIMITS, parseAttachments, attachmentMeta } = require('./attachments');
const registry = require('./registry');
const { route } = require('./router');
const { createAiRoutes } = require('./index');

const db = JSON.parse(fs.readFileSync(process.env.DB_FILE || path.join(__dirname, '..', 'db.json'), 'utf8'));
const view = {
  get: (name) => db[name] || [],
  byId: (name, id) => (db[name] || []).find((row) => row.id === id) || null,
};
const now = new Date();

let passed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
  } catch (error) {
    console.error(`FAIL  ${name}\n      ${error.stack.split('\n').slice(0, 3).join('\n      ')}`);
    process.exitCode = 1;
  }
}

const throwsStatus = (fn, status) => assert.throws(fn, (error) => error.status === status);

const CV = [
  'Priya Nair',
  'Curriculum vitae',
  'Name: Priya Nair',
  'Email: priya.nair.cv@gmail.com',
  'Phone: 555-201-3344',
  'Date of birth: 1992-05-14',
  'Nationality: Indian',
  'Present address: 14 Lake Road, Austin, TX 78701',
  'Professional summary: six years building web products.',
  'Skills: React, TypeScript, SQL',
  'Total experience: 6 years',
].join('\n');

const POLICY = [
  'Remote Work Policy',
  'This policy applies to all employees. Employees must agree a schedule with their manager.',
  'These guidelines take effect on 2026-01-01 and are reviewed every year.',
].join('\n');

const file = (over = {}) => ({
  uploadId: 'a1b2c3d4e5f6a1b2c3d4e5f6',
  fileName: 'a1b2c3d4e5f6a1b2c3d4e5f6.pdf',
  name: 'Priya_Nair-CV.pdf',
  mimeType: 'application/pdf',
  sizeBytes: 12345,
  text: CV,
  ...over,
});

const run = (input) =>
  registry.get('review-document').run({ input, db: view, settings: db.settings, now, tools: registry.list() });

(async () => {
  /* ------------------------------- the contract ----------------------------- */

  await check('an attachment is what /uploads returned, and only that', () => {
    const [clean] = parseAttachments([file({ text: `  ${CV}  `, extra: 'ignored', ocr: true })]);
    assert.equal(clean.text, CV);
    assert.equal(clean.ocr, true);
    assert.equal('extra' in clean, false);
    assert.deepEqual(parseAttachments(undefined), []);
    assert.deepEqual(parseAttachments(null), []);
  });

  await check('anything else is refused with a 400 that names the problem', () => {
    throwsStatus(() => parseAttachments('nope'), 400);
    throwsStatus(() => parseAttachments([null]), 400);
    throwsStatus(() => parseAttachments([file({ uploadId: '../../etc/passwd' })]), 400);
    throwsStatus(() => parseAttachments([file({ fileName: 'b1b2c3d4e5f6a1b2c3d4e5f6.pdf' })]), 400);
    throwsStatus(() => parseAttachments([file({ fileName: '../x.pdf' })]), 400);
    throwsStatus(() => parseAttachments([file({ mimeType: 'not a type' })]), 400);
    throwsStatus(() => parseAttachments([file({ sizeBytes: 0 })]), 400);
    throwsStatus(() => parseAttachments([file({ name: '' })]), 400);
    throwsStatus(() => parseAttachments([file({ text: 42 })]), 400);
    throwsStatus(() => parseAttachments(Array.from({ length: LIMITS.files + 1 }, () => file())), 400);
  });

  await check('a very long text is cut and says so; the thread keeps the file, never its words', () => {
    const [long] = parseAttachments([file({ text: 'x'.repeat(LIMITS.textChars + 500) })]);
    assert.equal(long.text.length, LIMITS.textChars);
    assert.equal(long.truncated, true);

    const meta = attachmentMeta([long]);
    assert.equal('text' in meta[0], false);
    assert.equal(meta[0].name, 'Priya_Nair-CV.pdf');
  });

  /* ------------------------------- the review ------------------------------- */

  await check('a CV is read as a resume, with the values found and the line each came from', () => {
    const before = JSON.stringify([db.documents, db.employees]);
    const result = run({ files: parseAttachments([file()]) });

    assert.equal(result.data.files[0].category, 'resume');
    assert.deepEqual(
      result.data.files[0].fieldsFound.sort(),
      ['dateOfBirth', 'experienceYears', 'firstName', 'lastName', 'nationality', 'personalEmail', 'phone', 'presentAddress', 'skills'].sort(),
    );
    const table = result.blocks.find((block) => block.type === 'table');
    assert.ok(table.rows.some((row) => row.cells[0] === 'Date of birth' && row.cells[1] === '1992-05-14' && /Date of birth/.test(row.cells[3])));
    assert.equal(JSON.stringify([db.documents, db.employees]), before, 'a review writes nothing');
  });

  await check('a CV with no employee named is offered to the employee form, not to the register', () => {
    const { actions } = run({ files: parseAttachments([file()]) });
    assert.deepEqual(actions.map((item) => item.type), ['employee.prefill-form']);
    assert.deepEqual(
      { first: actions[0].params.firstName, last: actions[0].params.lastName, email: actions[0].params.personalEmail },
      { first: 'Priya', last: 'Nair', email: 'priya.nair.cv@gmail.com' },
    );
    assert.deepEqual(actions[0].params.skills, ['React', 'TypeScript', 'SQL']);
    assert.equal(actions[0].params.experienceYears, 6);
    assert.deepEqual(A.validateActions(actions), []);
  });

  await check('why the register was not offered is said, never silently left out', () => {
    const { output } = run({ files: parseAttachments([file()]) });
    assert.match(output, /did not offer to add it to Documents/i);
    assert.match(output, /Nothing has been saved/);
  });

  await check('naming the employee offers the register as well, with the employee, and still only proposes', () => {
    const employee = db.employees[0];
    const { actions } = run({ files: parseAttachments([file()]), employeeId: employee.id });
    const register = actions.find((item) => item.type === 'document.register');
    assert.ok(register);
    assert.equal(register.params.employeeId, employee.id);
    assert.equal(register.params.category, 'resume');
    assert.equal(register.params.confidential, false);
    assert.equal(register.params.fileName, 'a1b2c3d4e5f6a1b2c3d4e5f6.pdf');
    assert.equal(register.params.title, 'Priya Nair CV');
    assert.deepEqual(A.validateActions(actions), []);
  });

  await check('a company document goes to the register on its own, with its dates', () => {
    const { actions, data } = run({
      files: parseAttachments([file({ name: 'Remote-Work-Policy.pdf', text: POLICY })]),
    });
    assert.equal(data.files[0].category, 'policy');
    assert.deepEqual(actions.map((item) => item.type), ['document.register']);
    assert.equal(actions[0].params.employeeId, undefined);
    assert.equal(actions[0].params.title, 'Remote Work Policy');
  });

  await check('a file with no text is judged by its name only, and says so', () => {
    const result = run({ files: parseAttachments([file({ text: undefined, name: 'Employment-Contract-Lee.pdf' })]) });
    assert.match(result.output, /only its name was used/i);
    assert.match(result.limitation, /file names/i);
    assert.ok(result.confidence <= 0.45);
  });

  await check('an OCR reading and a cut-off text are flagged to HR', () => {
    const result = run({ files: parseAttachments([file({ ocr: true, text: CV + ' '.repeat(10) + 'x'.repeat(LIMITS.textChars) })]) });
    assert.match(result.output, /OCR/);
    assert.match(result.output, /first part of a very long file/);
  });

  await check('no file, or the wrong thing, is a 400', () => {
    throwsStatus(() => run({ files: [] }), 400);
    throwsStatus(() => run({}), 400);
  });

  await check('the tool is an action tool for confirming in the chat, with a schema for a model', () => {
    const tool = registry.list().find((item) => item.id === 'review-document');
    assert.deepEqual([tool.kind, tool.risk, tool.ui], ['action', 'low', 'confirm']);
    assert.deepEqual(tool.inputSchema.required, ['files']);
  });

  /* -------------------------------- the router ------------------------------ */

  const attached = parseAttachments([file()]);
  const routed = (message) => route({ message, db: view, now, extra: { text: attached[0].text, attachments: attached } });

  await check('a file with nothing specific said is reviewed', () => {
    for (const message of ['here you go', 'what is this?', 'take a look at this file']) {
      assert.equal(routed(message).toolId, 'review-document', message);
    }
    assert.equal(routed('here you go').input.files.length, 1);
  });

  await check('asking to add a person with a file attached reviews the file instead of asking for a name', () => {
    assert.equal(routed('add a new employee from this').toolId, 'review-document');
    // Without a file the same sentence still asks for a name.
    assert.equal(route({ message: 'add a new employee', db: view, now }).toolId, 'prefill-employee-form');
  });

  await check('a specific request about the file goes to the tool that does it, now with the text', () => {
    assert.equal(routed('summarise this document').toolId, 'summarize-document');
    assert.equal(routed('classify this document').toolId, 'classify-document');
    assert.equal(routed('what is the notice period in this document?').toolId, 'ask-document');
    assert.equal(routed('summarise this document').input.text, CV);
  });

  await check('only an employee named in this message becomes the document’s owner', () => {
    const employee = db.employees[3];
    const named = routed(`these are ${employee.fullName}'s documents`);
    assert.equal(named.toolId, 'review-document');
    assert.equal(named.input.employeeId, employee.id);

    const carried = route({ message: 'here you go', db: view, now, context: { employeeId: employee.id }, extra: { text: CV, attachments: attached } });
    assert.equal('employeeId' in carried.input, false, 'a person from an earlier question is not assumed');
  });

  /* -------------------------------- the route ------------------------------- */

  function gateway() {
    const state = JSON.parse(JSON.stringify(db));
    state.aiConversations = [];
    state.aiRuns = [];
    state.auditLogs = [];
    const router = jsonServer.router(state);
    const middleware = createAiRoutes(router);
    const send = (body) =>
      new Promise((resolve) => {
        const out = { status: 200, body: null };
        const res = {
          status(code) {
            out.status = code;
            return res;
          },
          jsonp(value) {
            out.body = value;
            resolve(out);
            return res;
          },
        };
        middleware({ method: 'POST', path: '/ai/chat', body, query: {}, ip: '127.0.0.1', get: () => null, auditUser: { id: 'u_1', email: 'hr@example.com', role: 'hr-admin' } }, res, () =>
          resolve({ status: 404, body: null }),
        );
      });
    return { state, send };
  }

  await check('chat reviews the file, proposes, keeps the files (not the words) on the message, writes nothing', async () => {
    const { state, send } = gateway();
    const before = JSON.stringify([state.documents, state.employees, state.announcements]);
    const { status, body } = await send({ message: 'here you go', attachments: [file()] });

    assert.equal(status, 201);
    assert.equal(body.run.toolId, 'review-document');
    assert.ok(body.run.actions.some((item) => item.type === 'employee.prefill-form'));
    assert.deepEqual(body.message.actions, body.run.actions);

    const stored = state.aiConversations.find((item) => item.id === body.conversationId);
    const userMessage = stored.messages[0];
    assert.equal(userMessage.attachments.length, 1);
    assert.equal(userMessage.attachments[0].name, 'Priya_Nair-CV.pdf');
    assert.equal(JSON.stringify(userMessage).includes('priya.nair.cv@gmail.com'), false, 'the words of the file are not kept on the thread');
    assert.equal(JSON.stringify([state.documents, state.employees, state.announcements]), before);
  });

  await check('chat refuses attachments that are not what /uploads returned', async () => {
    const { send } = gateway();
    assert.equal((await send({ message: 'here', attachments: [file({ fileName: '../../secret.pdf' })] })).status, 400);
    assert.equal((await send({ message: 'here', attachments: [file(), file(), file()] })).status, 400);
  });

  await check('a message with no attachments is unchanged: no attachments key', async () => {
    const { state, send } = gateway();
    const { body } = await send({ message: 'how many employees do we have?' });
    const stored = state.aiConversations.find((item) => item.id === body.conversationId);
    assert.equal('attachments' in stored.messages[0], false);
    assert.notEqual(body.run.toolId, 'review-document');
  });

  await check('the document.register proposal is the only way a file reaches the register, and is validated', () => {
    assert.throws(() => A.action('document.register', { title: 'x', params: { fileName: '../x.pdf', originalName: 'x', mimeType: 'application/pdf', sizeBytes: 1, title: 'x', category: 'resume', confidential: false } }), (e) => e.status === 400);
    assert.throws(() => A.action('document.register', { title: 'x', params: { fileName: 'a1b2c3d4e5f6a1b2c3d4e5f6.pdf', originalName: 'x', mimeType: 'application/pdf', sizeBytes: 1, title: 'x', category: 'passwords', confidential: false } }), (e) => e.status === 400);
    assert.throws(() => A.action('document.register', { title: 'x', params: { fileName: 'a1b2c3d4e5f6a1b2c3d4e5f6.pdf', originalName: 'x', mimeType: 'application/pdf', sizeBytes: 1, title: 'x', category: 'resume' } }), (e) => e.status === 400);
  });

  console.log(`${passed} checks passed`);
})();
