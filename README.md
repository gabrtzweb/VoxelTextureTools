# VoxelTextureTools

A lightweight web-based studio for browsing, inspecting, organizing, recoloring, and editing pixel-art voxel textures.

<!-- markdownlint-disable MD033 -->
<table>
  <tr>
    <td align="center" width="50%">
      <a href="screenshot.png">
        <img src="screenshot.png" alt="VoxelTextureTools Texture Grid and Inspector" width="420" />
      </a>
      <br />
      <sub><strong>Texture Grid &amp; Accordion Inspector</strong></sub>
    </td>
    <td align="center" width="50%">
      <a href="screenshot_editor.png">
        <img src="screenshot_editor.png" alt="VoxelTextureTools Built-in Pixel Art Editor" width="420" />
      </a>
      <br />
      <sub><strong>Built-in Pixel Art Editor</strong></sub>
    </td>
  </tr>
</table>
<!-- markdownlint-enable MD033 -->

## Features

- **Texture Grid & Filtering**: Search by one or more comma-separated terms (e.g. `grass, moss`) with a quick clear button (`Ctrl+F` / `Cmd+F` focuses search, `Escape` cancels picking/selection), filter across multiple category subfolders with persistent `localStorage` state, adjust grid zoom, and toggle between prefix-grouped sections (`rock_`, `tree_`, `soil_`, etc.) or a flat alphabetical grid.
- **Default & Custom Folders (Per-Tab Workspaces)**: Automatically loads the project's `textures/` folder on startup, with an **Open Folder** button in the top bar to pick another folder on your computer and a **Default Folder** button to switch back. Each browser tab maintains an isolated workspace (`sessionStorage` + `X-Workspace-Id`), so you can work on multiple folders across separate tabs simultaneously.
- **Collapsible Inspector & Consistent Iconography**: Clean accordion sidebar with Lucide icons, keeping **Preview & Tiling**, **Organize Files**, and **Detected Palette & Color Swap** ready on inspection.
- **Animated Texture Support**: Automatically detects vertical strip animations, plays single-frame previews across the grid, inspector, 3x3 tiling, and comparison views (without stretching), and supports custom frame sizes (`16px`, `32px`, etc.), FPS control, play/pause, and individual frame inspection.
- **3x3 Tiling & Palette Inspection**: Preview seamless tiling, inspect every visible color sorted by pixel frequency, and set the inspected texture as the active donor in one click (**Use as Donor**).
- **Palette-Size-Matched Color Transfer**: Maps a donor texture's luminance-sorted colors onto a smoothly interpolated ramp matching the exact distinct color count of the base texture, preserving alpha transparency and shading structure with collapsible **Protect Base Colors** and **Exclude Donor Colors** filters and live side-by-side preview.
- **Palette Reduction & Smoothing**: Simplify overly noisy textures either to a target color count (Median Cut quantization without dithering) or by merging similar nearby shades within a configurable tolerance while preserving alpha transparency.
- **Subtle Variant Generator (Surface Textures)**: Generate subtle variations of full-block textures (soil, rock, grass) using seeded wrapped offsets, micro-grain neighbor swaps, and slight tonal micro-jitter.
- **Shape Variant Generator (Cut-Out Textures)**: Generate controlled silhouette variations along opaque/transparent borders for vegetation, ferns, crystals, ores, and flowers, with optional horizontal flip and vertical nudge.
- **Tiling Edge Smoother**: Smooth opposing border and corner seams strictly within the existing texture palette (zero new colors added) using either **Palette-Locked Harmonize** or **Pixel-Art Dither Stitch**, with configurable edge width, strength, seed, and live 3x3 tiling side-by-side comparison preview.
- **Expanded Multi-Select Batch Workflows**:
  - Select/deselect entire prefix sections with a single click in the section header.
  - **Batch Color Transfer**: Recolor all selected textures from one donor texture as prefixed copies (`arctic_moss0.png`), suffixed copies (`moss0_arctic.png`), or in-place overwrites, with shared **Protect Base Colors** and **Exclude Donor Colors** filters.
  - **Batch Rename**: Add, remove, or replace prefixes, add or remove suffixes, or find-and-replace across selected filenames with a live before/after preview and collision detection.
  - **Batch Move, Delete & Remove Background**: Move selected textures to a category subfolder, delete them with confirmation prompts, or strip backgrounds in batch.
