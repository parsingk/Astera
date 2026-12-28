# Changelog

## 0.2.0

**Show results** in the sidebar opens the vulnerabilities and the ignore list in a tab, in the window's full width. The
sidebar keeps Trivy, its database, the counts by severity and what they mean for a completion check. A scan or an update
started in one of them shows in the other at once. The whole panel in one is still there: the panel's command, or the button
on the sidebar's title row. On an Astera older than 1.5.12 the panel is drawn as before.

## 0.1.1

The rail button shows a shield icon instead of the puzzle, on an Astera that draws plugin rail icons; an older one keeps the puzzle.

## 0.1.0

First release (Astera 1.5.7). A completion check that scans a Task's folder with your own Trivy and fails only on the
vulnerable dependencies the Task brought, compared with a scan of its base commit; the vulnerability database is
updated only when you press Update, and a database older than your limit makes the check say it cannot tell. Trivy
0.69.4, the release compromised in March 2026, and versions below 0.77.0 are refused. Ignore entries count only
from the base commit's `.trivyignore.yaml`, with a justification and an expiry date. A panel shows Trivy, its
database, a scan of the project and the ignore entries.
