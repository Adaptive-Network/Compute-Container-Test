# Tests

Automated tests cover the pure logic that needs neither Vercel nor Rhino. Run them with `pnpm test`.

Workflows, API routes, UI routes and database code have no automated tests.

## Names and policies

[[src/policy.test.ts]] protects the rules that caching and isolation depend on.

- Stage and run names are valid sandbox names within 128 characters.
- The plugin hash ignores package order and changes with versions.
- Template keys carry the base version, and malformed or old-format keys are rejected.
- Solves with no allowed hosts get `deny-all`, and the plugin stage allows only the Yak hosts.

## Upload checks

[[web/server/upload.test.ts]] covers which files are accepted and that any path is stripped from the file name.

It also checks that other file types, empty or oversized files, and unusual names are refused.

## Plugin parser

`gh-plugins` tests itself during each base build. [[vm/install.sh]] runs its self-test and then parses a real `.gh` file, so a broken parser fails the build.
