'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { Select } from '@/components/Select';
import { SkeletonReports } from '@/components/Skeleton';
import { useConfirm } from '@/components/Confirm';
import { Avatar } from '@/components/Avatar';
import { DateField } from '@/components/DateField';
import { ImportReportModal } from '@/components/ImportReportModal';
import { WipSummaryModal } from '@/components/WipSummaryModal';
import { ChatIcon, EditIcon, TrashIcon } from '@/components/icons';
import { addDays, formatDayLong, formatHours, progressLabel, projectStyle, taskLabel, taskNote, todayVN } from '@/lib/format';
import type { Attendance, DailyReport, Member } from '@/lib/types';

/** "Day off" for a full day (8h, or unset), else "Leave 2h" / "Leave 4h". */
function LeaveBadge({ leave }: { leave?: Attendance }) {
  if (!leave) return null;
  const full = leave.hours == null || leave.hours >= 8;
  return <span className="leave-chip">{full ? 'Day off' : `Leave ${leave.hours}h`}</span>;
}

const sum = (r: DailyReport) => r.entries.reduce((s, e) => s + e.hours, 0);
const round = (h: number) => Math.round(h * 100) / 100;

/** Quick ranges: [key, label, from, to]. Weeks start on Monday. */
function presets(): { key: string; label: string; from: string; to: string }[] {
  const today = todayVN();
  const weekday = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7; // Mon = 0
  const monthStart = `${today.slice(0, 7)}-01`;
  const lastMonthEnd = addDays(monthStart, -1);
  return [
    { key: 'week', label: 'This week', from: addDays(today, -weekday), to: today },
    { key: '7d', label: 'Last 7 days', from: addDays(today, -6), to: today },
    { key: 'month', label: 'This month', from: monthStart, to: today },
    { key: 'lastmonth', label: 'Last month', from: `${lastMonthEnd.slice(0, 7)}-01`, to: lastMonthEnd },
  ];
}

const DAYS_PAGE = 7;

