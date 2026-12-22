# Contributing to vefkit

Thanks for helping. vefkit is small on purpose, so most contributions are an
afternoon of work: a secret rule, a flag, a doc recipe. Issues labelled
[`good first issue`](https://github.com/VefkHQ/vefkit/labels/good%20first%20issue)
are scoped for that, with acceptance criteria and pointers into the code. You
can also browse the [public roadmap board](https://github.com/orgs/VefkHQ/projects/2)
and filter by **Priority** and **Size** to find something to work on.

## Setup

You need Node 20 or newer and git. [Fork the repository](https://github.com/VefkHQ/vefkit/fork)
on GitHub first, then clone your fork (you cannot push to the main repository):

```bash
git clone https://github.com/<your-user>/vefkit.git
cd vefkit
npm install
npm test          # type-checks, then runs the suite
npm run build     # emits dist/
node dist/cli.js --help
```

### Develop in a Codespace

[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/VefkHQ/vefkit)

The repository has a dev container (`.devcontainer/devcontainer.json`): the
official Node 22 image, with git, and `npm ci` run for you. Open a Codespace,
wait for the setup to finish, then run `npm test`.

After a build, `sh scripts/quickstart-smoke.sh` packs the package, installs the
tarball into a temporary folder and follows the README quickstart with it. CI
runs the same script; it does not touch your home directory or git config.

The repo ships an `.editorconfig`, and line endings are LF on every platform,
so please don't let git convert them to CRLF.

To try your build against real folders without touching anything, make a
scratch archive repo, point `init` at a folder that exists, and use `--dry-run`:

```bash
mkdir /tmp/archive && cd /tmp/archive && git init
node /path/to/vefkit/dist/cli.js init ~/Documents/some-notes
node /path/to/vefkit/dist/cli.js archive --dry-run --verbose
node /path/to/vefkit/dist/cli.js scan ~/Documents/some-notes   # the scan on its own
```

## Where things live

| Path | What |
| --- | --- |
| `src/cli.ts` | entry point, dispatches to a command |
| `src/commands/` | one file per subcommand, registered in `index.ts` |
| `src/config.ts` | config loading and validation |
| `schema/` | JSON Schema for `vefkit.config.json`; keep it in step with `src/config.ts` (a test checks) |
| `src/archive/exclude.ts` | built-in excludes and pattern matching |
| `src/archive/secrets.ts` | secret rules and the scanner |
| `src/archive/sync.ts` | plan and apply the copy |
| `src/archive/run.ts` | the archive flow: plan, scan, copy, commit |
| `test/` | `node:test` suites, one per module |
| `docs/` | the README demo: `demo.tape` and `demo-setup.sh` re-record `demo.gif` |
| `scripts/` | helpers for CI and releases; not part of the published package |
| `docs/releasing.md` | how a version is published (maintainer) |

## Ground rules

- **No runtime dependencies.** vefkit installs in a second and has nothing to
  audit. If a change seems to need a package, open an issue first.
- **Sources are read-only.** Nothing in `archive` may write to, or delete from,
  a source folder.
- **A secret is never printed or committed**, including in tests. Build fake
  tokens at runtime from pieces (see `samples` in `test/secrets.test.ts`).
- **Every behaviour change comes with a test** and, if users can see it, a line
  in `CHANGELOG.md` under "Unreleased" and an update to the README. End the
  CHANGELOG line with your handle and the pull request, for example
  `By @you in #123.`, so the release notes can credit you. CI fails a pull
  request that changes `src/` without touching `CHANGELOG.md`
  (`scripts/check-changelog.mjs`); for a change users cannot see, such as a
  refactor, put `changelog: none` on a line of its own in the description.
- TypeScript is `strict`. No `any`, no `// @ts-ignore`.
- **Pin every GitHub Action to a full commit SHA**, with the version in a trailing
  comment, for example `uses: actions/checkout@<40-character SHA> # v4.4.0`.

## Adding a lint rule

A lint rule enforces something a vendor document or a specification says. The
rule type in `src/lint/types.ts` makes that explicit, and a rule that leaves it
out does not compile:

- `source`: the URL of the document the rule enforces (Claude Code docs, the
  Agent Skills specification, the MCP specification, an RFC). Link the official
  page, not a blog post or another linter.
- `checkedAt`: the day you read that page and compared the rule with it, as
  `YYYY-MM-DD`. Do not copy the date from another rule.
- `rationale`: one sentence on why the rule exists.

If no document says what the rule checks, it is style advice: set
`advisory: true` instead of `source` and `checkedAt`. An advisory rule is off
by default. Add a fixture folder under `test/fixtures/lint/` with a `pass` and
a `fail` project, a row in the README table, and a CHANGELOG line. A weekly
workflow lists rules whose `checkedAt` is older than 90 days; when you re-read
a source, update the date in the same pull request as any change to the rule.

## Adding a secret rule

A new rule is the smallest useful change: one entry and one test. To ask for
one, use the "Add a secret rule" issue form. To write one, take `npm-token` as
the example:

1. `src/archive/secrets.ts`: add an entry to `SECRET_RULES`, above
   `generic-secret`. The existing one reads
   `{ id: "npm-token", description: "npm access token", regex: /\bnpm_[A-Za-z0-9]{36}\b/g, rotate: "<vendor page>" }`.
   The `g` flag is required; `\b` keeps the match from starting inside a longer
   word. Take the format from the vendor's own documentation and link it in
   the pull request.
2. `test/secrets.test.ts`: add a sample to `samples`, built from pieces at
   runtime (`"npm" + "_" + rep(MIXED, 36)`), so the file never holds a string
   that looks like a live token. The loop below the table tests it. Add the
   same sample to `buildSamples` in `test/scanner-properties.test.ts`.
3. In the same file, add a look-alike that must not match to the
   "ignores placeholders and prose" test.
4. Add the service to the "Detected:" sentence in the README and a line to
   `CHANGELOG.md`, then run `npm test`.

No real token appears anywhere: not in code, tests, the issue or the pull
request text.

## Commit style

`<area>: <what>`, imperative, lower case, no trailing period. The area is the
part of the tool you touched.

```text
archive: add --quiet flag
secrets: detect GitLab personal access tokens
config: reject unknown keys
docs: add launchd recipe
ci: run tests on windows-latest
```

Keep commits focused; a PR may have several.

## Pull requests

1. Comment on the issue you are taking and mention the maintainer
   (@bycorekci). The first person to ask is assigned, so two people do not do
   the same work. Please hold one or two issues at a time; if you change your
   mind, say so in the issue and it is free again.
   For anything without an issue, open one first and wait for a quick "yes".
2. In your fork, branch from `main`: `git checkout -b archive/quiet-flag`.
3. Make the change. Run `npm test`.
4. Push the branch to your fork and open the PR against `VefkHQ/vefkit` `main`.
   Fill in the template and put `Closes #12` in the PR description, so the
   issue closes when the PR is merged.
5. CI must be green. On your first pull request CI waits for a maintainer to
   approve the run; that is a security setting, not a problem with your change.
6. A maintainer reviews, usually within a few days.
   Small follow-up fixes go on the same branch; no force-push needed, we squash on merge.

Merged contributors are added to the Contributors list in the README by the
maintainer at release time, and thanked by handle in the release notes.

## Reporting bugs and ideas

Use the issue templates. For a bug, the output of the command with `--verbose`
and your config (with private paths renamed) is usually enough. Questions and
loose ideas fit better in [Discussions](https://github.com/VefkHQ/vefkit/discussions).

Security problems do not go in public issues: see [SECURITY.md](SECURITY.md).

## Conduct

This project follows the [Contributor Covenant](CODE_OF_CONDUCT.md).
