import { request } from './client';
import type { Source } from '../types/pipeline';

/** Which cases a user sees (ulink-api modules/auth/caseScope.js). */
export interface CaseScope {
  sources: Source[];
  allPolicies: boolean;
  policyRefNos: string[];
}

export interface ConsoleUser {
  id: string;
  username: string;
  name: string | null;
  isActive: boolean;
  /** Null: never set, every case. */
  caseScope: CaseScope | null;
}

/** policyCounts: cases per IAS policy ref number (capitals, no spaces). */
export function getUsers(): Promise<{ users: ConsoleUser[]; policyCounts: Record<string, number> }> {
  return request('/api/users');
}

export function saveUserScope(username: string, scope: CaseScope): Promise<{ user: ConsoleUser }> {
  return request(`/api/users/${encodeURIComponent(username)}/scope`, { method: 'PUT', body: JSON.stringify(scope) });
}
