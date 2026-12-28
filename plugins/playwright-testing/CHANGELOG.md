# Changelog

## 0.2.0

The result of the test picked in the sidebar shows in a tab, with its error, attempts, screenshots and trace in the
window's full width. It is one tab: the next test picked takes it over, and a run's end shows the same test's new result
there. The tab stays over a restart and shows the result it had. The sidebar keeps the folder, the tests, the runs and the
output. The whole panel side by side is still there: the command "Open Playwright Testing", or the button on the sidebar's
title row. On an Astera older than 1.5.12 the panel is drawn as before.

## 0.1.1

The rail button shows a flask icon instead of the puzzle, on an Astera that draws plugin rail icons; an older one keeps the puzzle.

## 0.1.0

The first version. A panel onto the open project's own Playwright tests: the tests as a tree of files, groups and
tests with a search and a status filter; Run all, Run failed, and a file, a group or a test run alone, in one project
when the config has several; each test's error with its place in the project, every attempt, its screenshots and its
trace in Playwright's own viewer. Every run is recorded with its commit and whether the folder had uncommitted changes,
in a folder of the plugin's own outside the project (the newest ten kept), and goes on when the panel closes. Listing
and running ask once per folder first, since they run the project's code; a base address outside this computer and
its local network is asked about before a run; Chromium is installed for Playwright only after you approve what
Playwright says it would download. Trusted code: it runs the project's own Playwright with the `node` on your PATH, as
you. Needs Astera 1.5.7 or newer and Playwright 1.44 or newer. Checked on 2026-12-06 against Playwright 1.65.2 (see
the README), and the README shows the run configuration that puts the same tests in the Tests tab and a Task's checks.
