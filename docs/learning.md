# Learning checkpoints

## Checkpoint 1 — verified local MVP

Reviewed November 8, 2026, starting from merged commit `6534c86`.

The first checkpoint covers a complete local release preparation workflow. Public repository imports, persistent drafts, editorial changes, edit-preserving sync, Markdown export, readiness checks, and immutable finalized history are implemented. Demo sessions have isolated, expiring workspaces. Setup instructions, architecture decisions, Docker packaging, CI, and the hosting runbook are committed.

The checkpoint review found that switching entry filters could unmount an open editor, lose its unsaved text, and leave sync and finalization blocked. Filters now require edits to be saved or canceled and wait for pending writes. A desktop/mobile regression covers saving an exclusion from the Included view, finding the saved edit in Excluded, canceling a subsequent edit, and returning to an enabled sync action.

| Verification | Result |
| --- | --- |
| ESLint and TypeScript | Passed |
| Unit, GitHub adapter, migration, and API tests | 36 passed against real PostgreSQL 17 |
| Production build | Passed |
| Desktop/mobile browser workflows | 7 passed, with the duplicate mobile isolation case intentionally skipped |
| Production dependency audit | `npm audit --omit=dev` reported zero vulnerabilities |
| Docker image and Compose health check | Passed in the merged PR's [CI run](https://github.com/sdolle1775/releasedesk/actions/runs/41347050928). Docker was unavailable locally during this review |

Automated browser checks use recorded comparisons. The merged PR records an earlier live GitHub import check. This review did not repeat that live check. Playwright's required Chromium version was installed locally before running the browser suite.

The next checkpoint is a verified hosted demo. Activate Render and Neon, configure the owner login and server-side GitHub credential, then verify a live import, secure login, export, finalization, and independent demo sessions at the public URL. Record that URL in the README after verification. Follow the [operations runbook](operations.md).

## Checkpoint 2 — repeatable live release verification

Reviewed November 14, 2026, starting from checkpoint `7707167`. This checkpoint focuses on local release readiness.

