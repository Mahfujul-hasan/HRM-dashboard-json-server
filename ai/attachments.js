/**
 * Files attached to a chat message.
 *
 * The browser stores the file with `POST /uploads` and reads its text itself (PDF text layer, DOCX,
 * OCR for an image), then sends the chat one entry per file:
 *
 *   { uploadId, fileName, name, mimeType, sizeBytes, text?, ocr?, warning? }
 *
 * `uploadId` and `fileName` are what `/uploads` returned (`id`, `fileName`); `text` is optional on
 * purpose, so a backend that reads files itself can leave it out and fill it in from `uploadId`.
 * The text is used for this answer only: the message keeps who and what was attached, never the
 * words, and the run's input keeps the text only while AI settings log prompts.
 */

const LIMITS = { files: 2, textChars: 100_000, nameChars: 200 };

const UPLOAD_ID = /^[a-f0-9]{24}$/;
const STORED_NAME = /^[a-f0-9]{24}\.[a-z0-9]{3,4}$/;
const MIME = /^[a-z]+\/[a-z0-9.+-]+$/i;

function fail(message) {
  throw Object.assign(new Error(message), { status: 400 });
}

/** The attachments of a request, checked; throws a 400 naming what is wrong. */
function parseAttachments(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) fail('attachments must be a list');
  if (raw.length > LIMITS.files) fail(`Attach at most ${LIMITS.files} files to one message`);

  return raw.map((item, index) => {
    const at = `attachments[${index}]`;
    if (!item || typeof item !== 'object') fail(`${at} must be an object`);
    if (typeof item.uploadId !== 'string' || !UPLOAD_ID.test(item.uploadId)) fail(`${at}.uploadId is not an upload id`);
    if (typeof item.fileName !== 'string' || !STORED_NAME.test(item.fileName) || !item.fileName.startsWith(`${item.uploadId}.`)) {
      fail(`${at}.fileName does not belong to that upload`);
    }
    if (typeof item.name !== 'string' || !item.name.trim() || item.name.length > LIMITS.nameChars) fail(`${at}.name must be 1–${LIMITS.nameChars} characters`);
    if (typeof item.mimeType !== 'string' || !MIME.test(item.mimeType)) fail(`${at}.mimeType is not a media type`);
    if (!Number.isInteger(item.sizeBytes) || item.sizeBytes <= 0) fail(`${at}.sizeBytes must be a whole number above zero`);
    if (item.text !== undefined && typeof item.text !== 'string') fail(`${at}.text must be text`);

    const text = typeof item.text === 'string' ? item.text.trim() : '';
    const truncated = text.length > LIMITS.textChars;
    const clean = {
      uploadId: item.uploadId,
      fileName: item.fileName,
      name: item.name.trim(),
      mimeType: item.mimeType,
      sizeBytes: item.sizeBytes,
      text: truncated ? text.slice(0, LIMITS.textChars) : text,
      ocr: item.ocr === true,
    };
    if (truncated) clean.truncated = true;
    if (typeof item.warning === 'string' && item.warning.trim()) clean.warning = item.warning.trim().slice(0, 300);
    return clean;
  });
}

/** What the thread keeps of an attachment: the file, never the words in it. */
function attachmentMeta(list) {
  return list.map(({ uploadId, fileName, name, mimeType, sizeBytes, ocr, warning }) => ({
    uploadId,
    fileName,
    name,
    mimeType,
    sizeBytes,
    ...(ocr ? { ocr: true } : {}),
    ...(warning ? { warning } : {}),
  }));
}

/** The text of every attached file, for the tools that take one block of text. */
function combinedText(list) {
  return list
    .map((file) => file.text)
    .filter(Boolean)
    .join('\n\n');
}

module.exports = { LIMITS, attachmentMeta, combinedText, parseAttachments };
