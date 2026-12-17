'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { Select } from './Select';
import { Spinner } from './Spinner';
import { SkeletonList, SkeletonTaskRows } from './Skeleton';
import { Avatar } from './Avatar';
import { ReportDateField } from './ReportDateField';
import { CloseIcon } from './icons';
import { addDays, formatDate, formatDayLong, formatHours, otherProjects, projectStyle, taskNote, todayVN } from '@/lib/format';
import { WORK_NOTES } from '@/lib/work-notes';
import type { DailyReport, Member, MemberRole, ReportConfig, WipSyncResult } from '@/lib/types';

/**
 * One task line. `text` is either a Teamwork task link or the name of a
 * no-link task type (Weekly meeting, Review code…) — which one is inferred
 * from the text, so there's no separate "type" to pick.
 */
interface RowState {
  key: string;
  text: string;
  note: string;
  hours: string;
  /** Not finished that day — the WIP summary says "In progress", not "Done". */
  inProgress: boolean;
  /** Optional % complete while in progress ("" = not given). */
  progress: string;
  /** Teamwork title for a link: undefined = not looked up, null = not found. */
  previewTitle?: string | null;
  previewLoading?: boolean;
  /**
   * For a link: the Teamwork project it belongs to when that isn't ours
   * ('' = Teamwork hides it, i.e. another project's); null = ours;
   * undefined = not checked yet.
   */
  otherProject?: string | null;
  /**
   * Another project the time went to (e.g. "Visibl"); null = this project.
   * Such a task is any text or link — it is kept for the WIP sheet and left
   * out of every report.
   */
  project: string | null;
}

type BoardTask = { id: number; title: string; url: string; stage: string | null; priority: string | null };

/** What the Reports page shows after the form closes. */
export interface ImportResult {
  message: string;
  warning?: string;
}

const makeRow = (patch: Partial<RowState> = {}): RowState => ({
  key: crypto.randomUUID(),
  text: '',
  note: '',
  hours: '',
  inProgress: false,
  progress: '',
  project: null,
  ...patch,
});

/** The form always keeps one row of this project, even if blank (its table is the form's spine). */
const withMainRow = (rows: RowState[]) => (rows.some((r) => !r.project) ? rows : [makeRow(), ...rows]);

const isLink = (text: string) => /^https?:\/\//i.test(text.trim());
const isBlank = (r: RowState) => !r.text.trim() && !r.note.trim() && !r.hours.trim();

/**
 * The canonical ".../app/tasks/<id>" URL for a Teamwork task link on the
 * configured domain (also accepts the older "/#/tasks/<id>" form), or null.
 */
