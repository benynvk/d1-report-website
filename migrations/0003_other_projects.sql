-- Members who split their time across projects (e.g. Seb: "D1 + Visibl")
-- log every task here; tasks of the other project are tagged and left out
-- of every report, but still written to the WIP sheet.

-- Column A ("Team") of the member's WIP sheet row; refreshed from the sheet.
ALTER TABLE d1_report.members
  ADD COLUMN IF NOT EXISTS "wipTeam" varchar;

-- The other project a task's time went to; NULL = this project (D1).
ALTER TABLE d1_report.report_entries
  ADD COLUMN IF NOT EXISTS "project" varchar;

-- Seed from the 2026-12 WIP sheet (the app keeps it fresh afterwards).
UPDATE d1_report.members m
SET "wipTeam" = t.team
FROM (VALUES
  ('Do Xuan Tho (Seb)', 'D1 + Visibl'),
  ('Ho Thi Thanh Hang (Hani)', 'D1 + Ivy + Songtradr'),
  ('Nguyen Van Khoa (Beny)', 'D1'),
  ('Trinh Duc Duy (Tom)', 'D1'),
  ('Bui Quang Huy (Alan)', 'F45 + Visibl'),
  ('Nguyen Truong Giang (Jason)', 'HRO + The Yard')
) AS t(wip_name, team)
WHERE m."wipName" = t.wip_name;

-- Backfill: Visibl work was logged as "Other - Visibl - <link or text>".
-- A leading Teamwork link becomes the task link, the rest its note.
UPDATE d1_report.report_entries e
SET project = 'Visibl',
    href = COALESCE(e.href, substring(x.rest FROM '^(https?://\S+/tasks/\d+)')),
    "taskName" = CASE
      WHEN x.rest ~ '^https?://\S+/tasks/\d+' THEN regexp_replace(x.rest, '^https?://\S+/tasks/\d+\s*(-\s*)?', '')
      ELSE x.rest
    END
FROM (
  SELECT id, regexp_replace("taskName", '^Other - Visible? - ', '', 'i') AS rest
  FROM d1_report.report_entries
  WHERE "taskName" ~* '^Other - Visible? - ' AND project IS NULL
) x
WHERE e.id = x.id;
