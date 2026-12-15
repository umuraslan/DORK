# Dork

**D**ocument **O**rganizer & **R**eading **K**it: a free, open-source desktop app for reading, annotating and editing PDFs.

Dork is a lightweight alternative to the big commercial PDF editors. It is built with [Electron](https://www.electronjs.org/), [PDF.js](https://mozilla.github.io/pdf.js/) (the PDF engine inside Firefox) and [pdf-lib](https://pdf-lib.js.org/). It runs on Windows and Linux, and in the browser as well.

![Dork editing a PDF](docs/screenshot.png)

> **Version 0.1.** This is an early release. Everything below works and has been tested, but keep a copy of important PDFs before you edit them.

## Features

### Read
- Open several PDFs at once, each in its own tab.
- Scrolling modes: continuous, horizontal, wrapped and single page. Two-page spreads and rotation.
- Zoom: fit width, fit page, actual size, any percentage, and Ctrl+mouse wheel zoom toward the cursor.
- Navigate with page thumbnails, bookmarks (outline), links and page labels. Dork remembers the last page you read in each file.
- Search with a match count, match case, whole words and highlight all.
- Presentation mode (F5), printing, document properties, password-protected PDFs, drag and drop, and recent files.

### Annotate
- Highlight text (hold Shift to highlight freehand), draw with a pen, add text boxes and images.
- Change or delete existing annotations. Undo and redo.
- Fill in PDF forms.

### Edit (press **Edit** or **E**)
- **Edit text:** click any line and retype it. Dork matches the font, size and color. When you save, the old text is removed from the file, so search and copy see only the new text.
- **Add:** text, images (PNG or JPEG), signatures (drawn or typed; recent ones are remembered), rectangles, ellipses, lines and arrows.
- **White-out:** cover part of a page with the page color.
- **Crop:** crop one page or all pages.
- **Organize pages:** drag pages to reorder them. Rotate, delete and duplicate pages, insert blank pages or another PDF, and save selected pages as a new PDF.
- **Watermark, headers and footers,** and page numbers such as `Page {n} / {total}`.
- Objects you add can be moved and resized until you save. Edit mode has its own undo and redo.

### Make it yours
- Themes: system, dark, light, midnight and paper. Nine accent colors.
- Page looks: normal, night (inverted), sepia and high contrast.
- Choose the default zoom, scrolling and page layout.

Press **F1** in the app to see every keyboard shortcut.

## Installation

You need **[Node.js](https://nodejs.org/) 20 or newer** (which includes npm) and **[Git](https://git-scm.com/)**.

```bash
git clone https://github.com/<your-username>/dork.git
cd dork
npm install
```

### Run it

```bash
npm start                  # open the desktop app
npm start -- path/to/file.pdf
npm run start:wsl          # under WSL, if Electron complains about the sandbox
npm run web                # browser version at http://localhost:5173
```

### Install on Windows (from WSL)

On Windows with WSL, one command builds Dork and installs it for your user (no admin rights needed):

```bash
npm run install:windows    # build and install, or update after you change the code
npm run default:windows    # opens Settings so you can make Dork your default PDF app
npm run uninstall:windows  # remove Dork and everything it added
```

This does four things:
- copies the app to `%LOCALAPPDATA%\Programs\Dork`;
- adds shortcuts to the Desktop and the Start menu;
- adds Dork to **Open with** for `.pdf` files;
- registers Dork under *Settings → Apps → Default apps*.

Windows doesn't let programs set the default PDF app themselves. `default:windows` opens the right page in Settings; click **Set default** there.

The Windows app uses the normal Windows file dialogs, so it can open files from every drive and folder.

### Build packages

```bash
npm run dist:win     # unpacked Windows app in dist/win-unpacked
npm run dist:linux   # AppImage and .deb in dist/
```

## Usage tips

- **Saving.** Ctrl+S writes straight back to the same file; Ctrl+Shift+S saves a copy.
  - If another program (for example Acrobat, Edge, or OneDrive while it syncs) has the file locked, Dork names that program and offers Retry or Save As, so nothing is lost.
  - Save problems are logged to `%APPDATA%\Dork\dork.log` on Windows, or `~/.config/Dork/dork.log` on Linux.
- **Edit mode.** Your edits stay as movable objects until you save; saving writes them into the pages.
  - Page operations, crop, watermark and header/footer apply to the open document straight away (undo with Ctrl+Z) and reach the file on the next save.
- **Fonts.** Edited and added text uses the closest of Arial, Times New Roman, Courier New, Calibri, Verdana and Georgia. Dork embeds only the characters it needs from your system fonts, so non-English letters (ğ, ş, İ, é, ß, …) work.

## Known limitations (v0.1)

- **Line by line:** text is edited one line at a time. A longer replacement does not reflow the paragraph.
- **Fonts:** the PDF's original font is replaced by the closest standard one, as described above.
- **Hidden old text:** text stored in embedded objects (rare) is covered rather than removed.
- **White-out is not redaction:** it hides content visually, but the content underneath is still in the file. Don't use it to remove sensitive information.
- **macOS:** builds have not been tested.

## Project layout

```
main.js                Electron main process: window, menus, file access, safe saving
preload.js             the small API the page may use
server.js              static server for the browser version
scripts/
  install-windows.sh   build and install on Windows from WSL
src/
  index.html           UI layout and icons
  styles.css           themes and styling
  app.js               controller: tabs, toolbar, search, printing, settings, shortcuts
  doc-tab.js           one open document (PDF.js viewer, tools, zoom)
  sidebar.js           thumbnails, bookmarks, annotation list
  edit-mode.js         edit mode: overlay objects, text editing, tools, properties bar
  organize.js          page grid: reorder, rotate, delete, insert, extract
  signature.js         signature pad
  pdf-edit.js          writes edits into the PDF with pdf-lib
  pdf-text-remove.js   removes the original text of edited lines from the page
  settings.js          preferences, recent files, last-page memory
  platform.js          one API for the desktop and browser versions
  pdfjs.js             loads PDF.js
```

## Customizing

- **Themes:** theme variables are at the top of `src/styles.css`. To add a theme, add a `[data-theme="yours"]` block and an option in the Preferences dialog.
- **Accent colors:** `ACCENTS` in `src/settings.js`. **Annotation colors:** `SWATCHES` in `src/app.js`.
- **Keyboard shortcuts:** `bindKeyboard()` in `src/app.js`. The menu labels are in `main.js`.

## Contributing

Issues and pull requests are welcome. Please describe how to reproduce a bug, and attach a sample PDF if you can share one.

## License

Dork is released under the [MIT License](LICENSE).

It builds on these open-source projects, each under its own license:
- [PDF.js](https://github.com/mozilla/pdf.js) (Apache-2.0)
- [pdf-lib](https://github.com/Hopding/pdf-lib) and [@pdf-lib/fontkit](https://github.com/Hopding/fontkit) (MIT)
- [Electron](https://github.com/electron/electron) (MIT)
