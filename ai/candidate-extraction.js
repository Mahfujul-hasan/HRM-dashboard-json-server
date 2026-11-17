/**
 * Candidate-field extraction from CV text. Rule-based stand-in for a model, sharing its readers
 * with the employee extractor: the contract is what matters, not the cleverness.
 *
 * Each proposal is `{ id, field, value, confidence, evidence, note? }`:
 *   field       a key of the candidate record (`fullName`, `skills`, `certifications`, ...)
 *   value       already in the record's shape — numbers, arrays, one line of text
 *   confidence  0-1, lower when the text was ambiguous
 *   evidence    the line of the CV the value came from, so a person can check it
 *
 * Nothing is guessed silently and nothing is invented: a field with no evidence in the text is
 * simply absent. The extractor only proposes; it never writes, and it never judges the person.
 */

const { helpers } = require('./employee-extraction');

const { labelled, parseEducation, parseExperience, EMAIL, PHONE, SKILL_WORDS } = helpers;

/** Lines that start a new CV section, so a list under "Certifications" knows where it ends. */
const SECTION_HEADING =
  /^(summary|profile|objective|skills?|technical skills|experience|work experience|work history|employment|education|projects?|languages?|references?|awards?|interests|publications?)\s*:?\s*$/i;

const DAYS = { day: 1, week: 7, month: 30 };

function parseNotice(lines) {
  const found = labelled(lines, ['notice period', 'notice', 'availability']);
  if (!found) return null;
  const match = /(\d+(?:\.\d+)?)\s*(day|week|month)s?/i.exec(found.value);
  if (match) return { value: Math.round(Number(match[1]) * DAYS[match[2].toLowerCase()]), evidence: found.line };
  if (/immediate/i.test(found.value)) return { value: 0, evidence: found.line };
  return null;
}

function parseCertifications(lines) {
  const inline = labelled(lines, ['certifications?', 'certificates?', 'licen[cs]es']);
  if (inline) {
    const items = inline.value.split(/[,;|•]/).map((item) => item.trim()).filter((item) => item.length >= 3);
    if (items.length) return { value: items.slice(0, 15), evidence: inline.line };
  }

  const header = lines.findIndex((line) => /^(certifications?|certificates?|licen[cs]es)\s*:?\s*$/i.test(line));
  if (header === -1) return null;

  const items = [];
  for (const line of lines.slice(header + 1)) {
    // A "Label: value" line (Notice period: ..., Referee: ...) is the next field, not a certificate.
    if (SECTION_HEADING.test(line) || /^[A-Za-z][A-Za-z ]{1,30}:\s*\S/.test(line) || items.length >= 15) break;
    items.push(line.replace(/^[-•*]\s*/, '').trim());
  }
  return items.length ? { value: items, evidence: lines[header] } : null;
}

