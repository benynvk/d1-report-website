export type MemberRole = 'full_time' | 'part_time' | 'support';
export type MemberPosition = 'dev' | 'tester';

export interface Project {
  id: string;
  name: string;
  code: string;
  chatSpaceId: string | null;
  active: boolean;
}

export interface Member {
  id: string;
  name: string;
  email: string;
  chatUserId: string | null;
  avatarUrl: string | null;
  role: MemberRole;
  /** Decides the filler task auto-WIP adds: Review code (dev) / Smoke test (tester). */
  position: MemberPosition;
  wipName: string | null;
  teamworkEmail: string | null;
  autoWip: boolean;
  /** "Team" column of the WIP sheet, e.g. "D1 + Visibl" (kept in step by the morning job). */
  wipTeam: string | null;
  createdAt: string;
}

/** A member as embedded in reports/attendance: everything but the avatar. */
export type MemberRef = Omit<Member, 'avatarUrl'>;

export interface ReportEntry {
  id: string;
  taskName: string;
  hours: number;
  href: string | null;
  resolvedTitle: string | null;
  /** Task wasn't finished that day - reported as "In progress" in the WIP summary. */
  inProgress: boolean;
  /** % complete when in progress (0-99), optional. */
  progress: number | null;
  position: number;
  /** Another project the time went to (e.g. "Visibl"); null = this project. */
  project: string | null;
}

export interface DailyReport {
  id: string;
  date: string;
  source: 'google-chat' | 'manual' | 'auto-wip';
  member: MemberRef;
  /** This project's tasks: everything reports and totals count. */
  entries: ReportEntry[];
  /** Tasks of the member's other projects: shown apart, never counted. */
  otherEntries: ReportEntry[];
  createdAt: string;
  updatedAt: string;
}

/** How mirroring a saved report into the WIP spreadsheet went. */
export interface WipSyncResult {
  updated: boolean;
  column?: 'morning' | 'evening';
  date?: string;
  taskCount?: number;
  /** Nothing to write, by design (part-timer, no Teamwork task…). */
  skipped?: string;
  /** The write failed - the report itself is still saved. */
  error?: string;
}

export type AttendanceStatus = 'holiday';

export interface Attendance {
  id: string;
  date: string;
  status: AttendanceStatus;
  hours: number | null;
  member: MemberRef;
}

export interface TaskType {
  id: string;
  label: string;
  createdAt: string;
}

export interface MemberDayStat {
  memberId: string;
  memberName: string;
  avatarUrl: string | null;
  role: MemberRole;
  status: AttendanceStatus | null;
  holidayHours: number | null;
  reported: boolean;
  totalHours: number;
  taskCount: number;
  utilization: number;
  entries: {
    taskName: string;
    hours: number;
    href: string | null;
    resolvedTitle: string | null;
    inProgress: boolean;
    progress: number | null;
  }[];
}

export interface DailyOverview {
  date: string;
  capacity: number;
  memberCount: number;
  reportedCount: number;
  pendingCount: number;
  onLeaveCount: number;
  totalHours: number;
  members: MemberDayStat[];
}

export interface ReportConfig {
  taskUrlPrefix: string;
  noUrlAllowedTasks: string[];
  /** This project's name in the WIP sheet's Team column ("D1"). */
  projectCode: string;
}

export interface SummaryResult {
  from: string;
  to: string;
  members: {
    memberId: string;
    memberName: string;
    avatarUrl: string | null;
    totalHours: number;
    taskCount: number;
    daysReported: number;
  }[];
}

export interface WipStatus {
  connected: boolean;
  email: string | null;
}

export interface WipConfig {
  id: string;
  month: string; // 'YYYY-MM'
  spreadsheetUrl: string;
  createdAt: string;
}

export interface WipRow {
  team: string;
  staffName: string;
  morning: string;
  evening: string;
  /** The cells with their links (task names linked in the sheet). */
  morningRich?: { text: string; url?: string }[];
  eveningRich?: { text: string; url?: string }[];
  memberId: string | null;
  memberName: string | null;
  avatarUrl: string | null;
}

export interface WipDay {
  date: string;
  tabName: string;
  configured: boolean;
  rows: WipRow[];
  /** Sent only when the day's tab came back empty: the sheet's real tab names. */
  availableTabs?: string[];
}

export interface ChatMember {
  chatUserId: string;
  displayName: string;
  email: string | null;
}
