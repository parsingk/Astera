# Changelog

## 0.1.0

The first version. A panel onto this computer's Docker: the context and its endpoint, containers grouped by Compose
project with a state filter and search, inspect with secrets masked, logs with Follow, stats, images, and the open
project's Compose files and Docker's Compose projects. Start, Stop and Restart a container, and Compose Up and Down,
each after you approve the exact command, pinned to the context you saw and refused when it changed; a context on
another computer is asked about twice. Nothing is removed but by Compose Down, which keeps volumes. Trusted code: it
runs the `docker` command as you. Needs Astera 1.5.7 or newer. Checked on 2026-12-05 against Docker Desktop 4.38.0
(see the README).
