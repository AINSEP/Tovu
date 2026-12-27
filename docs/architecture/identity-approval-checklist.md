# Identity and authorization approval checklist

The 0.7.0 package remains draft. The 0.6.0 amendment adds administrative updates and deletion of unreferenced roles and policies. The 0.7.0 amendment adds a separate API-key principal creation contract, linked to issuance through a principal identifier.

| Contract area | Evidence to record before approval |
| --- | --- |
| Administrative writes | Align request and response shapes across the API, behavior, errors and traceability documents. Confirm authorization and actor stamping are explicit for both successful and rejected mutations. |
| Role and policy deletion | Check that the behavior and state documents agree on the reference check and write boundary. Confirm the test matrix includes simultaneous reference creation and deletion and asserts that no dangling reference remains. |
| Principal creation and issuance | Trace the principal response into the issuance request. Confirm the documented credential type and permission gates agree across both operations and that the requested policy scope is bounded by the issuer's authority. |
| Review record | Record an independent review of both amendments and resolve findings in the relevant contract documents. Record the owner's approval and rerun the spec validator before claiming the draft gate is cleared. |

Track implementation authorization for API-key issuance separately from the spec sign-off. The proposed issuance decision remains the approval point for production wiring.

The consistency pass reconciled the rename and omitted-email rules with the approved account-edit amendment. It also aligned the unsupported wildcard source response with the existing issuance acceptance criteria. The provider validator now reports the four draft and readiness gate failures with the canonical hash verified. The independent review and owner sign-off remain open.

The current repository mounts shared API-key routes through app adapters. A route's presence alone does not resolve the separate issuance decision.

The 134 focused route tests passed. They cover account updates, password reset, role and policy mutations, and API-key adapter refusals. The role and policy deletion tests cover existing references. Approval still needs transaction-level evidence for concurrent deletion and reference creation and an end-to-end issuance review under the separate decision.
