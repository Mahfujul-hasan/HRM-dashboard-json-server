/**
 * Reading a stored file on the server, for an attachment that arrived without its text.
 *
 * The locked contract is `{ uploadId, text? }`: today the browser reads the file (PDF text layer,
 * DOCX, OCR for an image) and sends the text. A real backend would rather read the file itself,
 * with a proper OCR service, so the text is optional and this is where it is filled in.
 *
 * This mock reads what needs no engine, plain text, and says honestly that it cannot read the
 * rest. A real implementation replaces `readers` with one entry per type and keeps the result shape:
 *
 *   { text, ocr, warning? }   or   null when nothing could be read
 *
 * `ocr: true` marks text recognised from an image, so the answer can warn that names and numbers
 * may be wrong. An extractor must not throw on a bad file: it returns null, and the answer says
 * only the file name was read.
 */

const fs = require('fs');
const path = require('path');

const { UPLOAD_DIR } = require('../uploads');
const { LIMITS } = require('./attachments');

const PLAIN = new Set(['text/plain', 'text/markdown', 'text/csv', 'application/json']);

/** One reader per media type. The PDF, DOCX and image readers are what a real OCR service replaces. */
const readers = {
  plain(buffer) {
    // A binary file mislabelled as text is not text: NUL bytes give it away.
    if (buffer.includes(0)) return null;
    return { text: buffer.toString('utf8'), ocr: false };
  },
};

/** The stored file's path, only if the name is one `/uploads` would have generated. */
function storedPath(fileName) {
  if (!/^[a-f0-9]{24}\.[a-z0-9]{3,4}$/.test(String(fileName))) return null;
  const resolved = path.join(UPLOAD_DIR, fileName);
  return resolved.startsWith(UPLOAD_DIR) ? resolved : null;
}

/** The text of one attachment as `{ text, ocr, warning? }`, or null when the server cannot read this type. */
function extractText(attachment) {
  if (!PLAIN.has(String(attachment.mimeType).toLowerCase())) return null;
  const file = storedPath(attachment.fileName);
  if (!file) return null;

  let buffer;
  try {
    buffer = fs.readFileSync(file);
  } catch {
    return null;
  }
  const read = readers.plain(buffer);
  if (!read) return null;

  const truncated = read.text.length > LIMITS.textChars;
  return {
    text: truncated ? read.text.slice(0, LIMITS.textChars) : read.text,
    ocr: read.ocr,
    ...(truncated ? { truncated: true, warning: 'Only the first part of a very long file was read.' } : {}),
  };
}

/**
 * Fills in the text of attachments that came without it. The browser's text always wins: this
 * only runs for an attachment with none, so the contract is the same whichever side read it.
 */
function withText(attachments) {
  return attachments.map((item) => {
    if (item.text) return item;
    const read = extractText(item);
    return read ? { ...item, ...read, readBy: 'server' } : item;
  });
}

module.exports = { extractText, readers, withText };
