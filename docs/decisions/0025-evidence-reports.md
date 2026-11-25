# 0025. Evidence reports

Status: Accepted
Date: 2026-11-25

## Context

Auditors, insurers and works councils want evidence about a tenant for a period: which agents act and what they may do, under which policy and who approved its changes, how people decided, what went wrong and what was learnt from it, and that the record is complete and untampered. They need it as a document they can file and send. They also need to be able to check it rather than trust it.

## Decision

- **A report is computed, not written by hand.** `ReportService` builds it for a period (UTC dates, both included, at most 366 days) from the tenant's audit log and its current inventory: agents, the active policy's capabilities and budgets, and incidents with their postmortems. Everything is read up to the audit head at that moment, which the report names (sequence number and hash).
- **Every figure names its audit entries.** Decisions are counted from the audit log for the actions proposed in the period, per tier and type: proposed, let through by the policy, refused, waited for a person, approved unchanged, amended, rejected, and the median time to a person's decision. The report also counts what made a decision stricter than its rule, gives each policy version's activation entry, and lists each incident's entries. Each figure carries the sequence numbers it counts (`core/report.ts`). The printed report traces them in its last section, so an auditor can look them up and check the chain with `audit verify`.
- **Integrity is part of the report:** the chain check and the anchors, as `audit verify` reports them.
- **Making a report is audited.** `report.generated` records who made it, for which period, in which format, at which head, and the SHA-256 of the report's canonical JSON. The report shows the same hash, so a filed copy can be matched to its entry.
- **One model, three formats.** `GET /api/reports?from&to&format=json|html|pdf` (auditors and above). The HTML is one self-contained page made for printing. The PDF is rendered from the same data with **pdfkit** (0.20), a widely used pure-JavaScript library: text only, in the PDF standard fonts, with tables laid out by hand. A headless browser was rejected as far heavier to install and run, and writing PDF by hand as too error-prone for wrapping and paging. The console's Reports page shows the HTML in a sandboxed frame and downloads both formats.

## Consequences

- A report can be checked against the audit log; nothing in it rests on numbers kept elsewhere.
- Rebuilding a report later gives the same figures for the period, but a newer head and generation time, and so a new hash. The filed copy's hash is matched through its `report.generated` entry.
- The inventory (agents, capabilities, budgets) is as it is when the report is made, not as it was during the period; the policy's version history shows what changed.
- The PDF's standard fonts cover Western European text; text in other scripts needs an embedded font, which is left for when a tenant needs it.
