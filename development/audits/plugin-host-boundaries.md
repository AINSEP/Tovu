# Plugin host boundaries

The site composition joins both plugin families behind one host for discovery,
activation, and install identity. Each family still has its own execution
owner. Site plugins contribute declarations, hooks, and runtime code through the
SDK binding. Agent plugins deliver guidance and provision tool connections
through their lifecycle. The shared host has enough information to reject
identity conflicts across both families while preserving their distinct
execution policies.

The main composition passes workspace layout, activation stores, identity
admission, and connection provisioning into the host. Identity admission and
connection provisioning resolve their ports lazily because the lifecycle is
constructed before the shared host and connection store. The identity path
fails closed when the host is missing. Boot and recovery are the paths most
sensitive to this construction order.

Dependency injection is sufficient to substitute the shared execution owners.
It remains incomplete at the product adapter boundary. The agent lifecycle
still defaults to the process environment, filesystem effects, and console.
The site SDK binding still constructs its archive reader and digest reader
directly. Narrow tests can supply some replacements, while the defaults make
it harder to prove which host effects a caller received.

Keep installation identity and activation coordinated through the shared host.
Any follow-up that tightens injection should start with the boot and recovery
paths and retain the separate execution policies. This was a source review.