`npm run smoke:live` now exercises a running application through its HTTP API using two isolated demo sessions. It imports a pinned public comparison through GitHub, edits an entry and checklist, syncs, exports Markdown, finalizes and reloads the snapshot, rejects finalized changes and cross-workspace access, resets one sandbox, and verifies logout. The command reports failures with a nonzero exit status and attempts to sign out verification sessions even when a check fails. See the [manual live verification instructions](../README.md#manual-live-verification).

The configuration review found that a trailing slash in `APP_ORIGIN` could pass startup validation but reject legitimate browser writes. Valid origins now normalize hostname casing, default ports, and a trailing root slash. URLs containing credentials, a page path, query, or fragment fail at startup. Regression coverage also verifies secure session cookies behind an HTTPS proxy and rejection of an untrusted request origin.

| Verification | Result |
| --- | --- |
| Lint, TypeScript, and production build | Passed |
| Unit, adapter, migration, API, and configuration tests | 44 passed against real PostgreSQL 17 |
| Desktop/mobile browser workflows | 7 passed, with the duplicate mobile isolation case intentionally skipped |
| Live GitHub verification | Passed against six commits from `sdolle1775/marvel-lcg`, including a run through the built API server |
| Production dependency audit | `npm audit --omit=dev` reported zero vulnerabilities |

The live check used GitHub's unauthenticated API. Two verification runs consumed four live import/sync quota events from this machine's demo quota. Each run reset its first sandbox and signed out both sessions. Remaining seeded sandboxes expire through normal maintenance.

Hosting activation and verification remain a future checkpoint. HTTPS cookie behavior here was checked through local integration tests with proxy headers. A public deployment still needs the browser checks in the [operations runbook](operations.md).

## Checkpoint 3 — demo access across configuration changes

Reviewed November 22, 2026, starting from checkpoint `918dfa9`. This checkpoint covers demo credentials and session access across restarts.

The review reproduced five failing cases. A changed demo password could disagree with the credentials published on the login page. Disabled or renamed demo accounts could retain access through existing sessions, and bootstrap accepted usernames already assigned to the other account role.

Bootstrap now reconciles the configured demo password and revokes sessions when that password changes. Disabling or renaming demo access removes prior demo sessions, and request authorization checks the active demo configuration. Account reconciliation and session revocation run in one transaction. An account role conflict rolls back the changes. Repeated startup with the same credentials preserves valid sessions, and existing owner passwords continue to use the administrative rotation command.

| Verification | Result |
| --- | --- |
| Lint, TypeScript, and production build | Passed |
| Unit, adapter, migration, API, configuration, and authentication tests | 49 passed against real PostgreSQL 17 |
| Desktop/mobile browser workflows | 7 passed, with the duplicate mobile isolation case intentionally skipped |
| Live release verification | Passed through the built server against six public GitHub commits using the existing local database |
| Production dependency audit | `npm audit --omit=dev` reported zero vulnerabilities |

The five new regressions cover concurrent bootstrap, demo password rotation, owner access and password preservation, disabling and re-enabling access with an idle session, demo renaming, and rollback for both directions of an account role conflict. Workspace data remains subject to its existing expiry and maintenance rules. See the [demo access settings](operations.md#demo-access-settings).

Hosting activation and public HTTPS verification remain a future checkpoint.

## Final acceptance — local MVP

Reviewed November 29, 2026, starting from checkpoint `d8dca6c`. The local MVP is complete: import public GitHub commits, retain editorial decisions through sync, export Markdown, finish the checklist, and preserve finalized release history. The owner workspace, isolated demo sessions, setup commands, deployment packaging, and operations handoff are included.

The final review reproduced a data-loss edge case: an initial import could commit successfully, then fail while reading the response and delete its saved draft. Cleanup now locks the release and checks for saved content or an active sync before removing it. Three regression tests cover response-read failure after commit, a concurrent retry, and retention of the failure audit when an empty draft is removed.

| Verification | Result |
| --- | --- |
| Lint, TypeScript, and production build | Passed |
| Unit, adapter, migration, API, configuration, and authentication tests | 52 passed against real PostgreSQL 17 |
| Desktop/mobile browser workflows | 7 passed, with the duplicate mobile isolation case intentionally skipped |
| Normal local startup | `npm run dev:local` started PostgreSQL, API, and Vite; the frontend returned HTTP 200 |
| Live GitHub acceptance | `npm run smoke:live` passed against six public commits, including edit preservation, export, finalization, isolation, reset, and logout |
| Production dependency audit | `npm audit --omit=dev` reported zero vulnerabilities |

The live check used the existing local database and GitHub's unauthenticated API. It reset its first sandbox and signed out both sessions; remaining sandbox data expires through normal maintenance.

Public hosting is the remaining activation step. Render and Neon are not connected, so no hosted resources or public HTTPS verification are claimed. Follow the [deployment runbook](operations.md#render-and-neon-deployment), verify the live workflow at the resulting URL, and update the README and repository About link. The backup/restore procedure is documented but has not been exercised locally; the portable PostgreSQL package does not include `pg_dump` or `pg_restore`. Test that procedure with PostgreSQL 17 client tools before relying on hosted backups.

## Study and explain the implementation

Use these checkpoints to study and explain the implementation. Each has a runnable verification and a question worth answering in your own words.

| Checkpoint              | Read and run                                           | Explain                                                                                                          |
| ----------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| Relational foundation   | SQL migrations; `npm run db:migrate`                   | Why do workspace/release foreign keys and a compound unique key belong in the database?                          |
| Write API               | Routes, Zod contracts, service transactions; API tests | Where are validation, authorization, and state transitions enforced?                                             |
| First full-stack flow   | `npm run dev:local`; create/edit/export/finalize       | What happens from a Save click through SQL and back into the query cache?                                        |
| Edit-preserving sync    | Sync SQL and regression tests                          | Which columns may GitHub update, and what happens when a later page or database write fails?                     |
| Authentication and demo | Session middleware and sandbox tests                   | Why is a shared demo credential safe only when each session receives an isolated workspace?                      |
| Testing and CI          | `npm run test:all`; Actions workflow                   | What do unit, adapter, integration, browser, and container tests each prove?                                     |
| Delivery                | Dockerfile, Render Blueprint, operations runbook       | Why do migrations use a direct connection, and why must all durable state live outside the container filesystem? |

The implementation history begins with a database/API foundation, then adds the complete responsive workspace and deployment packaging. Pull-request descriptions record the checks and self-review. Hosting activation is a separate owner-operated step.

For a two-minute demonstration: log into the demo, create the recorded scenario, rewrite an entry and add context, save, sync, and show the unchanged editorial text alongside two new commits. Then complete the checklist, finalize, and reload the immutable release. Explain that GitHub already generates notes; ReleaseDesk preserves the release preparation workflow around them.
