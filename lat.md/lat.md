This directory defines the high-level concepts, business logic, and architecture of this project using markdown. It is managed by [lat.md](https://www.npmjs.com/package/lat.md) — a tool that anchors source code to these definitions. Install the `lat` command with `npm i -g lat.md` and run `lat --help`.

- [[architecture]] — Goals, components and the decisions behind the design
- [[snapshots]] — How templates are built, named and cached
- [[solves]] — What happens during one solve, and how it is timed
- [[isolation]] — Network, user and secret limits around untrusted definitions
- [[api]] — Access control, runs and event streams
- [[web-ui]] — Sign-in, stored state, uploads and batches
- [[local-stack]] — Local stand-ins for identity, storage and access checks
- [[tests]] — What is covered by automated tests, and what is not
