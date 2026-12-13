# VoxelTextureTools

A lightweight web-based studio for browsing, inspecting, organizing, recoloring, and editing pixel-art voxel textures.

## Features

- **Texture Grid & Filtering**: Search by one or more comma-separated terms (e.g. `grass, moss`), filter across multiple category subfolders with persistent `localStorage` state, adjust grid zoom, and toggle between prefix-grouped sections (`rock_`, `tree_`, `soil_`, etc.) or a flat alphabetical grid.
- **Default & Custom Folders**: Automatically loads the project's `textures/` folder on startup, with an **Open Folder** button in the top bar to pick another folder on your computer and a **Default Folder** button to switch back.
- **Animated Texture Support**: Automatically detects vertical strip animations, plays previews in the grid and inspector, and supports custom frame sizes (`16px`, `32px`, etc.), FPS control, play/pause, and individual frame inspection.
- **3x3 Tiling & Palette Inspection**: Preview seamless tiling, inspect every visible color sorted by pixel frequency, and set the inspected texture as the active donor in one click (**Use as Donor**).
- **Palette-Size-Matched Color Transfer**: Maps a donor texture's luminance-sorted colors onto a smoothly interpolated ramp matching the exact distinct color count of the base texture, preserving alpha transparency and shading structure with live side-by-side preview.
- **Expanded Multi-Select Batch Workflows**:
  - Select/deselect entire prefix sections with a single click in the section header.
  - **Batch Color Transfer**: Recolor all selected textures from one donor texture as prefixed copies (`arctic_moss0.png`), suffixed copies (`moss0_arctic.png`), or in-place overwrites.
  - **Batch Rename**: Add, remove, or replace prefixes, add or remove suffixes, or find-and-replace across selected filenames with a live before/after preview and collision detection.
  - **Batch Move & Batch Delete**: Move selected textures to a category subfolder or delete them with confirmation prompts.
- **Quick Single-Color Swap & Color Adjustments**: Click any swatch in the detected palette to swap all matching pixels, or adjust Hue, Saturation, Brightness, and Contrast with live side-by-side preview.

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
│   ├── app.js              # Frontend state, grid, inspector, and API calls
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

## Windows Desktop Shortcut (IDE + Integrated Terminal Server + Web App)

To create a Desktop shortcut that opens only the IDE (with no separate CMD window), automatically starts the Flask server inside the IDE's integrated terminal, opens `http://127.0.0.1:5000` in your browser, and uses `static/app_icon.ico` as its icon:

- **Automatic setup (PowerShell)**:

  ```powershell
  powershell -ExecutionPolicy Bypass -File .\create_desktop_shortcut.ps1
  ```

  When the project opens in Antigravity IDE / VS Code for the first time, allow automatic folder tasks if prompted (`Tasks: Manage Automatic Tasks in Folder -> Allow Automatic Tasks in Folder`). You can also trigger or restart the server anytime with **`Ctrl+Shift+B`**.

- **Manual setup**:
  1. Right-click your Windows Desktop and select **New -> Shortcut**.
  2. Set the **location** to your IDE executable followed by the project folder path, for example:

     ```text
     "%LOCALAPPDATA%\Programs\Antigravity IDE\Antigravity IDE.exe" "C:\Users\Rodrigo\Documents\BevyProjects\VoxelTextureTools"
     ```

  3. Click **Next**, name the shortcut **VoxelTextureTools**, and click **Finish**.
  4. Right-click the shortcut -> **Properties -> Change Icon...** -> **Browse...** and select:

     ```text
     C:\Users\Rodrigo\Documents\BevyProjects\VoxelTextureTools\static\app_icon.ico
     ```
