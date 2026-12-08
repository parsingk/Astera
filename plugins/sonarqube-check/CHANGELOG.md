# Changelog

## 0.1.0

The first version. A completion check that passes a Task when SonarQube's quality gate passes for the analysis of the
Task's commit: it finds the project from `sonar-project.properties` (or its Project key setting), waits for the
analysis of that commit (15 seconds, then longer, for up to 30 minutes), and answers from its quality gate, each
failed condition a finding. Branch analyses on Developer edition and above; the main branch on Community edition,
with a note while it waits when the Task's folder is on another branch.
Read-only, and the token never appears in an answer. Needs Astera 1.5.7 or newer. Checked on 2026-12-05 against a
SonarQube Community Build 26.12 in a local container (see the README).
