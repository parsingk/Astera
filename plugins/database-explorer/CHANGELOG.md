# Changelog

## 0.2.0

Results open as tabs. In the sidebar the plugin now shows only what you pick from: the connections, the schema with the
picked table's columns, and at the bottom what agents did. A double-click on a table or view, or the button beside its
name, opens its first 100 rows in a tab of its own, so tables can be looked at side by side; opening one again goes back
to its tab. "New query" opens an empty statement in a tab, and "Open the SELECT in a new query" one with the statement
in it. The structure's export and the import of a `.sql` file, a Redis's keys, and a write an agent asks for each have
their own tab too, so a transaction is committed or rolled back where it was run. A tab keeps its statement over a
restart and runs nothing until you load it. The whole panel side by side is still there: the command "Open Database
Explorer", or the button on the sidebar's title row. Statements run in several views at once no longer drop each other
from the history. On an Astera older than 1.5.12 the panel is drawn as before.

A table's structure opens in a tab where you change it, on MySQL and PostgreSQL: columns with their type, key, flags and
default, indexes, foreign keys, the table's name, comment and character set; a new table; dropping one; and a MySQL
database's character set. Apply shows every statement, with what is lost or may fail, and runs nothing until you approve
it. PostgreSQL changes everything or nothing; MySQL commits each statement, and the tab says how far it got. A production
connection and the server's own schemas are only looked at. Needs an Astera that opens tabs (1.5.12).

## 0.1.2

Save keeps the typed password with the profile, closes the form and picks the connection; Connect is a separate press,
and a connected profile saved after an edit reconnects at once. Connect closes the form if it is open on that connection,
loads the schema and opens the profile's database (for PostgreSQL the `public` schema) when the server lists it. A table's or
view's first 100 rows open by double-click or from "Show the first 100 rows" in its menu, and always run as a read,
whatever the mode. "Insert the SELECT" only puts the statement in the statement box. The "Save password" button is gone, and
"Forget password" shows only when a password is saved. Connecting opens the schema list, also in the narrow sidebar view
where it starts folded. A read of a table's rows while your own transaction is open says that changes not yet committed
are not in the result.

## 0.1.1

The rail button shows a database icon instead of the puzzle, on an Astera that draws plugin rail icons; an older one keeps the puzzle.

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

The panel draws from Astera's theme, in every theme (Astera 1.5.7's theme variables): the connection is a list atop the
left sidebar with new, edit and delete on its title row, the schema one list under it, and the statement and the result
beside them; the form's kind and TLS and every other choice are the app's own lists, not the system's. Picked rows copy
as tab-separated text, CSV, JSON or INSERT statements; a result now keeps binary values as hex for that (a page carries
the hex of short ones), and marks a value it could not keep whole so a copy never takes part of one. A copy loads the
rest of its values paced under Astera's call limit, and stops if you move to another page or run again meanwhile;
columns of the same name keep a key each in JSON (`id`, `id_2`). A cut cell opens whole from its … button, and a value
kept cut says that only its start is shown.

Export and import the structure. Export writes a MySQL database's or a PostgreSQL schema's structure, whole or chosen
tables, as a `.sql` file `mysql` or `psql` runs as it is: MySQL from `SHOW CREATE` without `AUTO_INCREMENT` or
`DEFINER`, PostgreSQL assembled from the catalog; what cannot be exported is named in its header. Import runs a `.sql`
file of schema statements into the database you choose, in write mode and never on production, after one approval that
shows the tables it drops with their rows, what it skips (grants, ownership, the source server's settings) and what it
refuses (data, users, anything not a schema statement). PostgreSQL rolls back on a failure; MySQL stops there and gives
the rest back as a file. The import goes on without its panel, and its record survives the plugin stopping.

Agent tools (Astera 1.5.7): agents in a project read the connections you allow for them (Allow AI agents in a
connection's form, never for production) with seven tools, `connections`, `schema`, `query`, `explain`, `write`,
`keys` and `value`: reads in read mode with stricter refusals for agents, 200 rows, values cut at 1,000 characters and
40,000 in all, secret-looking columns masked and named. A write waits on a card in the panel until you run it in a
transaction you commit or roll back, or decline it, and the agent hears how it ended. Agent activity, under the
connection list, shows what agents asked in the project.
