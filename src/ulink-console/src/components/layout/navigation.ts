import { ClipboardCheck, ClipboardList, FolderOpen, LayoutDashboard, RotateCw, Settings, SlidersHorizontal, Stamp, Users, Workflow, type LucideIcon } from 'lucide-react';

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** Shows the Review Queue count next to the item. */
  showReviewCount?: boolean;
  /** Shows the Reviewed count (cases being checked again after a decision) next to the item. */
  showReviewedCount?: boolean;
  /** Shown to super admins only (the API refuses others too). */
  superAdminOnly?: boolean;
}

// The dashboard's page list (docs/imp/demo/API DAY1/PREV_FEEDBACK/CONSOLE_DASHBOARD_DESIGN.md), grouped
// by how people work — not by pipeline step (steps are the orchestrator's view; see the design doc).
// Only pages that exist are listed.
export const NAV_SECTIONS: { title: string; items: NavItem[] }[] = [
  { title: 'Dashboard', items: [{ to: '/overview', label: 'Overview', icon: LayoutDashboard }] },
  {
    title: 'Work',
    items: [
      { to: '/review', label: 'Review queue', icon: ClipboardCheck, showReviewCount: true },
      // Cases a person decided, being checked again by the review lane (SYSTEM_5).
      { to: '/reviewed', label: 'Reviewed', icon: RotateCw, showReviewedCount: true },
      { to: '/approvals', label: 'Approvals', icon: Stamp },
      { to: '/cases', label: 'Cases', icon: FolderOpen },
    ],
  },
  {
    title: 'Admin',
    items: [
      { to: '/pipeline', label: 'Pipeline', icon: Workflow },
      { to: '/stp-settings', label: 'STP settings', icon: SlidersHorizontal },
      { to: '/system-settings', label: 'System settings', icon: Settings },
      { to: '/ai-checklist', label: 'AI checklist', icon: ClipboardList, superAdminOnly: true },
      // Which cases each user sees.
      { to: '/users', label: 'Users', icon: Users, superAdminOnly: true },
      // AI performance (/ai-performance, super admin) is hidden from the sidebar for now (2026-10-19); the page still
      // opens by its address.
    ],
  },
];
