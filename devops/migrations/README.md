# Generate a PostgreSQL migration before merge

During feature development, update the entities and application code without creating migration files. Once the feature is ready to merge, commit the schema changes, update the branch from its merge target, and run from the repo root:

```bash
pnpm migration:generate AddDescription
pnpm migration:generate AddDescription --base origin/release
```

The default fetches `origin/main`. An explicit `--base` takes a locally available ref without fetching it. The command needs installed workspace dependencies, Git, `tar`, and a reachable Docker daemon. It never uses the application's `DATABASE_URL`.

The command restores the target's baseline and replays its migrations in disposable PostgreSQL. It checks the resulting target schema before generating a TypeORM migration from the committed feature entities. It applies the generated `up` and confirms the feature schema before publishing the formatted file, unstaged, under `apps/back/src/infra/migrations/`. A genuine no-op prints `No migration needed.` without writing a file.

Review the generated SQL before committing it. A schema-only check cannot establish that changes preserve existing rows or that the rollback is safe. If the branch already changes a migration, or a managed table or view disappears from the entities, the generator stops. Review or prepare an explicit migration separately for those cases.

## One-time baseline setup

Commit these two files under `devops/migrations/` to the merge target before using the generator on a feature:

- `baseline/schema.sql`: a reviewed, plain PostgreSQL schema-only snapshot of the app-owned objects and their dependencies. Capture it from a trusted environment whose app schema is verified to match the source revision. Use the same PostgreSQL major for the dump and disposable database. Do not copy rows, ownership or grants, referential schemas, or unrelated operations objects. Review the objects explicitly; Verseau2 does not own everything in `public`.
- `baseline/manifest.json`: an object with `sourceRevision` (the full commit SHA of the app schema represented by the snapshot) and `postgresMajor` (the integer PostgreSQL server major verified for deployment).

To start the review, point `BASELINE_DATABASE_URL` at that verified environment:

```bash
psql -X -At "$BASELINE_DATABASE_URL" -c 'SHOW server_version_num'
pg_dump --schema-only --no-owner --no-privileges --schema=public "$BASELINE_DATABASE_URL" > /tmp/verseau2-public-schema.sql
```

Keep only the reviewed app-owned objects and their required dependencies in `baseline/schema.sql`. Remove any statement that recreates the already-present `public` schema.

Keep the snapshot fixed once migrations begin. The schema must be the state **before** the target's first checked-in migration, because the command replays all target migrations on top of it. To verify the first snapshot, use the bootstrap revision as both the working `HEAD` and `--base`; a matching snapshot gives `No migration needed.` Do not substitute an empty database or a feature database already updated by `DDL_SYNC`.

## Local acceptance tests

```bash
pnpm test:migration
```

The suite creates synthetic Git histories and uses disposable PostgreSQL 16. It needs no deployment credentials or real baseline.
