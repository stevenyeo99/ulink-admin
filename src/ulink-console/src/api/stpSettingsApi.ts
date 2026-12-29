import { request } from './client';
import type { Source } from '../types/pipeline';

export interface StpRule {
  id: string;
  caseSource: Source;
  benefitType: string;
  currency: string;
  stpAllowed: boolean;
  amountLimit: number | null;
}

export interface StpBlockedDiagnosis {
  id: string;
  codePrefix: string;
  note: string | null;
}

// An IAS benefit type + head that never goes STP (e.g. OP / VACC); the benefit type rule still decides the rest.
export interface StpBlockedBenefit {
  id: string;
  benefitType: string;
  benefitHead: string;
  note: string | null;
}

// Settings changed on the STP and System settings pages (ulink-api modules/settings/settings.js DEFAULTS).
export interface Switches {
  // Human-in-the-loop switches — both off until Ulink decides.
  stpBlockOnReviewPoints: boolean;
  // Passed, but the AI unsure: a person confirms first (SYSTEM_4 E4-09).
  holdUnsureDocumentPass: boolean;
  // API cases: the AI unsure of the diagnosis code — a person chooses it before the IAS revision. On by default.
  holdUnsureDiagnosis: boolean;
  // API cases: no benefit, no head, or an unsure benefit on a voucher — a person chooses it first. On by default.
  holdUnsureBenefit: boolean;
  // API cases: the AI unsure of a voucher's vitamins / supplements — a person sets the manual rejection first. On by default.
  holdUnsureVitamin: boolean;
  // A voucher with vitamins / supplements: a person approves, never STP (SYSTEM_4 E4-10). On by default.
  vitaminsBlockStp: boolean;
  // Reviewer notes from past claims of the same hospital given to the AI — lessons, never values (SYSTEM_4 F3). On by default.
  usePastCorrections: boolean;
  // The dates on photo pages are read a second time from the full-size photo. Off by default.
  readDatesFromPhotos: boolean;
  // Which cases the system works on (SYSTEM_4 E4-01); a source switched off has no pipeline runs and no tab.
  emailCasesEnabled: boolean;
  apiCasesEnabled: boolean;
  // Read new emails (mailbox or Freshdesk, by CHANNEL_DRIVER); off: the inbox step is skipped (SYSTEM_4 E4-02).
  mailboxEnabled: boolean;
  // API cases: member emails go to the member's own address (claim form, else IAS), else the default address. Off by default.
  apiMemberOwnEmail: boolean;
  // Email the customer for missing documents (both flows). Off: only the email is skipped. On by default.
  emailCustomerForDocuments: boolean;
  // API cases: email the team notices. Off (default): only private notes on the case's Freshdesk ticket, if it has one.
  emailTeamForApiCases: boolean;
  // API cases: all policies, only the listed ones (include), or all but the listed ones (exclude); an empty list filters nothing.
  apiPolicyMode: 'all' | 'include' | 'exclude';
  apiPolicyRefNos: string[];
  // Email cases (Freshdesk): the same choice on its own list; the policy is the second [ ] value of the claim subject.
  emailPolicyMode: 'all' | 'include' | 'exclude';
  emailPolicyRefNos: string[];
  // At or below this (0–1) the AI counts as unsure (SYSTEM_4 E4-07).
  aiConfidenceThreshold: number;
  // A case waiting longer than this many working days is overdue (SYSTEM_4 E4-19 / E6; default 2 until ULINK sets it).
  overdueWorkingDays: number;
  // The Overview turns red after this many minutes with no pipeline run (SYSTEM_4 E6; 3× the cron interval).
  pipelineStaleMinutesEmail: number;
  pipelineStaleMinutesApi: number;
  // A voucher dated more than this many days before the visit is marked unsure (SYSTEM_4 E3 check).
  voucherDaysBeforeVisit: number;
}

// The whole-number settings and their allowed [min, max] — from the API, so the form checks what the save will.
export type NumberKey = 'overdueWorkingDays' | 'pipelineStaleMinutesEmail' | 'pipelineStaleMinutesApi' | 'voucherDaysBeforeVisit';

export type SwitchKey = { [K in keyof Switches]: Switches[K] extends boolean ? K : never }[keyof Switches];

export interface StpSettings {
  rules: StpRule[];
  blockedDiagnoses: StpBlockedDiagnosis[];
  blockedBenefits: StpBlockedBenefit[];
  switches: Switches;
  numberRanges: Record<NumberKey, [number, number]>;
}

// What the one Save sends: the rules, the complete never-STP list, the switches (saved all or nothing).
// One page's part (STP settings or System settings). blockedDiagnoses / blockedBenefits left out: that list is unchanged.
export interface StpSettingsForm {
  rules?: { id: string; stpAllowed: boolean; amountLimit: number | null }[];
  blockedDiagnoses?: { codePrefix: string; note: string | null }[];
  blockedBenefits?: { benefitType: string; benefitHead: string; note: string | null }[];
  switches: Partial<Switches>;
}

export function getStpSettings(): Promise<StpSettings> {
  return request('/api/stp-settings');
}

export function saveStpSettings(form: StpSettingsForm): Promise<StpSettings> {
  return request('/api/stp-settings', { method: 'PUT', body: JSON.stringify(form) });
}
