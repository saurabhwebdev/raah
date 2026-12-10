## Ticket

Closes #<issue>  ·  Ticket id: <F-01 / M-04 / ...>  ·  Author agent: <role>

## What changed

-

## Tests (written first)

- [ ] Failing tests were committed before the implementation (link the commit)
- [ ] Unit tests
- [ ] Integration tests against real PostGIS (if the database is touched)
- [ ] E2E / offline test (if UI or driver-app writes are touched)

## Checklist

- [ ] Acceptance criteria in the issue are all met
- [ ] Every new table/row path has `company_id` + RLS; tenant-leak suite passes
- [ ] Money in paise; state changes write an `events` row in the same transaction
- [ ] Statuses / reasons / payment types read from config, not hard-coded
- [ ] No hard-coded UI strings; no secrets; no unlinked TODOs
- [ ] `docs/build-pack/` (and `02-schema.sql` + `tests/schema/schema_test.sql`) updated if behaviour or schema changed
- [ ] Planner changes: routing benchmark not worse than baseline

## Decisions made

`Decision: ... because ...` (or "none")

## Reviews

- [ ] reviewer-a (correctness / tests): did not author this PR
- [ ] reviewer-b (security / tenancy): did not author this PR, reviewed independently
