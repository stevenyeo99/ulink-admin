const fs = require('fs');
const path = require('path');
const { Case, EmailMessage, EmailThread, EmailAttachment, EmailTask, ApiCaseStep } = require('../../db/models');
const logger = require('../../utils/logger');
const { synthesizeJson } = require('../claim-recognition/llmClient');
const { forCase } = require('../llm-calls/log');
const { issueForFlag, isUnsure } = require('../document-checking/checklist');
const { emailDraft } = require('../case-requests/emailDraft');

// reply-reading (Freshdesk feedback 28/12, Phase 5; owner, 2026-12-29): the AI compares the text of a customer's reply
// with each item the customer was asked for. A suggestion for the reviewer, kept on the reply (ulink_email_messages
// .reply_reading): it closes no item, moves no case and sends nothing. Called by email-intake for both flows.

const PROMPT = fs.readFileSync(path.join(__dirname, 'prompts', 'match-reply.md'), 'utf8');
const RESULTS = ['answered', 'still_needed', 'not_answered', 'unclear'];
const text = { type: ['string', 'null'] };
const SCHEMA = {
  type: 'object',
  required: ['items', 'sendsLater', 'question'],
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        required: ['n', 'asksForDocument', 'result', 'answer', 'quote', 'confidence', 'reason'],
        properties: { n: { type: 'integer' }, asksForDocument: { type: 'boolean' }, result: { type: 'string', enum: RESULTS }, answer: text, quote: text, confidence: { type: 'number' }, reason: { type: 'string' } },
      },
    },
    sendsLater: { type: 'boolean' },
    question: text,
  },
};

// The system items an explanation can settle: the checks that compare documents, whose line asks for a clarification.
// Every other system item asks for a document, or for something written on one. Not the delegation letter's payee: it is
// about who is paid. Line -> check code: the code is kept on the suggestion, so the review page can link to the finding.
const EXPLAINABLE = new Map(['TREATMENT_DATE_INCONSISTENT', 'INVOICE_DATE_INCONSISTENT', 'PATIENT_NAME_INCONSISTENT', 'PROVIDER_NAME_INCONSISTENT',
  'HOSPITAL_NAME_INCONSISTENT', 'DIAGNOSIS_TREATMENT_INCONSISTENT', 'INVOICE_NAME_INCONSISTENT'].map((code) => [issueForFlag({ code }), code]));
// Who is paid, and where, is never taken from an email (payment fraud): not when the item asks for it, and not when the
// customer writes it as the answer to something else. Whole words, so a hospital transfer is not a payment. Burmese:
// bank, transfer money, pay money, account number.
const PAYMENT = /\b(banks?|bank\w*|payees?|payments?|\w*pay|paid|payable|paying|cash|money|refund\w*|reimburse\w*|wallet|kbz|wave)\b|(?<!\bon )\baccounts?\b|ဘဏ်|ငွေလွှဲ|ငွေပေး|စာရင်းနံပါတ်/;
// "Transfer" is a payment too, unless the staff line itself is about moving the patient.
const isPayment = (item, entry) => {
  const text = plain([item.text, entry.answer, entry.quote].join(' '));
  return PAYMENT.test(text) || (/\btransfer/.test(text) && !/(?=.*\btransfer)(?=.*\b(hospital|clinic|patient))/.test(plain(item.text)));
};
// A staff line has no code to tell a question from a document request, so the AI says which it is.
const textCanSettle = (item, entry) => !isPayment(item, entry)
  && (item.from === 'reviewer' ? entry.asksForDocument === false : EXPLAINABLE.has(item.text));

