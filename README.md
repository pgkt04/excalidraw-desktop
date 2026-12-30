# excalidraw-desktop
Unofficial desktop client for Excalidraw on Windows, macOS, and Linux. It is just an electron wrapper for the website, I made this because I don't want to use it in a tab.

> **Offline:** The app loads the live [excalidraw.com](https://excalidraw.com). After one online launch, its service worker caches the app and every font, so later launches work offline. If excalidraw.com cannot load at all (for example, a first launch without a connection), the app falls back to a bundled copy of Excalidraw. The bundled copy keeps its own library and preferences, and live collaboration and share links still need a connection.

![windows client](./resources/windows.png)

## Installation
Head over to the [Releases](https://github.com/pgkt04/excalidraw-desktop/releases/) page and download the appropriate installer for your operating system:

| Platform | Format |
|----------|--------|
| macOS | `.dmg` (Apple Silicon) |
| Windows | Setup `.exe` or Portable `.exe` |
| Linux | `.AppImage` or `.deb` |

### macOS
If you get the error "Is Damaged and Can't Be Opened. You Should Move It To The Bin", run:
```bash
xattr -c /Applications/Excalidraw.app
```
This is because I don't have a developer certificate and it's not notarized.

### Linux (AppImage)
After downloading, make the AppImage executable:
```bash
chmod +x Excalidraw-*.AppImage
./Excalidraw-*.AppImage
```

## File Association
The app registers itself as a handler for `.excalidraw` files. You can double-click any `.excalidraw` file to open it directly in the app. On Windows (NSIS installer), you'll be prompted during installation; on macOS and Linux, it's automatic.

## File sidebar

Uncheck **View → Show File Sidebar** to hide the sidebar and its expand button. Check it again to bring them back. This setting applies to all windows and survives a restart. To collapse the sidebar but keep its expand button, press **Ctrl+B** (**Cmd+B** on macOS).

## Editable SVG files

Open a `.excalidraw.svg` from the sidebar or with **Ctrl+O** (**Cmd+O** on macOS). For a single editable export, choose **Export image → SVG**, enable **Include drawing data** (**Embed scene** in the offline editor), and download the SVG. A plain SVG without the scene can't be opened as a drawing.

**Save** keeps the file's format. For `.excalidraw.svg`, it updates both the visible image and the editable scene, including images you added to the canvas. Use **Save As** to switch formats by changing the filename extension.

To save new drawings as `.excalidraw.svg` by default, turn on **Use SVG for new drawings** in **Export image → SVG**. In the offline editor, the switch is next to **Embed scene**. Turn it off to go back to `.excalidraw`. You can override the format in **New File**. The app doesn't take over your system's `.svg` file association.

## Development
Before building the project, ensure you have the following prerequisites installed:

- Node.js (version 22.12.0 or higher)
- npm (comes with Node.js)

Clone the repository:
```bash
git clone https://github.com/pgkt04/excalidraw-desktop.git
cd excalidraw-desktop
```

Install the dependencies:
```bash
npm install
```

Build the bundled offline fallback (a pinned [excalidraw-app](https://github.com/excalidraw/excalidraw/tree/master/excalidraw-app) commit, set in `scripts/build-excalidraw.js`, built into `app-bundle/`):
```bash
npm run build:excalidraw
```
It needs Git and a network connection, and fetches Yarn through `npx`. The `dist` scripts run it first. The bundle supplies the offline editor and the SVG reader and exporter, even when you use the live site.

### Running
To run the app in development mode:
```bash
npm start
```

Run `npm test` for file handling tests. After building the bundle, run `npm run test:svg` to exercise an embedded image in a fresh offline Electron window.

### Building
To create a production build:

| Command | Platform | Output |
|---------|----------|--------|
| `npm run dist` | Current OS | Depends on platform |
| `npm run dist:mac` | macOS | `.dmg` (arm64) |
| `npm run dist:win` | Windows | Portable `.exe` + NSIS Setup `.exe` |
| `npm run dist:linux` | Linux | `.AppImage` + `.deb` |

The generated installers will be in the `dist/` folder.
