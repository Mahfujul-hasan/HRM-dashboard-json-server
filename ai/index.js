/**
 * Mock AI gateway.
 *
 *   GET  /ai/tools                 the catalogue, with each tool's enabled state
 *   POST /ai/run                   { toolId, input, entityType?, entityId? } → a draft AiRun
 *   POST /ai/chat                  { message, conversationId?, entityType?, entityId?, page? } — the record on
 *                                  screen (see page-context.js) is the subject of "this employee"
 *   POST /ai/runs/:id/regenerate   re-runs the same tool and input as a new draft
 *   POST /ai/runs/:id/review       { action: approve | reject | edit, editedOutput?, note? }
 *   POST /ai/runs/:id/actions/:actionId   { outcome: done | dismissed, result? } — a person's decision on a
 *                                  proposed change (see actions.js). The server never makes the change.
 *
 * Every run is stored in `aiRuns` with status `draft` and must be reviewed by a person before
 * it counts for anything. Generation, approval, rejection and edits are written to the audit
 * log (requirements §5.16, §5.18).
 *
 * The engines are rule-based stand-ins for a model. Replacing them with a real model is a
 * change inside `run()` only: this contract, the review flow and the audit trail do not move.
 */

const crypto = require('crypto');
const registry = require('./registry');
const helpers = require('./helpers');
const { routeToTool } = require('./router');
const retention = require('./retention');
const { buildGovernance } = require('./governance');
const { pageEntities, sanitizePage } = require('./page-context');
const { validateBlocks } = require('./blocks');
const { openInPage } = require('./open-in-page');
const { decide, describeTool, validateActions } = require('./actions');
const { attachmentMeta, combinedText, parseAttachments } = require('./attachments');
const { withText } = require('./extract-text');
const permissions = require('./permissions');
const { rulePlanner } = require('./planner');
const { describeForModel, inputSchemaOf } = require('./tool-schema');

const LIMITATION_DEFAULT =
  'Rule-based mock AI — review the source data before acting on this result.';

/** Actions HR can take on a run, and the audit action each one writes. */
const REVIEW_ACTIONS = {
  approve: { status: 'approved', audit: 'ai.approve' },
  reject: { status: 'rejected', audit: 'ai.reject' },
  edit: { status: 'draft', audit: 'ai.edit' },
};

