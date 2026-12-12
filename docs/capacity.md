# Console and audit capacity profile

Measured 2026-12-12 with local Postgres and Fastify injection. Set `DATABASE_URL_TEST` to a disposable database ending in `_test`. The test resets that database. Stop other suites targeting it. Run `node --env-file-if-exists=.env --test apps/server/test/capacity.drill.ts`.

The fixture creates one case, 100 queued proposals and 1,000 additional sealed audit events. Ten readers share the server. The baseline reproduces the former request pattern against the same data and current stores. The chain baseline uses direct verification to exclude browser overhead. Pool query counts include calls made through the pool during each measured operation. The synthetic workload has no external connectors or persistent anchors.

| Operation | Elapsed ms | Process CPU ms | Pool queries | Response bytes |
| --- | ---: | ---: | ---: | ---: |
| Two chain checks per viewer | 183 | 234 | 60 | — |
| Shared status, cold | 15 | <1 | 4 | — |
| Shared status, warm | <1 | <1 | 0 | — |
| One case page of 1,000 entries | 9 | <1 | 2 | 516,152 |
| One case page of 50 entries | 3 | <1 | 2 | 25,904 |
| Two queue requests per viewer | 25 | 31 | 40 | 1,229,820 |
| Shared navigation and queue request per viewer | 14 | 16 | 20 | 614,910 |

CPU measurements include the entire Node process and have coarse clock resolution. Zero means no measurable sample. Response sizes are uncompressed. The console entry chunk went from about 730 kB to 426 kB before compression when the Policy and Settings views moved into separate chunks. The build also loads shared modules. The browser regression “opening Inbox defers both editor bundles until requested” runs in `npm run test:browser`. Chrome reported **130,307 bytes** of transferred JavaScript on the initial Inbox load and **204,526 bytes** with the same build's two editor modules loaded eagerly. This compares the same scripts under the same Vite preview compression and includes HTTP overhead from Resource Timing. Other resources and intercepted API calls are excluded.

## Queue delay

Each sample approves a new synthetic outgoing message, starts one wave of ten viewers and calls the single worker immediately. The drill compares the stored approval and execution start timestamps. The 100 waiting actions stay in the queue. Five pairs alternate the former two queue reads and two full scans per viewer with one queue read and a shared status per viewer. The only effect goes to the test outbox.

| Request pattern | Approval to claim, ms | Median, ms |
| --- | --- | ---: |
| Previous | 91, 72, 77, 90, 81 | 81 |
| Shared | 12, 10, 10, 9, 14 | 10 |

This measures local contention during a burst. It excludes worker timer delays and remote connector latency.

The case timeline fetches newest entries first in pages of 50. Verification summaries omit screenshot bytes and command output. The browser requests one full artifact on demand. A dedicated regression places 500 intervening actions between a plan and its latest review.

This is a single local sample. It cannot predict remote latency, queue delay, release throughput or the effect of many tenants. Collect a sustained load profile and production latency distribution before changing worker counts. Retain one installation owner.
