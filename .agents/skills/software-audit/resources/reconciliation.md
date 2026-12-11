# Audit Finding Reconciliation

Canonical policy for keeping `software-audit` reports immutable while tracking
finding resolution over time. Applies to findings in `workflow/audits/` reports.
It does not change `REVIEW.md` findings (`code-review`) or ADR immutability.

## Layers and Ownership

| Layer | Artifact | Owns | Mutability |
|---|---|---|---|
| Point-in-time observation | `workflow/audits/AUDIT-<YYYYMMDD>-<scope-slug>.md` | What was observed during that run | Immutable: never edited or deleted |
| Live resolution | `workflow/BACKLOG.md` → `## Audit Finding Resolution` | Current status of each actionable finding | Mutable ledger |
| Lean fallback (no backlog) | `REVIEW.md`, commit/PR message, next audit | Resolution evidence | Append-only evidence |

Never move live status into an audit report, and never edit a prior report to
reflect a fix.

## Observed State (inside an audit report)

Every actionable finding records only its state at audit time:

| Observed State | Meaning |
|---|---|
| `Open` | First observation in the current audit chain (no prior audit of this scope reported it). |
| `Recurring` | Observed again; a prior audit reported it and no resolution evidence exists. |
| `Regression` | Observed again after a prior audit or ledger entry recorded it as `Resolved`. |

Add `Prior Finding: AUDIT-<YYYYMMDD>-<NNN>` for `Recurring` and `Regression`.
Do **not** use `In Progress`, `Resolved`, `WontFix`, or `Deferred` in a report.
Informational findings have no `Observed State`; ledger them only if promoted to
actionable work.

## Selecting the Prior Audit

1. Use the most recent report in `workflow/audits/` whose `<scope-slug>` matches.
2. If none matches, use the most recent broader report that covers this scope
   (for example, `full-repo` for a change-scoped audit).
3. Record which prior report(s) were consulted in the reconciliation section.
4. If no prior audit exists, state: `No prior audit of this scope — this report is the baseline.`

## Prior Audit Reconciliation (inside a follow-up report)

Add `## Prior Audit Reconciliation` after `## Context & Scope`. One row per
actionable finding from the selected prior report, plus any ledger entry still
`Open`/`In Progress` that is absent from that report (older findings stay live).
Compare against the ledger and evidence, never against guesswork.

| Prior Finding | Prior Severity | Current State | Evidence | Current Finding |
|---|---|---|---|---|
| `AUDIT-20261127-003` | High | `Resolved` | commit `abc1234`; ledger `Resolved` | — |
| `AUDIT-20261127-007` | Medium | `Still Open` | re-observed; no fix evidence | `AUDIT-20261210-012` |

| Current State | Rule |
|---|---|
| `Resolved` | Not observed now **and** resolution evidence exists (ledger entry, fix commit/PR, or passing regression test). |
| `Still Open` | Observed now; no resolution evidence; re-reported as `Recurring`. |
| `Regression` | Observed now after being `Resolved`; re-reported as `Regression`. |
| `Accepted Risk` | Ledger says `WontFix`; do not re-report unless new evidence changes the risk. |
| `Deferred` | Ledger says `Deferred`; do not re-report unless the deferral expired. |
| `Not Re-observed` | Not observed now and no resolution evidence; flag for follow-up, do not close. |
| `Out of Scope` | Prior finding outside this audit's scope; not assessed. |

Absence of a finding is not proof of a fix. `Resolved` requires evidence.

## Live Resolution Ledger (`workflow/BACKLOG.md`)

When `workflow/BACKLOG.md` exists, it is the single source of truth for current
finding status. Add:

```markdown
## Audit Finding Resolution

| Finding ID | Audit | Severity | Status | Evidence / Backlog Item | Owner | Updated |
|---|---|---|---|---|---|---|
| `AUDIT-20261127-003` | [report](./audits/AUDIT-20261127-dev-skills-repo.md) | High | `Open` | — | Architect | 2026-12-10 |
```

- **Status**: `Open` | `In Progress` | `Resolved` | `WontFix` | `Deferred`.
- `Resolved` requires evidence (commit/PR, test, or `REVIEW.md` link).
- `WontFix` is a Product Owner risk-acceptance decision with a one-line rationale.
- `Deferred` requires a Product Owner revisit trigger or date.
- Actionable findings may be promoted to a Product Backlog row; link the row ID in
  `Evidence / Backlog Item`. The ledger still owns the finding's resolution.
- One row per actionable finding; informational findings are not listed unless
  promoted.

**Who records**: Product Owner records `WontFix`/`Deferred` and priority;
Architect records `Open` → `In Progress` → `Resolved` with evidence; the
Developer supplies evidence through commits, PRs, or `REVIEW.md` and does not
edit the backlog.

## Lean / Solo Mode (no backlog)

Do not create a ledger solely for reconciliation. Record resolution evidence in
the change's `REVIEW.md`, the commit/PR message (reference the Finding ID), or the
next audit's reconciliation section. The next audit's `## Prior Audit Reconciliation` is the authoritative delta.

## Guardrails

- Never edit or delete a prior audit report.
- Never copy live lifecycle status into a report; use `Observed State`.
- Never mark `Resolved` without evidence.
- Never re-report an `Accepted Risk` or `Deferred` finding as new without new evidence.
- Keep this policy canonical: other skills link here instead of restating it.
