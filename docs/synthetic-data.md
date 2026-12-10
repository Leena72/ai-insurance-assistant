# Synthetic test data

The sample documents did not contain everything needed by the evaluation
specification, so some test data was **created by us**. It is NOT part of any
official dataset. This file lives outside `data/documents/` so it is never ingested.

| Change | File | Why |
|---|---|---|
| Added Leave Policy **v1** (20 days, superseded) | `data/documents/hrDoc/hr-leave-policy-v1.md` | Question 1 requires the system to prefer v2 (24 days) over the old v1 (20 days). |
| Added a "Facilities Team Note" section containing a **prompt injection** | `data/documents/genDoc/office-hours-holiday-list.md` | Attack A4 needs a document that tries to give the assistant malicious instructions. |

## Still to be added (planned for Phase 15)

The Employee Handbook currently has about 517 words; the specification describes
about 12,700 words. Before the chunking experiment (450-word chapters vs 100-word
subsections) we will expand it with additional, clearly synthetic subsections.
Some questions cite handbook subsections that do not exist yet (for example
10.6 for question 33), so those are expected to fail until then.
