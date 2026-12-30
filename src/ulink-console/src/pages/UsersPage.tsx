import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getUsers, saveUserScope, type CaseScope, type ConsoleUser } from '../api/usersApi';
import { Button } from '../components/common/Button';
import type { Source } from '../types/pipeline';

const FLOWS: { source: Source; label: string }[] = [{ source: 'EMAIL', label: 'Email' }, { source: 'API', label: 'API' }];
const ALL: CaseScope = { sources: ['EMAIL', 'API'], allPolicies: true, policyRefNos: [] };
// As the API compares them: capitals and spaces do not count.
const refsOf = (text: string) => [...new Set(text.split('\n').map((line) => line.replace(/\s+/g, '').toUpperCase()).filter(Boolean))];
const casesText = (n: number) => `${n} case${n === 1 ? '' : 's'}`;

function summary({ sources, allPolicies, policyRefNos }: CaseScope): string {
  const flows = FLOWS.filter((f) => sources.includes(f.source)).map((f) => f.label).join(' and ');
  return `${flows} cases, ${allPolicies ? 'all policies' : `${policyRefNos.length} policy ref number${policyRefNos.length === 1 ? '' : 's'}`}`;
}

/** Which cases each user sees: Email / API, and all policies or a list of policy ref numbers. Super admin. */
export function UsersPage() {
  const { data, isLoading, isError } = useQuery({ queryKey: ['users'], queryFn: getUsers });
  const [editing, setEditing] = useState<string | null>(null);

  return (
    <div className="mx-auto h-full w-full max-w-4xl overflow-y-auto px-4 py-6 sm:px-6">
      <p className="mb-4 max-w-2xl text-sm text-slate-600">
        Choose which cases each user sees on the Overview, the lists, the search and the case pages. A new user sees every case.
      </p>
      {isLoading && <p className="text-sm text-slate-400">Loading…</p>}
      {isError && <p className="text-sm text-red-600">Couldn't load the users. Refresh to try again.</p>}
      <ul className="space-y-3">
        {data?.users.map((user) => (
          <li key={user.id} className="rounded-xl2 border border-slate-900/5 bg-white/80 p-5 shadow-glass backdrop-blur-xl">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-sm font-semibold text-slate-800">
                  {user.name || user.username}
                  {user.name && <span className="font-normal text-slate-500"> ({user.username})</span>}
                  {!user.isActive && <span className="font-normal text-slate-500"> — disabled</span>}
                </p>
                <p className="mt-0.5 text-sm text-slate-600">{summary(user.caseScope ?? ALL)}</p>
              </div>
              {editing !== user.id && <Button size="sm" variant="ghost" aria-label={`Change the cases ${user.username} sees`} onClick={() => setEditing(user.id)}>Change</Button>}
            </div>
            {editing === user.id && <ScopeForm user={user} policyCounts={data.policyCounts} onClose={() => setEditing(null)} />}
          </li>
        ))}
      </ul>
    </div>
  );
}

function ScopeForm({ user, policyCounts, onClose }: { user: ConsoleUser; policyCounts: Record<string, number>; onClose: () => void }) {
  const queryClient = useQueryClient();
  const saved = user.caseScope ?? ALL;
  const [sources, setSources] = useState<Source[]>(saved.sources);
  const [allPolicies, setAllPolicies] = useState(saved.allPolicies);
  const [text, setText] = useState(saved.policyRefNos.join('\n'));
  const refs = refsOf(text);
  const save = useMutation({
    mutationFn: () => saveUserScope(user.username, { sources, allPolicies, policyRefNos: refs }),
    onSuccess: () => {
      // It can be the user's own scope: every list and count is read again.
      queryClient.invalidateQueries();
      onClose();
    },
  });
  const problem = !sources.length ? 'Choose Email, API or both.' : !allPolicies && !refs.length ? 'Enter at least one policy ref number.' : null;

  return (
    <form className="mt-4 space-y-4 border-t border-slate-900/5 pt-4 text-sm text-slate-700" onSubmit={(e) => { e.preventDefault(); if (!problem) save.mutate(); }}>
      <fieldset>
        <legend className="mb-1.5 font-medium text-slate-800">Cases from</legend>
        <div className="flex gap-5">
          {FLOWS.map((f) => (
            <label key={f.source} className="flex items-center gap-2">
              <input type="checkbox" checked={sources.includes(f.source)} onChange={(e) => setSources((s) => (e.target.checked ? [...s, f.source] : s.filter((x) => x !== f.source)))} />
              {f.label}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className="mb-1.5 font-medium text-slate-800">Policies</legend>
        <label className="flex items-center gap-2">
          <input type="radio" name={`policies-${user.id}`} checked={allPolicies} onChange={() => setAllPolicies(true)} />
          All policies
        </label>
        <label className="mt-1.5 flex items-center gap-2">
          <input type="radio" name={`policies-${user.id}`} checked={!allPolicies} onChange={() => setAllPolicies(false)} />
          These policy ref numbers, one per line
        </label>
        {!allPolicies && (
          <div className="mt-2 grid gap-3 pl-6 sm:grid-cols-2">
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={5}
              aria-label="Policy ref numbers, one per line"
              placeholder="AYA/YGN/AYH/24000001"
              className="w-full rounded-lg border border-slate-900/10 bg-white px-2.5 py-1.5 font-mono text-sm text-slate-800 outline-none focus:border-ulink-orange focus:ring-2 focus:ring-ulink-orange/20"
            />
            {/* A typing mistake shows at once: no case has that number. */}
            <ul className="max-h-40 space-y-1 overflow-y-auto" aria-live="polite">
              {refs.map((ref) => (
                <li key={ref} className={policyCounts[ref] ? 'text-slate-600' : 'text-amber-700'}>
                  <span className="font-mono">{ref}</span>: {policyCounts[ref] ? casesText(policyCounts[ref]) : 'no cases yet'}
                </li>
              ))}
            </ul>
          </div>
        )}
        {!allPolicies && <p className="mt-2 pl-6 text-xs text-slate-500">This user does not see a case until IAS has found its member, because the number comes from IAS.</p>}
      </fieldset>
      {save.isError && <p className="text-red-600">{(save.error as Error).message}</p>}
      <div className="flex items-center gap-2">
        <Button type="submit" size="sm" disabled={Boolean(problem) || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
        <Button type="button" size="sm" variant="ghost" onClick={onClose} className="shadow-none">Cancel</Button>
        {problem && <span className="text-xs text-slate-500">{problem}</span>}
      </div>
    </form>
  );
}
