# Monthly team performance

`GET /reports/monthly-performance?year=1405&month=8&teamId=<uuid>`

- `report:view` is required. Monetary columns, rankings and customer totals require `financial:view`.
- Persian calendar year/month; UTC boundaries are derived from the organization's time zone. Missing year/month defaults to the current local month. Future months are rejected.
- Team IDs and activity types come from organization data, never a sales-team name or a list of activity codes.
- Users are active members of the selected current team. Current opportunity owners receive sales credit. Historical membership/ownership snapshots are deliberately not introduced.
- Sales amount is the sum of `estimatedValue` for currently successful opportunities with `wonAt` in the period. Lost opportunities use `lostAt`.
- Sales count counts opportunities. Buying customers count distinct companies. New customers are companies whose first successful sale in the organization occurred in the month (not companies merely registered in that month).
- Company registration and activity creation retain their creator/actor attribution. Completed tasks use `completedAt` and assignee; completed meetings use `startAt` and organizer.
- Active-created metrics describe the current state of opportunities created in the period, not an end-of-month snapshot.
- All tied positive leaders are returned. Zero-only metrics have no winner. Each sales leader has their own customer breakdown, amounts and underlying opportunity IDs.
- Monthly historical averages include zero months from the first recorded team event. Individual averages exclude partial months before/containing account creation. The selected month is never included. No available history returns null, not zero.
- Success and task punctuality rates (and mean sale size) use pooled numerators/denominators across historical periods, not averages of monthly percentages.
- Current month comparisons use an equal elapsed interval of the previous calendar month, capped at its end. Full prior-month values are also supplied. Historical average remains a full-month baseline and is labeled accordingly.
- Team distinct-customer totals are deduplicated and can differ from sums of member distinct-customer counts.

The legacy user-performance endpoint now also attributes successful/lost opportunities to their current owner. Its response shape remains compatible.

Conversion health remains an explicitly labeled creation-cohort analysis, separate from monthly realized sales. Pipeline stages are loaded in configured order and recognized by semantic terminal type, not legacy stage codes. Stage-order leakage is descriptive; configured order does not imply every opportunity must visit every stage.

No database migration is introduced by this reporting change. Target configuration and immutable closed-period snapshots are not part of this implementation.
