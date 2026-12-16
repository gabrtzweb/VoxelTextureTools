import os
import re
import shutil
import subprocess
import sys
from pathlib import Path
from uuid import uuid4
from flask import Flask, jsonify, request, send_from_directory
from PIL import Image

from image_ops import (
    compute_adjusted_image,
    compute_background_removed_image,
    compute_color_swap_image,
    compute_reduced_palette_image,
    compute_shape_variant_image,
    compute_smoothed_tiling_image,
    compute_subtle_variant_image,
    compute_transferred_image,
    decode_data_url_image,
    detect_border_bg_hex,
    extract_palette,
    image_to_data_url,
)

app = Flask(__name__, static_folder="static", static_url_path="/static")

# Base directory for texture files.
# Defaults to the project's local textures/ folder; can be switched at runtime via Open Folder.
DEFAULT_TEXTURES_DIR = (Path(__file__).parent / "textures").resolve()
TEXTURES_DIR = DEFAULT_TEXTURES_DIR
WORKSPACE_DIRS: dict[str, Path] = {}
DEFAULT_TEXTURES_DIR.mkdir(exist_ok=True)
_WORKSPACE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


def get_workspace_id() -> str:
    """Return the sanitized per-tab workspace ID from header or query param, if valid."""
    raw = (
        request.headers.get("X-Workspace-Id")
        or request.args.get("ws")
        or ""
    ).strip()
    if raw and _WORKSPACE_ID_RE.match(raw):
        return raw
    return ""


def get_active_textures_dir() -> Path:
    """Return the textures directory for the current browser tab workspace."""
    ws_id = get_workspace_id()
    if ws_id and ws_id in WORKSPACE_DIRS:
        candidate = WORKSPACE_DIRS[ws_id]
        if candidate.is_dir():
            return candidate
        WORKSPACE_DIRS.pop(ws_id, None)
    return TEXTURES_DIR


def set_active_textures_dir(target_dir: Path) -> None:
    """Bind the current browser tab workspace (or default fallback) to target_dir."""
    global TEXTURES_DIR
    resolved = target_dir.resolve()
    ws_id = get_workspace_id()
    if ws_id:
        if resolved == DEFAULT_TEXTURES_DIR.resolve():
            WORKSPACE_DIRS.pop(ws_id, None)
        else:
            WORKSPACE_DIRS[ws_id] = resolved
    else:
        TEXTURES_DIR = resolved


def sanitize_png_name(raw_name: str, fallback: str) -> str:
    """Normalize a file name and ensure it ends with .png."""
    cleaned = Path((raw_name or "").strip()).name
    if not cleaned:
        cleaned = fallback
    if not cleaned.lower().endswith(".png"):
        cleaned += ".png"
    return cleaned


def resolve_category_dir(category: str) -> Path:
    """Resolve a category string into a safe directory under the active workspace."""
    active_dir = get_active_textures_dir()
    clean_cat = (category or "").strip().replace("\\", "/").strip("/")
    if not clean_cat or clean_cat.lower() == "root":
        target = active_dir
    else:
        target = active_dir / clean_cat

    resolved_root = active_dir.resolve()
    resolved_target = target.resolve()
    if resolved_target != resolved_root and resolved_root not in resolved_target.parents:
        raise ValueError("Invalid category path")

    return resolved_target


def resolve_texture_path(rel_path: str) -> Path:
    """Resolve a relative texture path safely inside the active workspace."""
    active_dir = get_active_textures_dir()
    clean_rel = (rel_path or "").strip().replace("\\", "/").lstrip("/")
    if not clean_rel:
        raise ValueError("Texture path is required")

    resolved_root = active_dir.resolve()
    resolved_target = (active_dir / clean_rel).resolve()
    if resolved_root not in resolved_target.parents:
        raise ValueError("Invalid texture path")

    return resolved_target


def save_edited_image(
    base_full: Path,
    img: Image.Image,
    save_as_new: bool,
    custom_name: str,
    default_suffix: str,
) -> str:
    """Save a modified texture either as a new copy or overwriting the original."""
    resolved_root = get_active_textures_dir().resolve()
    if save_as_new:
        default_copy_name = f"{base_full.stem}_{default_suffix}.png"
        final_name = sanitize_png_name(custom_name, default_copy_name)
        out_full = (base_full.parent / final_name).resolve()
        if resolved_root not in out_full.parents:
            raise ValueError("Invalid output path")
    else:
        out_full = base_full

    img.save(out_full)
    return str(out_full.relative_to(resolved_root)).replace("\\", "/")


def parse_adjustment_params(data: dict) -> tuple[float, float, float, float]:
    """Parse and clamp hue, saturation, brightness, and contrast values."""
    try:
        hue = float(data.get("hue", 0.0))
        saturation = float(data.get("saturation", 1.0))
        brightness = float(data.get("brightness", 1.0))
        contrast = float(data.get("contrast", 1.0))
    except (TypeError, ValueError) as exc:
        raise ValueError("Adjustment parameters must be numbers") from exc

    hue = max(-180.0, min(180.0, hue))
    saturation = max(0.0, min(2.0, saturation))
    brightness = max(0.0, min(2.0, brightness))
    contrast = max(0.0, min(2.0, contrast))
    return hue, saturation, brightness, contrast


