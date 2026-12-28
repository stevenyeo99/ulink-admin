import { useQuery } from '@tanstack/react-query';
import { getStpSettings } from '../api/stpSettingsApi';

// System settings: whether the system emails the customer for missing documents (on by default).
export function useDocumentEmailsOn(): boolean {
  const { data } = useQuery({ queryKey: ['stp-settings'], queryFn: getStpSettings, staleTime: 60_000 });
  return data?.switches.emailCustomerForDocuments ?? true;
}
