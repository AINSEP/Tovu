# Typed UI component overrides

Status: Proposed

## Context

Feature modules already accept typed UI bindings from the host. Charts also have a typed provider contract and a table fallback. A feature that needs a host-specific widget should make the replacement visible in its own public interface so the compiler can check what the host supplies.

## Proposed decision

Declare a small interface at each demonstrated swap point. Use the existing component's props as the contract, including any behavior the feature depends on, such as generic row types, forwarded refs, accessible names, focus handling, or dismissal. The shared package supplies the default implementation. The host supplies replacements at its composition root through the feature's existing bindings. Use a typed React context scoped to that feature if several descendants need the same binding.

Keep ordinary imports for components that have a single implementation. A global lookup keyed by strings would hide the calling feature's requirements and move missing or incompatible bindings to runtime. Reuse the existing chart or interactive renderer contract where it already owns the swap.

## First implementation

Start when a host has a concrete replacement and can name the consumer and behavior it needs to preserve. Add one field to that consumer's public type, supply its existing component as the default, and run the same interaction test with the default and the replacement. Check that the host's selected component stays stable across renders so a settings refresh preserves focus and local state.

Runtime loading of third-party components and their trust policy are separate decisions. This proposal covers components already available to the host at composition time.