function newId(prefix) {
  return `${prefix}_${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
}

/**
 * Read-only view of the database for engines.
 *
 * Confidential documents are hidden unless settings allow AI to see them, so the privacy rule
 * is enforced in one place rather than in twenty engines.
 */
function createDbView(db, settings, role = permissions.DEFAULT_ROLE) {
  // Two keys must both be turned: the setting allows it, and the person's role may see it.
  const allowConfidential = Boolean(settings.ai && settings.ai.allowConfidentialDocuments) && permissions.canSeeConfidential(role);

  const get = (name) => {
    const rows = db.get(name).value() || [];
    const copy = JSON.parse(JSON.stringify(rows));
    if (name === 'documents' && !allowConfidential) {
      return copy.filter((document) => !document.confidential);
    }
    return copy;
  };

  return {
    get,
    byId: (name, id) => (id ? get(name).find((row) => row.id === id) || null : null),
    allowConfidential,
  };
}

function settingsOf(db) {
  return db.get('settings').value() || {};
}

/** A tool is runnable when AI is on globally and the feature is not switched off. */
function toolEnabled(settings, toolId) {
  if (!settings.ai || settings.ai.enabled === false) return { ok: false, reason: 'AI is switched off in Settings → AI' };
  const features = settings.ai.features || {};
  const key = registry.featureKey(toolId);
  if (key in features && features[key] === false) {
    return { ok: false, reason: `${toolId} is switched off in Settings → AI` };
  }
  return { ok: true };
}

/**
 * @param options.planner  decides which tool answers a chat message (see planner.js). The rule router
 *                         by default; a model-backed planner is the swap for a real LLM.
 */
function createAiRoutes(router, { planner = rulePlanner } = {}) {
  const db = router.db;

  /** What a person may run: switched on in settings, and allowed for their role. */
  function usable(settings, role, tool) {
    const enabled = toolEnabled(settings, tool.id);
    if (!enabled.ok) return enabled;
    return permissions.canUseTool(role, tool);
  }

  /** Runs an engine and builds the stored AiRun. */
  function execute({ toolId, input, meta, user, settings }) {
    const engine = registry.get(toolId);
    if (!engine) throw Object.assign(new Error(`Unknown AI tool: ${toolId}`), { status: 404 });

    const enabled = toolEnabled(settings, toolId);
    if (!enabled.ok) throw Object.assign(new Error(enabled.reason), { status: 403 });

    const role = permissions.roleOf(user);
    const allowed = permissions.canUseTool(role, engine);
    if (!allowed.ok) throw Object.assign(new Error(allowed.reason), { status: 403 });

    const view = createDbView(db, settings, role);
    const now = new Date();

    // `tools` lets the assistant describe what it can do without importing the registry.
    const result = engine.run({ input: input || {}, db: view, settings, now, helpers, tools: registry.list(), role });

    if (!result || typeof result.output !== 'string') {
      throw Object.assign(new Error(`Engine ${toolId} returned no output`), { status: 500 });
    }
    // Enforced centrally: an unsourced result is not reviewable, so it is not returned.
    if (!Array.isArray(result.sources) || !result.sources.length) {
      throw Object.assign(new Error(`Engine ${toolId} returned no source reference`), { status: 500 });
    }

    // Blocks are optional, but a result that has them must have well-formed ones.
    let blocks = result.blocks === undefined ? null : result.blocks;
    // An answer with no blocks of its own still says where it can be opened.
    if (blocks === null) {
      const link = openInPage(engine, result);
      if (link) blocks = [link];
    }
    if (blocks !== null) {
      const problems = validateBlocks(blocks);
      if (problems.length) {
        throw Object.assign(new Error(`Engine ${toolId} returned invalid blocks: ${problems[0]}`), { status: 500 });
      }
    }

    // Proposed changes are optional too, and held to the same standard: a bad proposal is a bug in
    // the engine, found here and not by HR pressing Confirm on something that cannot run.
    const actions = result.actions === undefined ? null : result.actions;
    if (actions !== null) {
      const problems = validateActions(actions);
      if (problems.length) {
        throw Object.assign(new Error(`Engine ${toolId} returned invalid actions: ${problems[0]}`), { status: 500 });
      }
    }

    const logPrompts = !settings.ai || settings.ai.logPrompts !== false;
    const prompt = engine.prompt ? engine.prompt(input || {}) : toolId;

    return {
      id: newId('air'),
      toolId,
      module: engine.module,
      entityType: meta.entityType || null,
      entityId: meta.entityId || null,
      prompt: logPrompts ? prompt : null,
      input: logPrompts ? input || {} : null,
      output: result.output,
      editedOutput: null,
      sources: result.sources,
      confidence: Math.max(0, Math.min(1, Number(result.confidence) || 0.5)),
      limitation: result.limitation ? `${result.limitation} (${LIMITATION_DEFAULT})` : LIMITATION_DEFAULT,
      data: result.data || null,
      blocks,
      actions,
      /** Entities the engine resolved, carried into the next turn of a conversation. */
      resolvedContext: result.context || null,
      conversationId: meta.conversationId || null,
      routing: meta.routing || null,
      status: 'draft',
      reviewedBy: null,
      reviewedAt: null,
      reviewNote: null,
      lastAction: 'generate',
      previousRunId: meta.previousRunId || null,
      createdBy: user ? user.id : null,
      createdAt: now.toISOString(),
    };
  }

  function save(run, req, auditAction, extra) {
    db.get('aiRuns').push(run).value();

    db.get('auditLogs')
      .push({
        id: newId('aud'),
        action: auditAction,
        entity: 'aiRun',
        entityId: run.id,
        entityLabel: run.toolId,
        userId: req.auditUser ? req.auditUser.id : null,
        userEmail: req.auditUser ? req.auditUser.email : null,
        oldValue: (extra && extra.oldValue) || null,
        newValue: (extra && extra.newValue) || { toolId: run.toolId, confidence: run.confidence, status: run.status },
        aiRunId: run.id,
        details: { module: run.module, sources: run.sources.length },
        ip: req.ip,
        userAgent: req.get('user-agent') || null,
        createdAt: new Date().toISOString(),
      })
      .value();

    if (typeof req.scheduleDbWrite === 'function') req.scheduleDbWrite();
    else db.write();
  }

  async function handle(req, res, next) {
    // The usage log and chat history are plain collections, not `/ai/` routes, but they are
    // where expired runs would be seen — so they trigger the retention sweep too.
    if (/^\/ai(Runs|Conversations)(\/|$)/.test(req.path)) {
      retention.sweepIfDue(db);
      return next();
    }
    if (!req.path.startsWith('/ai/')) return next();

    retention.sweepIfDue(db);
    const settings = settingsOf(db);

    // GET /ai/governance — decisions per tool and the override log, for the governance page.
    if (req.method === 'GET' && req.path === '/ai/governance') {
      const day = (value) => (/^\d{4}-\d{2}-\d{2}$/.test(String(value || '')) ? String(value) : undefined);
      const query = req.query || {};
      return res.jsonp(buildGovernance(db.get('aiRuns').value() || [], { from: day(query.from), to: day(query.to) }));
    }

    // GET /ai/retention — what a sweep would delete right now, for the settings screen.
    if (req.method === 'GET' && req.path === '/ai/retention') {
      return res.jsonp(retention.plan(db, settings));
    }

    // POST /ai/retention/purge — delete what is past retention now. Attributed and audited.
    if (req.method === 'POST' && req.path === '/ai/retention/purge') {
      if (!req.auditUser) return res.status(401).jsonp({ message: 'Sign in before deleting AI data' });
      const result = retention.sweep(db, settings, { user: req.auditUser });
      if (typeof req.scheduleDbWrite === 'function') req.scheduleDbWrite();
      else db.write();
      return res.jsonp(result);
    }

    // GET /ai/tools
    if (req.method === 'GET' && req.path === '/ai/tools') {
      const role = permissions.roleOf(req.auditUser);
      const tools = registry.list();

      // `?format=llm`: the catalogue as a model's tool-use API takes it, limited to what this person may call.
      if (req.query && req.query.format === 'llm') {
        return res.jsonp(tools.filter((tool) => usable(settings, role, tool).ok).map(describeForModel));
      }

      return res.jsonp(
        tools.map((tool) => {
          const state = usable(settings, role, tool);
          return {
            ...tool,
            // Every tool carries a JSON Schema for its input, derived from its descriptor when it has none of its own.
            inputSchema: inputSchemaOf(tool),
            enabled: state.ok,
            disabledReason: state.ok ? null : state.reason,
          };
        }),
      );
    }

    // POST /ai/run
    if (req.method === 'POST' && req.path === '/ai/run') {
      const body = req.body || {};
      if (!body.toolId) return res.status(400).jsonp({ message: 'toolId is required' });

      try {
        const run = execute({
          toolId: body.toolId,
          input: body.input,
          meta: { entityType: body.entityType, entityId: body.entityId },
          user: req.auditUser,
          settings,
        });
        save(run, req, 'ai.generate');
        return res.status(201).jsonp(run);
      } catch (error) {
        return res.status(error.status || 500).jsonp({ message: error.message, toolId: body.toolId });
      }
    }

    // POST /ai/chat — the assistant. One box, any question: the router picks the tool.
    if (req.method === 'POST' && req.path === '/ai/chat') {
      const body = req.body || {};
      const message = String(body.message || '').trim();
      if (!message) return res.status(400).jsonp({ message: 'message is required' });

      if (!settings.ai || settings.ai.enabled === false) {
        return res.status(403).jsonp({ message: 'AI is switched off in Settings → AI' });
      }

      // Files the browser stored and read: refused up front if they are not what `/uploads` returned.
      // A file that came without its text is read here when the server can (plain text today; a real
      // backend's OCR plugs into extract-text.js), so the contract is the same whichever side read it.
      let attachments;
      try {
        attachments = withText(parseAttachments(body.attachments));
      } catch (error) {
        return res.status(error.status || 400).jsonp({ message: error.message });
      }

      const now = new Date();
      const role = permissions.roleOf(req.auditUser);
      const view = createDbView(db, settings, role);

      // Conversations carry resolved entities forward, so "what about her leave balance?"
      // still knows who "her" is.
      let conversation = body.conversationId
        ? db.get('aiConversations').find({ id: body.conversationId }).value()
        : null;

      if (!conversation) {
        conversation = {
          id: newId('cnv'),
          title: message.length > 60 ? `${message.slice(0, 57)}…` : message,
          context: {},
          messages: [],
          createdBy: req.auditUser ? req.auditUser.id : null,
          createdAt: now.toISOString(),
          updatedAt: now.toISOString(),
        };
        db.get('aiConversations').push(conversation).value();
      }

      // The record on screen counts as the subject of "this employee" / "her balance": it sits
      // above what the thread carried and below anything the message itself names.
      const page = sanitizePage(body.entityType, body.entityId);
      const routingContext = { ...(conversation.context || {}), ...pageEntities(view, page.entityType, page.entityId) };

      // `toolId` is the person overriding the router: "use a different tool". The tool they name
      // must exist and be switched on, and what it replaces is kept on the run for the override log.
      let routing;
      if (body.toolId) {
        if (!registry.get(body.toolId)) {
          return res.status(400).jsonp({ message: `Unknown AI tool: ${body.toolId}` });
        }
        const allowed = usable(settings, role, registry.get(body.toolId));
        if (!allowed.ok) return res.status(403).jsonp({ message: allowed.reason });
        try {
          routing = routeToTool({
            toolId: body.toolId,
            message,
            db: view,
            now,
            context: routingContext,
            extra: { text: body.text || combinedText(attachments), attachments },
          });
        } catch (error) {
          return res.status(error.status || 400).jsonp({ message: error.message });
        }
      } else {
        // The planner decides; what it offers a model is only what this person may run.
        const tools = registry.list().map((tool) => ({ ...tool, usable: usable(settings, role, tool).ok }));
        routing = await planner.plan({
          message,
          db: view,
          now,
          context: routingContext,
          extra: { text: body.text || combinedText(attachments), attachments },
          tools,
          role,
          page,
          registry,
        });
      }
      const override = body.toolId
        ? { overriddenFrom: body.overrideOf && registry.get(body.overrideOf) ? body.overrideOf : null, chosenBy: 'user' }
        : {};

      // A tool the user switched off should not be reached through the chat either.
      const chosen = toolEnabled(settings, routing.toolId).ok
        ? routing.toolId
        : 'hr-data-query';

      let run;
      let replyText;
      try {
        run = execute({
          toolId: chosen,
          input: chosen === routing.toolId ? routing.input : { question: message },
          meta: {
            entityType: page.entityType,
            entityId: page.entityId,
            conversationId: conversation.id,
            routing: { toolId: chosen, score: routing.score, reason: routing.reason, alternatives: routing.alternatives, ...override },
          },
          user: req.auditUser,
          settings,
        });
        replyText = run.output;
      } catch (error) {
        // A routing mistake should answer, not fail: fall back to the general engine.
        if (chosen !== 'hr-data-query') {
          run = execute({
            toolId: 'hr-data-query',
            input: { question: message },
            meta: {
              conversationId: conversation.id,
              routing: { toolId: 'hr-data-query', fallbackFrom: chosen, error: error.message },
            },
            user: req.auditUser,
            settings,
          });
          replyText = `${run.output}\n\n(I first tried ${chosen} but could not run it: ${error.message})`;
        } else {
          return res.status(error.status || 500).jsonp({ message: error.message });
        }
      }

      save(run, req, 'ai.chat');

      const userMessage = {
        id: newId('msg'),
        role: 'user',
        content: message,
        // Which files, never their words.
        ...(attachments.length ? { attachments: attachmentMeta(attachments) } : {}),
        createdAt: now.toISOString(),
      };
      const assistantMessage = {
        id: newId('msg'),
        role: 'assistant',
        content: replyText,
        aiRunId: run.id,
        toolId: run.toolId,
        sources: run.sources,
        confidence: run.confidence,
        limitation: run.limitation,
        status: run.status,
        // Kept with the message so a thread reopened later shows the same tables and charts.
        ...(run.blocks ? { blocks: run.blocks } : {}),
        // Proposed changes live with the message too, so a reloaded thread still offers them, or
        // shows how they ended.
        ...(run.actions && run.actions.length ? { actions: run.actions } : {}),
        createdAt: new Date().toISOString(),
      };

      const nextContext = {
        ...(conversation.context || {}),
        ...(routing.entities || {}),
        ...(run.resolvedContext || {}),
      };
      // Only ids are carried forward; free-text fragments would leak between questions.
      for (const key of Object.keys(nextContext)) {
        if (!/Id$|^month$|^days$|^months$/.test(key)) delete nextContext[key];
      }

      db.get('aiConversations')
        .find({ id: conversation.id })
        .assign({
          context: nextContext,
          messages: [...conversation.messages, userMessage, assistantMessage],
          updatedAt: new Date().toISOString(),
        })
        .value();

      if (typeof req.scheduleDbWrite === 'function') req.scheduleDbWrite();
      else db.write();

      return res.status(201).jsonp({
        conversationId: conversation.id,
        message: assistantMessage,
        run,
        routing: {
          toolId: run.toolId,
          reason: routing.reason,
          alternatives: routing.alternatives,
          blocked: routing.blocked,
          entities: routing.entities,
        },
      });
    }

    // POST /ai/runs/:id/regenerate
    const regenerate = req.path.match(/^\/ai\/runs\/([^/]+)\/regenerate$/);
    if (req.method === 'POST' && regenerate) {
      const previous = db.get('aiRuns').find({ id: regenerate[1] }).value();
      if (!previous) return res.status(404).jsonp({ message: 'AI run not found' });

      try {
        const run = execute({
          toolId: previous.toolId,
          input: (req.body && req.body.input) || previous.input || {},
          meta: { entityType: previous.entityType, entityId: previous.entityId, previousRunId: previous.id },
          user: req.auditUser,
          settings,
        });

        db.get('aiRuns').find({ id: previous.id }).assign({ lastAction: 'regenerate' }).value();
        save(run, req, 'ai.regenerate', { oldValue: { runId: previous.id }, newValue: { runId: run.id } });
        return res.status(201).jsonp(run);
      } catch (error) {
        return res.status(error.status || 500).jsonp({ message: error.message, toolId: previous.toolId });
      }
    }

    // POST /ai/runs/:id/actions/:actionId — a person decided on a proposed change. The change itself
    // was made (or not) by the browser through the owning feature's own hook and is audited there,
    // carrying this run's id; this only records the outcome, once, on the run and its message.
    const decision = req.path.match(/^\/ai\/runs\/([^/]+)\/actions\/([^/]+)$/);
    if (req.method === 'POST' && decision) {
      const run = db.get('aiRuns').find({ id: decision[1] }).value();
      if (!run) return res.status(404).jsonp({ message: 'AI run not found' });
      if (!req.auditUser) return res.status(401).jsonp({ message: 'Sign in before deciding on a proposed change' });
      if (!permissions.canDecide(permissions.roleOf(req.auditUser))) {
        return res.status(403).jsonp({ message: 'Your role cannot confirm or dismiss a proposed change.' });
      }

      let outcome;
      try {
        outcome = decide(run.actions || [], decision[2], req.body || {}, { user: req.auditUser, now: new Date() });
      } catch (error) {
        return res.status(error.status || 400).jsonp({ message: error.message });
      }

      db.get('aiRuns').find({ id: run.id }).assign({ actions: outcome.actions }).value();
      // The thread keeps its own copy beside the message, so a reloaded chat shows how it ended.
      if (run.conversationId) {
        const conversation = db.get('aiConversations').find({ id: run.conversationId }).value();
        if (conversation) {
          db.get('aiConversations')
            .find({ id: conversation.id })
            .assign({
              messages: conversation.messages.map((message) =>
                message.aiRunId === run.id ? { ...message, actions: outcome.actions } : message,
              ),
            })
            .value();
        }
      }

      const { decided, previous } = outcome;
      db.get('auditLogs')
        .push({
          id: newId('aud'),
          action: decided.status === 'done' ? 'ai.action.confirm' : 'ai.action.dismiss',
          entity: 'aiRun',
          entityId: run.id,
          entityLabel: run.toolId,
          userId: req.auditUser.id,
          userEmail: req.auditUser.email,
          oldValue: { status: previous.status },
          newValue: { status: decided.status, result: decided.result },
          aiRunId: run.id,
          details: { action: decided.type, actionId: decided.id, risk: decided.risk, title: decided.title },
          ip: req.ip,
          userAgent: req.get('user-agent') || null,
          createdAt: decided.decidedAt,
        })
        .value();

      if (typeof req.scheduleDbWrite === 'function') req.scheduleDbWrite();
      else db.write();

      return res.jsonp(decided);
    }

    // POST /ai/runs/:id/review
    const review = req.path.match(/^\/ai\/runs\/([^/]+)\/review$/);
    if (req.method === 'POST' && review) {
      const run = db.get('aiRuns').find({ id: review[1] }).value();
      if (!run) return res.status(404).jsonp({ message: 'AI run not found' });

      const body = req.body || {};
      const action = REVIEW_ACTIONS[body.action];
      if (!action) {
        return res.status(400).jsonp({ message: `action must be one of: ${Object.keys(REVIEW_ACTIONS).join(', ')}` });
      }
      if (body.action === 'edit' && typeof body.editedOutput !== 'string') {
        return res.status(400).jsonp({ message: 'editedOutput is required when action is "edit"' });
      }
      if (!req.auditUser) {
        // A review has to be attributable, or the audit trail is worthless.
        return res.status(401).jsonp({ message: 'Sign in before reviewing an AI result' });
      }

      // lowdb hands back a live reference, so the previous status has to be copied before
      // `assign` overwrites it — otherwise the audit entry records the new value as the old one.
      const previousStatus = run.status;
      const previousAction = run.lastAction;

      const now = new Date().toISOString();
      const changes = {
        status: action.status,
        reviewedBy: req.auditUser.id,
        reviewedAt: now,
        reviewNote: body.note || null,
        lastAction: body.action,
        editedOutput: body.action === 'edit' ? body.editedOutput : run.editedOutput,
      };

      db.get('aiRuns').find({ id: run.id }).assign(changes).value();

      db.get('auditLogs')
        .push({
          id: newId('aud'),
          action: action.audit,
          entity: 'aiRun',
          entityId: run.id,
          entityLabel: run.toolId,
          userId: req.auditUser.id,
          userEmail: req.auditUser.email,
          oldValue: { status: previousStatus, lastAction: previousAction },
          newValue: { status: changes.status, lastAction: changes.lastAction, note: changes.reviewNote },
          aiRunId: run.id,
          details: { module: run.module },
          ip: req.ip,
          userAgent: req.get('user-agent') || null,
          createdAt: now,
        })
        .value();

      if (typeof req.scheduleDbWrite === 'function') req.scheduleDbWrite();
      else db.write();

      return res.jsonp({ ...run, ...changes });
    }

    return res.status(404).jsonp({ message: `Unknown AI endpoint: ${req.method} ${req.path}` });
  }

  return (req, res, next) => {
    const done = handle(req, res, next);
    if (done && typeof done.catch === 'function') done.catch(next);
    return done;
  };
}

module.exports = { createAiRoutes, createDbView, LIMITATION_DEFAULT };