function canonicalTeamworkLink(link: string, prefix?: string): string | null {
  if (!prefix || !link.startsWith(prefix)) return null;
  const id = /^\/?(?:#\/|app\/)?tasks\/(\d+)(?:[/?#]|$)/.exec(link.slice(prefix.length).replace(/^\//, ''))?.[1];
  return id ? `${prefix.replace(/\/$/, '')}/app/tasks/${id}` : null;
}

/** The configured task type a typed name refers to (case-insensitive). */
const taskTypeOf = (text: string, allowed: string[]) =>
  allowed.find((t) => t.toLowerCase() === text.trim().toLowerCase()) ?? null;

/** The "Other" task type, under which free-text tasks are saved (null if not configured). */
const otherTypeOf = (allowed: string[]) => allowed.find((t) => t.toLowerCase() === 'other') ?? null;

/** "Visibl - " / "Visible: " / "The Yard |" / "Visibl " — a project named up front in free text (one extra letter allowed). */
const projectPrefix = (project: string) =>
  new RegExp(`^${project.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&')}[a-z]?(?:\\s*[-:|]\\s*|\\s+)`, 'i');

/**
 * Where a row of this project's table really belongs when it's another
 * project's task: a link Teamwork files under another project, or text that
 * starts with one of the member's other projects. `target` is the section
 * to move it to, when that's clear.
 */
function misplaced(r: RowState, projects: string[]): { label: string; target: string | null } | null {
  if (r.project || isBlank(r)) return null;
  if (isLink(r.text)) {
    if (r.otherProject == null) return null;
    const named = projects.find((p) => r.otherProject && r.otherProject.toLowerCase().startsWith(p.toLowerCase()));
    return { label: r.otherProject || 'another project', target: named ?? (projects.length === 1 ? projects[0] : null) };
  }
  const named = projects.find((p) => projectPrefix(p).test(r.text.trim()));
  return named ? { label: named, target: named } : null;
}

/** Why a row can't be saved, or null when it's fine (or still blank). */
function rowError(r: RowState, config: ReportConfig | null, projects: string[]): string | null {
  if (isBlank(r)) return null;
  if (r.hours.trim()) {
    const h = parseFloat(r.hours);
    if (Number.isNaN(h) || h <= 0) return 'Hours must be a positive number.';
  }
  if (r.inProgress && r.progress.trim()) {
    const p = Number(r.progress);
    if (!Number.isInteger(p) || p < 0 || p > 99) return 'Progress is 0-99% - untick In progress once it is done.';
  }
  const text = r.text.trim();
  if (r.project) return text ? null : `Describe the ${r.project} task, or paste its link.`;
  if (!text) return 'Paste a Teamwork link, pick a task type, or describe the task.';
  const elsewhere = misplaced(r, projects);
  if (elsewhere) {
    const main = config?.projectCode ?? 'D1';
    return elsewhere.label === 'another project'
      ? `This isn't a ${main} task.`
      : `This is a ${elsewhere.label} task, not ${main}.`;
  }
  if (isLink(text)) {
    return canonicalTeamworkLink(text, config?.taskUrlPrefix) ? null : 'Not a Teamwork task link (…/app/tasks/123).';
  }
  if (!config || taskTypeOf(text, config.noUrlAllowedTasks)) return null;
  // Free text is saved as an "Other" task — only possible if that type exists.
  return otherTypeOf(config.noUrlAllowedTasks)
    ? null
    : `"${text}" needs a Teamwork link - or pick a task type: ${config.noUrlAllowedTasks.join(', ')}.`;
}

/** The row as the API stores it ("<type> - <note>" for no-link tasks). */
function rowToEntry(r: RowState, config: ReportConfig | null) {
  const hours = parseFloat(r.hours) || 0;
  const progress = r.inProgress && r.progress.trim() ? Number(r.progress) : null;
  const note = r.note.trim();
  const text = r.text.trim();
  const base = { hours, inProgress: r.inProgress, progress, project: r.project };
  if (isLink(text)) {
    return { ...base, href: canonicalTeamworkLink(text, config?.taskUrlPrefix) ?? text, taskName: note };
  }
  // Another project's task is stored as typed (no task types there).
  if (r.project) return { ...base, taskName: note ? `${text} - ${note}` : text };
  const allowed = config?.noUrlAllowedTasks ?? [];
  const type = taskTypeOf(text, allowed);
  // A known type keeps "<type> - <note>"; free text becomes "Other - <text>".
  const name = type ?? `${otherTypeOf(allowed) ?? 'Other'} - ${text}`;
  return { ...base, taskName: note ? `${name} - ${note}` : name };
}

/** The human-readable record kept as the report's raw text. */
const entryLine = (e: ReturnType<typeof rowToEntry>) =>
  `${e.project ? `[${e.project}] ` : ''}${'href' in e ? e.href : ''}${'href' in e && e.taskName ? ' - ' : ''}${e.taskName}: ${e.hours || 0}`;

/** Saved entries back into rows (no-link tasks split into type + note), other projects included. */
function rowsFromReport(report: DailyReport, allowed: string[], keepHours: boolean): RowState[] {
  const all = [...report.entries, ...report.otherEntries].sort((a, b) => a.position - b.position);
  return all.map((e) => {
    const hours = keepHours && e.hours ? String(e.hours) : '';
    if (e.project) {
      return makeRow({
        project: e.project,
        text: e.href ?? e.taskName,
        note: e.href ? e.taskName : '',
        hours,
        inProgress: keepHours ? e.inProgress : false,
        progress: keepHours && e.progress != null ? String(e.progress) : '',
      });
    }
    if (e.href) {
      return makeRow({
        text: e.href,
        // Unresolved title: keep the stored text so nothing is lost.
        note: e.resolvedTitle ? taskNote(e) : (e.taskName ?? '').trim().replace(/^[-–]\s*/, ''),
        hours,
        inProgress: keepHours ? e.inProgress : false,
        progress: keepHours && e.progress != null ? String(e.progress) : '',
        previewTitle: e.resolvedTitle ?? null,
      });
    }
    const type = allowed.find((t) => e.taskName === t || e.taskName.startsWith(`${t} - `));
    const rest = type && e.taskName !== type ? e.taskName.slice(type.length + 3) : '';
    // "Other - Check DNS records" reads back as the free text "Check DNS records".
    const asFreeText = !!rest && type?.toLowerCase() === 'other';
    return makeRow({
      text: asFreeText ? rest : (type ?? e.taskName),
      note: asFreeText ? '' : rest,
      hours,
      inProgress: keepHours ? e.inProgress : false,
      progress: keepHours && e.progress != null ? String(e.progress) : '',
    });
  });
}

/** The WIP-sheet part of the success message (a failure becomes a warning). */
function wipNote(sync?: WipSyncResult): string {
  if (!sync || sync.error) return '';
  if (sync.updated) return ` WIP sheet updated (${sync.column === 'evening' ? 'evening' : 'morning'}).`;
  return '';
}

const HOUR_THRESHOLD: Partial<Record<MemberRole, number>> = { full_time: 7, part_time: 3.5 };
const LEAVE_OPTIONS: { value: number | null; label: string }[] = [
  { value: null, label: 'Working' },
  { value: 2, label: 'Leave 2h' },
  { value: 4, label: 'Leave 4h' },
  { value: 8, label: 'Full day off' },
];
const LAST_MEMBER_KEY = 'd1-report:lastMemberId';
const round = (h: number) => Math.round(h * 100) / 100;

function lastMemberId(): string {
  try {
    return localStorage.getItem(LAST_MEMBER_KEY) ?? '';
  } catch {
    return '';
  }
}

/**
 * Add / edit a member's report for a day. Prefilled with whatever is already
 * saved for that member and day, so saving replaces it knowingly.
 */
export function ImportReportModal({
  onClose,
  onImported,
  initialMemberId,
  initialDate,
}: {
  onClose: () => void;
  /** Called after a save, just before the form closes. */
  onImported: (result: ImportResult) => void;
  initialMemberId?: string;
  initialDate?: string;
}) {
  const [members, setMembers] = useState<Member[]>([]);
  const [config, setConfig] = useState<ReportConfig | null>(null);
  const [memberId, setMemberId] = useState(() => initialMemberId || lastMemberId());
  const [date, setDate] = useState(initialDate || todayVN());
  const [rows, setRows] = useState<RowState[]>([makeRow()]);
  const [existing, setExisting] = useState(false);
  const [leaveHours, setLeaveHours] = useState<number | null>(null);
  const [hadLeave, setHadLeave] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');
  const [warn, setWarn] = useState('');
  const [saving, setSaving] = useState(false);
  const [board, setBoard] = useState<BoardTask[] | null>(null);
  const [boardOpen, setBoardOpen] = useState(false);
  const [boardLoading, setBoardLoading] = useState(false);
  const [copying, setCopying] = useState(false);
  const formRef = useRef<HTMLDivElement>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const boardBtnRef = useRef<HTMLButtonElement>(null);
  const pressedBackdrop = useRef(false);

  useEffect(() => {
    api.listMembers().then(setMembers).catch((e) => setError(e.message));
    api.reportConfig().then(setConfig).catch(() => {});
  }, []);

  const selectMember = (id: string) => {
    setMemberId(id);
    setBoard(null);
    setBoardOpen(false);
    try {
      if (id) localStorage.setItem(LAST_MEMBER_KEY, id);
    } catch {
      /* private mode */
    }
  };

  // Load what's already saved for this member/day (waits for config so
  // no-link tasks split back into type + note).
  useEffect(() => {
    if (!memberId || !date) {
      setRows([makeRow()]);
      setExisting(false);
      setLeaveHours(null);
      setHadLeave(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    Promise.all([api.listReports({ date, memberId }), api.listAttendance({ date })])
      .then(([reports, attendance]) => {
        if (cancelled) return;
        const leave = attendance.find((a) => a.member.id === memberId && a.status === 'holiday');
        setHadLeave(!!leave);
        setLeaveHours(leave ? (leave.hours ?? 8) : null);
        const report = reports[0];
        const saved = report ? rowsFromReport(report, config?.noUrlAllowedTasks ?? [], true) : [];
        setExisting(saved.length > 0);
        setRows(withMainRow(saved));
      })
      .catch(() => !cancelled && setRows([makeRow()]))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [memberId, date, config]);

  const updateRow = (key: string, patch: Partial<RowState>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const removeRow = (key: string) =>
    setRows((rs) => {
      return withMainRow(rs.filter((r) => r.key !== key));
    });

  /** Adds filled rows (From Teamwork, Copy previous day); they take the place of blank rows. */
  const addRows = (added: RowState[]) =>
    setRows((rs) => {
      return withMainRow([...rs.filter((r) => !isBlank(r)), ...added]);
    });

  /** A blank row the user is nudged back to instead of getting another one. */
  const [nudge, setNudge] = useState<string | null>(null);
  const nudgeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const nudgeTo = (key: string) => {
    setNudge(key);
    focusRow(key);
    clearTimeout(nudgeTimer.current);
    nudgeTimer.current = setTimeout(() => setNudge(null), 2000);
  };

  /** "+ Task" / "+ Visibl task" / Enter on a section's last row: one empty row at a time per project. */
  const addTask = (project: string | null = null) => {
    const blank = rows.find((r) => isBlank(r) && r.project === project);
    if (blank) return nudgeTo(blank.key);
    const fresh = makeRow({ project });
    setRows((rs) => [...rs, fresh]);
    focusRow(fresh.key);
  };

  const resolvePreview = async (key: string, text: string) => {
    if (!isLink(text)) return;
    updateRow(key, { previewLoading: true });
    try {
      const { title, otherProject } = await api.resolveTaskTitle(text.trim());
      updateRow(key, { previewTitle: title, otherProject, previewLoading: false });
    } catch {
      updateRow(key, { previewTitle: null, otherProject: undefined, previewLoading: false });
    }
  };

  /** Pasting several lines/links creates one row per line. */
  const onPasteTask = (r: RowState, e: React.ClipboardEvent<HTMLInputElement>) => {
    const lines = e.clipboardData
      .getData('text')
      .split(/\r?\n|\s+(?=https?:\/\/)/)
      .map((l) => l.replace(/^\s*(?:[-*•–]|\d+[.)])\s+/, '').trim())
      .filter(Boolean);
    if (lines.length < 2) return;
    e.preventDefault();
    const created = lines.map((text) => makeRow({ text, project: r.project }));
    setRows((rs) => {
      const i = rs.findIndex((x) => x.key === r.key);
      const head = rs.slice(0, i);
      const tail = rs.slice(i + 1).filter((x) => !isBlank(x));
      const first = { ...created[0], key: r.key, note: r.note, hours: r.hours, inProgress: r.inProgress, progress: r.progress };
      return [...head, first, ...created.slice(1), ...tail];
    });
    if (!r.project) [{ ...created[0], key: r.key }, ...created.slice(1)].forEach((x) => resolvePreview(x.key, x.text));
  };

  const focusRow = (key: string) =>
    requestAnimationFrame(() => formRef.current?.querySelector<HTMLInputElement>(`[data-row="${key}"]`)?.focus());

  /** Enter moves to the next row of the section; on its last row it adds one (same rule as "+ Task"). */
  const onRowKey = (r: RowState, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter' || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    const section = rows.filter((x) => x.project === r.project);
    const i = section.findIndex((x) => x.key === r.key);
    if (i === section.length - 1) addTask(r.project);
    else focusRow(section[i + 1].key);
  };

  const toggleBoard = async () => {
    if (boardOpen) return setBoardOpen(false);
    setBoardOpen(true);
    if (board || !memberId) return;
    setBoardLoading(true);
    try {
      setBoard(await api.memberTeamworkTasks(memberId));
    } catch (e: any) {
      setError(e.message);
      setBoardOpen(false);
    } finally {
      setBoardLoading(false);
    }
  };

  // The Teamwork list closes on a click outside it (or Esc), like a dropdown.
  useEffect(() => {
    if (!boardOpen) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!boardRef.current?.contains(t) && !boardBtnRef.current?.contains(t)) setBoardOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation(); // close the list, not the form
      setBoardOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [boardOpen]);

  const copyPrevious = async () => {
    setError('');
    setCopying(true);
    try {
      const prev = (await api.listReports({ memberId, from: addDays(date, -31), to: addDays(date, -1) }))[0];
      if (!prev) {
        setError('No earlier report in the last month to copy.');
        return;
      }
      const id = (r: RowState) => `${r.project ?? ''}|${r.text.trim().toLowerCase()}`;
      const have = new Set(rows.map(id));
      addRows(rowsFromReport(prev, config?.noUrlAllowedTasks ?? [], false).filter((r) => !have.has(id(r))));
      setOk(`Copied the tasks from ${formatDayLong(prev.date)} - fill in today's hours.`);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setCopying(false);
    }
  };

  // ---------- Task-type suggestions (styled like the app's dropdowns) ----------
  const [suggest, setSuggest] = useState<{ key: string; index: number } | null>(null);
  const suggestionsFor = (r: RowState) => {
    if (r.project) return []; // task types are this project's
    const q = r.text.trim().toLowerCase();
    const all = config?.noUrlAllowedTasks ?? [];
    if (all.some((t) => t.toLowerCase() === q)) return []; // already a type
    return all.filter((t) => t.toLowerCase().includes(q));
  };
  const menuOpen = (r: RowState) => suggest?.key === r.key && !isLink(r.text) && suggestionsFor(r).length > 0;
  const chooseType = (key: string, type: string) => {
    updateRow(key, { text: type, previewTitle: undefined });
    setSuggest(null);
  };
  const onTaskKey = (r: RowState, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (menuOpen(r) && suggest) {
      const list = suggestionsFor(r);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const step = e.key === 'ArrowDown' ? 1 : -1;
        setSuggest({ key: r.key, index: (suggest.index + step + list.length) % list.length });
        return;
      }
      if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        chooseType(r.key, list[Math.min(suggest.index, list.length - 1)]);
        return;
      }
      if (e.key === 'Escape') {
        e.stopPropagation(); // close the menu, not the form
        setSuggest(null);
        return;
      }
    }
    onRowKey(r, e);
  };

  // ---------- Detail suggestions (what was done, by the member's position) ----------
  const [noteSuggest, setNoteSuggest] = useState<{ key: string; index: number } | null>(null);
  const noteSuggestionsFor = (r: RowState) => {
    const q = r.note.trim().toLowerCase();
    const used = new Set(rows.filter((o) => o.key !== r.key).map((o) => o.note.trim().toLowerCase()));
    const all = WORK_NOTES[member?.position ?? 'dev'] ?? WORK_NOTES.dev;
    if (all.some((n) => n.toLowerCase() === q)) return []; // already picked
    // A to Z; notes other rows already use are greyed (see note-used).
    return all
      .filter((n) => n.toLowerCase().includes(q))
      .sort((a, b) => a.localeCompare(b))
      .map((n) => ({ note: n, used: used.has(n.toLowerCase()) }));
  };
  const noteMenuOpen = (r: RowState) => noteSuggest?.key === r.key && noteSuggestionsFor(r).length > 0;
  const chooseNote = (key: string, note: string) => {
    updateRow(key, { note });
    setNoteSuggest(null);
  };
  const onNoteKey = (r: RowState, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (noteMenuOpen(r) && noteSuggest) {
      const list = noteSuggestionsFor(r);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const step = e.key === 'ArrowDown' ? 1 : -1;
        setNoteSuggest({ key: r.key, index: (noteSuggest.index + step + list.length) % list.length });
        return;
      }
      if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        chooseNote(r.key, list[Math.min(noteSuggest.index, list.length - 1)].note);
        return;
      }
      if (e.key === 'Escape') {
        e.stopPropagation(); // close the menu, not the form
        setNoteSuggest(null);
        return;
      }
    }
    onRowKey(r, e);
  };

  // ---------- Derived ----------
  const filled = rows.filter((r) => !isBlank(r));
  // The whole working day counts toward the hours check, other projects included.
  const totalHours = round(filled.reduce((s, r) => s + (parseFloat(r.hours) || 0), 0));
  const anyHours = filled.some((r) => r.hours.trim());
  const member = members.find((m) => m.id === memberId);
  const mainCode = config?.projectCode ?? 'D1';
  // The member's other projects (from the WIP sheet's Team column), plus any a saved report already uses.
  const projects = [
    ...new Set([...otherProjects(member?.wipTeam, mainCode), ...rows.flatMap((r) => (r.project ? [r.project] : []))]),
  ];
  const errors = new Map(filled.map((r) => [r.key, rowError(r, config, projects)]));
  const hasErrors = [...errors.values()].some(Boolean);
  /** Moves a misplaced row to its project's section ("Visibl - fix x" -> "fix x"). */
  const moveRow = (r: RowState, project: string) =>
    updateRow(r.key, {
      project,
      text: isLink(r.text) ? r.text : r.text.trim().replace(projectPrefix(project), ''),
      previewTitle: undefined,
      otherProject: undefined,
    });
  const hoursOf = (project: string | null) =>
    round(filled.filter((r) => r.project === project).reduce((s, r) => s + (parseFloat(r.hours) || 0), 0));
  const otherHours = round(totalHours - hoursOf(null));
  const baseThreshold = member ? HOUR_THRESHOLD[member.role] : undefined;
  // Leave counts toward the day: full-time 7h - 4h leave = 3h still expected.
  const threshold = baseThreshold != null ? Math.max(0, baseThreshold - (leaveHours ?? 0)) : undefined;
  const fullDayOff = leaveHours === 8;
  const added = new Set(rows.map((r) => canonicalTeamworkLink(r.text.trim(), config?.taskUrlPrefix)).filter(Boolean));
  const canSave = !!memberId && !saving && (fullDayOff || (!hasErrors && (filled.length > 0 || leaveHours != null)));

  const submit = useCallback(
    async () => {
      if (!canSave) return;
      setError('');
      setOk('');
      setWarn('');
      setSaving(true);
      try {
        const att =
          leaveHours != null
            ? await api.setAttendance(memberId, date, 'holiday', leaveHours)
            : hadLeave
              ? await api.setAttendance(memberId, date, 'none')
              : null;
        const who = member?.name ?? 'Member';
        let result: ImportResult;
        if (fullDayOff) {
          // The server drops the day's report and writes "Holiday" to the WIP sheet.
          result = {
            message:
              `${who} is off on ${formatDate(date)}.` +
              (att?.reportDeleted ? ' Their report for that day was removed.' : '') +
              (att?.wipSync?.updated ? ' WIP sheet: Holiday.' : ''),
            warning: att?.wipSync?.error ? `The WIP sheet was not updated: ${att.wipSync.error}` : undefined,
          };
        } else if (filled.length) {
          const entries = filled.map((r) => rowToEntry(r, config));
          const report = await api.importReport({ memberId, date, text: entries.map(entryLine).join('\n'), entries });
          const saved = [...report.entries, ...report.otherEntries];
          const total = saved.reduce((s, e) => s + e.hours, 0);
          result = {
            message:
              `Saved ${saved.length} task${saved.length === 1 ? '' : 's'}` +
              (total ? ` (${formatHours(total)})` : '') +
              (leaveHours ? ` + ${leaveHours}h leave` : '') +
              ` for ${who} on ${formatDate(date)}.` +
              wipNote(report.wipSync),
            warning: report.wipSync?.error ? `The WIP sheet was not updated: ${report.wipSync.error}` : undefined,
          };
        } else {
          result = { message: `Saved ${leaveHours}h leave for ${who} on ${formatDate(date)}.` };
        }
        onImported(result);
        onClose();
      } catch (e: any) {
        setError(e.message);
      } finally {
        setSaving(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [canSave, leaveHours, hadLeave, memberId, date, member, fullDayOff, filled, config],
  );

  // Esc closes, Cmd/Ctrl+Enter saves.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        submit();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose, submit]);

  /** One task row (this project's table and each other project's section share it). */
  const renderRow = (r: RowState) => {
    const err = errors.get(r.key);
    const link = isLink(r.text);
    return (
      <div key={r.key} className={`task-row${err ? ' has-error' : ''}${nudge === r.key ? ' nudge' : ''}`}>
        <div className="task-cell">
          {link && r.previewTitle ? (
            <div className="link-preview">
              <a href={r.text} target="_blank" rel="noreferrer" className="link-preview-title" title={`${r.previewTitle}\n${r.text}`}>
                {r.previewTitle}
              </a>
              <button
                type="button"
                className="icon-only"
                onClick={() => {
                  updateRow(r.key, { text: '', previewTitle: undefined, otherProject: undefined });
                  focusRow(r.key);
                }}
                title="Change"
                aria-label="Change task"
              >
                <CloseIcon />
              </button>
            </div>
          ) : (
            <div className="input-wrap">
              <input
                data-row={r.key}
                value={r.text}
                role="combobox"
                aria-expanded={menuOpen(r)}
                aria-autocomplete="list"
                // Not while nudging: the menu would cover the highlighted row.
                onFocus={() => nudge !== r.key && setSuggest({ key: r.key, index: 0 })}
                onChange={(e) => {
                  updateRow(r.key, { text: e.target.value, previewTitle: undefined, otherProject: undefined });
                  setSuggest({ key: r.key, index: 0 });
                }}
                onBlur={(e) => {
                  setSuggest(null);
                  // Our Teamwork token only sees this project's tasks.
                  if (!r.project) resolvePreview(r.key, e.target.value);
                }}
                onPaste={(e) => onPasteTask(r, e)}
                onKeyDown={(e) => onTaskKey(r, e)}
                placeholder={r.project ? `Describe the ${r.project} task, or paste its link` : 'Paste a Teamwork link, or type a task'}
              />
              {r.previewLoading && <Spinner sm />}
              {menuOpen(r) && (
                <div className="select-menu" role="listbox">
                  {suggestionsFor(r).map((t, i) => (
                    <div
                      key={t}
                      role="option"
                      aria-selected={i === suggest?.index}
                      className={`select-opt${i === suggest?.index ? ' active' : ''}`}
                      // mousedown, not click: keeps focus so blur doesn't close the menu first
                      onMouseDown={(e) => {
                        e.preventDefault();
                        chooseType(r.key, t);
                      }}
                      onMouseEnter={() => setSuggest({ key: r.key, index: i })}
                    >
                      {t}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
          {err && (
            <div className="row-error">
              {err}
              {(() => {
                const m = misplaced(r, projects);
                const targets = m ? (m.target ? [m.target] : projects) : [];
                return targets.map((p) => (
                  <button key={p} type="button" className="link-btn row-error-action" onClick={() => moveRow(r, p)}>
                    Move to {p}
                  </button>
                ));
              })()}
            </div>
          )}
        </div>
        <div className="input-wrap note-cell">
          <input
            value={r.note}
            role="combobox"
            aria-expanded={noteMenuOpen(r)}
            aria-autocomplete="list"
            onFocus={() => setNoteSuggest({ key: r.key, index: 0 })}
            onChange={(e) => {
              updateRow(r.key, { note: e.target.value });
              setNoteSuggest({ key: r.key, index: 0 });
            }}
            onBlur={() => setNoteSuggest(null)}
            onKeyDown={(e) => onNoteKey(r, e)}
            placeholder="e.g. finished login API, writing tests"
          />
          {noteMenuOpen(r) && (
            <div className="select-menu note-menu" role="listbox">
              {noteSuggestionsFor(r).map(({ note: n, used }, i) => (
                <div
                  key={n}
                  role="option"
                  aria-selected={i === noteSuggest?.index}
                  title={used ? 'Already used on another task' : undefined}
                  className={`select-opt${i === noteSuggest?.index ? ' active' : ''}${used ? ' note-used' : ''}`}
                  // mousedown, not click: keeps focus so blur doesn't close the menu first
                  onMouseDown={(e) => {
                    e.preventDefault();
                    chooseNote(r.key, n);
                  }}
                  onMouseEnter={() => setNoteSuggest({ key: r.key, index: i })}
                >
                  {n}
                </div>
              ))}
            </div>
          )}
        </div>
        <input
          type="number"
          step="0.5"
          min="0"
          inputMode="decimal"
          placeholder="-"
          value={r.hours}
          onChange={(e) => updateRow(r.key, { hours: e.target.value })}
          onKeyDown={(e) => onRowKey(r, e)}
          className="r"
        />
        <div className="progress-cell">
          <input
            type="checkbox"
            checked={r.inProgress}
            onChange={(e) => updateRow(r.key, { inProgress: e.target.checked, progress: '' })}
            title="Not finished on this day"
            aria-label="In progress"
          />
          {!r.inProgress && <span className="progress-label">In progress</span>}
          {r.inProgress && (
            <div className="progress-input">
              <input
                type="number"
                min="0"
                max="99"
                step="5"
                inputMode="numeric"
                placeholder="-"
                value={r.progress}
                onChange={(e) => updateRow(r.key, { progress: e.target.value })}
                onKeyDown={(e) => onRowKey(r, e)}
                aria-label="% complete"
                title="% complete (optional)"
              />
              <span>%</span>
            </div>
          )}
        </div>
        <button
          className="icon-only danger"
          onClick={() => removeRow(r.key)}
          title="Remove"
          aria-label="Remove task"
          disabled={!r.project && rows.length === 1 && isBlank(r)}
        >
          <CloseIcon />
        </button>
      </div>
    );
  };

  return (
    <div
      className="modal-overlay"
      // Close only when the press also started on the backdrop: the form can
      // shrink under the pointer mid-click (e.g. the Teamwork list closing).
      onMouseDown={(e) => (pressedBackdrop.current = e.target === e.currentTarget)}
      onClick={(e) => pressedBackdrop.current && e.target === e.currentTarget && onClose()}
    >
      <div className="modal modal-xl report-form" ref={formRef}>
        <div className="report-form-head">
          <div>
            <h3>{existing ? 'Edit report' : 'Add report'}</h3>
            {existing && member && (
              <p className="muted">Saving replaces {member.name}&apos;s report for {formatDayLong(date)}.</p>
            )}
          </div>
          <button className="icon-only" onClick={onClose} aria-label="Close" title="Close (Esc)">
            <CloseIcon size={18} />
          </button>
        </div>

        {error && <div className="alert error">{error}</div>}
        {ok && <div className="alert ok">{ok}</div>}
        {warn && <div className="alert warn">{warn}</div>}

        <div className="report-form-who">
          <div style={{ flex: 1, minWidth: 220 }}>
            <Select
              value={memberId}
              onChange={selectMember}
              placeholder="Select member"
              options={members.map((m) => ({
                value: m.id,
                label: m.name,
                icon: <Avatar name={m.name} src={m.avatarUrl} size={20} />,
              }))}
            />
          </div>
          <ReportDateField
            value={date}
            onChange={setDate}
            memberId={memberId}
            baseThreshold={baseThreshold}
          />
          <div className="preset-group" role="radiogroup" aria-label="Leave">
            {LEAVE_OPTIONS.map((o) => (
              <button
                key={o.label}
                type="button"
                role="radio"
                aria-checked={leaveHours === o.value}
                className={`preset-btn${leaveHours === o.value ? ' active' : ''}`}
                onClick={() => setLeaveHours(o.value)}
                disabled={!memberId}
              >
                {o.label}
              </button>
            ))}
          </div>
        </div>

        {!memberId ? (
          <div className="empty sm">Select your profile</div>
        ) : loading ? (
          <SkeletonTaskRows />
        ) : fullDayOff ? (
          <div className="empty sm">Full day off - no tasks needed.</div>
        ) : (
          <>
            <div className="task-rows">
              {/* With another project's tasks below, this table is labelled too so the two read alike. */}
              {rows.some((r) => r.project) && (
                <div className="task-project-head">
                  <span className="project-chip project-chip-main hint" data-hint={`${mainCode} tasks: counted in ${mainCode} reports.`}>
                    {mainCode}
                  </span>
                </div>
              )}
              <div className="task-row task-row-head">
                <span>Task</span>
                <span>Detail</span>
                <span className="c">Hours</span>
                <span className="c" title="Not finished on this day">
                  In progress
                </span>
                <span />
              </div>
              {rows.filter((r) => !r.project).map(renderRow)}
            </div>

            {projects
              .filter((p) => rows.some((r) => r.project === p))
              .map((p) => (
                <div key={p} className="task-rows task-rows-other">
                  <div className="task-project-head">
                    <span
                      className="project-chip hint"
                      style={projectStyle(p)}
                      data-hint={`${p} tasks go to the WIP sheet, but are not counted in ${mainCode} reports.`}
                    >
                      {p}
                    </span>
                  </div>
                  {rows.filter((r) => r.project === p).map(renderRow)}
                </div>
              ))}

            <div className="task-tools">
              <button className="btn ghost sm" onClick={() => addTask()}>
                + Task
              </button>
              {projects.map((p) => (
                <button
                  key={p}
                  className="btn ghost sm add-project-task"
                  style={projectStyle(p)}
                  onClick={() => addTask(p)}
                  title={`Time on ${p}: written to the WIP sheet, not counted in ${mainCode} reports`}
                >
                  + {p} task
                </button>
              ))}
              <button ref={boardBtnRef} className={`btn ghost sm${boardOpen ? ' on' : ''}`} onClick={toggleBoard}>
                From Teamwork
              </button>
              <button className="btn ghost sm" onClick={copyPrevious} disabled={copying}>
                {copying && <Spinner sm />} Copy previous day
              </button>
            </div>

            {boardOpen && (
              <div className="board-picker" ref={boardRef}>
                {boardLoading ? (
                  <SkeletonList rows={4} avatar={false} trailing={false} />
                ) : !board?.length ? (
                  <div className="empty sm">No open D1 tasks assigned to {member?.name}.</div>
                ) : (
                  board.map((t) => {
                    const isAdded = added.has(t.url);
                    return (
                      <button
                        key={t.id}
                        className="board-item"
                        disabled={isAdded}
                        onClick={() => addRows([makeRow({ text: t.url, previewTitle: t.title })])}
                      >
                        <span className="board-item-title">{t.title}</span>
                        {t.stage && <span className="badge gray">{t.stage}</span>}
                        {t.priority && <span className={`prio prio-${t.priority}`}>{t.priority}</span>}
                        <span className="board-item-add">{isAdded ? 'Added' : '+ Add'}</span>
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </>
        )}

        <div className="report-form-foot">
          <div className="report-form-total">
            {!fullDayOff && memberId && (
              <>
                <strong>{formatHours(totalHours) === '-' ? '0h' : formatHours(totalHours)}</strong>
                {otherHours > 0 && (
                  <span className="muted">
                    ({mainCode} {hoursOf(null)}h
                    {projects.filter((p) => hoursOf(p) > 0).map((p) => ` · ${p} ${hoursOf(p)}h`)})
                  </span>
                )}
                {!anyHours ? (
                  <span className="muted">No hours yet.</span>
                ) : threshold != null && totalHours < threshold ? (
                  <span className="warn-text">
                    {round(threshold - totalHours)}h short of {threshold}h
                  </span>
                ) : threshold != null ? (
                  <span className="ok-text">Enough hours</span>
                ) : null}
              </>
            )}
          </div>
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn" onClick={submit} disabled={!canSave} title="Save (Ctrl/⌘ + Enter)">
            {saving && <Spinner sm />} {fullDayOff ? 'Mark day off' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
}