// Zero-width characters sit unseen between Burmese words: the AI does not always copy them.
const plain = (value) => String(value ?? '').normalize('NFC').replace(/[\u200b-\u200d\ufeff]/g, '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim().toLowerCase();

// The AI's entry for one item after the rules that code decides, not the AI. isOwn: these words (plain) are the customer's.
function checked(item, entry, isOwn) {
  const base = { item: item.text, from: item.from };
  const unclear = (reason) => ({ ...base, result: 'unclear', answer: null, quote: null, confidence: entry?.confidence ?? null, reason });
  if (!entry || !RESULTS.includes(entry.result)) return unclear('The AI gave no result for this item.');
  const quote = plain(entry.quote);
  if (quote && !isOwn(quote)) return unclear('The words the AI quoted are not the customer\'s own.');
  if (typeof entry.confidence !== 'number' || isUnsure(entry.confidence)) return unclear(`The AI was unsure: ${entry.reason}`);
  if (entry.result !== 'answered') return { ...base, result: entry.result, answer: null, quote: quote ? entry.quote : null, confidence: entry.confidence, reason: entry.reason };
  if (!quote || !plain(entry.answer)) return unclear('The AI found an answer but showed no words from the reply.');
  if (!textCanSettle(item, entry)) {
    return { ...base, result: 'still_needed', answer: null, quote: entry.quote, confidence: entry.confidence, reason: 'The customer wrote about it, but an email text cannot settle this item.' };
  }
  return { ...base, ...(item.from === 'system' ? { code: EXPLAINABLE.get(item.text) } : {}), result: 'answered', answer: entry.answer, quote: entry.quote, confidence: entry.confidence, reason: entry.reason };
}

// items: [{ text, from: 'system' | 'reviewer' }], in the order of the email. Returns what is stored on the reply.
async function matchReply(items, reply, { hasFiles = false } = {}) {
  const result = await synthesizeJson({
    systemPrompt: PROMPT,
    userText: JSON.stringify({ items: items.map((item, i) => ({ n: i + 1, text: item.text })), reply, hasFiles }),
    jsonSchema: SCHEMA,
  });
  // The team's questions can stand in the reply. Words that are part of one count only if they are also elsewhere in it.
  const words = plain(reply);
  const asked = items.map((item) => plain(item.text));
  const rest = asked.reduce((left, text) => left.split(text).join(' '), words);
  const isOwn = (quote) => (asked.some((text) => text.includes(quote)) ? rest : words).includes(quote);
  return {
    items: items.map((item, i) => checked(item, result.items.find((e) => e.n === i + 1), isOwn)),
    sendsLater: result.sendsLater === true,
    question: result.question || null,
  };
}

// How many lines the header above an earlier email takes at this line, or 0 ("On <date>, <name> <address> wrote:" can
// wrap over three). Line by line with plain string tests: one regular expression over an email can hang on a long line.
function earlierEmailHeader(lines, i) {
  const line = lines[i].trim().toLowerCase();
  if (line.startsWith('--') && line.includes('original message')) return 1;
  if (line.startsWith('from:') && /^(sent|date|to):/.test((lines[i + 1] ?? '').trim().toLowerCase())) return 1;
  if (!line.startsWith('on ')) return 0;
  return [1, 2, 3].find((n) => {
    const part = lines.slice(i, i + n).map((l) => l.trim());
    // A blank line, or a new "On ...", ends the customer's own sentence: the header starts later.
    if (part.slice(1).some((l) => !l || l.toLowerCase().startsWith('on '))) return false;
    const header = part.join(' ');
    return header.endsWith('wrote:') && header.includes('@');
  }) ?? 0;
}

// The customer's own words, without the earlier email that a mail program adds (Freshdesk cuts it already). Marked with
// ">": only those lines go, because the customer can answer between them. Not marked: everything under the header.
function ownWords(body) {
  const lines = String(body ?? '').split(/\r?\n/);
  const at = lines.findIndex((_, i) => earlierEmailHeader(lines, i) > 0);
  const isMarked = (line) => line.startsWith('>');
  if (at < 0) return lines.filter((l) => !isMarked(l)).join('\n').trim();
  const after = lines.slice(at + earlierEmailHeader(lines, at));
  return [...lines.slice(0, at), ...(isMarked(after.find((l) => l.trim()) ?? '') ? after : [])].filter((l) => !isMarked(l)).join('\n').trim();
}

// The items of the last request that was really sent to the customer before this reply. [] when none was.
async function askedItems(caseRecord, before) {
  const newest = { order: [['createdAt', 'DESC']] };
  if (caseRecord.source === 'API') {
    const sent = await ApiCaseStep.findAll({ where: { caseId: caseRecord.id, job: 'api-email-sender', status: 'DONE' }, ...newest });
    return sent.find((s) => s.input?.email?.taskType === 'MISSING_DOCUMENTS' && s.output?.messageId && new Date(s.createdAt) < before)?.input.email.payload.issues ?? [];
  }
  const sent = await EmailTask.findAll({ where: { caseId: caseRecord.id, taskType: 'MISSING_DOCUMENTS', status: 'SENT' }, ...newest });
  return sent.find((t) => new Date(t.sentAt) < before)?.payload.issues ?? [];
}

async function readReply(messageId) {
  const message = await EmailMessage.findByPk(messageId, { include: [EmailThread, EmailAttachment] });
  // The team answering its own notice (subject prefix in email-sender/templates.js) is not the customer.
  if (message.subject?.includes('(ULINK AI) ')) return;
  const reply = ownWords(message.bodyText);
  if (!reply) return;
  const caseRecord = await Case.findByPk(message.EmailThread.caseId);
  const asked = new Set(await askedItems(caseRecord, new Date(message.receivedAt)));
  if (!asked.size) return;
  // Asked, and still open.
  const { system, reviewer } = await emailDraft(caseRecord);
  const items = [...system.map((t) => ({ text: t, from: 'system' })), ...reviewer.map((t) => ({ text: t, from: 'reviewer' }))].filter((i) => asked.has(i.text));
  if (!items.length) return;
  const replyReading = await forCase(caseRecord.id, 'email-intake', () => matchReply(items, reply, { hasFiles: message.EmailAttachments.length > 0 }));
  await EmailMessage.update({ replyReading }, { where: { id: messageId } });
}

// All replies of one mailbox run together, whatever LLM_TIMEOUT_MS is.
const TIME_LIMIT_MS = 120_000;

/**
 * Reads the stored replies one by one. msLeft: what the caller's own time limit still allows. Never throws. A reply not
 * read (the AI failed, or the time is over) has no suggestion, and its case waits for a person as before. It is not read
 * again later.
 */
async function readReplies(messageIds, msLeft = TIME_LIMIT_MS) {
  let timer;
  const timeUp = new Promise((resolve) => { timer = setTimeout(resolve, Math.max(0, Math.min(TIME_LIMIT_MS, msLeft)), 'time up'); });
  try {
    for (const messageId of messageIds) {
      const read = readReply(messageId).catch((error) => logger.warn('Customer reply not read by the AI', { messageId, error: error.message }));
      if ((await Promise.race([read, timeUp])) === 'time up') {
        logger.warn('Customer replies not read by the AI: time limit', { from: messageId });
        return;
      }
    }
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { readReplies, matchReply, ownWords };
