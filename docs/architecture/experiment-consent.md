# Consent and experiment assignment

Before the first A/B testing release, review what a visitor sees while the
cookie banner is unanswered. The current decision is to show a random
version on the first visit.

For example, an experiment might compare a short headline with a longer
one. With assignment on arrival, a visitor sees either headline immediately.
If the shorter headline also makes people more likely to accept cookies,
the measured groups can end up with different mixes of visitors. Weekly
checks cannot correct that selection bias. Compare consent acceptance
rates by initially assigned version and flag the experiment result as
untrustworthy when those rates differ. Use a consent-compatible way to
measure acceptance before relying on the comparison.

With assignment after consent, everyone initially sees the usual headline.
After a visitor accepts, they can be assigned to either version. This
leaves the first visit out of the experiment and answers the question for
visitors who consent.
