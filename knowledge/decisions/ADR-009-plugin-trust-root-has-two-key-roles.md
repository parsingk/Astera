# ADR-009: The official plugin catalog's trust root has two key roles

**Status:** accepted, 2026-12-02

## Context

Phase 4 let Astera install from a signed catalog, but shipped with no catalog and no key: a person had to paste an
address and a public key before anything appeared. The Plugin Ecosystem spec asks for one official, versioned, signed
catalog that the app trusts out of the box and that astera.run shows too, with key rotation and compromise recovery
that need no app update.

The person decided (2026-12-01): ship the official catalog's address and public keys in the app; keep the catalog, its
signing workflow and outside submissions in a new public repository `parsingk/astera-plugins`; keep the signing key as
a protected GitHub environment secret that only an approved run uses.

Phase 4's floor (the number below which no index is taken) was the kept index while it still verified with the keys
set, so removing a key reset it. With one key role that is the only way to recover from a stolen key, and it also lets
a key change roll the catalog back.

## Decision

1. **Two roles.** Two offline root keys, whose public halves and a `rootEpoch` are compiled into the app, sign a small
   `keys.json`. It names the catalog keys that may sign `index.json`, and carries `version` (only grows), `expires` and
   `minIndexSequence`. One online catalog key, the only secret of the registry's `catalog-signing` environment, signs
   every index.
2. **The floor is its own record, by address.** For a person's own catalog: the last index's `sequence` and sha256,
   no longer reset when a key is removed. For the official catalog: the key list's `version` too, under the `rootEpoch`
   it was read with. A higher key-list `version` restarts the index floor at its `minIndexSequence`, and only then; a
   higher compiled `rootEpoch` restarts the key-list floor. Rotating catalog keys inside one list never moves it.
3. **The official catalog is the source when none is set.** A person's own catalog replaces it until `--clear`, is
   checked as before (its keys sign the index directly), and is not held to the official catalog's own rules (the
   180-day `expires` ceiling, publisher ownership, `official`).
4. **Older apps keep reading newer indexes.** A value only a newer Astera knows makes just that entry or version
   unavailable; `revoked`, `sequence`, `expires` and signatures are always read. Duplicate JSON keys refuse the index.
5. **No release holds test keys.** The app is built and tested with test root keys until the real ones are made with
   the person's approval; the release workflow refuses a build whose root key ids start with `test-`.

## Consequences

- A stolen catalog key is retired by a new root-signed key list with no app update, even after it pushed `sequence`
  far up. Only a stolen root key needs an app release (which drops it and raises `rootEpoch`), and a second root key
  signs meanwhile.
- The real root keys (`root-2026-a`, `root-2026-b`) were made offline and compiled in on 2026-12-02, before any release
  held the test keys.
- The registry's signing run sets `sequence`, `generatedAt` and `expires` itself and refuses anything else that
  differs from the reviewed commit, so contributors cannot race numbers and what is signed is what was reviewed.

## Alternatives rejected

- **One key role, the next key announced in the index.** Smallest, but a stolen catalog key can announce the thief's
  key and drop the real one, and recovery then needs an app update.
- **Full TUF** (roles, thresholds, snapshot and timestamp metadata). Meets everything, at a cost out of proportion to
  one catalog run by one maintainer, and a new dependency. Two roles keep the door open to it.

Design: `docs/superpowers/specs/2026-12-01-plugin-trust-root-design.md` (local). Guide: `docs/plugin-registry.md`.
