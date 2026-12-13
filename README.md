# VoxelTextureTools

A lightweight web-based studio for browsing, inspecting, organizing, recoloring, and editing pixel-art voxel textures.

## Features

- **Texture Grid & Filtering**: Search by filename, filter across multiple category subfolders with persistent `localStorage` state, adjust grid zoom, and toggle between prefix-grouped sections (`rock_`, `tree_`, `soil_`, etc.) or a flat alphabetical grid.
- **Animated Texture Support**: Automatically detects vertical strip animations, plays previews in the grid and inspector, and supports custom frame sizes (`16px`, `32px`, etc.), FPS control, play/pause, and individual frame inspection.
- **3x3 Tiling & Palette Inspection**: Preview seamless tiling and inspect every visible color sorted by pixel frequency.
- **Palette-Size-Matched Color Transfer**: Maps a donor texture's luminance-sorted colors onto a smoothly interpolated ramp matching the exact distinct color count of the base texture, preserving alpha transparency and shading structure with live side-by-side preview.
- **Quick Single-Color Swap**: Click any swatch in the detected palette to replace all matching pixels with a chosen color and preview live before saving a copy or overwriting.
- **Color Adjustments**: Live Hue, Saturation, Brightness, and Contrast sliders with side-by-side preview, copy creation, or overwrite.
- **File Management & Batch Actions**: Rename/move individual textures into category subfolders, batch-move selected textures, and delete single or multiple textures with confirmation prompts.

## Project Structure

```text
VoxelTextureTools/
├── app.py              # Flask server and REST API endpoints
├── image_ops.py        # Pillow + NumPy image processing helpers
├── requirements.txt    # Python dependencies
├── static/
│   ├── index.html      # Main HTML shell
│   ├── styles.css      # Application styles
│   └── app.js          # Frontend state, grid, inspector, and API calls
└── textures/           # Local PNG texture library (ignored by git)
```

## Getting Started

1. Create and activate a virtual environment:
   ```bash
   python -m venv .venv
   # Windows PowerShell:
   .\.venv\Scripts\Activate.ps1
   # macOS / Linux:
   source .venv/bin/activate
   ```
2. Install dependencies:
   ```bash
   pip install -r requirements.txt
   ```
3. Place your PNG textures inside the `textures/` folder (subfolders become categories) or update `TEXTURES_DIR` in `app.py`.
4. Run the server:
   ```bash
   python app.py
   ```
5. Open `http://127.0.0.1:5000` in your browser.
