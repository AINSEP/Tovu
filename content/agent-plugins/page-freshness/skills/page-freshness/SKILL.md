---
name: page-freshness
description: Review published pages for staleness and report pages due for editorial review.
---

# Page freshness

1. Use the requested site and the caller's existing read access. Default to flagging pages whose last recorded update was at least 90 days ago. Accept a positive whole number of days as an override. Use one current UTC cutoff for the entire review and show it in the results.
2. Select the content reader’s content_post action and pass `kind: "page"`, `status: "published"`, and fields `title`, `updatedAt`, `publicUrl`, and `adminUrl`. Request the largest supported listing. Only include pages with a public URL. Skip and count missing, invalid or future update times as unknown. If the response reports more results than the tool can retrieve, disclose partial coverage and give the checked and reported totals. A failed read is an incomplete review.
3. Give the operator a digest ordered by oldest update first. Include each flagged page's title, link and last update date. Treat age as a reason to review claims, dates and sources. The timestamp may reflect metadata edits and provides no evidence of lost rankings or competitor displacement. When no pages qualify, state that result with the review's coverage.
4. Keep the review read-only. If the operator asks for recurring alerts and routines are available, use the existing routine controls with the requested cadence and timezone. Include the site, threshold and these read-only reporting instructions in the routine. If any schedule details are missing, offer weekly delivery in the site's timezone. Confirm that the routine exists before claiming alerts are scheduled. Where routines are unavailable, report the on-demand findings and explain that scheduled alerts are unavailable.
