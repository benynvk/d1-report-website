import { and, desc, eq, inArray, lt, sql, type SQL } from 'drizzle-orm';
import { config } from '../config';
import { isIsoDate, todayLocal } from '../date';
import { db, schema } from '../db';
import type { DailyReportRow, Member, ReportEntry, ReportSource } from '../db/schema';
import { badRequest, notFound } from '../http';
import { parseReport, type ParsedEntry } from '../parser';
import { entriesFromLines, splitSuffix, type CellLine } from './auto-wip-rules';
import { sameText } from '../../lib/format';
import * as members from './members';
import { getActiveProject, getActiveProjectId } from './projects';
import * as taskTypes from './task-types';
import * as teamwork from './teamwork';
import * as wip from './wip';

const { dailyReports, reportEntries } = schema;

/** A member as embedded in a report: everything but the avatar. */
export type MemberRef = Omit<Member, 'avatarUrl' | 'createdAt'> & { createdAt: string };

/**
 * A report as the API returns it: with its member and ordered entries.
 * `rawText` is stored but not returned — nothing reads it back. Timestamps
 * are ISO strings (the JSON is built by Postgres, see `loadJson`).
 *
 * `entries` are this project's tasks only — what every report, total and
 * summary counts. Time a member spent on another project (see the
 * `project` column) comes apart in `otherEntries`, so nothing counts it by
 * accident; only the report form and the WIP sheet mirror read it.
 */
export type DailyReport = Omit<DailyReportRow, 'memberId' | 'rawText' | 'createdAt' | 'updatedAt'> & {
  createdAt: string;
  updatedAt: string;
  member: MemberRef;
  entries: Omit<ReportEntry, 'reportId'>[];
  otherEntries: Omit<ReportEntry, 'reportId'>[];
};

/** A task plus what the text format can't carry. */
export interface UpsertEntry extends ParsedEntry {
  inProgress?: boolean;
  /** % complete when in progress (0-99). */
  progress?: number | null;
  /** Another project's task (a name from the member's WIP team); null = this project. */
  project?: string | null;
}

export interface ListFilters {
  date?: string;
  from?: string;
  to?: string;
  memberId?: string;
}

/** True when a task's link is a Teamwork URL. */
function isValidTaskUrl(href: string | null): boolean {
  return !!href && href.startsWith(config.taskUrlPrefix);
}

/**
 * Valid if it has a Teamwork URL, or its name is a configured no-URL task
 * type — alone or as "<type> - <note>" (the Add report modal's encoding).
 */
function isValidTask(entry: ParsedEntry, allowed: Set<string>): boolean {
  if (isValidTaskUrl(entry.href)) return true;
  const name = entry.taskName.trim().toLowerCase();
  if (allowed.has(name)) return true;
  for (const label of allowed) {
    if (name.startsWith(`${label} - `)) return true;
  }
  return false;
}

const ISO = sql.raw(`'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`);

/** One report entry `e` as JSON (see loadJson). */
const entryJson = sql.raw(`json_build_object(
  'id', e.id, 'taskName', e."taskName", 'hours', e.hours, 'href', e.href, 'position', e.position,
  'resolvedTitle', e."resolvedTitle", 'inProgress', e."inProgress", 'progress', e.progress, 'project', e.project)`);

/**
 * Reports matching `where` (written against aliases r = daily_reports,
 * m = members), newest first, as one JSON array string built by Postgres.
 *
 * The list endpoint hands that string straight to the client, so the server
 * never materialises the rows — cheap however long the range is.
 */
