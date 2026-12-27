---
name: crawler-review
description: Review AI crawler behavior using public-page traffic summaries and propose changes for verified citation crawlers or possible mass-export patterns.
---

# Review crawler activity

1. Ask for an operator-provided traffic summary of one five-minute window, grouped by crawler identity or an opaque edge-assigned label. Count successful public HTML page requests and distinct canonical pages. Exclude assets, private routes, and query-string variations of the same page. Use aggregate counts and labels without client addresses or individual request logs.
2. Mark a group as a verified citation crawler only when the crawler's operator documents a citation purpose and the edge independently verified the client identity. A declared user agent alone is insufficient evidence. Treat all other groups as unverified or other traffic.
3. Call `p_crawler_review__analyze_crawl`. The default review flags crawlers visiting at least 100 distinct pages when those pages account for at least 80% of requests in the window. Use operator-specified thresholds where available. Identify the window and thresholds in the report. Check flags against normal activity and known migrations or site audits. A broad traversal is a signal to review, not proof that someone copied the site.
4. Recommend normal access for verified citation crawlers with ordinary traffic. For flagged groups, explain why a bounded rate limit might help and what traffic might be affected. Recommend observing cases with too little evidence. Separate the edge recommendations from any robots.txt recommendations, since voluntary directives cannot enforce a request limit.

Return the proposed policy for review. This workflow does not write robots.txt, contact a crawler, or change edge settings.