export default function ReportsPage() {
  const initial = presets()[1];
  const [members, setMembers] = useState<Member[]>([]);
  const [memberId, setMemberId] = useState('');
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [reports, setReports] = useState<DailyReport[]>([]);
  const [leaves, setLeaves] = useState<Attendance[]>([]);
  const [visibleDays, setVisibleDays] = useState(DAYS_PAGE);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState<{ message: string; warning?: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [showImport, setShowImport] = useState(false);
  const [showWip, setShowWip] = useState(false);
  const [editTarget, setEditTarget] = useState<{ memberId: string; date: string } | null>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const confirm = useConfirm();

  useEffect(() => {
    api.listMembers().then(setMembers).catch(() => {});
  }, []);
  const avatarOf = useMemo(() => new Map(members.map((m) => [m.id, m.avatarUrl])), [members]);

  const load = useCallback(() => {
    setLoading(true);
    setError('');
    Promise.all([
      api.listReports({ from, to, memberId: memberId || undefined }),
      // Leave is shown alongside (best-effort: reports still load without it).
      api.listAttendance({ from, to, memberId: memberId || undefined }).catch(() => [] as Attendance[]),
    ])
      .then(([r, a]) => {
        setReports(r);
        setLeaves(a.filter((x) => x.status === 'holiday'));
        setVisibleDays(DAYS_PAGE);
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, [from, to, memberId]);
  useEffect(load, [load]);

  // Newest day first; within a day, the reports in API order, then whoever
  // is on leave without a report.
  const leaveOf = useMemo(() => new Map(leaves.map((a) => [`${a.date}|${a.member.id}`, a])), [leaves]);
  const days = useMemo(() => {
    const map = new Map<string, { reports: DailyReport[]; offOnly: Attendance[] }>();
    const day = (d: string) => map.get(d) ?? map.set(d, { reports: [], offOnly: [] }).get(d)!;
    for (const r of reports) day(r.date).reports.push(r);
    for (const a of leaves) {
      const g = day(a.date);
      if (!g.reports.some((r) => r.member.id === a.member.id)) g.offOnly.push(a);
    }
    return [...map.entries()].sort(([a], [b]) => (a < b ? 1 : a > b ? -1 : 0));
  }, [reports, leaves]);

  // Infinite scroll by day groups.
  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const obs = new IntersectionObserver((e) => e[0].isIntersecting && setVisibleDays((v) => v + DAYS_PAGE), {
      rootMargin: '300px',
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, [days, visibleDays]);

  const openAdd = () => {
    setNotice(null);
    setEditTarget(null);
    setShowImport(true);
  };
  const openEdit = (r: DailyReport) => {
    setNotice(null);
    setEditTarget({ memberId: r.member.id, date: r.date });
    setShowImport(true);
  };
  const remove = async (r: DailyReport) => {
    const yes = await confirm({
      title: 'Delete this report?',
      message: `${r.member.name}'s report for ${formatDayLong(r.date)}. This cannot be undone.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!yes) return;
    try {
      await api.deleteReport(r.id);
      load();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const activePreset = presets().find((p) => p.from === from && p.to === to)?.key;
  const totalHours = round(reports.reduce((s, r) => s + sum(r), 0));

  return (
    <>
      <div className="page-head-row">
        <div>
          <h1 className="page-title">Reports</h1>
          <p className="page-sub">What everyone worked on, day by day.</p>
        </div>
        <div className="toolbar">
          <button className="btn ghost" onClick={() => setShowWip(true)}>
            WIP summary
          </button>
          <Link className="btn ghost" href={`/reports/monthly?month=${to.slice(0, 7)}`}>
            Monthly report
          </Link>
          <button className="btn" onClick={openAdd}>
            + Add report
          </button>
        </div>
      </div>

      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert ok">{notice.message}</div>}
      {notice?.warning && <div className="alert warn">{notice.warning}</div>}

      <div className="panel">
        <div className="panel-head filter-head">
          <div className="preset-group">
            {presets().map((p) => (
              <button
                key={p.key}
                className={`preset-btn${activePreset === p.key ? ' active' : ''}`}
                onClick={() => {
                  setFrom(p.from);
                  setTo(p.to);
                }}
              >
                {p.label}
              </button>
            ))}
          </div>
          <div className="date-range">
            <DateField value={from} onChange={setFrom} />
            <span className="muted">→</span>
            <DateField value={to} onChange={setTo} />
          </div>
          <div style={{ minWidth: 200 }}>
            <Select
              value={memberId}
              onChange={setMemberId}
              placeholder="All members"
              options={members.map((m) => ({
                value: m.id,
                label: m.name,
                icon: <Avatar name={m.name} src={m.avatarUrl} size={20} />,
              }))}
            />
          </div>
          {!loading && (
            <span className="filter-head-count">
              {reports.length} report{reports.length === 1 ? '' : 's'} · {totalHours}h
            </span>
          )}
        </div>

        {loading ? (
          <SkeletonReports />
        ) : days.length === 0 ? (
          <div className="empty">
            No reports in this range.{' '}
            <button className="link-btn" onClick={openAdd}>
              Add one
            </button>
          </div>
        ) : (
          <div className="day-groups">
            {days.slice(0, visibleDays).map(([date, { reports: list, offOnly }]) => (
              <section key={date} className="day-group">
                <div className="day-group-head">
                  <span className="day-group-date">{formatDayLong(date)}</span>
                  <span className="muted">
                    {list.length} report{list.length === 1 ? '' : 's'}
                    {(() => {
                      const h = round(list.reduce((t, r) => t + sum(r), 0));
                      return h ? ` · ${h}h` : '';
                    })()}
                    {(() => {
                      const off = leaves.filter((a) => a.date === date).length;
                      return off ? ` · ${off} on leave` : '';
                    })()}
                  </span>
                </div>
                {list.map((r) => {
                  const hours = sum(r);
                  return (
                    <div key={r.id} className="report-row">
                      <div className="member-cell report-row-member">
                        <Avatar name={r.member.name} src={avatarOf.get(r.member.id)} size={28} />
                        <div className="member-cell-text">
                          <span className="member-cell-name">
                            {r.member.name}
                            {r.source === 'google-chat' && (
                              <span className="source-chip" title="Sent from Google Chat">
                                {' '}
                                <ChatIcon />
                              </span>
                            )}
                            {r.source === 'auto-wip' && (
                              <span className="auto-chip" title="Filled in by auto-WIP from the WIP sheet">
                                Auto
                              </span>
                            )}
                            <LeaveBadge leave={leaveOf.get(`${r.date}|${r.member.id}`)} />
                          </span>
                        </div>
                      </div>
                      <ul className="report-tasks">
                        {r.entries.map((e) => (
                          <li key={e.id}>
                            <span className="task-hours">{e.hours > 0 ? formatHours(e.hours) : ''}</span>
                            <span className="task-name">
                              {e.href ? (
                                <a href={e.href} target="_blank" rel="noreferrer">
                                  {taskLabel(e)}
                                </a>
                              ) : (
                                taskLabel(e)
                              )}
                              {taskNote(e) && <span className="task-note">: {taskNote(e)}</span>}
                              {e.inProgress && <span className="wip-chip">{progressLabel(e)}</span>}
                            </span>
                          </li>
                        ))}
                        {/* Other projects' tasks: listed and tagged, never counted in the totals. */}
                        {r.otherEntries.map((e) => {
                          // No Teamwork title for another project's link: its note names it, else the link does.
                          const label = e.taskName.trim() || e.href || 'Task';
                          return (
                            <li key={e.id} className="other-project-line">
                              <span className="task-hours">{e.hours > 0 ? formatHours(e.hours) : ''}</span>
                              <span className="task-name">
                                {e.href ? (
                                  <a href={e.href} target="_blank" rel="noreferrer">
                                    {label}
                                  </a>
                                ) : (
                                  label
                                )}
                                {e.inProgress && <span className="wip-chip">{progressLabel(e)}</span>}
                                <span className="project-chip" style={projectStyle(e.project ?? '')}>
                                  {e.project}
                                </span>
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                      <div className="report-row-total">
                        {hours > 0 ? formatHours(hours) : <span className="muted">-</span>}
                      </div>
                      <div className="row-actions">
                        <button className="icon-only" onClick={() => openEdit(r)} title="Edit" aria-label="Edit report">
                          <EditIcon />
                        </button>
                        <button className="icon-only danger" onClick={() => remove(r)} title="Delete" aria-label="Delete report">
                          <TrashIcon />
                        </button>
                      </div>
                    </div>
                  );
                })}
                {offOnly.map((a) => (
                  <div key={a.id} className="report-row report-row-off">
                    <div className="member-cell report-row-member">
                      <Avatar name={a.member.name} src={avatarOf.get(a.member.id)} size={28} />
                      <div className="member-cell-text">
                        <span className="member-cell-name">{a.member.name}</span>
                      </div>
                    </div>
                    {/* Laid out like a task line, so the chip lines up with task names. */}
                    <ul className="report-tasks">
                      <li>
                        <span className="task-hours" />
                        <span className="task-name">
                          <LeaveBadge leave={a} />
                        </span>
                      </li>
                    </ul>
                    <div className="report-row-total">
                      <span className="muted">-</span>
                    </div>
                    <div className="row-actions">
                      <button
                        className="icon-only"
                        onClick={() => {
                          setNotice(null);
                          setEditTarget({ memberId: a.member.id, date: a.date });
                          setShowImport(true);
                        }}
                        title="Edit"
                        aria-label="Edit day"
                      >
                        <EditIcon />
                      </button>
                    </div>
                  </div>
                ))}
              </section>
            ))}
            {visibleDays < days.length && (
              <div ref={sentinel} className="muted" style={{ padding: 16, textAlign: 'center' }}>
                Loading more…
              </div>
            )}
          </div>
        )}
      </div>

      {showImport && (
        <ImportReportModal
          initialMemberId={editTarget?.memberId}
          initialDate={editTarget?.date}
          onClose={() => setShowImport(false)}
          onImported={(result) => {
            load();
            setNotice(result);
          }}
        />
      )}

      {showWip && <WipSummaryModal members={members} onClose={() => setShowWip(false)} />}
    </>
  );
}
