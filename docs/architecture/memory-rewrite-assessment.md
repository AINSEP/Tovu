# Memory and a potential Rust rewrite

Measure the current packaged build and trim startup imports before committing to a rewrite. The available measurements suggest that loaded application code is a larger contributor than the bare runtime. Image processing, SQLite and video processing already use native components.

## Observed memory

| Process and workload | Observation |
| --- | --- |
| Idle site server, October 26 | 187 MB footprint |
| Idle chat process, October 26 | 174 MB footprint before slimming and idle shutdown |
| Bare runtime, October 26 | 15 MB footprint |
| Site server during five chat runs on Linux, December 16 | 308 MB resident at rest, 541–571 MB at peak, 325–334 MB after work, with no growth across those five runs |
| Desktop shell without a site open, December 23 | 301 MB footprint, including 163 MB main, 77 MB graphics, 57 MB window and 4 MB network |

The figures come from separate runs. Compare resident memory with resident memory and footprint with footprint on the same platform and workload. The chat process now exits after 15 idle minutes, so its idle cost after parking is zero.

## Estimated savings

| Rewrite scope | Estimated savings | Basis |
| --- | --- | --- |
| Entire site server | About 130–155 MB per open site | Estimated 30–60 MB against the historical 187 MB footprint, rounded |
| Chat process | About 50–95 MB while active | Estimated 15–30 MB against an unmeasured post-slimming target of 80–110 MB |
| Desktop shell | Count zero for planning | Platform and rendering-process costs need comparable measurements |

These estimates assume broad rewrites. Moving a small component to Rust would save memory only if its existing code and dependencies could be unloaded or dropped from the process. The site server alone represents roughly 148,500 lines before its shared dependencies. External assistant CLI processes fall outside the projected savings.

## Next measurement

Use the same packaged build, site data and workload for each run. Record process-level memory at startup, idle, peak, after the work completes and after the chat process parks. Repeat with the site server alone, then with a desktop window open. Record startup and first-request latency when deferring imports so the memory trade-off is visible. Consider a native prototype only after profiling identifies a bounded subsystem with substantial retained memory and an interface that would let the existing implementation leave the process.
