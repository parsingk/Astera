# Mermaid Editor

An official Astera plugin: edit [Mermaid](https://mermaid.js.org) diagrams in your project's `.mmd`, `.mermaid` and
Markdown files, with the drawing beside the source as you type, and export a diagram as an SVG file.

## What it does

- Opens a `.mmd` or `.mermaid` file (one diagram) or a Markdown file (each ```` ```mermaid ```` block, one at a time,
  picked by its number and line). Open it from the panel's **Open** button, or choose **Open in Mermaid** on a file in
  the file tree. **Open** in the sidebar opens each file in a tab of its own; on an Astera older than 1.5.12 the editor is
  in the sidebar itself.
- Draws the diagram 300 ms after you stop typing. A diagram Mermaid cannot read says so, with the line of the file it
  stopped at; the last drawing stays, dimmed, until the source reads again.
- **Save** writes the file through Astera, only if it has not changed since the panel read it and has no unsaved changes
  in Astera's editor; otherwise it says why and offers **Reload**. Saving a Markdown block changes that block and no
  other byte of the file, in the file's own line ends. **Undo save** writes back the text the save replaced, with the
  same check.
- Keeps unsaved changes as a draft about a second after you stop typing, so they survive the panel closing (turning the
  plugin off, updating or removing it closes its panels). Opening the file again offers the draft back. Astera gives a
  plugin a file's name, not its path, so a draft made on another version of a file of the same name is offered too,
  and says so. When a save is refused and you reload, your edit is offered back even if it could not be kept as a draft.
- Zooms from 50% to 400%, or fits the drawing to the panel.
- Copying the source is the source box's own: select and press Ctrl+C.
- **Export SVG** writes the drawing to a new `.svg` file you name in the project, as drawn (in the colours of
  Astera's theme at the time, on the panel's background), with no script, event handler or link out of the drawing.
- Follows Astera's theme: the panel and the diagram take its colours, and draw again when you pick another theme. Every
  kind of diagram is coloured for the theme's ground, light or dark: pie slices, timeline and mindmap sections and git
  branches from the accent and the state colours, readable ER rows, notes, Gantt tasks and bands.
- Shows the file's revision (the first characters of its SHA-256), the one a save checks against.
- Speaks English, Korean, Japanese and Spanish, following Astera's language.

## What it does not do

- It does not edit a selection in Astera's editor: a Markdown file's diagrams are its ```` ```mermaid ```` blocks.
- It does not reach the network, run any program, or read a file you did not open in it.
- It draws only what Mermaid 12.3.0 draws.

## What it asks for, and why

| Permission | Why |
|---|---|
| `panels.register` | its panel, as a tab and in the sidebar |
| `commands.register` | the command "Open Mermaid editor" |
| `files.read` | to read the file you pick or open in the panel |
| `files.write` | to write it on **Save** and **Undo save**, and to write a new file on **Export SVG**; each is a click of yours |

## Trust level

Restricted UI: the plugin is a web page in Astera's sandbox. It starts no program and has no Node or network; it
reaches files only through Astera, which asks you which file and checks each save. Its page may not run inline script
or load anything from outside itself.

## Limits

- A diagram over 50,000 characters, or with more than 500 edges, is not drawn. A Mermaid drawing cannot be stopped once
  it starts, so these limits are what keeps a huge diagram from freezing the panel; there is no time limit.
- A draft is kept only up to 60,000 characters (as stored): save a longer diagram to keep it. The 20 newest drafts are
  kept.
- Files must be UTF-8 text, up to the 5 MiB Astera reads for a panel.
- A source line that would end its Markdown code block (```` ``` ````) is not saved, since it would cut the block. In a
  code block indented inside a list item, a line indented less than the block is not saved either, since it would end
  the list item.
- **Export SVG** always makes a new file and never overwrites one: give a name that is not taken.

## Data it keeps

Unsaved drafts, in the panel's own storage in this Astera profile. A draft goes when you save or discard it. Removing
the plugin keeps its drafts, as Astera keeps every plugin's data for an install from the same place; removing it with
its data (Settings › Plugins, or `astera plugins remove --id @astera-app/mermaid-editor --delete-data`) deletes them.

## What was verified, and against what

- The panel's logic (finding and writing back diagrams, the preview's limits, the SVG cleaner, saving, drafts, its text
  in four languages) is tested in Node with the app's own test suite (`test/`).
- What only a browser shows was checked by hand on 2026-12-04 in a development build of Astera (1.5.6 with this
  plugin's Astera changes), installed from its package as a person installs it: the panel as a tab and in the sidebar,
  in Korean and English; opening from the panel and from the file tree; drawing, a syntax error's line, zoom and fit;
  saving one Markdown block (only that block changed, CRLF kept), Undo save (the file's SHA-256 back to the original),
  a save refused because the file changed outside or had unsaved changes in the editor, with Reload; drafts across
  turning the plugin off and on and across an update; the size and edge limits; a malicious diagram (`<img onerror>`
  and `<script>` labels, a click action, a `javascript:` link) drawn and exported with no script, event handler or link
  out, and no blocked-content report; Export's extra click after a slow file dialog; a file that is not UTF-8; copying
  with Ctrl+C; and removal.

## Third-party code

Mermaid 12.3.0 (MIT), copied as its prebuilt file. `ui/vendor/THIRD_PARTY_NOTICES.txt` holds, for Mermaid and each of
the 82 packages that file carries, its license text, its NOTICE file when it has one, and where its source is. Most are
MIT, ISC, BSD-3-Clause or Apache-2.0. Two are dual-licensed and used under one of their licenses: elkjs (Mermaid's ELK
layout) under EPL-2.0, of EPL-2.0 or GPL-3.0-or-later, whose source is available under EPL-2.0 at
https://github.com/kieler/elkjs; and DOMPurify under Apache-2.0, of MPL-2.0 or Apache-2.0. This plugin's own code is
Apache-2.0.

## License

Apache-2.0
