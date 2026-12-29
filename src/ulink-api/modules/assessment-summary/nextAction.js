const { CASE_STATUSES } = require('../case-status/catalog');
const { lastReadSettings } = require('../settings/settings');

// "Next" at the top of the case page (SYSTEM_4 E4-21): in one sentence, what has to happen to this case and who does
// it — so a claims user doesn't have to read the history. Built by rules from what is stored (status, the assessment
// summary's open review points, the STP result, the last event's message); no LLM call. Console only.
//
// Returns { text, who, act }: who — 'Claims team' / 'JD3' / 'Customer' / null (nobody, the system or done);
// act — a person has to do something now.

const TEAM = 'Claims team';
const { CLAIM_EVENTS } = require('../case-claim/events');

// The open review points, as "<decision> (<confidence>%)", at most three.
// skip: lines decided elsewhere (the vitamins in the claim panel, at one review).
function openPoints(summary, skip = () => false) {
  const open = (summary?.lines || []).filter((l) => l.review && !l.overridden && !skip(l));
  const named = open.slice(0, 3).map((l) => (l.confidence == null ? l.decision : `${l.decision} (${Math.round(Number(l.confidence) * 100)}%)`));
  return named.length ? `${named.join('; ')}${open.length > 3 ? ` and ${open.length - 3} more` : ''}` : null;
}

const missingList = (fields) => (fields.documentCheckResult?.issues || []).join('; ') || null;

// The message of the event that put the case at its current status — the job's own words for why it stopped there.
function lastMessage(fields, events = []) {
  // Claim events ("Being reviewed by …", SYSTEM_4 E4-22) say who works on the case, not what happened to it.
  const event = [...events].reverse().find((e) => e.newStatus === fields.currentStatus && e.message && !CLAIM_EVENTS.includes(e.reasonCode));
  return event ? event.message.replace(/\s*\.?$/, '.') : null;
}

// The customer is not emailed for missing documents (System settings).
const documentEmailsOff = () => lastReadSettings().emailCustomerForDocuments === false;

const act = (text, who = TEAM) => ({ text, who, act: true });
// API cases stop twice for a person: the documents (step 1), then the claim preparation (step 2). Email cases have no step 2.
const step1 = (status) => (status.startsWith('API_') ? 'Step 1 of 2: documents. ' : '');
const wait = (text, who = null) => ({ text, who, act: false });
// One review at the document stop (UAT 17/11, owner 2026-11-19): the claim preparation preview is ready, so the review
// page shows it under the document findings, with one save for both. Not "Step 1 of 2" then.
// API cases only: the email flow has no preview. The console's claimAtDocumentStop (ReviewWorkspacePage) is the same test.
const oneReview = (fields) => String(fields.currentStatus).startsWith('API_')
  && Boolean(fields.preparationPreview?.claimPrepMeta) && !fields.preparationPreview?.error;
const ONE_REVIEW = 'Documents and claim preparation: ';
// At one review the vitamins found are decided in the claim panel (its manual rejection), not as a document finding. The
// review page moves the same line (FindingsPanel decidedBelow). summary.js puts the code on the "Found" line only.
const decidedInClaim = (fields) => (l) => oneReview(fields) && l.code === 'VITAMIN_OR_SUPPLEMENT';
// The start of the document stop's text: one review, or step 1 of 2.
const stepText = (fields) => (oneReview(fields) ? ONE_REVIEW : step1(fields.currentStatus));