- **Quick Single-Color Swap & Color Adjustments**: Click any swatch in the detected palette to swap all matching pixels (supports auto-`#` hex input), or adjust Hue, Saturation, Brightness, and Contrast with live side-by-side preview.
- **Built-in Pixel Art Editor & Background Color Remover**: Click **Edit Pixels** in the inspector to open an expanded grid-aligned canvas editor with Pencil (1–3px), Eraser, Eyedropper, Paint Bucket (with tolerance), Line, Rectangle, Rectangular Selection (`M`), Flip Horizontal / Vertical, Rotate 90°, **Wrap 50%** offset for inspecting and retouching tiling seams in the center, RGBA opacity/alpha slider + auto-`#` hex input, animation frame/strip selector, palette + recent swatches, Undo/Redo (`Ctrl+Z` / `Ctrl+Y`), toggleable 1px pixel grid (off by default), and an integrated **Remove Background** panel (flood fill from edges or global color match with tolerance and live checkerboard preview).

## Project Structure

```text
VoxelTextureTools/
├── .vscode/
│   └── tasks.json          # Default build task (Ctrl+Shift+B) to launch the studio
├── app.py                  # Flask server and REST API endpoints
├── image_ops.py            # Pillow + NumPy image processing helpers
├── launch_voxel_tools.bat  # One-click server + browser launcher for Windows
├── requirements.txt        # Python dependencies
├── static/
│   ├── index.html          # Main HTML shell
│   ├── styles.css          # Application styles
│   ├── icons.js            # Shared Lucide SVG icon helper
│   ├── app.js              # Frontend state, grid, inspector, and API calls
│   ├── editor.js           # Built-in HTML5 Canvas pixel art editor & bg remover
│   ├── logo.png            # Header logo
│   └── favicon.png         # Browser tab icon
└── textures/               # Default local PNG texture library (ignored by git)
```

## Getting Started

1. Create and activate a virtual environment:

   ```powershell
   python -m venv .venv
   .\.venv\Scripts\Activate.ps1
   ```

2. Install dependencies:

   ```powershell
   pip install -r requirements.txt
   ```

3. Place your PNG textures inside the `textures/` folder (subfolders become categories), or click **Open Folder** in the top bar after launching.
4. Run the app:
   - **Quick launch (Windows)**: Double-click `launch_voxel_tools.bat`, or press **`Ctrl+Shift+B`** inside VS Code / Antigravity IDE to run the default build task (`Launch VoxelTextureTools`).
   - **Manual launch**:

     ```powershell
     .\.venv\Scripts\python.exe app.py
     ```

     Then open `http://127.0.0.1:5000` in your browser.

## Windows Desktop Shortcut (IDE + Server + Web App, No CMD Window)

To create a Desktop shortcut that opens/focuses Antigravity IDE (or VS Code), ensures the Flask server is running (even if the IDE was already open), opens `http://127.0.0.1:5000` in your browser without leaving a CMD window open, and uses `static/app_icon.ico` as its icon:

- **Automatic setup (PowerShell)**:

  ```powershell
  powershell -ExecutionPolicy Bypass -File .\create_desktop_shortcut.ps1
  ```

  Inside the IDE, you can also run or restart the server in the integrated terminal anytime by pressing **`Ctrl+Shift+B`**.

- **Manual setup**:
  1. Right-click your Windows Desktop and select **New -> Shortcut**.
  2. Set the **location** to:

     ```text
     wscript.exe "C:\Users\Rodrigo\Documents\BevyProjects\VoxelTextureTools\launch_silent.vbs"
     ```

  3. Click **Next**, name the shortcut **VoxelTextureTools**, and click **Finish**.
  4. Right-click the shortcut -> **Properties -> Change Icon...** -> **Browse...** and select:

     ```text
     C:\Users\Rodrigo\Documents\BevyProjects\VoxelTextureTools\static\app_icon.ico
     ```