function parseCurrentRole(lines) {
  const title = labelled(lines, ['current role', 'current position', 'current title', 'job title', 'designation']);
  const company = labelled(lines, ['current company', 'current employer', 'employer', 'company']);
  if (title || company) {
    return {
      title: title && { value: title.value, evidence: title.line, confidence: 0.8 },
      company: company && { value: company.value, evidence: company.line, confidence: 0.8 },
    };
  }

  // "Senior Engineer at Acme Corp, 2021 - Present"
  const pattern = /^(.+?)\s+at\s+(.+?)\s*[,|(–-]\s*(?:[A-Za-z]+\s+)?(?:19|20)\d{2}\s*[-–]\s*(?:Present|Current|Now)\b/i;
  for (const line of lines) {
    const match = pattern.exec(line);
    if (match) {
      return {
        title: { value: match[1].trim(), evidence: line, confidence: 0.6 },
        company: { value: match[2].trim(), evidence: line, confidence: 0.6 },
      };
    }
  }
  return null;
}

/**
 * Field proposals for a candidate record.
 * @param {string} text  CV text extracted in the browser
 */
function extractCandidateProposals(text) {
  const source = String(text || '');
  const lines = source.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const proposals = [];
  const propose = (field, value, confidence, evidence, note) => {
    if (value === null || value === undefined || value === '') return;
    if (Array.isArray(value) && value.length === 0) return;
    proposals.push({
      id: `${field}-${proposals.length}`,
      field,
      value,
      confidence,
      evidence,
      ...(note ? { note } : {}),
    });
  };

  /* Name */
  let name = labelled(lines, ['full name', 'candidate name', 'name']);
  let nameConfidence = 0.85;
  if (!name) {
    const first = lines.find((line) => line.length > 2 && line.length < 60);
    if (first && /^[A-Z][a-z]+(?:\s+[A-Z][a-z'.-]+){1,3}$/.test(first)) {
      name = { value: first, line: first };
      nameConfidence = 0.55;
    }
  }
  if (name) propose('fullName', name.value.replace(/\s+/g, ' ').trim(), nameConfidence, name.line);

  /* Contact */
  const emailLabel = labelled(lines, ['e-?mail', 'email address']);
  const labelled_ = emailLabel && (emailLabel.value.match(EMAIL) || [])[0];
  if (labelled_) {
    propose('email', labelled_.toLowerCase(), 0.85, emailLabel.line);
  } else {
    const all = [...new Set(source.match(EMAIL) || [])];
    if (all.length) {
      const line = lines.find((item) => item.includes(all[0])) || all[0];
      propose('email', all[0].toLowerCase(), all.length === 1 ? 0.7 : 0.5, line,
        all.length > 1 ? `${all.length} email addresses were found; the first is proposed.` : undefined);
    }
  }

  const phoneLabel = labelled(lines, ['phone', 'mobile', 'telephone', 'tel', 'cell', 'contact number']);
  const phoneMatch = phoneLabel && (phoneLabel.value.match(PHONE) || [])[0];
  if (phoneMatch) {
    propose('phone', phoneMatch, 0.85, phoneLabel.line);
  } else {
    // A referee's number is not the candidate's.
    const own = lines.filter((line) => !/emergency|referee|reference/i.test(line));
    const all = [...new Set(own.join('\n').match(PHONE) || [])];
    if (all.length) {
      const line = own.find((item) => item.includes(all[0])) || all[0];
      propose('phone', all[0], all.length === 1 ? 0.7 : 0.5, line,
        all.length > 1 ? `${all.length} phone numbers were found; the first is proposed.` : undefined);
    }
  }

  /* Work */
  const role = parseCurrentRole(lines);
  if (role && role.title) propose('currentTitle', role.title.value, role.title.confidence, role.title.evidence);
  if (role && role.company) propose('currentCompany', role.company.value, role.company.confidence, role.company.evidence);

  const experience = parseExperience(source, lines);
  if (experience) propose('experienceYears', experience.value, experience.confidence, experience.evidence);

  const notice = parseNotice(lines);
  if (notice) propose('noticePeriodDays', notice.value, 0.7, notice.evidence);

  /* Qualifications */
  // The CV's own line, not the parsed parts: the shared parser keeps the degree but can drop the
  // subject ("BSc Mathematics" -> "BSc"), and a person reading this wants what the CV said.
  const education = parseEducation(lines);
  if (education.length) {
    const lines_ = education.map((entry) => entry.evidence);
    propose('education', lines_.join('; '), 0.7, lines_.join(' | '));
  }

  const skillLine = labelled(lines, ['technical skills', 'key skills', 'core skills', 'skills']);
  if (skillLine) {
    const skills = skillLine.value
      .split(/[,;|•]/)
      .map((skill) => skill.trim())
      .filter((skill) => skill.length >= 2 && skill.length <= 40)
      .slice(0, 30);
    propose('skills', skills, 0.8, skillLine.line);
  } else {
    const found = SKILL_WORDS.filter((skill) => source.toLowerCase().includes(skill.toLowerCase()));
    propose('skills', found, 0.55, 'Skill words found in the text',
      'No "Skills:" line was found, so these were matched from a list of known skills.');
  }

  const certifications = parseCertifications(lines);
  if (certifications) propose('certifications', certifications.value, 0.7, certifications.evidence);

  return proposals;
}

module.exports = { extractCandidateProposals };
