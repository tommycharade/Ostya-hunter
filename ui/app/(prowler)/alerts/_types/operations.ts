interface Option {
  id: string;
  name: string;
}
interface Manager {
  id: string;
  email: string;
}
interface Interval {
  event: string;
  at: string;
}
interface Revision {
  version: string;
  action: string;
  actor: string;
  team_id?: string;
  backup_id?: string;
}

export interface Health {
  name: string;
  state: string;
  version: string;
  effective_since: string;
  last_evaluation: string | null;
  last_success: string | null;
  next_digest: string | null;
  missing_count: number;
  missing: Interval[];
  revisions: Revision[];
  team_id: string | null;
  backup_id: string | null;
  provider_scope: string[];
  can_assign: boolean;
  teams: Option[];
  backups: Manager[];
  providers: Option[];
}
interface Match {
  severity: string;
  id: string;
  check_id: string;
  status: string;
  muted: boolean;
  observed_at: string;
  regions: string[];
}
interface Snapshot {
  version: string | null;
  trigger: string | null;
  condition: { filter: Record<string, string[]> } | null;
}
export interface Matches {
  title: string;
  event: string;
  archived: boolean;
  matched_at: string;
  snapshot: Snapshot;
  availability: string;
  summary: { finding_count_total: number };
  page: number;
  pages: number;
  matches: Match[];
}

export interface Signal {
  id: string;
  observed: string;
  arrived: string;
  status: string;
  source: string;
  decision: string;
  occurrence: number;
  matched: boolean;
  expired: boolean;
  complete: boolean;
  handoff?: string;
  finding?: string;
  scan?: string;
  event?: string;
  operation?: string;
  occurred?: number;
}
export interface Detection {
  id: string;
  target: string;
  region: string;
  control: string;
  version: string;
  health: string;
  opened: boolean;
  occurrence: number;
  recheck: boolean;
  muted: boolean;
  acknowledged: boolean;
  assigned: boolean;
  can_manage: boolean;
  events: Signal[];
}
export interface Timeline {
  issues: Detection[];
  state: string;
}
