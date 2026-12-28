# Changelog

## 0.2.0

A container picked in the sidebar opens in a tab of its own, with its Inspect, Logs and Stats filling the window; picking it
again goes back to its tab, and several can be open side by side. The tab keeps its container by name, so one made again by
Compose is found, and keeps which of the three it showed over a restart. It shows nothing when docker uses another context
than the one the tab was opened in, and says so. The sidebar keeps the lists and the actions. The whole panel side by side
is still there: the command "Open Docker Explorer", or the button on the sidebar's title row. On an Astera older than
1.5.12 the panel is drawn as before.

## 0.1.1

The rail button shows a container icon instead of the puzzle, on an Astera that draws plugin rail icons; an older one keeps the puzzle.

## 0.1.0

The first version. A panel onto this computer's Docker: the context and its endpoint, containers grouped by Compose
project with a state filter and search, inspect with secrets masked, logs with Follow, stats, images, and the open
project's Compose files and Docker's Compose projects. Start, Stop and Restart a container, and Compose Up and Down,
each after you approve the exact command, pinned to the context you saw and refused when it changed; a context on
another computer is asked about twice. An approved action runs to its end even if the panel closes, and Cancel stops
it. Nothing is removed but by Compose Down, which keeps volumes, and by Compose Up recreating a container whose
configuration or image changed, as Compose does. Trusted code: it
runs the `docker` command as you. Needs Astera 1.5.7 or newer. Checked on 2026-12-05 against Docker Desktop 4.38.0
(see the README).

The panel draws from Astera's theme, in every theme (Astera 1.5.7's theme variables): the context, address and versions on one bar
with Refresh as an icon, underline tabs with counts (all three filled on each refresh), the state filter as the app's own
list, containers grouped by Compose project with a state dot and start, stop and restart as named icons, Follow and Clear
beside the logs' tabs, and a spinner while an approved command runs. Tabs move with the arrow keys, Home and End.

Agent tools (Astera 1.5.7): agents read a Docker context you allow for them (its switch under the context bar, kept with
its endpoint and ended when that changes) with `containers`, `images`, `inspect` (masked) and `logs` (200 lines unless
they ask for up to 500). `action` waits on a card in the panel until you run the start, stop, restart, Compose up or
down, or decline it, and the agent hears how it ended. Agent activity, below the tabs, shows what agents asked in the
project.
