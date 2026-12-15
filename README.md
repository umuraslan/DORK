<p align="center">
  <img src="build/icon.png" width="112" alt="DORK icon: a white DNA double helix on red">
</p>

<h1 align="center">DORK</h1>

<p align="center">
  <b>D</b>ocument <b>O</b>rganizer &amp; <b>R</b>eading <b>K</b>it<br>
  A free, open-source desktop app for reading, annotating and editing PDFs.
</p>

<p align="center">
  <a href="https://github.com/umuraslan/dork/releases/latest"><b>⬇ Download for Windows</b></a> ·
  <a href="#features">Features</a> ·
  <a href="#install-from-source">Install from source</a> ·
  <a href="LICENSE">MIT License</a>
</p>

DORK is a lightweight alternative to the big commercial PDF editors. It is built with [Electron](https://www.electronjs.org/), [PDF.js](https://mozilla.github.io/pdf.js/) (the PDF engine inside Firefox) and [pdf-lib](https://pdf-lib.js.org/). It runs on Windows and Linux, and in the browser as well.

![DORK editing a PDF](docs/screenshot.png)

> **Version 0.1.** This is an early release. Everything below works and has been tested, but keep a copy of important PDFs before you edit them.

## Download and install (Windows)

You don't need WSL, Node.js or anything else: just the installer.

1. Open the [**latest release**](https://github.com/umuraslan/dork/releases/latest) and download **`DORK-Setup-0.1.0.exe`**.
2. Double-click it. DORK installs in a few seconds and opens. It:
   - installs for your user only, so no admin rights are needed;
   - adds shortcuts to the Desktop and the Start menu;
   - adds DORK to **Open with** for `.pdf` files.
3. **Optional, to make DORK your default PDF app:** go to *Settings → Apps → Default apps*, search for **DORK** and click **Set default**. Windows doesn't let apps choose this themselves.

> **"Windows protected your PC"?** The installer isn't code-signed yet (signing certificates are paid), so Windows SmartScreen may warn you the first time. Click **More info → Run anyway**.

**Updating:** run the new installer; it replaces the old version and keeps your settings.

**Uninstalling:** go to *Settings → Apps → Installed apps*, find **DORK** and click **Uninstall**.

## Features

### Read
- Open several PDFs at once, each in its own tab.
- Scrolling modes: continuous, horizontal, wrapped and single page. Two-page spreads and rotation.
- Zoom: fit width, fit page, actual size, any percentage, and Ctrl+mouse wheel zoom toward the cursor.
- Navigate with page thumbnails, bookmarks (outline), links and page labels. DORK remembers the last page you read in each file.
- Search with a match count, match case, whole words and highlight all.
- Presentation mode (F5), printing, document properties, password-protected PDFs, drag and drop, and recent files.

### Annotate
- Highlight text (hold Shift to highlight freehand), draw with a pen, add text boxes and images.
- Change or delete existing annotations. Undo and redo.
- Fill in PDF forms.

### Edit (press **Edit** or **E**)
- **Edit text:** click any line and retype it. DORK matches the font, size and color. When you save, the old text is removed from the file, so search and copy see only the new text.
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

## Install from source

For developers, or for Linux. You need **[Node.js](https://nodejs.org/) 20 or newer** (which includes npm) and **[Git](https://git-scm.com/)**.

```bash
git clone https://github.com/umuraslan/dork.git
cd dork
npm install
```

### Run without installing

```bash
npm start                  # open the desktop app
npm start -- path/to/file.pdf
npm run start:wsl          # under WSL, if Electron complains about the sandbox
npm run web                # browser version at http://localhost:5173
```

### Build and install on Windows

These commands work in a normal Windows terminal (PowerShell or Command Prompt) and in WSL:

```bash
npm run install:windows    # build the installer and install DORK (also updates it)
npm run default:windows    # open Settings so you can make DORK your default PDF app
npm run uninstall:windows  # remove DORK
```

`install:windows` builds `dist\DORK-Setup-<version>.exe` and runs it silently. The result is the same as with the downloaded installer: Desktop and Start menu shortcuts, **Open with**, and an entry under *Installed apps*. If DORK is open, the command first asks it to close, so you get a chance to save your work.

### Build packages

```bash
npm run dist:win     # Windows installer: dist/DORK-Setup-<version>.exe
npm run dist:linux   # Linux: AppImage and .deb in dist/
```

`dist:win` works on Windows, WSL and Linux. Linux and WSL don't need wine: the uninstaller is extracted from the installer directly (see `scripts/wine/wine`). To set the program icon in `DORK.exe`, the build needs Windows or WSL, or wine on plain Linux. Without them the build still succeeds, but the exe keeps Electron's default icon.

### Publish a release

1. Set the new version in `package.json`.
2. Build the installer with `npm run dist:win`.
3. Commit, tag and push:
   ```bash
   git commit -am "Release v0.1.0"
   git tag -a v0.1.0 -m "DORK v0.1.0"
   git push && git push --tags
   ```
4. On GitHub, open **Releases → Draft a new release** and choose the tag.
5. Attach `dist/DORK-Setup-0.1.0.exe` to the release and publish it.

## Usage tips

- **Saving.** Ctrl+S writes straight back to the same file; Ctrl+Shift+S saves a copy.
  - If another program (for example Acrobat, Edge, or OneDrive while it syncs) has the file locked, DORK names that program and offers Retry or Save As, so nothing is lost.
  - Save problems are logged to `%APPDATA%\Dork\dork.log` on Windows, or `~/.config/Dork/dork.log` on Linux.
- **Edit mode.** Your edits stay as movable objects until you save; saving writes them into the pages.
  - Page operations, crop, watermark and header/footer apply to the open document straight away (undo with Ctrl+Z) and reach the file on the next save.
- **Fonts.** Edited and added text uses the closest of Arial, Times New Roman, Courier New, Calibri, Verdana and Georgia. DORK embeds only the characters it needs from your system fonts, so non-English letters (ğ, ş, İ, é, ß, …) work.

## Known limitations (v0.1)

- **Line by line:** text is edited one line at a time. A longer replacement does not reflow the paragraph.
- **Fonts:** the PDF's original font is replaced by the closest standard one, as described above.
- **Hidden old text:** text stored in embedded objects (rare) is covered rather than removed.
- **White-out is not redaction:** it hides content visually, but the content underneath is still in the file. Don't use it to remove sensitive information.
- **Unsigned installer:** Windows SmartScreen may warn about it, as described above.
- **macOS:** builds have not been tested.

## Project layout

```
main.js                Electron main process: window, menus, file access, safe saving
preload.js             the small API the page may use
server.js              static server for the browser version
build/
  icon.png, icon.ico   app icon (made by `npm run icons`)
  installer.nsh        extra installer steps: "Open with", Default apps registration
scripts/
  install-windows.js   build and install / uninstall on Windows (native or WSL)
  dist-win.js          builds the Windows installer on any platform
  after-pack.js        writes the icon and version info into DORK.exe
  make-icons.js        draws the icon (a white DNA double helix on red)
  wine/wine            stand-in for wine when building the installer on Linux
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
- **Icon:** edit `scripts/make-icons.js`, then run `npm run icons`.

## Contributing

Issues and pull requests are welcome. Please describe how to reproduce a bug, and attach a sample PDF if you can share one.

## License

DORK is released under the [MIT License](LICENSE).

It builds on these open-source projects, each under its own license:
- [PDF.js](https://github.com/mozilla/pdf.js) (Apache-2.0)
- [pdf-lib](https://github.com/Hopding/pdf-lib) and [@pdf-lib/fontkit](https://github.com/Hopding/fontkit) (MIT)
- [Electron](https://github.com/electron/electron) (MIT)
