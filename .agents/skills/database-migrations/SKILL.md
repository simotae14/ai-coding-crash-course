---
name: database-migrations
description: Schema change workflow — schema.ts edit, drizzle migration, seed.ts update, reseed. Use for any database change.
---

# Database Migrations

The database is **disposable**: `data.db` is gitignored and holds only seed data, so migrate, throw the file away, reseed.

`scripts/seed.ts` defines the starting data and recreates the whole database on each run, so it is part of every schema change, never a follow-up.

## Steps

1. **Edit the schema** — `app/db/schema.ts`.

2. **Generate the migration** — `npm run db:generate`. It writes a new numbered SQL file into `drizzle/`. Read it and confirm it says what you intended.

3. **Update `scripts/seed.ts`** for every table you touched:
   - **New table** — add a `DROP TABLE IF EXISTS` line to the drop block at the top of `seed()`, above the tables it has foreign keys into (children drop first), and insert rows for it.
   - **New non-nullable column** — give it a value in every `.values({ ... })` call for that table.
   - **Renamed or removed column** — rename or remove it at every insert site for that table.
   - **New enum** — import it from `../app/db/schema` and use its members at the insert sites, as `UserRole` and `CourseStatus` are.

4. **Reseed** — `npm run db:seed`. It drops every table, replays `drizzle/`, reinserts, and prints row counts.

5. **Typecheck** — `npm run typecheck`.

Done when every table changed in step 1 is accounted for in step 3, `npm run db:seed` prints its summary, and the typecheck passes.

## Seed fails to start

A half-applied migration can leave `data.db` in a state the seed cannot drop its way out of. Rebuild it from `drizzle/` and `scripts/seed.ts`:

```bash
rm -f data.db data.db-shm data.db-wal
npm run db:seed
```

## `npm run db:migrate`

Applies pending migrations to the existing `data.db`, keeping its rows. The seed already migrates, so the steps never need it; use it to watch a migration land on existing data.
