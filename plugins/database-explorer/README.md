# Database Explorer

An official Astera plugin: browse MySQL, PostgreSQL and Redis from your own connection profiles, run a statement in a
read-only transaction, see and change a table's structure without writing the `ALTER TABLE`, run the writes you approve
in a transaction you commit or roll back, and save a masked summary of a table, a plan and some rows for an agent.

## What it does

- **Connections**: profiles of your own (name, kind, host, port, database, user, TLS, and "production"), kept per
  project, so one project's connections never show in another's. You pick one from the list atop the left sidebar;
  new, edit and delete sit on that section's title row. Save keeps the profile and the password typed with it, closes
  the form and picks the connection; Connect connects (a connected profile you edit and save reconnects at once). The
  password is kept by Astera's secret store for the plugin (see Profiles and passwords).
- **Schema**: one list in the left sidebar: for MySQL the databases, for PostgreSQL the connected database's schemas;
  connecting loads that list and opens the profile's database (for PostgreSQL the `public` schema) when it is listed;
  under the one you open, its tables and views; under the list, the picked table's columns (type, null) and indexes. A click
  on a table or view shows its columns and indexes; a double-click, or the button beside its name, reads its first 100
  rows (`SELECT * … LIMIT 100`, as a read whatever the mode); its menu has "Show the first 100 rows", the SELECT alone
  and Export.
- **Structure editor** (see that section): a MySQL or PostgreSQL table's columns, indexes and foreign keys in a tab,
  changed in place, with every statement shown before it runs; also a new table, dropping one, and a MySQL database's
  character set.
- **Tabs**: from the sidebar each table's rows open in a tab of their own, and so do its structure, a new query, an
  export, an import, a Redis's keys and an agent's write (see Where things open).
- **Statements**: one statement a run, in read mode by default (see Read mode). Run, Explain, Explain analyze, a time
  limit of 1 to 300 seconds (30 by default), Cancel while it runs, and the last 50 statements of each connection.
- **Results**: up to 5,000 rows, in pages; a cell longer than 1,000 characters is cut in the grid, and its … button shows
  the whole value (up to 1 MiB; a longer value shows its first 1 MiB and says so).
- **Copy rows**: pick rows with their checkboxes or a click (Shift for a range, Ctrl for one more, Ctrl+A for the page)
  and copy them with Copy or Ctrl+C, as tab-separated text that pastes into a spreadsheet, CSV, JSON or INSERT
  statements for the table picked in the schema (paste those into another connection's statement box and run them in
  write mode). A value cut in the grid is copied whole; a value longer than the 1 MiB the plugin keeps is never copied
  in part (the copy says which rows hold one), and binary values copy as hex. Columns of the same name each keep a key
  in JSON (`id`, `id_2`). Whole values load paced under Astera's call limit; moving to another page or running again
  meanwhile stops the copy, and it says so. When loading whole values takes longer than Astera's 5 seconds after your
  click, Copy asks for one more press.
- **Write mode** (see Write mode): each statement approved, run in a transaction you commit or roll back.
- **Redis**: keys by `SCAN` with a pattern and a count, each with its type and its time to live; a key's value by its type.
- **Save for agent**: a Markdown file in the project with the table you picked, the last plan and up to 50 rows of the
  result, secret-looking values masked; you see the whole file before it is written.
- **Agent tools** (see that section): agents in a project read the connections you allow for them, and ask for writes
  you run on a card in the panel; the panel lists what they asked.
- **Export and import the structure** (see that section): a MySQL database's or a PostgreSQL schema's structure, whole
  or the tables you choose, as a `.sql` file that `mysql` or `psql` runs as it is; and a `.sql` file of schema
  statements run into a database after one approval of the whole file, in write mode.
- Opens in the sidebar, and whole as a tab (the command "Open Database Explorer", or the button on the sidebar's title
  row).
- Speaks English, Korean, Japanese and Spanish, following Astera's language.

## Where things open

The sidebar is where you pick; what you pick opens as a tab of the window, wide enough to read (an Astera older than
1.5.12 draws all of it in the sidebar instead).

