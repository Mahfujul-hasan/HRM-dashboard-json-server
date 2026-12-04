/**
 * Every lookup the HR data question can answer, in the order they are tried. The first whose
 * pattern fits and that finds what it needs answers; one that does not return null, so the
 * question moves on instead of being answered about the wrong thing.
 */

const content = require('./content');
const pay = require('./pay');
const people = require('./people');
const recruitment = require('./recruitment');
const system = require('./system');
const talent = require('./talent');
const time = require('./time');

const openPage = system.filter((handler) => handler.key === 'open-page');
const rest = system.filter((handler) => handler.key !== 'open-page');

module.exports = [...openPage, ...rest, ...people, ...recruitment, ...time, ...pay, ...talent, ...content];
