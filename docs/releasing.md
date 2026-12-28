# Releasing

How the Critiqs packages' shared version is calculated and released. Which
change needs which version, and what must stay compatible, is decided in
[versioning and compatibility](technical-direction.md#versioning-and-compatibility);
this page is the procedure.

**Built:** release notes on every pull request, a CI check of those notes, a
Release workflow that keeps one release pull request up to date with the
calculated version, changelogs, and `bun.lock`, and a Publish workflow that
runs automatically when that verified release pull request is merged to `main`
(with manual `workflow_dispatch` as a fallback) to publish to npm, RubyGems,
and PyPI.
[Changesets](https://changesets.dev) does the calculation.
Older packages: every supported published version is tested against the
current backends (`bun scripts/check-older-packages.ts`, and the Older packages
workflow), under the support window and deprecation rules in
[versioning and compatibility](technical-direction.md#versioning-and-compatibility)
(6 months before 1.0, 12 months at 1.0).

## What is released

Every workspace package whose name matches the fixed group in
[`.changeset/config.json`](../.changeset/config.json), `critiqs` or
`critiqs-*`, is released, and they all share **one version**: a release note
for any of them moves every one to the same new version. The scripts read the
set from the workspace each time; no list of packages is kept anywhere else.

| Workspace package | Folder | Published as |
| --- | --- | --- |
| `critiqs` | `packages/critiqs` | npm `critiqs`, the shared package the others build on |
| `critiqs-react` | `packages/react` | npm `critiqs-react` |
| `critiqs-vue`, `critiqs-nuxt`, `critiqs-svelte`, `critiqs-angular`, `critiqs-astro`, `critiqs-solid` | `packages/<framework>` | npm, same name |
| `critiqs-rails` | `packages/rails` | RubyGems `critiqs-rails` |
| Django and Flask packages | `packages/django`, `packages/flask` | PyPI `django-critiqs`, `flask-critiqs` |

Every package in the table above is published at the shared version; new
framework packages join the group as each lands. Where a package is published
depends on its manifest:

- **npm:** a public package (no `"private": true`), under the MIT license, with
  `publishConfig.access` set to `public` and `LICENSE` in `files`. A
  dependency on another released package uses the exact shared version (for
  example `"critiqs": "0.3.0"`); Changesets keeps it in step.
- **RubyGems or PyPI:** a private package with
  `"critiqsRelease": { "registry": "rubygems" }` (or `"pypi"`) and a
  `release:build` script. That script builds the gem, or the wheel and source
  distribution, into `<package>/release/`, taking the version from the
  package's `package.json`. The registry name is read from the built file
  names, so the Django package can be named `django-critiqs` on PyPI. Publishing
  empties `release/` before each build. Use plain `MAJOR.MINOR.PATCH`
  versions: RubyGems and PyPI spell prerelease versions differently from npm.

The private workspaces `@critiqs/core`, `@critiqs/server`, and
`@critiqs/backend` ship inside the packages that bundle them (`critiqs-react`
bundles all three; `critiqs` bundles `@critiqs/core`). They, the examples,
and the repository root are never versioned or published (`ignore` in the
Changesets configuration). Versioning never publishes anything.

The backend protocol (`BACKEND_PROTOCOL`) is a separate number and is not
calculated here. A release note does not change it.

## Every pull request adds a release note

Add a file to `.changeset/` in the same pull request, naming each package the
change ships in. A change to a bundled private workspace names the packages
that bundle it. Every package ships at the shared version either way; the names
decide whose changelog gets the entry. Choose the release type from what the
change does to host apps, read from the diff, never from commit or pull request
titles:

| Change | Note |
| --- | --- |
| Backward-compatible fix to shipped behavior | `patch` |
| Backward-compatible addition, or deprecation without removal | `minor` |
| Incompatible public change, from 1.0.0 on | `major` |
| Nothing ships: documentation, tests, examples, CI, or release tooling | no release, with the reason |

```sh
bun run changeset add --patch critiqs-react -m "Fix the toolbar covering the sidebar."
bun run changeset add --minor critiqs,critiqs-react -m "Add the optional onOpen setting."
bun run changeset add --empty -m "Documentation only: no shipped file changes."
```

Running `bun run changeset` without options asks interactively. The summary
becomes the changelog entry, so write it for host developers: what changed for
them, and for a breaking change, how to migrate.

**Before 1.0.0** a release note may not be `major`: 1.0.0 is the owner's
decision. Under Semantic Versioning, `^0.2.0` accepts only 0.2.x, so a
breaking change is released as a `minor` note. It still needs the owner's
approval and migration instructions first; 0.x permits breaking no host app.

A change under `packages/` counts as shipped, with four exceptions: the
browser extension (`packages/extension`, shipped through the Chrome Web Store),
the private desktop workflows helper (`packages/desktop-workflows`, used by
Critiqs Desktop), the private shared app UI package (`packages/workspace-ui`,
shared only by `apps/web` and `apps/desktop`), and the private Local AI bridge
(`packages/local-ai`, used by Critiqs Desktop). No Critiqs package bundles any
of them, so a change only there takes a no-release note. A change that also
touches what they build on, such as `packages/react`, `packages/critiqs`,
`packages/server`, or `packages/core`, still names the packages that ship it.

Several notes in one pull request are fine; the largest type across all notes
sets the shared version. Do not edit
or remove another pull request's note, and do not change any `version` field
or `CHANGELOG.md` yourself.

Reviewers check that the declared type matches the diff. CI checks the form of
the note, not whether the type is right.

### Dependency updates

A pull request that only changes dependency versions (ranges in
`package.json` files, the versions `bun.lock` files resolve, and the commits
the workflows' actions are pinned to) needs no note when none of the updates
ships in a released package. Most of Dependabot's weekly pull requests are
like that and pass as they are. An update ships when a package's users
install it, or a package's build puts its code in or runs it:

- a `dependencies`, `peerDependencies`, or `optionalDependencies` range of a
  package under `packages/`; a private workspace's ranges ship in the released
  packages that bundle it;
- anything a package's build bundles into its published files, at any depth,
  even when its users install it too (`critiqs` bundles `convex`, React, and
  the AI SDK into its browser and server builds), as
  [`scripts/bundled-dependencies.json`](../scripts/bundled-dependencies.json)
  lists it;
- the commands a package's build runs, such as `tsc` or `svelte-package`,
  any package that provides one of those commands, and what they depend on;
- a version, registry, or integrity the root `bun.lock` records for any of
  these, and a patch to one.

`scripts/bundled-dependencies.json` comes from the builds themselves.
`bun scripts/bundled-dependencies.ts write` packs every released package the
way publishing does (`npm pack`, or `release:build` for the gem and the Python
packages) while Bun's bundler reports every file it reads, then reads the
packed files back. For each package it lists the npm packages whose code its
files hold, including a bundle another package built and it copies (the gem
and the Python packages carry `critiqs`'s `element.js`), and the commands its
build runs. `bun run test` runs the same with `check` and fails when a
package's files take in anything the list leaves out, so after changing a
build or what it bundles, run `write` and commit the file. The gate reads the
list at both the pull request's base and its head, so removing a name never
lets an update through, and counts every update as shipped in a package the
list doesn't name.

What the gate can't tell apart needs a note: a `bun.lock` change other than
resolved versions and the workspaces' ranges (such as its overrides, trusted
dependencies, or where a workspace's own code comes from), a `bun.lock` it
can't read, and any other file, such as `bunfig.toml` or `.npmrc`. When that
change can reach a package's files (a bundled workspace resolved from
somewhere else), a no-release note doesn't cover it either.

An action's new pin needs no note only when the action itself (owner,
repository, and path) stays the same, both pins are full commit SHAs with at
most a version comment, and the workflow can't publish, push, or read
secrets: it sets top-level `permissions:` and grants nothing `write`. Anything
else on a `uses:` line, such as another publisher's action or a tag, is judged
as any workflow change and needs a note. The Publish and Release workflows
build, version, and publish what users get, so an action update there needs a
person's note even when only the pin moved: check what changed in the action,
then add a no-release note that says so.

Type packages, test tools, workspaces outside `packages/`, and other projects'
lockfiles (`site-src/bun.lock`) ship nothing. For an update that ships,
`release-notes` fails, lists the updates, names the packages, and suggests
the command. Check out the pull request's branch, add that `patch` note with
a summary such as "Update the AI SDK to 7.0.177.", and push it to the branch.
A no-release note does not cover an update that ships.

## What CI checks

The `release-notes` job in [CI](../.github/workflows/ci.yml) runs
`bun scripts/release.ts check` on the pull request's own commits, from the
merge base with its target branch. It fails when:

- no release note was added, unless the pull request only updates
  dependencies and none of the updates ships (see
  [Dependency updates](#dependency-updates));
- a note is malformed, has no summary, names a
  package outside the release group (a private workspace, a registry name such
  as `django-critiqs`, or anything else), or uses a type other than patch,
  minor, or major (`major` only from 1.0.0);
- a file that ships changed (anything under `packages/` except tests, a
  package's check scripts, `scripts/check-*.ts`, which no package publishes,
  `packages/extension`, `packages/desktop-workflows`, `packages/workspace-ui`,
  and `packages/local-ai`), or a dependency update that ships, and the only
  notes are no-release notes;
- an existing note was edited or removed, a `version` field changed, a
  `CHANGELOG.md` changed, or another file was added to `.changeset/`, unless
  the pull request is a verified release pull request (below);
- a note's file name is one the Changesets CLI skips: hidden names, any
  capitalization of `README.md`, `AGENTS.md`, `CLAUDE.md`, and `GEMINI.md`.

Paths are read exactly as Git stores them, so unusual file names get the same
rules.

A release pull request is verified by content, not by its branch name: it
must be a single commit directly on top of a commit already on the target
branch, and rerunning the version step on that commit in a scratch checkout
must produce exactly the same files.

## The release pull request

The [Release workflow](../.github/workflows/release.yml) runs on each push to
`main`, one run at a time. When `main` has release notes that release
something, it runs `bun scripts/release.ts version`, which runs
`changeset version` (every released package's version and `CHANGELOG.md`,
dependencies between them, consumed notes), refreshes `bun.lock` with
`bun install --lockfile-only`, and checks that every package ended at the same
version. It then force-pushes that single commit to `changeset-release/main`
and opens or updates the one pull request titled "Release Critiqs _version_"
from this repository's branch, listing each package's changelog entry; a
fork's pull request from a branch with the same name is left alone.

- A rerun for an unchanged `main` pushes nothing. When nothing is left to
  release, it closes an open release pull request; after a release is merged,
  it does nothing. No-release notes wait and are removed with the next release.
- Pushes with the workflow's token start no workflows, and pull request events
  it causes wait for approval, so it starts CI on the release branch with
  `workflow_dispatch` whenever no such run exists yet for the branch's
  commit, including after an earlier attempt failed partway. Those checks run
  on the release commit itself. A failed CI run is not rerun automatically.
  An "approval required" `pull_request` run may also appear; it can be
  approved or ignored.
- Do not push to `changeset-release/main`; the next run replaces it, and
  hand edits fail the release check.
- A maintainer (or an authorized release app) reviews CI and squash-merges the
  release pull request. The Release workflow itself never merges or approves,
  and it publishes and deploys nothing.

Before merging a release pull request, refresh the public suffixes address
patterns are checked against: run `bun scripts/update-public-suffixes.ts`,
which downloads the current Public Suffix List, and land the change in its
own pull request if the file changed. The file names the list's version. The
script also names any shared host in
`packages/core/src/public-suffix-supplement.ts` that the list now has;
remove those from the supplement in the same pull request.

Merging the verified release pull request records the version on `main` and
starts the Publish workflow automatically on that `main` commit. Normal pull
requests merged to `main` collect in the waiting release pull request and never
publish.

## Publishing

The owner approved publishing the Critiqs packages publicly under the MIT
license. Normal pull requests and pushes never publish, and the Release
workflow never merges or publishes. Merging a verified `"Release Critiqs <version>"`
pull request into `main` starts publishing automatically; manual
`workflow_dispatch` stays available as a fallback.

1. Verify CI is green on the open `"Release Critiqs <version>"` pull request
   and squash-merge it into `main` (either directly or through an authorized
   GitHub App). Because the merge updates `packages/critiqs/CHANGELOG.md` on
   `main`, the [Publish workflow](../.github/workflows/publish.yml) starts on
   that exact `main` commit.
2. **Fallback (manual dispatch):** if an automatic run did not trigger (for
   example, a push that exceeded GitHub's 300-file `paths` filter limit) or
   you need to start a publish explicitly while `main` is at the release
   commit, start the [Publish workflow](../.github/workflows/publish.yml) on
   `main` with `workflow_dispatch`, naming that version and the full SHA of
   the `main` commit (`git rev-parse origin/main` after fetching).
3. Either way, the workflow builds and publishes the exact commit `main`
   pointed to when the run started, never a later `main`. Its jobs run in
   order:
   - **prepare**, checking out no project code, with read-only repository and
     pull-request access (`contents: read`, `pull-requests: read`). It reads
     event fields from the run's event file, never from a workflow expression
     or step environment that Actions would print first:
     - On `push` to `refs/heads/main`, it ignores deleted or forced pushes,
       queries GitHub's commit-to-pulls API for that exact commit SHA (retrying
       with backoff up to five attempts for read-replica lag right after a
       squash-merge), and requires exactly one closed, non-draft, merged pull
       request whose `merge_commit_sha` equals the pushed SHA, targeting `main`
       from this same repository's `changeset-release/main` branch (matching
       repository IDs, so forks are rejected), authored by
       `github-actions[bot]` (`Bot`), with a strict `"Release Critiqs <version>"`
       title. Non-release pushes (such as a revert or manual changelog edit) set
       `publish=false` and exit 0 so downstream jobs are skipped cleanly without
       a noisy failure; if the commit headline looks like `"Release Critiqs <version>"`
       but no matching PR was found, it emits a warning so a lagged lookup is
       visible. `prepare` holds no concurrency group, so non-release pushes
       never queue behind or cancel a pending release.
     - On `workflow_dispatch`, it refuses a version that isn't a plain version
       number (without printing it), a commit that isn't a full 40-character
       SHA, or a commit other than the one `main` pointed to when the run
       started.
   - **verify**, running for both `push` and `workflow_dispatch` whenever
     `prepare` sets `publish=true`, with read-only repository access
     (`contents: read`) and no publishing identity. Before any file, lockfile
     change, or install script from the release commit itself can run, `verify`
     checks that the commit is on `main`, has a single parent (squash-merge,
     never a two-parent merge commit), and did not touch `.github/`, `scripts/`,
     `.changeset/config.json`, the root `package.json`, or `bunfig.toml`. It
     then checks out the **parent** commit (`HEAD^`, code already on `main`),
     runs `bun install --frozen-lockfile` on the parent, and runs the parent's
     `bun scripts/release.ts verify-release --commit <sha> --version <version>`
     (rerunning the real Changesets CLI on the parent in a scratch worktree and
     requiring an exact git tree match with the release commit, matching shared
     version, and strictly newer version).
   - **build**, running only after `verify` passes (under its own
     `publish-build` concurrency group), with read-only repository access
     (`contents: read`) and no publishing identity, since its checks install
     and run registry dependencies. It checks out the verified release commit,
     confirms it is on `main`, builds, and runs
     `bun scripts/publish.ts verify --version <version>`, which refuses a
     version other than that commit's, unversioned release notes (they would
     ship under an older version), a package in the group with no registry,
     an npm manifest that is unlicensed, not public, or depends on another
     Critiqs package at a different version, and gem or Python files built at
     a different version. It lists each package as "to publish" or "already
     published, skipped". It runs the typecheck and unit tests
     (`bun run test:unit`), then packs every package once with
     `bun scripts/publish.ts pack --version <version> --out <folder>`: each
     npm package with `npm pack` into `npm/`, with `npm/order` listing them
     each after the Critiqs packages it depends on (`critiqs` first); the gem
     into `rubygems/`; the wheels and source distributions into `pypi/`; and
     `SHA256SUMS`, the sha256 of every file. The workflow records the sha256
     of `SHA256SUMS`. With `CRITIQS_PACKED` set to that folder, the package
     check (`bun scripts/check-package.ts`), the React consumer apps
     (`bun scripts/check-consumers.ts`), and each framework's consumer app
     (`check:consumer` in each package) install those files instead of
     packing or building their own, so nothing is packed again after them.
     It confirms the commit, the version, and the tracked files are unchanged
     and that every file still has its recorded sha256, then uploads the
     folder as the run's `critiqs-release` artifact.
   - **npm**, in the `npm` environment, then **rubygems** and **pypi** in their
     own environments. These are the only jobs that can request a publishing
     identity, each only its own registry's, and each environment is locked to
     the `main` branch. None checks out or installs project code. Each confirms
     the commit is still on `main`, downloads the artifact, and checks that
     `SHA256SUMS` has the sha256 `build` recorded, that the artifact holds
     exactly the files it lists (a link counts as a file), and that each file
     matches its sha256.
     - **npm** checks that `npm/order` lists exactly the tarballs and that
       each tarball's `package.json` names the package and version its file
       name gives, and a name in the release group (`critiqs` or
       `critiqs-*`), skips a version npm already has, and runs
       `npm publish ./<file>.tgz --access public --ignore-scripts` for the
       rest, in that order.
     - **rubygems** checks that each gem's name is in the release group
       (`critiqs` or `critiqs-*`) before anything else, asks RubyGems which
       gems it doesn't have yet, gets a short-lived key from `rubygems/configure-rubygems-credentials`, and
       runs `gem push` on those with the runner's Ruby.
     - **pypi** checks that `pypi/` holds only a non-empty wheel and source
       archive of each `<framework>_critiqs` project at the version, both
       present, then uploads it with `pypa/gh-action-pypi-publish`, skipping
       files PyPI already has.
4. Check each package page, and install the packages in a new app.

Each publishing job skips what its registry already has and serializes uploads
per registry (`publish-npm`, `publish-rubygems`, `publish-pypi`). After a
partial failure, use **Re-run failed jobs** on the same workflow run: it keeps
the commit and the files the build job packed, and only what is missing is
published. A new `workflow_dispatch` run works only while `main` is still at
the verified single-parent release commit; once anything else has merged, a new
run is refused. If a release commit fails `verify` (for example, because a
normal pull request merged right before the release pull request, or a
two-parent merge commit was created instead of a squash-merge), revert that
release commit on `main` and let the Release workflow generate a fresh release
pull request. To see what a run would check and publish, run
the same commands locally on a clean checkout of `main`:

```sh
bun scripts/publish.ts verify --version <version>
bun scripts/publish.ts pack --version <version> --out .local/release
CRITIQS_PACKED="$PWD/.local/release" bun scripts/check-package.ts
```

`pack` only builds and copies files, so none of these upload anything.

### Trusted publishing setup

Every registry accepts the workflow's OpenID Connect identity, so no token is
stored. The owner sets each one up before the packages it covers are first
published:

- **Environments:** create `npm`, `rubygems`, and `pypi` in the repository's
  settings, each with `main` as its only deployment branch (so only workflow
  runs on `refs/heads/main` can obtain registry OIDC tokens) and **Allow
  administrators to bypass configured protection rules** turned off. Routine
  releases run hands-free without required reviewers on these environments;
  the release gate is reviewing and merging the verified
  `"Release Critiqs <version>"` pull request into `main`, plus the workflow's
  PR provenance and generated-release tree checks. (Required reviewers can be
  re-added at any time if an extra manual pause before registry uploads is
  wanted.)
- **npm, for each npm package:** npm can trust a workflow only for a package
  that exists, so publish its first version by hand: on a clean checkout of
  `main`, run `bun install --frozen-lockfile`, `bun run check`,
  `bun scripts/publish.ts verify --version <version>`, and
  `bun scripts/publish.ts pack --version <version> --out .local/release`, then
  `npm publish .local/release/npm/<file>.tgz --access public --ignore-scripts`,
  `critiqs` before the others, with the maintainer's own npm account and
  two-factor authentication. `critiqs-react` was first published this way: an
  earlier `0.0.0-stage` pre-release and then 0.3.0, the first regular
  release. Then, in the package's npm settings (**Settings** → **Trusted
  publishing**), add this repository and `publish.yml`, with environment
  `npm`, as the trusted publisher. npm creates new trusted publishers for
  staged publishing only: they may run `npm stage publish`, which holds the
  version until a maintainer approves it with two-factor authentication, but
  not `npm publish`. This workflow runs `npm publish` directly from its `npm`
  environment, so under **Allowed actions** also allow direct publishing with
  `npm publish`; without that, npm doesn't accept the workflow's publish. npm
  expires a new trusted publisher that hasn't published within two days, so
  add it shortly before the first workflow release. Then, under **Publishing
  access**, disallow token-based publishing.
- **RubyGems:** add a trusted publisher for `critiqs-rails` (repository
  `noahsjung/critiqs`, workflow `publish.yml`, environment `rubygems`). Before
  the gem exists, add it as a pending trusted publisher in the account's
  RubyGems settings and set the repository variable `RUBYGEMS_OWNER` to the
  owning account's ID; the workflow's first push then creates the gem.
- **PyPI:** add a trusted publisher for `django-critiqs` and `flask-critiqs`
  (owner `noahsjung`, repository `critiqs`, workflow `publish.yml`,
  environment `pypi`). Before a project exists, add it as a pending publisher
  in the account's PyPI publishing settings; the first upload creates it.

The source repository and the packages are public, so npm adds provenance
automatically (the workflow does not pass `--provenance` itself), and the
PyPI upload attaches attestations. See
[npm's trusted-publishing requirements](https://docs.npmjs.com/trusted-publishers/),
[RubyGems trusted publishing](https://guides.rubygems.org/trusted-publishing/),
and [PyPI trusted publishers](https://docs.pypi.org/trusted-publishers/).

A published version can't be replaced on any registry. To withdraw a broken
one, deprecate it on npm (`npm deprecate <package>@<version> "<reason>"`), yank
it on RubyGems (`gem yank`) or PyPI, and release a fix.

## Adding a package

1. Name the workspace package `critiqs-<name>` so the fixed group picks it up,
   and start it at the current shared version. A PyPI project can have a
   different registry name (`django-critiqs`); the workspace name still
   matches the group.
2. For npm, make it public as above, with an exact dependency on `critiqs`.
   For RubyGems or PyPI, keep it private and add `critiqsRelease` and
   `release:build`.
3. Its first release note names it, for example `minor` for `critiqs-<name>`.
4. Before the first publish that includes it, the owner sets up its registry
   as described in [Trusted publishing setup](#trusted-publishing-setup): a
   first manual publish for an npm package, or a pending publisher on RubyGems
   or PyPI.

## Limits

- An active ruleset protects `main`: changes arrive only through pull
  requests, which merge by squash once the `check`, `consumers`,
  `release-notes`, and `site-pages` checks pass; force-pushes and deleting
  the branch are blocked; and repository admins may bypass it only through a
  pull request. The release pull request needs those checks too, from the CI
  run the Release workflow starts.
- The check runs from the pull request's own code. Review changes to
  `scripts/release.ts`, `scripts/publish.ts`, `.changeset/config.json`, and
  the workflows closely.
- Workflows start only once they are on `main`: the Release and Publish
  workflows and the `workflow_dispatch` trigger for CI take effect after the
  pull request that adds them is merged.
- The workflow needs the repository's Actions setting "Allow GitHub Actions to
  create and approve pull requests". It requests only the permissions it
  needs; the default workflow token stays read-only.
- Changesets 3 documents npm, pnpm, and Yarn. With Bun, the version step runs
  the Changesets CLI under Node (22.11 or later), and Bun owns installs and
  `bun.lock`; `bun run test:release` exercises this with the real CLI.
