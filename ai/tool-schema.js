/**
 * Tool descriptors for a model that calls tools.
 *
 * Every engine describes its input in a line of words ("string — YYYY-MM-DD", "one of short,
 * standard, long (default standard)"). That is enough for a person, not for a model that must
 * produce a valid call. This turns the words into a JSON Schema, once, for all tools, keeping each
 * line as the property's `description` so a model reads the same hint a developer does. A tool that
 * ships its own `inputSchema` (the ones that propose changes) keeps it.
 *
 * It is deliberately small and strict about what it does not know: a property is optional unless
 * the line says "(required)", and an unknown key in a call is dropped, never trusted. The
 * readiness test checks that every input the app itself sends (the smoke inputs) passes its own
 * schema, which is what keeps these derived schemas honest.
 */

const TYPE_WORDS = { string: 'string', number: 'number', integer: 'integer', boolean: 'boolean', array: 'array', object: 'object' };

/** "a | b | c" or "one of a, b, c" or "optional: a, b, c": the values a string may take, if the line lists them. */
function enumFrom(text) {
  const bar = text.match(/\b([a-z][a-z0-9-]*(?:\s*\|\s*[a-z][a-z0-9-]*)+)/);
  if (bar) return bar[1].split('|').map((item) => item.trim());
  const list = text.match(/\b(?:one of|optional:)\s+([a-z][a-z0-9-]*(?:,\s*[a-z][a-z0-9-]*)+)/);
  if (list) return list[1].split(',').map((item) => item.trim());
  return null;
}

/** One input line to one JSON Schema property. */
function propertyFor(line) {
  const text = String(line).trim();
  const lead = text.split(/[\s—(:]/)[0];

  const property = { description: text };
  let type = 'string';
  if (lead === 'string[]' || lead === 'number[]') {
    property.type = 'array';
    property.items = { type: lead === 'string[]' ? 'string' : 'number' };
    return property;
  }
  if (TYPE_WORDS[lead]) type = TYPE_WORDS[lead];
  else if (lead === 'YYYY-MM-DD') property.pattern = '^\\d{4}-\\d{2}-\\d{2}$';
  else if (/^(one|optional)$/.test(lead)) type = 'string';

  property.type = type;
  if (type === 'string') {
    const values = enumFrom(text);
    if (values) property.enum = values;
    if (/\bYYYY-MM-DD\b/.test(text)) property.pattern = '^\\d{4}-\\d{2}-\\d{2}$';
    else if (/\bYYYY-MM\b/.test(text)) property.pattern = '^\\d{4}-(0[1-9]|1[0-2])$';
  }
  return property;
}

/** The JSON Schema of a tool's input: its own when it has one, else read from the descriptor lines. */
function inputSchemaOf(tool) {
  if (tool.inputSchema) return tool.inputSchema;
  const properties = {};
  const required = [];
  for (const [name, line] of Object.entries(tool.input || {})) {
    properties[name] = propertyFor(line);
    if (/\(\s*required\b/.test(String(line))) required.push(name);
  }
  return { type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false };
}

const typeOf = (value) => (Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value);

/**
 * Checks a value against a schema of the shape above and returns the cleaned value and what is
 * wrong with it. Unknown properties are dropped (a model may add a field; it is not an error), a
 * wrong type or a value outside its list is a problem.
 */
function coerceInput(schema, value) {
  const problems = [];
  const clean = {};
  if (typeOf(value) !== 'object') return { input: {}, problems: ['input must be an object'] };

  const properties = schema.properties || {};
  for (const [name, spec] of Object.entries(properties)) {
    const given = value[name];
    if (given === undefined || given === null || given === '') continue;
    const problem = checkValue(spec, given, name);
    if (problem) problems.push(problem);
    else clean[name] = given;
  }
  for (const name of schema.required || []) {
    if (clean[name] === undefined) problems.push(`${name} is required`);
  }
  return { input: clean, problems };
}

function checkValue(spec, value, name) {
  const actual = typeOf(value);
  const ok = spec.type === 'integer' ? Number.isInteger(value) : spec.type === actual;
  if (!ok) return `${name} must be ${spec.type === 'array' ? 'a list' : `a ${spec.type}`}`;
  if (spec.enum && !spec.enum.includes(value)) return `${name} must be one of: ${spec.enum.join(', ')}`;
  if (spec.pattern && typeof value === 'string' && !new RegExp(spec.pattern).test(value)) return `${name} is not in the expected format`;
  if (spec.maxItems !== undefined && Array.isArray(value) && value.length > spec.maxItems) return `${name} has too many items`;
  if (spec.type === 'array' && spec.items && spec.items.type && spec.items.type !== 'object') {
    const bad = value.find((item) => typeOf(item) !== spec.items.type);
    if (bad !== undefined) return `${name} must be a list of ${spec.items.type}s`;
  }
  return null;
}

/**
 * The catalogue as a model sees it: provider-neutral `{ name, description, input_schema }`, the
 * shape every tool-use API takes with a rename at most. Names are the tool ids with `-` as `_`,
 * because some providers refuse hyphens; `fromToolName` undoes it.
 */
const toToolName = (id) => id.replace(/-/g, '_');
const fromToolName = (name) => name.replace(/_/g, '-');

function describeForModel(tool) {
  const kind = tool.kind || 'read';
  const how =
    kind === 'action'
      ? ' This tool only PROPOSES a change; a person confirms it. You never make the change.'
      : ' This tool only reads.';
  return {
    name: toToolName(tool.id),
    description: `${tool.label}: ${tool.purpose}.${how}`,
    input_schema: inputSchemaOf(tool),
  };
}

module.exports = { coerceInput, describeForModel, fromToolName, inputSchemaOf, propertyFor, toToolName };