async function loadJson(where: SQL): Promise<string> {
  const result = await db().execute(sql`
    select coalesce(json_agg(t.report order by t.date desc, t.created desc), '[]')::text as json
    from (
      select r.date, r."createdAt" as created,
        json_build_object(
          'id', r.id, 'date', r.date, 'source', r.source, 'messageId', r."messageId",
          'createdAt', to_char(r."createdAt", ${ISO}), 'updatedAt', to_char(r."updatedAt", ${ISO}),
          'member', json_build_object(
            'id', m.id, 'name', m.name, 'email', m.email, 'chatUserId', m."chatUserId",
            'createdAt', to_char(m."createdAt", ${ISO}), 'projectId', m.project_id,
            'wipName', m."wipName", 'teamworkEmail', m."teamworkEmail", 'autoWip', m."autoWip", 'role', m.role,
            'position', m.position, 'wipTeam', m."wipTeam"),
          'entries', coalesce((
            select json_agg(${entryJson} order by e.position)
            from ${reportEntries} e where e.report_id = r.id and e.project is null), '[]'::json),
          'otherEntries', coalesce((
            select json_agg(${entryJson} order by e.position)
            from ${reportEntries} e where e.report_id = r.id and e.project is not null), '[]'::json)
        ) as report
      from ${dailyReports} r join ${schema.members} m on m.id = r.member_id
      where ${where}
    ) t`);
  return (result.rows[0] as { json: string }).json;
}

const load = async (where: SQL): Promise<DailyReport[]> => JSON.parse(await loadJson(where));

export async function findOne(id: string): Promise<DailyReport> {
  const [report] = await load(sql`r.id = ${id}`);
  if (!report) throw notFound(`Report ${id} not found`);
  return report;
}

async function filterSql(filters: ListFilters): Promise<SQL> {
  const conds: SQL[] = [sql`m.project_id = ${await getActiveProjectId()}`];
  if (filters.memberId) conds.push(sql`r.member_id = ${filters.memberId}`);
  if (filters.date) conds.push(sql`r.date = ${filters.date}`);
  else {
    if (filters.from) conds.push(sql`r.date >= ${filters.from}`);
    if (filters.to) conds.push(sql`r.date <= ${filters.to}`);
  }
  return sql.join(conds, sql` and `);
}

/** Reports of the active project. */
export async function list(filters: ListFilters): Promise<DailyReport[]> {
  return load(await filterSql(filters));
}

/** `list`, as the raw JSON string — for the HTTP endpoint (see loadJson). */
export async function listJson(filters: ListFilters): Promise<string> {
  return loadJson(await filterSql(filters));
}

/** Deletes a member's report for a day, if any (a full day off has no tasks). */
export async function removeFor(memberId: string, date: string): Promise<boolean> {
  const gone = await db()
    .delete(dailyReports)
    .where(and(eq(dailyReports.memberId, memberId), eq(dailyReports.date, date)))
    .returning({ id: dailyReports.id });
  return gone.length > 0;
}

export async function remove(id: string): Promise<void> {
  await db().delete(dailyReports).where(eq(dailyReports.id, id));
}

/** Validation rules exposed to the client. */
export async function reportConfig() {
  const [types, project] = await Promise.all([taskTypes.findAll(), getActiveProject()]);
  return {
    taskUrlPrefix: config.taskUrlPrefix,
    noUrlAllowedTasks: types.map((t) => t.label),
    /** This project's name in the WIP sheet's Team column ("D1"). */
    projectCode: project.code,
  };
}

/**
 * Creates or replaces a member's report for a day (a same-day resubmission
 * is the final EOD summary). Every task needs a Teamwork URL or an allowed
 * no-URL type, otherwise the whole report is rejected.
 */
