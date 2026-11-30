# v1 security best-practices audit

Date: 2026-07-21 (updated through v1.3.0 on 2026-11-30)

## Executive summary

The v1 audit found no open critical or high-severity issue after remediation. VeriDone has a deliberately narrow boundary: an unauthenticated service that refuses non-loopback binds, displays all imported data through React text rendering, and executes only operator-approved literal process definitions. The most important pre-release findings—remote bind exposure, incomplete request-body limiting, app-shell CSP coverage, and descendant process cleanup—were fixed and covered by tests.

This review followed the local JavaScript/TypeScript and React security specifications, plus the official [Hono secure-headers](https://hono.dev/docs/middleware/builtin/secure-headers) and [body-limit](https://hono.dev/docs/middleware/builtin/body-limit) guidance.

## Remediated findings

### VDS-001 — High — unauthenticated remote binding

- **Location:** `apps/server/src/config.ts:54-56`
- **Evidence:** configuration now accepts only `127.0.0.1` or `::1`; the previous opt-in remote override was removed.
- **Impact before fix:** a user enabling remote bind would have exposed the bootstrap CSRF token and mutation API to other network clients without authentication.
- **Fix:** v1 refuses every non-loopback host. A regression test includes the legacy override flag and still expects rejection.

### VDS-002 — Medium — workspace body limit trusted a request header

- **Location:** `apps/server/src/app.ts:416-446`
- **Evidence:** the import route uses Hono's streaming `bodyLimit` middleware before JSON parsing, at the 500 MB limit export also applies.
- **Impact before fix:** a chunked request without `Content-Length` could force an unexpectedly large allocation.
- **Fix:** enforce the limit for declared and streamed body sizes and return 413 before schema/import work.

### VDS-003 — Medium — app shell lacked an enforceable CSP baseline

- **Location:** `apps/web/index.html:5-8`, `apps/web/public/_headers:1-6`, `apps/server/src/app.ts:121-134`
- **Evidence:** the static shell has an early CSP meta policy, supported edge hosts receive CSP/clickjacking/nosniff/privacy headers, and the API uses Hono secure headers. Script policy is self-only with no `unsafe-inline` or `unsafe-eval`. The meta policy permits Vite's development style elements and inline Motion styles; production edge headers narrow style elements back to self-only assets.
- **Impact before fix:** an unrelated rendering mistake would have had less browser defense in depth.
- **Fix:** add static and response-header policies while explicitly disabling HSTS for loopback HTTP.

### VDS-004 — Medium — bounded checks killed only the direct process

- **Location:** `packages/adapters/src/process.ts:30-69`, `packages/adapters/src/process.ts:83-122`, `packages/adapters/src/process.ts:146-175`
- **Evidence:** non-Windows checks start in a process group; timeout, cancellation, and output-cap termination kill the group. Windows uses `taskkill /t /f` without a shell, up to three times, and tries to kill the direct child alone when every try fails. A run settles at most two seconds after the kill step, even when a process left behind still holds its output pipes.
- **Impact before fix:** a timed-out tool could leave descendant processes running.
- **Fix:** terminate the process tree for every bounded abnormal state.

### VDS-005 — Medium — portable evidence needed deterministic privacy verification

- **Location:** `apps/server/src/packet.ts:88-99`, `apps/server/src/packet.ts:118-127`, `apps/server/src/packet.ts:349-455`, `apps/server/src/packet.ts:175-287`
- **Evidence:** packet text is credential/path-redacted, raw stdout/stderr are excluded, generation time derives from stable review state, and the verifier recomputes the payload hash and compares the manifest's artifact hashes with the evidence records.
- **Impact before fix:** packets could expose common local paths and repeated exports of unchanged state produced different hashes.
- **Fix:** strict privacy payloads, deterministic serialization, three-format parity tests, and a standalone verifier.

## Verified controls

- Origin allowlist and per-process anti-CSRF token: `apps/server/src/app.ts:290-324`.
- Canonical approved-root and symlink boundary: `packages/adapters/src/path-boundary.ts:22-53`.
- Direct spawn with `shell: false`: `packages/adapters/src/process.ts:83-91`.
- Minimal check environment, redaction, tool version, exit code, and before/after mutation classification: `apps/server/src/check-runner.ts:25-39`, `apps/server/src/check-runner.ts:74-287`.
- Full workspace schema/hash validation before a single import transaction: `apps/server/src/workspace.ts:364-438`.
- Frontend audit found no `dangerouslySetInnerHTML`, DOM HTML sink, string-to-code execution, dynamic script, postMessage, auth-token storage, or third-party remote script.
- `localStorage` contains only an allowlisted theme preference: `apps/web/src/App.tsx:74-78`, `apps/web/src/App.tsx:318-321`.

## Residual, documented boundaries

1. **Approved checks have the local user's OS permissions.** VeriDone prevents imported-command execution and shell interpolation; it is not a VM or malware sandbox. Use a container/VM for hostile build tools.
2. **Workspace backups are private.** They intentionally contain approved paths, redacted process output, and executable definitions. Acceptance packets—not workspace backups—are the strict-privacy sharing format.
3. **Regex redaction is one layer of defense in depth and catches only the credential and path forms it knows.** Raw output is excluded from packets, and users must still review exports before sharing.

## Automated evidence

- Unit/integration tests cover origin/CSRF, streaming size limits, traversal/symlink boundaries, hostile literal arguments, cancellation/timeout/output cap/spawn error, mutation, scope drift, workspace rollback, packet tampering, and privacy redaction.
- Playwright exercises the isolated local flow and Chromium/Firefox/WebKit synthetic demo; axe scans target WCAG 2.2 AA.
- CI runs frozen-lockfile install, format, lint, types, tests, build, a low-threshold audit of production and development dependencies, license allowlist, and secret scan. CodeQL and Dependabot are enabled.
- v1.0.1 pins patched transitive versions for `shell-quote` GHSA-395f-4hp3-45gv and `esbuild` GHSA-g7r4-m6w7-qqqr; `pnpm audit --audit-level low` reports no known vulnerability.
- v1.0.2 aligns every contributor-facing statement with the enforced loopback-only boundary; remote and multi-user deployments remain unsupported.
- v1.1.0 requires an explicit repository choice before claim binding and displays the selected commit, path, dirty state, and fingerprint, preventing an unbound claim from silently targeting the first connected repository.
- v1.2.0 runs approved checks in a clean checkout of the bound commit with a pinned top-level executable, starts Git with a fixed configuration, makes verdicts compare-and-swap and append-only, signs packets and replaces local identifiers with pseudonyms, redacts the paths the workspace knows, keeps restored roots pending until approved, and checks the API's `Host` header. An operator can replace or retire a check with a recorded reason, which packets show, and evidence counts only under the check set it ran with. A verdict records while a repository cannot be read, against the last state captured, and a plain acceptance stays refused there.
- v1.3.0 lets an operator remove a root, a repository, or a work item with a recorded reason and put it back, leaving verdict and evidence rows as they are. A removed root grants no read access, a check run whose only root is removed is cancelled, putting a root back goes through the checks that approve one, and the paths of removed roots and repositories stay on the redaction list. A page whose service stops answering turns off the buttons and links that start a change until the service answers; a dialog already open can still send, and **Cancel check** stays on for a check that was running when the service stopped. A verdict sent again under its id is answered with the recorded verdict before the compare-and-swap, and one sent again for another work item, with another decision or note, or with another override reason where the verdict kept one, is refused, as is any verdict for a removed work item. In a Markdown packet, a line break in any fact but the claim shows as a space, or as an escape in a check's argument, and the claim shows as a quotation, so no text in a fact can pass for another line of the packet, such as a second verdict. On Windows, a run that reaches its limit returns even when `taskkill` fails, though a process it started may outlive it, and VeriDone sends no `taskkill` to the id of a process that has exited, which Windows may have given to another process. The web app loads under its content security policy with no blocked-eval report.
