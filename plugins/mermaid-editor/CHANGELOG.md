# Changelog

## 0.3.0

The sidebar is an **Open** button, and the file picked there opens in a tab of its own, with the source and the drawing in
the window's full width; several files can be open side by side, and one open already comes forward. **Open** in a file's
tab opens another tab. The panel's own tab (the command "Open Mermaid editor", or the button on the sidebar's title row)
opens a file in place, as before. On an Astera older than 1.5.12 the sidebar draws the editor as before.

Mermaid itself, 5.5 MB, is read where a diagram is drawn, so the sidebar's button does not wait for it.

## 0.2.1

The rail button shows a diagram icon instead of the puzzle, on an Astera that draws plugin rail icons; an older one keeps the puzzle.

## 0.2.0

The panel and the diagram follow Astera's theme, in every theme (needs Astera 1.5.7's theme variables): one bar with
Open, the file and its revision, the diagram as the app's own list (no system list), Save with a dot while there are
changes, Export and the zoom as icons; the source and the preview split by one line, the preview on a dotted ground; the
diagram drawn with Mermaid's base theme in the theme's colours and drawn again when you pick another theme, every colour
a diagram kind uses given for the theme's ground (pie slices, ER rows, notes, Gantt tasks and bands, git branches,
timeline and mindmap sections, event modelling, Cynefin, architecture, radar and Wardley), so none is left in colours
made for a light page; a draft and an error as cards. The diagram list moves with the arrows, Home, End and the first
letters of an entry, and takes Space as Enter. A press while Astera's file window is still open is said in your language,
not in Astera's English.

## 0.1.0

The first version. Edit Mermaid diagrams in a project's `.mmd`, `.mermaid` and Markdown files with the drawing beside
the source, save through Astera with its conflict check and an Undo save, keep unsaved changes as drafts across a panel
close, and export a diagram as an SVG file with no script, event handler or link out. Needs Astera 1.5.7 or newer.
Checked by hand in a development build of Astera on 2026-12-04 (see the README).
