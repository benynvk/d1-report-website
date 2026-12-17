'use client';

import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { formatDate, formatHours, progressLabel, taskLabel, taskNote } from '@/lib/format';
import type { DailyReport } from '@/lib/types';
import { Avatar } from './Avatar';
import { SkeletonList } from './Skeleton';

const sum = (r: DailyReport) => r.entries.reduce((s, e) => s + e.hours, 0);
const PAGE = 10;

function isoDaysAgo(days: number): string {
  return new Date(Date.now() + 7 * 3600 * 1000 - days * 86400000)
    .toISOString()
    .slice(0, 10);
}

/** Popup detail: a member's daily records (paged, last ~180 days). */
export function MemberDetail({
  memberId,
  memberName,
  avatarUrl,
  onClose,
}: {
  memberId: string;
  memberName: string;
  avatarUrl?: string | null;
  onClose: () => void;
}) {
  const [reports, setReports] = useState<DailyReport[]>([]);
  const [loading, setLoading] = useState(true);
  const [visible, setVisible] = useState(PAGE);
  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    setLoading(true);
    api
      .listReports({ memberId, from: isoDaysAgo(180), to: isoDaysAgo(0) })
      .then(setReports)
      .catch(() => setReports([]))
      .finally(() => setLoading(false));
  }, [memberId]);

  // Infinite scroll inside the popup: reveal more as the sentinel appears.
  useEffect(() => {
    const el = sentinelRef.current;
    const root = scrollRef.current;
    if (!el || !root) return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) setVisible((v) => v + PAGE);
      },
      { root, rootMargin: '150px' },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [loading, reports]);

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal modal-lg" onClick={(e) => e.stopPropagation()}>
        <div className="modal-lg-head">
          <div className="detail-identity">
            <Avatar name={memberName} src={avatarUrl} size={48} />
            <div>
              <div className="detail-name">{memberName}</div>
              <div className="muted" style={{ fontSize: 13 }}>
                {reports.length} day(s) recorded
              </div>
            </div>
          </div>
        </div>
        {loading ? (
          <SkeletonList rows={4} lines={2} avatar={false} />
        ) : reports.length === 0 ? (
          <div className="empty">No records yet.</div>
        ) : (
          <div className="record-list record-scroll" ref={scrollRef}>
            {reports.slice(0, visible).map((r) => (
              <div className="record-day" key={r.id}>
                <div className="record-day-head">
                  <span>{formatDate(r.date)}</span>
                  <span className="hours-pill">{formatHours(sum(r))}</span>
                </div>
                <ul className="entries">
                  {r.entries.map((e) => (
                    <li key={e.id}>
                      <span className="task-name">
                        {e.href ? (
                          <a href={e.href} target="_blank" rel="noreferrer">
                            {taskLabel(e)}
                          </a>
                        ) : (
                          taskLabel(e)
                        )}
                        {taskNote(e) && <span className="task-note">: {taskNote(e)}</span>}
                      </span>
                      {e.inProgress && <span className="wip-chip">{progressLabel(e)}</span>}
                      <span className="hours-pill">{formatHours(e.hours)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            {visible < reports.length && (
              <div
                ref={sentinelRef}
                style={{ padding: 8, textAlign: 'center' }}
                className="muted"
              >
                Loading more…
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
