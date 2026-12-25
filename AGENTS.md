# Critiqs project instructions

Read the [README](README.md), [product brief](docs/brief.md),
[first-release scope](docs/first-release.md), [technical direction](docs/technical-direction.md),
and [glossary](docs/glossary.md) before changing the project.

Build interface from the [design system](docs/design-system.md): its
components, tokens, and writing rules.

Use the product glossary consistently and keep agreed behavior separate from
proposals. Project direction belongs in the documents above; keep this file
limited to durable, Critiqs-specific instructions.

Before changing the package's public interface, the backend interface, or a
release version, follow
[versioning and compatibility](docs/technical-direction.md#versioning-and-compatibility).

To run an isolated local Critiqs stack and prove browser flows with
screenshots, reuse the verification skill in
[.agents/skills/verify-critiqs/SKILL.md](.agents/skills/verify-critiqs/SKILL.md)
instead of writing one-off startup or walk scripts.

Checks share the machine with other agents' work. While working, run only the
test files the change can break, and typecheck only the package you changed:
`bun run typecheck --checkers 1` in its folder (in `packages/svelte`, without
the flag), after a `bun run build` that includes your changes to the packages
it imports. Run `bun run check` when the change is ready for its pull request,
and again only after fixing what it found; CI runs the same checks on every
push to a pull request. Write a long check's output to a file
(`mkdir -p .local && bun run check > .local/check.log 2>&1`) and search the
file; don't run the check again to see another part of its output. Stop every
stack, server, and browser you started when its proof is done.

Every pull request adds a release note in `.changeset/`, following
[releasing](docs/releasing.md): `patch`, `minor`, or `major` naming each
Critiqs package the change ships in (`critiqs`, `critiqs-react`, and the
other `critiqs-*` packages; a change to `packages/core`, `server`, or
`backend` names the packages that bundle it), chosen from what the diff does
to host apps, or a no-release note that says why nothing ships. A pull
request that only updates dependencies that no package ships needs no note.
After changing a package's build or what it bundles, run
`bun scripts/bundled-dependencies.ts write` and commit
`scripts/bundled-dependencies.json`, which the gate reads.
All Critiqs packages ship at one shared version. Do not edit other notes, `version`
fields, or changelogs; the generated release pull request does that, and a
person merges it.