export async function upsert(input: {
  member: Member;
  date: string;
  rawText: string;
  source: ReportSource;
  messageId?: string | null;
  /** Structured tasks (Add report modal); when set, rawText is only a record. */
  entries?: UpsertEntry[];
}): Promise<DailyReport> {
  if (!isIsoDate(input.date)) throw badRequest(`Invalid date: ${input.date}`);
  const given: UpsertEntry[] = input.entries ?? parseReport(input.rawText).entries;
  const entries: UpsertEntry[] = given.map((e) => ({
    ...e,
    href: teamwork.canonicalTaskUrl(e.href),
    project: e.project?.trim() || null,
  }));
  if (entries.length === 0) throw badRequest('No task lines detected');
  if (entries.some((e) => e.project && !e.taskName.trim() && !e.href)) {
    throw badRequest('Every task of another project needs a name or a link');
  }

  const types = await taskTypes.findAll();
  const allowed = new Set(types.map((t) => t.label.trim().toLowerCase()));
  // Another project's task has its own tracker (Linear, its own Teamwork…): any text or link goes.
  const invalid = entries.filter((e) => !e.project && !isValidTask(e, allowed)).map((e) => e.taskName);
  if (invalid.length) {
    throw badRequest(
      `These tasks need a ${config.taskUrlPrefix} link ` +
        `(or must be one of: ${types.map((t) => t.label).join(', ')}): ${invalid.join(', ')}`,
    );
  }

  // What Teamwork knows of each linked task (best-effort; our token only sees this project's tasks).
  const infos = await Promise.all(entries.map((e) => (e.project ? null : teamwork.taskInfo(e.href))));
  // A task of another project logged as this project's would count where it must not.
  const misplaced = entries.filter((_, i) => teamwork.isOtherProject(infos[i]));
  if (misplaced.length) {
    const code = (await getActiveProject()).code;
    throw badRequest(
      `These aren't ${code} tasks - add them under their own project: ${misplaced.map((e) => e.href).join(', ')}`,
    );
  }
  const titles = infos.map((info) => (info && info !== 'hidden' ? info.title : null));

  const [report] = await db()
    .insert(dailyReports)
    .values({
      memberId: input.member.id,
      date: input.date,
      rawText: input.rawText,
      source: input.source,
      messageId: input.messageId ?? null,
    })
    .onConflictDoUpdate({
      target: [dailyReports.memberId, dailyReports.date],
      set: {
        rawText: input.rawText,
        source: input.source,
        updatedAt: new Date(),
        ...(input.messageId ? { messageId: input.messageId } : {}),
      },
    })
    .returning({ id: dailyReports.id });
  const reportId = report.id;

  // Replace the entries atomically (a batch is one transaction over HTTP).
  await db().batch([
    db().delete(reportEntries).where(eq(reportEntries.reportId, reportId)),
    db()
      .insert(reportEntries)
      .values(
        entries.map((e, i) => ({
          reportId,
          // A linked task's taskName is its note; drop it when it just repeats the title.
          taskName: e.href && titles[i] && sameText(e.taskName, titles[i]!) ? '' : e.taskName,
          hours: e.hours,
          href: e.href,
          resolvedTitle: titles[i] ?? null,
          inProgress: e.inProgress ?? false,
          progress: e.inProgress && e.progress != null ? e.progress : null,
          project: e.project ?? null,
          position: i,
        })),
      ),
  ]);

  return findOne(reportId);
}

/**
 * Manual import (Add report modal). The member must be registered — by id
 * or email. The saved report is then mirrored into the WIP sheet; that step
 * never fails the import, it reports back how it went.
 */
export async function importManual(dto: {
  memberId?: string;
  email?: string;
  date?: string;
  text: string;
  entries?: {
    taskName?: string;
    href?: string;
    hours?: number;
    inProgress?: boolean;
    progress?: number | null;
    project?: string | null;
  }[];
}): Promise<DailyReport & { wipSync: wip.WipSyncResult }> {
  let member: Member | null;
  if (dto.memberId) {
    member = await members.findOne(dto.memberId);
  } else if (dto.email) {
    member = await members.findByEmail(dto.email);
    if (!member) throw badRequest(`No registered member with email ${dto.email}`);
  } else {
    throw badRequest('memberId or email is required');
  }

  const report = await upsert({
    member,
    date: dto.date ?? todayLocal(config.tzOffset),
    rawText: dto.text,
    source: 'manual',
    entries: dto.entries?.map((e) => ({
      taskName: (e.taskName ?? '').trim(),
      href: e.href?.trim() || null,
      hours: e.hours ?? 0,
      inProgress: e.inProgress ?? false,
      progress: e.progress ?? null,
      project: e.project ?? null,
    })),
  });

  let wipSync: wip.WipSyncResult;
  try {
    wipSync = await wip.syncReport(member, {
      date: report.date,
      // The sheet cell holds the whole day, other projects included.
      entries: [...report.entries, ...report.otherEntries]
        .sort((a, b) => a.position - b.position)
        .map((e) => ({ ...e, reportId: report.id })),
    });
  } catch (err) {
    wipSync = { updated: false, error: err instanceof Error ? err.message : String(err) };
  }
  return { ...report, wipSync };
}