@app.route("/")
def index():
    return send_from_directory("static", "index.html")


@app.route("/textures/<path:filename>")
def serve_texture(filename):
    return send_from_directory(get_active_textures_dir(), filename)


@app.route("/api/textures", methods=["GET"])
def list_textures():
    """List all PNG textures and their relative category folders."""
    active_dir = get_active_textures_dir()
    items = []
    categories = set()
    active_dir.mkdir(exist_ok=True)

    for root, _, files in os.walk(active_dir):
        rel_root = Path(root).relative_to(active_dir)
        category = str(rel_root).replace("\\", "/") if str(rel_root) != "." else "root"
        categories.add(category)

        for file in sorted(files):
            if file.lower().endswith(".png"):
                rel_path = (rel_root / file) if str(rel_root) != "." else Path(file)
                rel_path_str = str(rel_path).replace("\\", "/")
                full_path = Path(root) / file

                try:
                    with Image.open(full_path) as img:
                        width, height = img.size
                except Exception:
                    width, height = 0, 0

                is_animated = width > 0 and height > width and (height % width == 0)
                frame_count = (height // width) if is_animated else 1

                items.append({
                    "name": file,
                    "path": rel_path_str,
                    "category": category,
                    "width": width,
                    "height": height,
                    "is_animated": is_animated,
                    "frame_size": width if width > 0 else 16,
                    "frame_count": frame_count,
                })

    resolved_active = active_dir.resolve()
    return jsonify({
        "textures": items,
        "categories": sorted(categories),
        "current_folder": str(resolved_active),
        "default_folder": str(DEFAULT_TEXTURES_DIR),
        "is_default_folder": resolved_active == DEFAULT_TEXTURES_DIR.resolve(),
    })


@app.route("/api/open-folder", methods=["POST"])
def open_folder():
    """Switch active textures directory for this workspace via direct path or OS folder picker."""
    active_dir = get_active_textures_dir()
    data = request.get_json(silent=True) or {}
    requested_path = (data.get("path") or "").strip()

    if requested_path:
        chosen_dir = Path(requested_path).expanduser().resolve()
        if not chosen_dir.is_dir():
            return jsonify({"error": "Selected path is not a valid directory"}), 400
        set_active_textures_dir(chosen_dir)
        return jsonify({
            "success": True,
            "current_folder": str(chosen_dir),
            "is_default_folder": chosen_dir == DEFAULT_TEXTURES_DIR.resolve(),
        })

    picker_script = (
        "import sys, tkinter as tk\n"
        "from tkinter import filedialog\n"
        "root = tk.Tk()\n"
        "root.withdraw()\n"
        "root.attributes('-topmost', True)\n"
        "selected = filedialog.askdirectory(title='Select Textures Folder', initialdir=sys.argv[1])\n"
        "root.destroy()\n"
        "print(selected or '')\n"
    )
    try:
        proc = subprocess.run(
            [sys.executable, "-c", picker_script, str(active_dir.resolve())],
            capture_output=True,
            text=True,
            timeout=120,
        )
    except Exception as exc:
        return jsonify({"error": f"Failed to open folder dialog: {exc}"}), 500

    if proc.returncode != 0:
        err_msg = (proc.stderr or "").strip() or "Folder picker failed"
        return jsonify({"error": err_msg}), 500

    selected = proc.stdout.strip()
    if not selected:
        resolved_active = active_dir.resolve()
        return jsonify({
            "cancelled": True,
            "current_folder": str(resolved_active),
            "is_default_folder": resolved_active == DEFAULT_TEXTURES_DIR.resolve(),
        })

    chosen_dir = Path(selected).resolve()
    if not chosen_dir.is_dir():
        return jsonify({"error": "Selected path is not a valid directory"}), 400

    set_active_textures_dir(chosen_dir)
    return jsonify({
        "success": True,
        "current_folder": str(chosen_dir),
        "is_default_folder": chosen_dir == DEFAULT_TEXTURES_DIR.resolve(),
    })


@app.route("/api/reset-folder", methods=["POST"])
def reset_folder():
    """Return active workspace textures directory back to the default textures/ folder."""
    DEFAULT_TEXTURES_DIR.mkdir(exist_ok=True)
    set_active_textures_dir(DEFAULT_TEXTURES_DIR)
    resolved_default = DEFAULT_TEXTURES_DIR.resolve()
    return jsonify({
        "success": True,
        "current_folder": str(resolved_default),
        "is_default_folder": True,
    })


@app.route("/api/inspect", methods=["GET"])
def inspect_texture():
    """Return the color palette of a texture sorted by pixel frequency."""
    rel_path = request.args.get("path", "")
    try:
        full_path = resolve_texture_path(rel_path)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    if not full_path.is_file():
        return jsonify({"error": "File not found"}), 404

    palette = extract_palette(full_path)
    return jsonify({"palette": palette})


@app.route("/api/organize", methods=["POST"])
def organize_texture():
    """Rename or move a texture into a target category subfolder."""
    data = request.json or {}
    old_rel = data.get("path", "")
    new_name = (data.get("new_name") or "").strip()
    new_category = (data.get("new_category") or "").strip()

    if not new_name:
        return jsonify({"error": "File name is required"}), 400

    try:
        old_full = resolve_texture_path(old_rel)
        target_dir = resolve_category_dir(new_category)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    if not old_full.is_file():
        return jsonify({"error": "Source file not found"}), 404

    new_name = sanitize_png_name(new_name, old_full.name)
    target_dir.mkdir(parents=True, exist_ok=True)
    new_full = (target_dir / new_name).resolve()

    if old_full != new_full and new_full.exists():
        return jsonify({"error": "A file with that name already exists in this category"}), 400

    shutil.move(str(old_full), str(new_full))
    new_rel = str(new_full.relative_to(get_active_textures_dir().resolve())).replace("\\", "/")

    return jsonify({"success": True, "new_path": new_rel})


@app.route("/api/batch-organize", methods=["POST"])
def batch_organize():
    """Move multiple textures at once into a target category subfolder."""
    data = request.json or {}
    paths = data.get("paths") or []
    new_category = (data.get("new_category") or "").strip()

    if not isinstance(paths, list) or len(paths) == 0:
        return jsonify({"error": "No textures selected"}), 400

    try:
        target_dir = resolve_category_dir(new_category)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    target_dir.mkdir(parents=True, exist_ok=True)
    resolved_root = get_active_textures_dir().resolve()

    moved = []
    errors = []

    for rel_path in paths:
        try:
            old_full = resolve_texture_path(rel_path)
        except ValueError:
            errors.append(f"{rel_path}: invalid path")
            continue

        if not old_full.is_file():
            errors.append(f"{rel_path}: not found")
            continue

        new_full = (target_dir / old_full.name).resolve()
        if old_full == new_full:
            moved.append(str(new_full.relative_to(resolved_root)).replace("\\", "/"))
            continue

        if new_full.exists():
            errors.append(f"{old_full.name}: already exists in target folder")
            continue

        shutil.move(str(old_full), str(new_full))
        moved.append(str(new_full.relative_to(resolved_root)).replace("\\", "/"))

    return jsonify({
        "success": len(errors) == 0,
        "moved": moved,
        "errors": errors,
    })


@app.route("/api/delete", methods=["POST"])
def delete_texture():
    """Delete a single texture file from disk."""
    data = request.json or {}
    rel_path = data.get("path", "")

    try:
        full_path = resolve_texture_path(rel_path)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    if not full_path.is_file():
        return jsonify({"error": "Texture not found"}), 404

    full_path.unlink()
    return jsonify({"success": True, "deleted": rel_path})


@app.route("/api/batch-delete", methods=["POST"])
def batch_delete():
    """Delete multiple texture files from disk."""
    data = request.json or {}
    paths = data.get("paths") or []

    if not isinstance(paths, list) or len(paths) == 0:
        return jsonify({"error": "No textures selected"}), 400

    deleted = []
    errors = []

    for rel_path in paths:
        try:
            full_path = resolve_texture_path(rel_path)
        except ValueError:
            errors.append(f"{rel_path}: invalid path")
            continue

        if not full_path.is_file():
            errors.append(f"{rel_path}: not found")
            continue

        try:
            full_path.unlink()
            deleted.append(rel_path)
        except OSError as exc:
            errors.append(f"{rel_path}: {exc}")

    return jsonify({
        "success": len(errors) == 0,
        "deleted": deleted,
        "errors": errors,
    })


@app.route("/api/batch-rename", methods=["POST"])
def batch_rename():
    """Safely rename multiple textures in place after full collision validation."""
    data = request.json or {}
    renames = data.get("renames") or []

    if not isinstance(renames, list) or len(renames) == 0:
        return jsonify({"error": "No rename items provided"}), 400

    resolved_root = get_active_textures_dir().resolve()
    entries = []
    seen_sources = set()

    for item in renames:
        if not isinstance(item, dict):
            return jsonify({"error": "Invalid rename payload"}), 400

        old_rel = (item.get("path") or "").strip()
        raw_new_name = (item.get("new_name") or "").strip()

        if not raw_new_name or "/" in raw_new_name or "\\" in raw_new_name:
            return jsonify({"error": f"Invalid target filename for {old_rel}"}), 400

        try:
            old_full = resolve_texture_path(old_rel)
        except ValueError as exc:
            return jsonify({"error": f"{old_rel}: {exc}"}), 400

        if not old_full.is_file():
            return jsonify({"error": f"Source file not found: {old_rel}"}), 404

        src_key = str(old_full).lower()
        if src_key in seen_sources:
            return jsonify({"error": f"Duplicate source entry: {old_rel}"}), 400
        seen_sources.add(src_key)

        clean_name = sanitize_png_name(raw_new_name, old_full.name)
        new_full = (old_full.parent / clean_name).resolve()
        if resolved_root not in new_full.parents:
            return jsonify({"error": f"Invalid target path for {old_rel}"}), 400

        entries.append({
            "old_rel": old_rel,
            "old_full": old_full,
            "new_full": new_full,
            "src_key": src_key,
            "dst_key": str(new_full).lower(),
        })

    # Detect duplicate destinations within the batch and collisions with existing disk files
    collisions = []
    target_counts = {}
    for entry in entries:
        dst_key = entry["dst_key"]
        target_counts[dst_key] = target_counts.get(dst_key, 0) + 1

    for entry in entries:
        dst_key = entry["dst_key"]
        new_rel = str(entry["new_full"].relative_to(resolved_root)).replace("\\", "/")
        if target_counts[dst_key] > 1:
            collisions.append(f"{entry['old_rel']} -> {new_rel} (duplicate target)")
        elif (
            dst_key != entry["src_key"]
            and entry["new_full"].exists()
            and dst_key not in seen_sources
        ):
            collisions.append(f"{entry['old_rel']} -> {new_rel} (already exists)")

    if collisions:
        return jsonify({
            "error": "Rename collision detected",
            "collisions": collisions,
        }), 400

    # Two-phase rename prevents clobbering during swapped or chained renames
    staged = []
    for entry in entries:
        if entry["old_full"] == entry["new_full"]:
            continue
        temp_full = entry["old_full"].parent / f".__tmp_rename_{uuid4().hex}_{entry['old_full'].name}"
        shutil.move(str(entry["old_full"]), str(temp_full))
        staged.append((entry, temp_full))

    for entry, temp_full in staged:
        shutil.move(str(temp_full), str(entry["new_full"]))

    renamed = [
        {
            "old_path": entry["old_rel"],
            "new_path": str(entry["new_full"].relative_to(resolved_root)).replace("\\", "/"),
        }
        for entry in entries
    ]
    return jsonify({"success": True, "renamed": renamed})


@app.route("/api/batch-transfer-colors", methods=["POST"])
def batch_transfer_colors():
    """Apply palette-matched color transfer from one donor onto multiple base textures."""
    data = request.json or {}
    paths = data.get("paths") or []
    palette_rel = data.get("palette_path", "")
    output_mode = (data.get("output_mode") or "suffix").strip().lower()
    affix = (data.get("affix") or "").strip()
    protected_colors = data.get("protected_colors") or []
    excluded_donor_colors = data.get("excluded_donor_colors") or []

    if not isinstance(paths, list) or len(paths) == 0:
        return jsonify({"error": "No base textures selected"}), 400

    if not isinstance(protected_colors, list) or not isinstance(excluded_donor_colors, list):
        return jsonify({"error": "Color filter lists must be arrays"}), 400

    if output_mode not in {"prefix", "suffix", "overwrite"}:
        return jsonify({"error": "Invalid output mode"}), 400

    if "/" in affix or "\\" in affix:
        return jsonify({"error": "Prefix/suffix cannot contain path separators"}), 400

    try:
        palette_full = resolve_texture_path(palette_rel)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    if not palette_full.is_file():
        return jsonify({"error": "Donor texture not found"}), 404

    if output_mode == "prefix" and not affix:
        affix = f"{palette_full.stem}_"
    elif output_mode == "suffix" and not affix:
        affix = f"_{palette_full.stem}"

    resolved_root = get_active_textures_dir().resolve()
    processed = []
    errors = []

    for rel_path in paths:
        try:
            base_full = resolve_texture_path(rel_path)
        except ValueError:
            errors.append(f"{rel_path}: invalid path")
            continue

        if not base_full.is_file():
            errors.append(f"{rel_path}: not found")
            continue

        try:
            result_img, stats = compute_transferred_image(
                base_full,
                palette_full,
                protected_colors=protected_colors,
                excluded_donor_colors=excluded_donor_colors,
            )
        except ValueError as exc:
            errors.append(f"{rel_path}: {exc}")
            continue

        if output_mode == "overwrite":
            out_full = base_full
        elif output_mode == "prefix":
            out_name = sanitize_png_name(f"{affix}{base_full.stem}.png", base_full.name)
            out_full = (base_full.parent / out_name).resolve()
        else:
            out_name = sanitize_png_name(f"{base_full.stem}{affix}.png", base_full.name)
            out_full = (base_full.parent / out_name).resolve()

        if resolved_root not in out_full.parents:
            errors.append(f"{rel_path}: invalid output path")
            continue

        result_img.save(out_full)
        out_rel = str(out_full.relative_to(resolved_root)).replace("\\", "/")
        processed.append({
            "source": rel_path,
            "new_path": out_rel,
            "stats": stats,
        })

    return jsonify({
        "success": len(errors) == 0,
        "processed": processed,
        "errors": errors,
    })


@app.route("/api/preview-transfer", methods=["POST"])
def preview_transfer():
    """Return a base64 PNG preview of color transfer without saving to disk."""
    data = request.json or {}
    base_rel = data.get("base_path", "")
    palette_rel = data.get("palette_path", "")
    protected_colors = data.get("protected_colors") or []
    excluded_donor_colors = data.get("excluded_donor_colors") or []

    if not isinstance(protected_colors, list) or not isinstance(excluded_donor_colors, list):
        return jsonify({"error": "Color filter lists must be arrays"}), 400

    try:
        base_full = resolve_texture_path(base_rel)
        palette_full = resolve_texture_path(palette_rel)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    if not base_full.is_file() or not palette_full.is_file():
        return jsonify({"error": "Texture not found"}), 404

    try:
        result_img, stats = compute_transferred_image(
            base_full,
            palette_full,
            protected_colors=protected_colors,
            excluded_donor_colors=excluded_donor_colors,
        )
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    return jsonify({
        "preview_data_url": image_to_data_url(result_img),
        "stats": stats,
    })


@app.route("/api/transfer-colors", methods=["POST"])
def transfer_colors():
    """Apply luminance-mapped colors from a donor texture onto a base texture."""
    data = request.json or {}
    base_rel = data.get("base_path", "")
    palette_rel = data.get("palette_path", "")
    save_as_new = bool(data.get("save_as_new", True))
    custom_name = (data.get("custom_name") or "").strip()
    protected_colors = data.get("protected_colors") or []
    excluded_donor_colors = data.get("excluded_donor_colors") or []

    if not isinstance(protected_colors, list) or not isinstance(excluded_donor_colors, list):
        return jsonify({"error": "Color filter lists must be arrays"}), 400

    try:
        base_full = resolve_texture_path(base_rel)
        palette_full = resolve_texture_path(palette_rel)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    if not base_full.is_file() or not palette_full.is_file():
        return jsonify({"error": "Texture not found"}), 404

    try:
        result_img, stats = compute_transferred_image(
            base_full,
            palette_full,
            protected_colors=protected_colors,
            excluded_donor_colors=excluded_donor_colors,
        )
        out_rel = save_edited_image(
            base_full,
            result_img,
            save_as_new,
            custom_name,
            palette_full.stem,
        )
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    return jsonify({"success": True, "new_path": out_rel, "stats": stats})


@app.route("/api/preview-swap", methods=["POST"])
def preview_swap():
    """Return a base64 PNG preview of swapping a single palette color."""
    data = request.json or {}
    rel_path = data.get("path", "")
    source_color = data.get("source_color", "")
    target_color = data.get("target_color", "")

    try:
        full_path = resolve_texture_path(rel_path)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    if not full_path.is_file():
        return jsonify({"error": "Texture not found"}), 404

    try:
        result_img, replaced_pixels = compute_color_swap_image(
            full_path, source_color, target_color
        )
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    return jsonify({
        "preview_data_url": image_to_data_url(result_img),
        "replaced_pixels": replaced_pixels,
    })


@app.route("/api/swap-color", methods=["POST"])
def swap_color():
    """Replace a single palette color and save as a copy or overwrite."""
    data = request.json or {}
    rel_path = data.get("path", "")
    source_color = data.get("source_color", "")
    target_color = data.get("target_color", "")
    save_as_new = bool(data.get("save_as_new", True))
    custom_name = (data.get("custom_name") or "").strip()

    try:
        full_path = resolve_texture_path(rel_path)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    if not full_path.is_file():
        return jsonify({"error": "Texture not found"}), 404

    try:
        result_img, replaced_pixels = compute_color_swap_image(
            full_path, source_color, target_color
        )
        out_rel = save_edited_image(
            full_path, result_img, save_as_new, custom_name, "swap"
        )
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    return jsonify({
        "success": True,
        "new_path": out_rel,
        "replaced_pixels": replaced_pixels,
    })


@app.route("/api/preview-adjust", methods=["POST"])
def preview_adjust():
    """Return a base64 PNG preview of hue/saturation/brightness/contrast edits."""
    data = request.json or {}
    rel_path = data.get("path", "")

    try:
        full_path = resolve_texture_path(rel_path)
        hue, saturation, brightness, contrast = parse_adjustment_params(data)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    if not full_path.is_file():
        return jsonify({"error": "Texture not found"}), 404

    result_img = compute_adjusted_image(
        full_path,
        hue_shift=hue,
        saturation=saturation,
        brightness=brightness,
        contrast=contrast,
    )
    return jsonify({
        "preview_data_url": image_to_data_url(result_img),
    })


@app.route("/api/adjust-color", methods=["POST"])
def adjust_color():
    """Apply hue/saturation/brightness/contrast edits and save to disk."""
    data = request.json or {}
    rel_path = data.get("path", "")
    save_as_new = bool(data.get("save_as_new", True))
    custom_name = (data.get("custom_name") or "").strip()

    try:
        full_path = resolve_texture_path(rel_path)
        hue, saturation, brightness, contrast = parse_adjustment_params(data)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    if not full_path.is_file():
        return jsonify({"error": "Texture not found"}), 404

    try:
        result_img = compute_adjusted_image(
            full_path,
            hue_shift=hue,
            saturation=saturation,
            brightness=brightness,
            contrast=contrast,
        )
        out_rel = save_edited_image(
            full_path, result_img, save_as_new, custom_name, "adj"
        )
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    return jsonify({"success": True, "new_path": out_rel})


@app.route("/api/save-pixels", methods=["POST"])
def save_pixels():
    """Save edited pixel art PNG data from the built-in canvas editor."""
    data = request.json or {}
    rel_path = data.get("path", "")
    image_data_url = data.get("image_data_url", "")
    save_as_new = bool(data.get("save_as_new", True))
    custom_name = (data.get("custom_name") or "").strip()

    try:
        full_path = resolve_texture_path(rel_path)
        edited_img = decode_data_url_image(image_data_url)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    if not full_path.is_file():
        return jsonify({"error": "Texture not found"}), 404

    try:
        out_rel = save_edited_image(
            full_path, edited_img, save_as_new, custom_name, "edit"
        )
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    return jsonify({
        "success": True,
        "new_path": out_rel,
        "width": edited_img.width,
        "height": edited_img.height,
    })


def parse_bg_removal_params(data: dict) -> tuple[str, str, int]:
    """Parse background removal color, mode, and tolerance parameters."""
    bg_color = (data.get("bg_color") or "").strip()
    mode = (data.get("mode") or "flood").strip().lower()
    if mode not in {"flood", "global"}:
        raise ValueError("Removal mode must be 'flood' or 'global'")

    try:
        tolerance = int(data.get("tolerance", 0))
    except (TypeError, ValueError) as exc:
        raise ValueError("Tolerance must be an integer") from exc

    tolerance = max(0, min(255, tolerance))
    return bg_color, mode, tolerance


@app.route("/api/preview-remove-bg", methods=["POST"])
def preview_remove_bg():
    """Return a base64 PNG preview of background removal without saving to disk."""
    data = request.json or {}
    rel_path = data.get("path", "")

    try:
        full_path = resolve_texture_path(rel_path)
        bg_color, mode, tolerance = parse_bg_removal_params(data)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    if not full_path.is_file():
        return jsonify({"error": "Texture not found"}), 404

    try:
        result_img, removed_pixels = compute_background_removed_image(
            full_path, bg_color, mode=mode, tolerance=tolerance
        )
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    return jsonify({
        "preview_data_url": image_to_data_url(result_img),
        "removed_pixels": removed_pixels,
    })


@app.route("/api/remove-bg", methods=["POST"])
def remove_bg():
    """Remove a background color and save as a copy or overwrite the original."""
    data = request.json or {}
    rel_path = data.get("path", "")
    save_as_new = bool(data.get("save_as_new", True))
    custom_name = (data.get("custom_name") or "").strip()

    try:
        full_path = resolve_texture_path(rel_path)
        bg_color, mode, tolerance = parse_bg_removal_params(data)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    if not full_path.is_file():
        return jsonify({"error": "Texture not found"}), 404

    try:
        result_img, removed_pixels = compute_background_removed_image(
            full_path, bg_color, mode=mode, tolerance=tolerance
        )
        out_rel = save_edited_image(
            full_path, result_img, save_as_new, custom_name, "nobg"
        )
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    return jsonify({
        "success": True,
        "new_path": out_rel,
        "removed_pixels": removed_pixels,
    })


@app.route("/api/batch-remove-bg", methods=["POST"])
def batch_remove_bg():
    """Remove background color across multiple selected textures."""
    data = request.json or {}
    paths = data.get("paths") or []
    save_as_new = bool(data.get("save_as_new", True))
    suffix = (data.get("suffix") or "_nobg").strip()

    if not isinstance(paths, list) or len(paths) == 0:
        return jsonify({"error": "No textures selected"}), 400

    if save_as_new and ("/" in suffix or "\\" in suffix):
        return jsonify({"error": "Suffix cannot contain path separators"}), 400

    try:
        bg_color, mode, tolerance = parse_bg_removal_params(data)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    auto_detect = bg_color.lower() == "auto"
    resolved_root = get_active_textures_dir().resolve()
    processed = []
    errors = []

    for rel_path in paths:
        try:
            full_path = resolve_texture_path(rel_path)
        except ValueError:
            errors.append(f"{rel_path}: invalid path")
            continue

        if not full_path.is_file():
            errors.append(f"{rel_path}: not found")
            continue

        chosen_bg = detect_border_bg_hex(full_path) if auto_detect else bg_color
        if not chosen_bg:
            # Borders are already transparent when auto-detecting; skip cleanly
            processed.append({
                "source": rel_path,
                "new_path": rel_path,
                "removed_pixels": 0,
                "skipped": True,
            })
            continue

        try:
            result_img, removed_pixels = compute_background_removed_image(
                full_path, chosen_bg, mode=mode, tolerance=tolerance
            )
            if save_as_new:
                out_name = sanitize_png_name(
                    f"{full_path.stem}{suffix}.png", full_path.name
                )
                out_full = (full_path.parent / out_name).resolve()
                if resolved_root not in out_full.parents:
                    errors.append(f"{rel_path}: invalid output path")
                    continue
                result_img.save(out_full)
                out_rel = str(out_full.relative_to(resolved_root)).replace("\\", "/")
            else:
                result_img.save(full_path)
                out_rel = rel_path
        except ValueError as exc:
            errors.append(f"{rel_path}: {exc}")
            continue

        processed.append({
            "source": rel_path,
            "new_path": out_rel,
            "removed_pixels": removed_pixels,
        })

    return jsonify({
        "success": len(errors) == 0,
        "processed": processed,
        "errors": errors,
    })


def _parse_reduce_palette_params(data: dict) -> tuple[str, int, int]:
    mode = (data.get("mode") or "target_count").strip().lower()
    if mode not in {"target_count", "merge_similar"}:
        raise ValueError("Mode must be 'target_count' or 'merge_similar'")
    try:
        target_colors = max(2, min(64, int(data.get("target_colors", 8))))
        merge_threshold = max(0, min(120, int(data.get("merge_threshold", 18))))
    except (TypeError, ValueError) as exc:
        raise ValueError("Reduction parameters must be integers") from exc
    return mode, target_colors, merge_threshold


@app.route("/api/preview-reduce-palette", methods=["POST"])
def preview_reduce_palette():
    """Return a base64 PNG preview and color counts for palette reduction/smoothing."""
    data = request.json or {}
    rel_path = data.get("path", "")

    try:
        full_path = resolve_texture_path(rel_path)
        mode, target_colors, merge_threshold = _parse_reduce_palette_params(data)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    if not full_path.is_file():
        return jsonify({"error": "Texture not found"}), 404

    result_img, before_colors, after_colors = compute_reduced_palette_image(
        full_path,
        mode=mode,
        target_colors=target_colors,
        merge_threshold=merge_threshold,
    )
    return jsonify({
        "preview_data_url": image_to_data_url(result_img),
        "before_colors": before_colors,
        "after_colors": after_colors,
    })


@app.route("/api/reduce-palette", methods=["POST"])
def reduce_palette():
    """Reduce or merge texture palette colors and save as a copy or overwrite."""
    data = request.json or {}
    rel_path = data.get("path", "")
    save_as_new = bool(data.get("save_as_new", True))
    custom_name = (data.get("custom_name") or "").strip()

    try:
        full_path = resolve_texture_path(rel_path)
        mode, target_colors, merge_threshold = _parse_reduce_palette_params(data)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    if not full_path.is_file():
        return jsonify({"error": "Texture not found"}), 404

    result_img, before_colors, after_colors = compute_reduced_palette_image(
        full_path,
        mode=mode,
        target_colors=target_colors,
        merge_threshold=merge_threshold,
    )
    try:
        out_rel = save_edited_image(
            full_path, result_img, save_as_new, custom_name, "reduced"
        )
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    return jsonify({
        "success": True,
        "new_path": out_rel,
        "before_colors": before_colors,
        "after_colors": after_colors,
    })


def _parse_subtle_variant_params(data: dict) -> tuple[int, int, int, float, float, bool]:
    try:
        seed = int(data.get("seed", 1))
        shift_x = max(-16, min(16, int(data.get("shift_x", 0))))
        shift_y = max(-16, min(16, int(data.get("shift_y", 0))))
        micro_swap = max(0.0, min(1.0, float(data.get("micro_swap", 0.15))))
        tone_jitter = max(0.0, min(0.25, float(data.get("tone_jitter", 0.04))))
        preserve_palette = bool(data.get("preserve_palette", True))
    except (TypeError, ValueError) as exc:
        raise ValueError("Invalid subtle variant parameters") from exc
    return seed, shift_x, shift_y, micro_swap, tone_jitter, preserve_palette


@app.route("/api/preview-subtle-variant", methods=["POST"])
def preview_subtle_variant():
    """Return a base64 PNG preview of a subtle surface-texture variation."""
    data = request.json or {}
    rel_path = data.get("path", "")

    try:
        full_path = resolve_texture_path(rel_path)
        seed, shift_x, shift_y, micro_swap, tone_jitter, preserve_palette = (
            _parse_subtle_variant_params(data)
        )
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    if not full_path.is_file():
        return jsonify({"error": "Texture not found"}), 404

    result_img, before_colors, after_colors = compute_subtle_variant_image(
        full_path,
        seed=seed,
        shift_x=shift_x,
        shift_y=shift_y,
        micro_swap=micro_swap,
        tone_jitter=tone_jitter,
        preserve_palette=preserve_palette,
    )
    return jsonify({
        "preview_data_url": image_to_data_url(result_img),
        "before_colors": before_colors,
        "after_colors": after_colors,
    })


@app.route("/api/subtle-variant", methods=["POST"])
def subtle_variant():
    """Generate a subtle surface-texture variation and save to disk."""
    data = request.json or {}
    rel_path = data.get("path", "")
    save_as_new = bool(data.get("save_as_new", True))
    custom_name = (data.get("custom_name") or "").strip()

    try:
        full_path = resolve_texture_path(rel_path)
        seed, shift_x, shift_y, micro_swap, tone_jitter, preserve_palette = (
            _parse_subtle_variant_params(data)
        )
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    if not full_path.is_file():
        return jsonify({"error": "Texture not found"}), 404

    result_img, before_colors, after_colors = compute_subtle_variant_image(
        full_path,
        seed=seed,
        shift_x=shift_x,
        shift_y=shift_y,
        micro_swap=micro_swap,
        tone_jitter=tone_jitter,
        preserve_palette=preserve_palette,
    )
    try:
        out_rel = save_edited_image(
            full_path, result_img, save_as_new, custom_name, "var"
        )
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    return jsonify({
        "success": True,
        "new_path": out_rel,
        "before_colors": before_colors,
        "after_colors": after_colors,
    })


def _parse_shape_variant_params(data: dict) -> tuple[int, float, bool, int]:
    try:
        seed = int(data.get("seed", 1))
        intensity = max(0.0, min(1.0, float(data.get("intensity", 0.35))))
        flip_h = bool(data.get("flip_h", False))
        shift_y = max(-8, min(8, int(data.get("shift_y", 0))))
    except (TypeError, ValueError) as exc:
        raise ValueError("Invalid shape variant parameters") from exc
    return seed, intensity, flip_h, shift_y


@app.route("/api/preview-shape-variant", methods=["POST"])
def preview_shape_variant():
    """Return a base64 PNG preview of a cut-out silhouette shape variation."""
    data = request.json or {}
    rel_path = data.get("path", "")

    try:
        full_path = resolve_texture_path(rel_path)
        seed, intensity, flip_h, shift_y = _parse_shape_variant_params(data)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    if not full_path.is_file():
        return jsonify({"error": "Texture not found"}), 404

    result_img = compute_shape_variant_image(
        full_path,
        seed=seed,
        intensity=intensity,
        flip_h=flip_h,
        shift_y=shift_y,
    )
    return jsonify({"preview_data_url": image_to_data_url(result_img)})


@app.route("/api/shape-variant", methods=["POST"])
def shape_variant():
    """Generate a cut-out silhouette shape variation and save to disk."""
    data = request.json or {}
    rel_path = data.get("path", "")
    save_as_new = bool(data.get("save_as_new", True))
    custom_name = (data.get("custom_name") or "").strip()

    try:
        full_path = resolve_texture_path(rel_path)
        seed, intensity, flip_h, shift_y = _parse_shape_variant_params(data)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    if not full_path.is_file():
        return jsonify({"error": "Texture not found"}), 404

    result_img = compute_shape_variant_image(
        full_path,
        seed=seed,
        intensity=intensity,
        flip_h=flip_h,
        shift_y=shift_y,
    )
    try:
        out_rel = save_edited_image(
            full_path, result_img, save_as_new, custom_name, "shape"
        )
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    return jsonify({"success": True, "new_path": out_rel})


def _parse_smooth_tiling_params(data: dict) -> tuple[int, float, str, int]:
    mode = (data.get("mode") or "palette_locked").strip().lower()
    if mode not in {"palette_locked", "dither_stitch"}:
        raise ValueError("Mode must be 'palette_locked' or 'dither_stitch'")
    try:
        edge_width = max(1, min(8, int(data.get("edge_width", 2))))
        strength = max(0.0, min(1.0, float(data.get("strength", 0.5))))
        seed = int(data.get("seed", 1))
    except (TypeError, ValueError) as exc:
        raise ValueError("Invalid tiling smoother parameters") from exc
    return edge_width, strength, mode, seed


@app.route("/api/preview-smooth-tiling", methods=["POST"])
def preview_smooth_tiling():
    """Return a base64 PNG preview with smoothed border and corner seams."""
    data = request.json or {}
    rel_path = data.get("path", "")

    try:
        full_path = resolve_texture_path(rel_path)
        edge_width, strength, mode, seed = _parse_smooth_tiling_params(data)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    if not full_path.is_file():
        return jsonify({"error": "Texture not found"}), 404

    result_img, before_colors, after_colors = compute_smoothed_tiling_image(
        full_path,
        edge_width=edge_width,
        strength=strength,
        mode=mode,
        seed=seed,
    )
    return jsonify({
        "preview_data_url": image_to_data_url(result_img),
        "before_colors": before_colors,
        "after_colors": after_colors,
    })


@app.route("/api/smooth-tiling", methods=["POST"])
def smooth_tiling():
    """Smooth opposing border/corner seams without adding off-palette colors and save."""
    data = request.json or {}
    rel_path = data.get("path", "")
    save_as_new = bool(data.get("save_as_new", True))
    custom_name = (data.get("custom_name") or "").strip()

    try:
        full_path = resolve_texture_path(rel_path)
        edge_width, strength, mode, seed = _parse_smooth_tiling_params(data)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    if not full_path.is_file():
        return jsonify({"error": "Texture not found"}), 404

    result_img, before_colors, after_colors = compute_smoothed_tiling_image(
        full_path,
        edge_width=edge_width,
        strength=strength,
        mode=mode,
        seed=seed,
    )
    try:
        out_rel = save_edited_image(
            full_path, result_img, save_as_new, custom_name, "tiled"
        )
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400

    return jsonify({
        "success": True,
        "new_path": out_rel,
        "before_colors": before_colors,
        "after_colors": after_colors,
    })


if __name__ == "__main__":
    print(f"VoxelTextureTools running! Textures directory: {TEXTURES_DIR}")
    app.run(debug=True, port=5000)