| In the sidebar | Opens |
|---|---|
| a double-click on a table or view, the button beside its name, or "Show the first 100 rows" | a tab of that table with its first 100 rows; one already open comes forward as you left it |
| **Edit the structure** (the button with sliders beside a table's name, the one over its columns, or its menu) | a tab of that table's structure |
| **New table** (the + beside an open database's name, or its menu) | a tab where you make one |
| **Database settings**, in a MySQL database's menu | a tab with its character set and collation |
| **New query**, or "Open the SELECT in a new query" in a table's menu | a tab with a statement box |
| Export | a tab of that database's export |
| Import (not on a production connection) | a tab that picks the `.sql` file and asks before running it |
| **Browse keys**, on a Redis connection | a tab with its keys |
| **Review in a tab**, on an agent's write | a tab where you run or decline it |

A tab has its own mode, time limit and result, and a write's Commit and Roll back are in the tab that ran it: closing the
tab rolls an open transaction back within 30 seconds. A tab keeps the statement in its box (up to about 15 KiB) over a restart of Astera,
where it comes back unloaded: nothing is read until you load it, and a statement you wrote waits for Run. A structure
tab keeps the changes you have not applied in the same way.

## What it does not do

- No SSH tunnel, no proxy, and no database but MySQL, PostgreSQL and Redis.
- No Redis write of any kind, no `FLUSHALL` or `FLUSHDB`, no `KEYS`: it sends only `SCAN`, `TYPE`, `PTTL`, `STRLEN`,
  `GETRANGE`, `HSCAN`, `SSCAN`, `ZRANGE`, `LRANGE` and `XRANGE`, and `PING` to check a connection.
- No editing in the grid, and no import or export of data: only the structure exports and imports (no rows, no users,
  roles or grants).
- In the structure editor: no moving an existing column, no turning one into a generated column, no checks, triggers,
  partitions or views, no change of a table's engine, no creating or dropping a database, and no MariaDB.
- No copy of more than this page's rows at once, nor of more than the clipboard takes in one call (10 MiB).
- It never claims a statement is safe from its text. In MySQL's read mode it refuses statements by their first word
  (see Read mode), which only ever keeps a statement from being sent.

## Trust level

Database Explorer is **trusted code**: it has a host program, which connects to your databases from this computer with
the passwords you give it. Astera says so when you install it, and the panel says so at the top. The permissions below
are what the plugin asks Astera for, not a limit on what its host program could do.

It carries its database drivers in its own folder, and their licenses in `THIRD_PARTY_NOTICES.txt`: `mysql2` 3.24.6,
`pg` 8.23.1 and `@redis/client` 6.3.1 (MIT), with the 22 packages they need (MIT, ISC and Apache-2.0). Each driver is
loaded the first time a connection of its kind opens.

## What it asks for, and why

| Permission | Why |
|---|---|
| `panels.register` | its panel |
| `commands.register` | the command "Open Database Explorer" |
| `workspace.read` | the open project, to keep each project's connections apart |
| `files.read` | to read the CA certificate file you pick |
| `files.write` | to write the file Save for agent makes, where you choose |

It asks for no network permission: its host program makes the connections. It declares one capability, `agent-tool`:
Astera lists its tools to agents (see Agent tools). It needs Astera 1.5.7 or newer.

## Profiles and passwords

- A profile is kept in the panel's storage for the open project. It never holds the password. A project's profiles share
  one entry of at most 64 KiB, so a CA file is at most 16 KiB; the panel says when the store refuses a change. The
  sidebar and a tab read the profiles again when you click into them, and a change is written into the list kept then.
- The password is typed in the form and saved by Save; an empty field on an edit keeps the saved one, and Forget
  password shows when one is saved.
- The password goes from the panel to the host program once, which keeps it in the plugin's secret store (Astera's,
  files only you can read) under the profile's id. It is never sent back to the panel, logged, or written to a file, and
  the field is emptied after it is saved. A driver's error that repeats it has it replaced with `••••` before you see it.
- Deleting a profile deletes its password. Removing the plugin deletes every password it kept.

## TLS

- For a host that is not this computer, TLS is on and verified by default: the certificate's chain and the host name.
  For this computer (`localhost`, `127.x.x.x`, `::1`) it is off by default. You can pick a CA certificate (a `.pem`,
  `.crt` or `.cer` file inside the open project; Astera's file picker shows the project's files).
- Verification is never turned off: the choice is "Verify the certificate" or "No TLS". A server that does not offer
  TLS is refused, never reached without it.
- The MySQL driver checks a certificate against the server's name only, so a MySQL profile with TLS verified needs the server's
  name rather than an IP address; the form says so. MySQL's own auto-generated certificate names no host, so a server
  using it is refused with TLS verified: give the server a certificate that names it, or use No TLS on a network you
  trust.

## Read mode

Each run is one statement (a second one is refused by the driver: `multipleStatements` off for MySQL, the extended
protocol for PostgreSQL), run inside a read-only transaction (`START TRANSACTION READ ONLY`, `BEGIN READ ONLY`) that is
rolled back after.

- What it stops: the server refuses a write to a table inside a read-only transaction.
- What it does not stop: functions with side effects, `SELECT … FOR UPDATE` taking locks, `pg_terminate_backend`, and
  writes to the server's own files (`SELECT … INTO OUTFILE`, PostgreSQL's `COPY … TO` a file or a program,
  `lo_export`) still run. A session lock a statement takes (MySQL's `GET_LOCK`, `pg_advisory_lock`) stays with its
  connection until that connection is closed (5 minutes unused, Disconnect, or the plugin stopping). Use an account that
  may only read (`GRANT SELECT`, or PostgreSQL's `pg_read_all_data`), without the `FILE` privilege.
- MySQL commits by itself before a schema change, a grant, a lock and the like, so its read-only transaction holds none
  of those. In read mode MySQL is sent only a statement that reads: one starting with `SELECT`, `WITH`, `SHOW`,
  `DESCRIBE`, `DESC`, `EXPLAIN`, `TABLE`, `VALUES` or a parenthesis, read past comments (never past a `/*! … */` or
  MariaDB's `/*M! … */` comment, which the server runs). Anything else is refused before it is sent and the panel says
  to use write mode.
- **Explain** shows the plan without running the statement. **Explain analyze** runs it, in read mode's read-only
  transaction, and the panel says so.

## Write mode

- Never on a production profile: the panel offers no write mode there and the host program refuses one.
- You switch to it, and each run asks first, naming the connection, the database and the statement (Cancel has the
  focus). Approved, it runs once in a transaction left open: the panel shows the rows changed and the rows it returned
  (`RETURNING`), and you **Commit** or **Roll back**. One transaction at a time: the next write waits until you commit
  or roll back.
- An open transaction is rolled back by itself after 2 minutes, when its panel closes (within 30 seconds; 2.5 minutes for
  a panel in a hidden window, whose timers Chromium then wakes once a minute) and when the plugin stops. A Commit or Roll
  back the database does not answer within 12 seconds closes the connection, and the panel says the commit's outcome is
  unknown (a rollback is then done by the closing).
- On MySQL only a statement that changes rows (`INSERT`, `UPDATE`, `DELETE`, `REPLACE`) or reads (`SELECT`, `WITH`,
  `TABLE`, `VALUES`), read past comments, runs in a transaction that can be rolled back. Any other statement, a `CREATE`,
  `DROP`, `GRANT` or `CALL` for one, is said before approval to commit at once, and no Roll back is offered after it. A
  table that does not support transactions (MyISAM, MEMORY) keeps its change on Roll back: MySQL warns, and the panel
  says so. On PostgreSQL a statement that cannot run in a transaction fails and says so.
- A query in write mode is read through a PostgreSQL cursor too; the rows an `INSERT`, `UPDATE` or `DELETE … RETURNING`
  returns all come to the plugin before the first 5,000 are kept, so return only what you need.
- A write uses a connection of its own, closed after it, so a setting it changes (`SET`, `USE`) never reaches a later
  statement.

## Structure editor

For MySQL 5.7 or newer and PostgreSQL 12 or newer. Nothing reaches the database until you press **Apply** and then
**Run** on the card that shows every statement.

**What you can change**: a table's name, comment and, on MySQL, character set and collation; each column's name, type,
default or expression, comment, collation and flags; indexes; foreign keys. Each changed row is marked (`+` new, `•`
changed, `−` dropped) and **Revert** puts everything back.

| Flag | Means | On |
|---|---|---|
| PK | primary key | both |
| NN | `NOT NULL` | both |
| UQ | unique, by an index (PostgreSQL: a constraint) on that column alone | both |
| B | the binary collation of its character set | MySQL |
| UN | `UNSIGNED` | MySQL |
| ZF | `ZEROFILL`, which makes it unsigned too | MySQL |
| AI | `AUTO_INCREMENT` | MySQL |
| ID | identity | PostgreSQL |
| G | generated: the last field is its expression; on a new column only | both |

**Before it runs**: the plugin reads the table again when you press Apply, and once more after Run, with the table locked;
when it has changed since you opened it, it says so and runs nothing. (A MySQL account without `LOCK TABLES` is checked
without the lock.) The card names what goes with the change: the values a dropped column holds, the indexes and foreign keys
that go with it, a type that may round or cut values, the views and triggers on a MySQL table that name it, and how many
rows the table has. An approval stands for 2 minutes and runs once. Nothing is ever dropped with `CASCADE`.

**While it runs**: it waits at most 10 seconds for a lock on the table, so a busy table is not held up, and runs at most
30 minutes; **Stop** cancels it on the server. Closing the tab does not stop it.

- **PostgreSQL** runs all the statements in one transaction: when one fails, nothing has changed.
- **MySQL** commits each statement at once. Nearly every change is one `ALTER TABLE`; a foreign key made again under its
  own name takes a second one, and so does a key of a table to itself when its columns or indexes change too (it may also
  be dropped by one before), and a column that takes `NULL` and has no default written, to stay so. When one fails the tab says how many of them
  ran, and keeps what they left as changes still to be applied. The change runs in strict mode, so
  a value that does not fit the new type stops it rather than being cut; rounding (`decimal(10,4)` to `decimal(10,2)`)
  is no error to MySQL or PostgreSQL, and the card says so beforehand.

**What can only be looked at**: a table of a production connection or of the server's own schemas, and a PostgreSQL table
that is partitioned, a partition or part of an inheritance. A view does not open here. An index or a foreign key with a setting the editor does not show (a
partial or functional index, `DEFERRABLE` and the like) is listed as the server writes it, and can be dropped but not
changed, so no setting is lost without your seeing it.

Changes not applied yet stay with the tab over a restart (up to about 15 KiB; the tab says when they are more). If the
table changed meanwhile, the tab offers to put back those that still fit.

## Redis

Keys by `SCAN` (a pattern of up to 256 characters, a count of 10 to 1,000), never `KEYS`, each with its type and its
time to live. An answer holds as many keys as fit one message; **Next** goes on, inside the same `SCAN` step when it
had more, so a key added or removed meanwhile may be missed or shown twice, as `SCAN` itself allows. A key's value by
its type: a string up to 1 MiB, the first 500 fields, members or items of a hash, set, sorted set or list, the first 100
entries of a stream; a value that is not UTF-8 text is shown by its size; a key of another type (a module's) is named
and not shown. Keys and values are treated as sensitive: shown when you open a key, kept only for the result you page
through.

## Save for agent

The file holds the connection's name and kind and its database (never the host, the user or the password), the table you
picked in the schema with its columns and indexes, the last plan with its column names and its quoted values masked
(a PostgreSQL filter repeats the statement's literals), and up to 50 rows of the page shown with how many rows the whole
result had. Values in a column whose name holds `pass`, `pwd`, `secret`, `token`, `key`, `hash`, `salt`, `email` or
`phone` (any case) are `••••`; a binary value is written by its size; a cell is cut at 200 characters. Preview shows the whole
file; Save asks where in the project to write it (a second click writes it when the dialog took longer than Astera keeps
the first click).

## Agent tools

Agents in a project can call seven tools through Astera (`list_plugin_tools` and `call_plugin_tool`, or
`astera plugins call` from a session's shell), on the connections you allow for them. Connections are kept per project,
so a call that names no project is refused (from your own terminal, name one with `--project`).

- **Allow AI agents to use this connection**, in a connection's form, is off until you turn it on, and cannot be on for
  a production connection (marking a connection production turns it off). Agents then read that connection's data at
  once, and what they read goes to their model provider; the password never goes to them. Connect such a connection
  with an account that may only read. A panel opened with no project offers no switch: agents use their own project's
  connections.
- `connections` names the project's allowed connections (id, name, kind, host, port, database; no user, no password);
  `schema` reads the schema by the list's levels; `query` runs one statement that reads, in read mode, within 25
  seconds, and answers at most 200 rows, each value cut at 1,000 characters and 40,000 characters in all, with the
  columns Save for agent masks masked and named; `explain` gives a statement's plan without running it; `keys` and
  `value` read Redis as the panel does.
- An agent's statement is refused where yours would run: every statement in its text must start with a word that reads
  (`SELECT`, `WITH`, `VALUES`, `TABLE`, `SHOW`, and MySQL's `DESCRIBE`), and it may call no function that ends or signals
  backends, reloads the server, holds a lock past the transaction, reads or writes the server's files or large objects,
  or runs SQL given as text (`pg_terminate_backend`, `pg_read_file`, `lo_export`, `dblink…`, `query_to_xml`,
  `LOAD_FILE`, `GET_LOCK` and the like), nor use MySQL's `INTO OUTFILE` or `INTO DUMPFILE`. A PostgreSQL `U&"…"` name
  and a backslash just before a quote are refused too, since a server could read them differently from the plugin. The
  same words inside a string or a quoted name are not refused. This is a second line: the read-only account is the first.
  MySQL functions a server adds of its own are not known to the plugin.
- `write` asks for one statement of at most 20,000 bytes on a card in the panel: who asked (the session's name and its
  agent, or your own terminal), the connection, the database and the statement. **Run** runs it in a transaction you
  commit or roll back, as your own writes run (a MySQL statement that commits at once says so instead); **Decline**
  refuses it. The agent hears committed with the rows changed; or that nothing changed (declined, rolled back, not
  approved in time, not run); or a failure when it ran and failed or may have (an error after Run, a commit the database
  did not answer). A card not decided within 10 minutes is refused. At Run, a connection switched off, marked
  production or pointed elsewhere (host, port, database, user or TLS) since the agent asked is refused, and a write that
  does not start within about 2 minutes of Run ends as not run. Astera shows a notice and a dot on the plugin's
  sidebar icon while a request waits; a panel open in another project says how many wait there.
- **Agent activity**, at the bottom of the sidebar, lists what agents asked of the plugin in this project (Astera keeps the
  last 200 calls of 7 days): when, who, the tool, the answer's summary and how it ended.

## Export and import the structure

**Export.** The Export icon on the schema's title row, or right-clicking a database (a PostgreSQL schema) or a table in
the list, opens the export: the whole database or the tables you choose, with or without views, functions and
procedures, and triggers. The plugin builds the file from the server's own statements, reading only, and shows its
start, how many objects it holds and its size; **Copy** puts it on the clipboard and **Save as .sql…** writes it into the
project. The file is meant to be run as it is by `mysql` or `psql`, or by this plugin's import, and builds the same
structure in another database: exporting that one gives the same statements.

- MySQL: `SHOW CREATE` statements; tables without their `AUTO_INCREMENT` counter; routines, views (after the views they
  read) and triggers without their `DEFINER`, so they run for whoever imports them; routines and triggers between
  `DELIMITER ;;` lines, each made under the `sql_mode` it was made under (the session's comes back after each);
  `FOREIGN_KEY_CHECKS` off while the tables are made. No `CREATE DATABASE` or `USE`: the file builds into the database
  it is run against. Events are not exported. A routine made under `ANSI_QUOTES` or `NO_BACKSLASH_ESCAPES` is exported
  as it is, but this plugin's import refuses its file (see below): run that file with `mysql`.
  MySQL shows an account only the routines it has rights to: one it can see but not read is named as left out, and one
  it cannot see is not in the file at all, so export with an account that may read routines.
- PostgreSQL: assembled from the catalog with the server's own `pg_get_*def` functions, names qualified with the schema
  as `pg_dump` writes them: the schema (`CREATE SCHEMA IF NOT EXISTS`), enums, domains and composite types, sequences,
  tables with their columns, identity and generated columns and constraints, foreign keys after every table, indexes,
  views and materialized views (`WITH NO DATA`), functions and procedures where their dependencies put them, triggers and
  comments. The extensions the database has are listed as comments at the top for you to create first.
- Not exported, and named in the file's header when the source has any: users, roles, grants and ownership; for
  PostgreSQL also row security policies, partitioned and inherited tables, foreign tables, aggregates, range and base
  types, statistics objects, tablespaces, event triggers and publications. With chosen tables, a view goes only when every
  table it reads is chosen, and a foreign key to a table not chosen is kept for MySQL and written as a comment for
  PostgreSQL (which refuses a key to a missing table); the header names those tables.

**Import.** In write mode, or from the sidebar, and never on a production connection, the Import icon picks a `.sql` file
from the project (5 MiB at most). The plugin reads it the way `mysql` and `psql` do (quotes, comments, `$$` bodies, `DELIMITER`) and shows what
it would do before anything runs:

- where it goes: the database you choose (MySQL), or the schema names without a schema go to (PostgreSQL);
- the tables that exist there and that the file drops, with about how many rows each holds, first and in red; Run then
  says what it drops ("Drop 2 tables and run");
- how many statements of each kind run; what it skips because it belongs to the source server (`GRANT`, `REVOKE`,
  `OWNER TO`, `ALTER DEFAULT PRIVILEGES`, MySQL's GTID and binary log settings, psql's `\restrict`) or is not imported
  (MySQL events, as the export leaves them out) and how many `DEFINER` clauses it took out;
- what it refuses: statements that change data (a table made from a query copies rows, so `CREATE TABLE … AS SELECT`
  is one, unless PostgreSQL makes it `WITH NO DATA`), databases, users and roles, locks, transactions, `CONCURRENTLY`,
  settings that change how the rest of the file is read (MySQL's `ANSI_QUOTES` and `NO_BACKSLASH_ESCAPES`, PostgreSQL's
  `standard_conforming_strings` off), a `SET` whose value is an expression, an `OWNER TO` sharing an `ALTER` with other
  changes, and anything else that is not a schema statement. Nothing runs until the file has none. A MySQL file is read
  as the server it goes to reads it: an executable comment `/*!NNNNN … */` for a later version than the server's is a
  comment.

One approval runs the whole file (Cancel has the focus) on a connection of its own, closed after. PostgreSQL runs it in
one transaction and rolls back on a failure, so nothing changes. MySQL commits each statement as it runs: a failure
stops the import there, the statements before it stay, and **Copy the rest** or **Save the rest as .sql…** give the
failed statement and every one after it as a file to fix and import. The import goes on if you close the panel, and the
panel shows where it is when you open it again. Its record is kept in the system's temporary folder
(`astera-database-explorer/imports`) for 7 days or until you dismiss it, so an import cut short by the plugin stopping
still says how far it got.

## Limits

- A statement runs for its time limit (1 to 300 seconds, 30 by default) and is stopped there by the server
  (`statement_timeout`, MySQL's `max_execution_time` for a `SELECT`) and, a second later, by the plugin. A MySQL
  statement whose answer comes only at the limit, timed by itself, is said to have timed out (MySQL's `SLEEP` answers 1
  when stopped), and a write's is rolled back. **Cancel** stops it on the server (`KILL QUERY`, `pg_cancel_backend`,
  from a second connection); one cancelled before it started never runs.
- At most 5,000 rows a result (MySQL's `sql_select_limit`, a PostgreSQL cursor) and 32 MiB in all, each cell kept up to
  1 MiB. Pages hold up to 500 rows and 48,000 bytes (a row that alone would not fit has its cells cut further); the
  line above says which rows a page shows. The last 5 results of a panel, and 10 in all, are kept to page through.
  PostgreSQL dates, times and intervals are shown as the server wrote them.
- A whole value is read in pieces of up to 40,000 characters, each cut to fit one message, at most 12 a second (Astera
  lets a panel make 20 calls a second), with how far it got.
- A schema list holds as much as one message does, and says when it was cut.
- Each statement, schema read and transaction has a connection of its own, at most four a connection profile; a fifth
  waits for one. A free connection is closed after 5 minutes unused, and all of them when the plugin stops; one whose
  statement failed or was cancelled is closed rather than used again, and one its driver knows the server dropped is
  never handed out. **Connect** asks the server (a ping), with one fresh try. Opening a connection has 10 seconds; a
  schema read or a Redis read has 12.
- A statement the panel started is stopped when its panel closes (it renews its statements every 10 seconds; one not
  renewed for 30 seconds is stopped, 2.5 minutes for a hidden panel). An export is too; an approved import is not.
- An export reads the catalog for at most 120 seconds and makes a file of at most 10 MiB (what Copy and Save take). An
  import file is at most 5 MiB and 10,000 statements of up to 1,000,000 characters each; each statement runs for at most
  300 seconds and the whole import for 30 minutes.

## Which computer

The plugin connects from the computer its Astera Host runs on, to the profile's host and port only. A profile for this
computer reaches this computer's databases.

## What was verified, and against what

On 2026-12-05, on Windows, from a development build of Astera on a scratch profile, against MySQL 8.4.13, PostgreSQL
17.12 and Redis 7.4.12 in containers made for the run (each on a loopback port, with random passwords, seeded with a
20-row table holding a token and an address, a 6,000-row table, a read-only and a writer account, and Redis keys of
seven types with and without a time to live), removed after it with every other container, network and image on the
computer checked unchanged:

- the panel from the sidebar and from the command (a tab), in Korean; passwords only in the secret store (no copy in
  the panel's storage or the plugin's log);
- the schema of each, `SELECT * FROM items`, the 6,000-row table cut at 5,000 with paging, a 6,000-character cell whole;
- read mode refusing an `UPDATE`, two statements, PostgreSQL's `CREATE TABLE`, and MySQL's `CREATE TABLE` and a
  commented `DROP TABLE` (also on a production profile) before sending them;
- time limits and Cancel on both, the statement gone from the server's process list;
- Explain and Explain analyze on both;
- write mode: an `UPDATE` rolled back and committed (the row checked each time), an `UPDATE … RETURNING` showing its
  rows, MySQL's `CREATE TABLE` said to commit at once, a transaction rolled back by itself after 2 minutes, a read during
  an open transaction leaving it open and its Commit kept; no write mode on a production profile;
- TLS verified: MySQL's self-signed certificate refused, its own CA picked and its certificate then refused for naming
  no host; PostgreSQL without TLS refused rather than reached without it; a MySQL IP address with TLS verified refused in
  the form;
- a wrong password refused with the server's words and without the password;
- Redis: scan, types and times to live, each type's value within its limit, a 2 MiB string cut at 1 MiB and read whole
  with its progress;
- Save for agent: the preview and the file in the project, the token and the address masked, the plan's column names;
- closing the sidebar view stopping a running statement and rolling back an open transaction within 30 seconds;
- updating the plugin with profiles and passwords kept, and removing it with its data, every password deleted.

On 2026-12-06, the panel redrawn in Astera's theme, in the same way (containers made for the run and removed after it,
the computer's other containers, networks and images checked unchanged):

- the panel in Umbra, Quasar and Sirius, the theme switched while it was open; the connection list picked by keyboard
  (Space opens it and picks, Ctrl with a letter picks nothing) and by mouse, in the sidebar and in a tab;
- a binary column shown by its size; rows picked with a click, Shift and Ctrl+A, with no cell text selected by
  Shift+click, and copied with Copy and Ctrl+C: two rows as tab-separated text (57 characters) and as INSERT statements
  (115), exactly as worked out beforehand; 100 rows of a `BINARY(16)` column at once (3,796 characters, no call a row);
  46 rows each holding a cut value (69,187 characters), and the same rows as JSON from the format menu by keyboard;
- a row holding a value over 1 MiB refused, naming its row; a copy stopped, and said so, when the page changed while it
  loaded; a 6,000-character cell opened whole from its … button;
- the narrow sidebar view stacked from the top, the mode switch moved with the arrow keys.

On 2026-12-06, export and import of the structure, the plugin's host program against MySQL 8.4.13 and PostgreSQL 17.12
in containers made for the run and removed after it (35 checks, all passed):

- a MySQL database (tables with a generated column, a foreign key and a full-text index, a partitioned table named as
  the database, four views, one reading another, one calling a function and one reading the table named as the
  database, a function, a procedure, a trigger, an event) exported, imported into an empty database and exported
  again: the same 22 statements; the event named as left out; no `DEFINER` and no counter left;
- a PostgreSQL schema (an enum, two domains, one whose check calls a function of the schema, a composite type, a
  sequence, identity, serial and generated columns, an unlogged table, a check, a foreign key to its own table, a partial
  index, views, one with options and a check option, a materialized view and its index, functions, one a default calls
  and one returning a table's rows, a procedure, a trigger and comments) the same way into another database: the same 31
  statements; its partitioned table, partition, aggregate and policy named as left out;
- both exports run by the real clients, as someone given the file would run them (`mysql` and `psql -v ON_ERROR_STOP=1`),
  into empty databases: the copies they made export the same statements;
- `mysqldump --no-data --routines --triggers --events` imported into an empty database (164 statements, 7 `DEFINER`
  clauses taken out, its event skipped) giving the structure the export gives; imported again over it, the plan naming
  its four tables with their rows;
- `pg_dump --schema-only` of a schema imported into another database (ownership and `\restrict` skipped) giving the same
  structure; the dump of a schema with an aggregate and a policy refused for those, nothing run;
- a MySQL file failing at its second statement: the first kept, the third not run, the rest saved and, fixed, imported;
  a PostgreSQL file failing at its third: nothing left; a data statement, `CREATE USER` and `\connect` refused;
  production refused;
- an account that may run but not read routines: the routines named as left out;
- the plugin stopped while a MySQL import waited on a locked table, and started again: the import read as stopped after
  two statements, the third named as running, its rest beginning there, the fourth never run.

On 2026-12-06, agent tools, against MySQL 8.4 and PostgreSQL 17.12 in containers made for the run and removed after it
with the volumes they made (every other container, network, image and volume checked unchanged). The plugin's host
program with its real drivers, called as Astera calls a tool (21 checks, all passed): the allowed connections listed
without the production and the switched-off ones, the schema of both, a query with an email and a password hash masked,
300 rows cut at 200, a 5,000-character value cut at 1,000, a plan, six statements refused (`pg_read_file`,
`COPY … TO PROGRAM`, a `DO` block, `LOAD_FILE`, `INTO OUTFILE`, an `UPDATE`), the production and the switched-off
connections refused, and a write committed, declined, rolled back, left to its approval's end (shortened to 2 seconds
for the run only) and refused at Run after its connection was marked production. Then through a development build of
Astera on a scratch profile: the tools listed, reads from a shell, a write waiting on its card in the panel, run and
committed there, and the agent's retry answered committed with one row; the form's switch and its production state,
the notice and the sidebar dot, the card with the focus on Decline and the activity list, in Korean with Umbra and in
English with Sirius. Redis's `keys` and `value` were checked against a stand-in only.

Before that, the plugin's driver modules alone, against the same containers: a second statement refused, a write
refused by the read-only transaction, the read-only account refusing a write outside it, parameters bound, and a wrong
password said without it.

## License

Apache-2.0. See [LICENSE](LICENSE). The drivers it carries keep their own licenses, in `THIRD_PARTY_NOTICES.txt`.