export type AutoWipSave = 'saved' | 'kept-report' | 'nothing-to-save';

/**
 * The last % a member reported on each of these tasks before `date`, for
 * tasks that were still in progress then (auto-WIP moves them forward).
 */
export async function lastProgress(memberId: string, date: string, hrefs: string[]): Promise<Map<string, number>> {
  const urls = [...new Set(hrefs.map((h) => teamwork.canonicalTaskUrl(h)).filter((h): h is string => !!h))];
  const out = new Map<string, number>();
  if (!urls.length) return out;
  const rows = await db()
    .select({ href: reportEntries.href, progress: reportEntries.progress, inProgress: reportEntries.inProgress })
    .from(reportEntries)
    .innerJoin(dailyReports, eq(reportEntries.reportId, dailyReports.id))
    .where(and(eq(dailyReports.memberId, memberId), lt(dailyReports.date, date), inArray(reportEntries.href, urls)))
    .orderBy(desc(dailyReports.date));
  const seen = new Set<string>();
  for (const r of rows) {
    // Only the latest report per task counts; "Done" or no % there means start over.
    if (!r.href || seen.has(r.href)) continue;
    seen.add(r.href);
    if (r.inProgress && r.progress != null) out.set(r.href, r.progress);
  }
  return out;
}

/**
 * Records what auto-WIP wrote to the sheet as the member's report for that
 * day (source 'auto-wip'). An earlier auto-WIP report is replaced (the evening
 * run updates the morning's), and so is one the member saved without any
 * hours yet (a plan, not a log) — its details are kept for tasks the cell
 * has no detail for. A report with hours is the member's own and stays.
 */
export async function saveAutoWip(
  member: Member,
  date: string,
  lines: CellLine[],
): Promise<AutoWipSave> {
  const existing = await db().query.dailyReports.findFirst({
    where: (r, { and, eq: is }) => and(is(r.memberId, member.id), is(r.date, date)),
    columns: { id: true, source: true },
  });
  const kept = existing
    ? await db()
        .select({
          href: reportEntries.href,
          taskName: reportEntries.taskName,
          hours: reportEntries.hours,
          inProgress: reportEntries.inProgress,
          progress: reportEntries.progress,
          project: reportEntries.project,
        })
        .from(reportEntries)
        .where(eq(reportEntries.reportId, existing.id))
        .orderBy(reportEntries.position)
    : [];
  if (existing && existing.source !== 'auto-wip' && kept.some((e) => e.hours > 0)) return 'kept-report';
  // Notes and hours come from the lines themselves (see annotateLines).
  const entries: UpsertEntry[] = entriesFromLines(lines, await taskTypes.getAllowedSet());
  if (!entries.length) return 'nothing-to-save';
  // A linked task the cell gives no detail keeps the one already reported.
  const notes = new Map(kept.filter((e) => !e.project && e.href && e.taskName.trim()).map((e) => [e.href!, e.taskName]));
  for (const e of entries) {
    const url = teamwork.canonicalTaskUrl(e.href);
    const linkTitleOnly = e.href && !lines.some((l) => l.url === e.href && splitSuffix(l.suffix).note);
    if (url && linkTitleOnly && notes.has(url)) e.taskName = notes.get(url)!;
  }
  const rawText = lines.map((l) => `${l.prefix ?? ''}${l.display}${l.suffix ?? ''}`).join('\n');
  // Auto-WIP's scope is this project: a link to another project's task in the
  // cell is left out of the report, and other projects' tasks already logged stay.
  const infos = await Promise.all(entries.map((e) => teamwork.taskInfo(e.href)));
  const own = entries.filter((_, i) => !teamwork.isOtherProject(infos[i]));
  if (!own.length) return 'nothing-to-save';
  entries.splice(0, entries.length, ...own, ...kept.filter((e) => e.project));
  await upsert({ member, date, rawText, source: 'auto-wip', entries });
  return 'saved';
}
