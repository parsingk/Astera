# Changelog

## 0.1.0

The first version. MySQL, PostgreSQL and Redis from your own connection profiles, kept per project, the password kept
by Astera's secret store for the plugin and never sent back. TLS verified (chain and host name) off this computer and
never turned off, with a CA file of your own. The schema, one statement a run in a read-only transaction rolled back
after (MySQL's read mode sends only a statement that reads), Explain and Explain analyze, results of up to 5,000 rows
in pages with a whole value on request, time limits and Cancel on the server. Write mode, never on a production
profile: each statement approved and run in a transaction you commit or roll back, rolled back by itself after 2
minutes, when its panel closes and when the plugin stops; a MySQL statement that commits by itself is said to before
approval. Redis by `SCAN`, values by type within limits, never a write. Save for agent: a Markdown file of a table, the
last plan and up to 50 rows, secret-looking values masked, shown before it is written. Trusted code: it connects from
this computer with the passwords you give it. Carries its drivers (`mysql2`, `pg`, `@redis/client`), their licenses in
`THIRD_PARTY_NOTICES.txt`. Needs Astera 1.5.7 or newer. Checked on 2026-12-05 against MySQL 8.4.13, PostgreSQL 17.12
and Redis 7.4.12 (see the README).
