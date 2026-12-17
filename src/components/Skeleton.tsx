/**
 * Loading placeholders shaped like the content they stand in for, so a page
 * keeps its layout while data loads (instead of a lone spinner).
 */

/** Widths cycled through so placeholder lines don't all look the same. */
const WIDTHS = ['72%', '54%', '86%', '43%', '64%', '78%', '50%'];
const widthAt = (i: number) => WIDTHS[i % WIDTHS.length];

/** One shimmering block. */
export function Sk({ w = '100%', h = 12, round, className }: { w?: number | string; h?: number; round?: boolean; className?: string }) {
  return <span className={`sk${round ? ' sk-round' : ''}${className ? ` ${className}` : ''}`} style={{ width: w, height: h }} />;
}

/** A few lines of text. */
export function SkeletonText({ lines = 4 }: { lines?: number }) {
  return (
    <div className="sk-text" aria-busy="true" aria-label="Loading">
      {Array.from({ length: lines }, (_, i) => (
        <Sk key={i} w={widthAt(i)} />
      ))}
    </div>
  );
}

/**
 * Rows of an avatar (optional), a name and `lines` lines of text, plus a
 * short value on the right — a member list, a day's reports…
 */
export function SkeletonList({
  rows = 5,
  lines = 1,
  avatar = true,
  trailing = true,
}: {
  rows?: number;
  lines?: number;
  avatar?: boolean;
  trailing?: boolean;
}) {
  return (
    <div className="sk-list" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div className="sk-row" key={i}>
          {avatar && <Sk w={28} h={28} round />}
          <Sk w={88} h={13} className="sk-name" />
          <div className="sk-lines">
            {Array.from({ length: lines }, (_, j) => (
              <Sk key={j} w={widthAt(i * 3 + j)} />
            ))}
          </div>
          {trailing && <Sk w={36} h={13} />}
        </div>
      ))}
    </div>
  );
}

/** The Reports page: day headers, each with a few members' reports. */
export function SkeletonReports({ days = 2, perDay = 3 }: { days?: number; perDay?: number }) {
  return (
    <div aria-busy="true" aria-label="Loading">
      {Array.from({ length: days }, (_, d) => (
        <section key={d} className="day-group">
          <div className="day-group-head">
            <Sk w={110} h={13} />
            <Sk w={90} h={11} />
          </div>
          <SkeletonList rows={perDay} lines={d === 0 ? 3 : 2} />
        </section>
      ))}
    </div>
  );
}

/** A horizontal bar chart: a label and a bar per row. */
export function SkeletonBars({ rows = 5 }: { rows?: number }) {
  return (
    <div className="sk-list" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div className="sk-row sk-bar-row" key={i}>
          <Sk w={28} h={28} round />
          <Sk w={70} h={13} />
          <div className="sk-bar-track">
            <Sk w={widthAt(i + 2)} h={18} />
          </div>
        </div>
      ))}
    </div>
  );
}

/** The report form's task table: one row of inputs per task. */
export function SkeletonTaskRows({ rows = 3 }: { rows?: number }) {
  return (
    <div className="task-rows" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div className="task-row" key={i}>
          <Sk h={34} />
          <Sk h={34} />
          <Sk h={34} />
          <Sk w={16} h={16} className="sk-center" />
          <span />
        </div>
      ))}
    </div>
  );
}