function nextAction(fields = {}, summary = null, events = []) {
  const status = fields.currentStatus;
  const points = openPoints(summary, decidedInClaim(fields));
  const missing = missingList(fields);
  const said = lastMessage(fields, events);
  const stpReasons = (fields.claimPrepMeta?.stp?.reasons || []).join(' ');

  switch (status) {
    case 'MEMBER_REVIEW_REQUIRED':
    case 'API_MEMBER_REVIEW_REQUIRED':
      return act(`Member check issue: ${points || fields.memberVerifyResult?.reason || 'see the review points'}. Fix IAS (the case is re-checked every run), or Override and continue.`);
    case 'DOCUMENTS_REVIEW':
    case 'API_DOCUMENTS_REVIEW': {
      // One line that points to the findings (owner, 2026-11-16): each is decided on the review page, where the findings
      // list them — not repeated here.
      // One review: the vitamins are decided in the claim panel, so they are not a finding to decide (the review page's count).
      const open = (summary?.lines || []).filter((l) => l.review && !l.overridden && !decidedInClaim(fields)(l)).length;
      if (open && oneReview(fields)) return act(`${ONE_REVIEW}${open} finding${open === 1 ? ' needs' : 's need'} your decision. Decide each one and check the claim preparation below it on the review page, then Save all and check again.`);
      if (open) return act(`${step1(status)}${open} finding${open === 1 ? ' needs' : 's need'} your decision. Decide each one on the review page (Ask the customer, Mark OK or Revise), then Review and save.`);
      // No open finding (e.g. a person corrected items): continue or override, on the case page.
      const heldFor = (fields.documentsHeldFor || []).join('; ');
      const why = heldFor ? `The case waits for you (${heldFor})` : 'The customer is not asked until you send the request';
      return act(`${stepText(fields)}${why}. Missing: ${missing || 'see the review points'}. Check the documents: if they are missing, read the email draft on the case page and press "Documents are missing — send the request to the customer"; if they are fine, override.`);
    }
    case 'DOCUMENTS_UNSURE':
    case 'API_DOCUMENTS_UNSURE':
      // Mark OK saves at once here, so the claim choices are saved alone, then Confirm and continue moves the case.
      if (oneReview(fields)) {
        return act(`${ONE_REVIEW}the documents passed, but the AI was unsure about: ${points || 'see the review points'}. Check them and the claim preparation below them on the review page: save your claim choices, then Confirm and continue.`);
      }
      return act(`${step1(status)}The documents passed, but the AI was unsure about: ${points || 'see the review points'}. Check them against the documents, then Confirm and continue.`);
    case 'API_PREPARATION_REVIEW': {
      // Step 2 of 2 (owner, 2026-10-20): after the documents, so a reviewer who just fixed the checklist sees why it stopped again.
      const review = fields.claimPrepMeta?.review;
      const what = [review?.diagnosis && 'the diagnosis code', review?.vouchers?.length && `the benefit of voucher ${review.vouchers.map((i) => i + 1).join(', ')}`]
        .filter(Boolean).join(' and ') || 'the claim preparation';
      // Missing documents never stop an API case (owner, 2026-10-29): say the documents are incomplete, the revision goes
      // as suspended, and who asks the customer — or the reviewer reads "documents are done" and misses the email.
      const more = ' If the customer must send more, add your own lines on the case page.';
      if (!missing) return act(`Step 2 of 2: the documents are done. Check ${what} before the revision goes to IAS.${more}`);
      const ask = documentEmailsOff() ? 'The system does not email the customer: ask them for the documents.' : 'The customer is emailed for them.';
      return act(`Step 2 of 2: check ${what} before the revision goes to IAS. The documents are incomplete (${missing}), so the claim goes to IAS as suspended. ${ask}${more}`);
    }
    case 'MANUAL_REVIEW':
    case 'API_MANUAL_REVIEW':
      return act(`${said || "The AI couldn't read the documents reliably."} Read the documents and handle the claim manually.`);
    case 'CONSOLE_BARCODE_MISSING':
    case 'API_CONSOLE_BARCODE_MISSING':
      return act("The console barcode hasn't arrived. Check the console upload; the case is still checked every run.");
    case 'CASE_NUMBER_UNCLEAR':
      return act("The TPA case number on the form isn't AYA-CL- followed by 8 digits. Check the form, fix it, then reset the case.");
    case 'CONSOLE_UPLOAD_FAILED':
      return act(`${said || 'The console upload was refused.'} Fix the cause, then Try again on this page.`);
    case 'API_CONSOLE_UPLOAD_FAILED':
      return act(`${said || 'The console upload was refused.'} Check the console upload with IT — the Try again panel on this page says whether it can be uploaded again; IAS is unchanged until then.`);
    case 'INCOMPLETE':
      return wait(`Waiting for the customer's documents${missing ? `: ${missing}` : ''}. Their reply restarts the case.`, 'Customer');
    case 'API_REQUEST_REVIEW': {
      // A held request to the customer (owner, 2026-12-14): no documents at all, or a reminder after a reply.
      const heldFor = (fields.heldRequest?.heldFor || []).join('; ') || 'a request to the customer';
      const what = (fields.heldRequest?.issues || []).join('; ');
      if (fields.heldRequest && !what) return act('Every line of the last request is marked done, so there is nothing to send. If the reply is enough, press "Override and continue". To ask something new, use Ask for more information.');
      return act(`The case waits for you: ${heldFor}. Read the email draft${what ? ` (${what})` : ''}, then press "${documentEmailsOff() ? 'Continue without an email' : 'Send the request to the customer'}".`);
    }
    case 'API_NO_DOCUMENTS':
    case 'API_CLAIM_SUSPENDED': {
      const what = status === 'API_NO_DOCUMENTS' ? 'no claim documents were received' : missing || 'the missing documents';
      // Documents the customer sends can be uploaded on the case page (SYSTEM_4 E4-04).
      const suspended = status === 'API_CLAIM_SUSPENDED' ? ' Missing documents do not stop the claim: it waits in IAS as suspended until they come.' : '';
      // api-reply-intake takes the customer's email reply as an upload (API_MEMBER_REPLY_PLAN.md Phase 1).
      const read = " The system reads the customer's email reply and uploads its documents. If the documents come in another way, upload them on this page.";
      return wait(`Waiting for the customer: ${what}.${suspended}${read}`, 'Customer');
    }
    case 'API_DOCUMENTS_UPLOADED':
      return wait('Nothing to do — the uploaded documents get a barcode in the IAS console (usually 15–30 minutes), then the case is checked again.');
    case 'API_NEW_DOCUMENTS':
      return wait('Nothing to do — the new documents are downloaded and the case is checked again on the next run.');
    case 'API_UPLOAD_NOT_IN_CONSOLE':
      return act("The uploaded documents haven't appeared in the IAS console. Check the console; the case continues once they appear.");
    case 'CLAIM_CREATED':
    case 'API_CLAIM_REVISED':
      if (fields.isStp) return wait('Nothing to do — STP; the settlement report follows.');
      return act(`JD3 approves the claim in IAS.${stpReasons ? ` Not STP because: ${stpReasons}` : ''}`, 'JD3');
    case 'CLAIM_APPROVED':
    case 'API_CLAIM_APPROVED':
      return wait(`Nothing to do — JD3 approved it in IAS: paid ${fields.payAmt ?? 'not given'}, rejected ${fields.rejAmt ?? 'not given'}.`);
    case 'CSR_SENT':
    case 'API_CSR_SENT':
      return wait('Nothing to do — paid by STP; the settlement report was sent.');
    case 'NOT_RECOGNIZED':
      return wait("Nothing to do — not a claim we handle; the sender was told.");
    case 'CLAIM_SUBMIT_FAILED':
    case 'API_CLAIM_REVISION_FAILED':
      return act(`IAS refused it${said ? `: ${said}` : '.'} Fix the cause in IAS, then Try again on this page.`);
    case 'CONSOLE_BARCODE_PENDING':
    case 'API_CONSOLE_BARCODE_PENDING':
      return wait('Nothing to do — waiting for the console barcode (usually 15–30 minutes).');
    case 'API_AWAITING_CSR':
      return wait("Nothing to do — waiting for IAS's settlement report.");
    default:
      break;
  }

  const info = CASE_STATUSES[status];
  if (info?.group === 'in_progress') return wait('Nothing to do — the system continues on the next run.');
  if (info?.group === 'needs_review') return act(`${info.description}`);
  return wait(info?.description || 'Nothing to do.');
}

module.exports = { nextAction, oneReview };
