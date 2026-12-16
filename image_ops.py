import base64
from collections import deque
from io import BytesIO
from pathlib import Path
import re
import numpy as np
from PIL import Image

HEX_COLOR_RE = re.compile(r"^#?([0-9a-fA-F]{6})$")


def image_to_data_url(img: Image.Image) -> str:
    """Encode a PIL Image as a PNG data URL."""
    buffer = BytesIO()
    img.save(buffer, format="PNG")
    b64_data = base64.b64encode(buffer.getvalue()).decode("ascii")
    return f"data:image/png;base64,{b64_data}"


def parse_hex_color(hex_str: str) -> tuple[int, int, int]:
    """Parse a #RRGGBB or RRGGBB hex color string into an RGB tuple."""
    match = HEX_COLOR_RE.match((hex_str or "").strip())
    if not match:
        raise ValueError("Invalid hex color")
    raw = match.group(1)
    return int(raw[0:2], 16), int(raw[2:4], 16), int(raw[4:6], 16)


def extract_palette(image_path: Path) -> list[dict]:
    """Return the visible color palette of a texture sorted by pixel count."""
    with Image.open(image_path).convert("RGBA") as img:
        arr = np.array(img)
        visible_pixels = arr[arr[:, :, 3] > 0][:, :3]
        if len(visible_pixels) == 0:
            return []

        unique_colors, counts = np.unique(visible_pixels, axis=0, return_counts=True)
        order = np.argsort(-counts)
        palette = []
        for idx in order:
            r, g, b = unique_colors[idx]
            palette.append({
                "hex": f"#{r:02x}{g:02x}{b:02x}",
                "count": int(counts[idx]),
            })
        return palette


def _perceived_luminance(rgb: np.ndarray) -> np.ndarray:
    """Compute Rec.601 perceived luminance for an Nx3 RGB array."""
    return 0.299 * rgb[:, 0] + 0.587 * rgb[:, 1] + 0.114 * rgb[:, 2]


def compute_transferred_image(
    base_path: Path,
    palette_path: Path,
    protected_colors: list[str] | None = None,
    excluded_donor_colors: list[str] | None = None,
) -> tuple[Image.Image, dict]:
    """Map donor colors onto a base texture using a matched-size luminance ramp."""
    protected_rgb_set = {
        parse_hex_color(c)
        for c in (protected_colors or [])
        if (c or "").strip()
    }
    excluded_donor_rgb_set = {
        parse_hex_color(c)
        for c in (excluded_donor_colors or [])
        if (c or "").strip()
    }

    with Image.open(base_path) as base_src:
        base_img = base_src.convert("RGBA")
    with Image.open(palette_path) as donor_src:
        donor_img = donor_src.convert("RGBA")

    base_arr = np.array(base_img)
    donor_arr = np.array(donor_img)

    donor_pixels = donor_arr[donor_arr[:, :, 3] > 0][:, :3]
    if len(donor_pixels) == 0:
        raise ValueError("Donor texture has no visible pixels")

    if excluded_donor_rgb_set:
        keep_mask = np.ones(len(donor_pixels), dtype=bool)
        for er, eg, eb in excluded_donor_rgb_set:
            keep_mask &= ~(
                (donor_pixels[:, 0] == er)
                & (donor_pixels[:, 1] == eg)
                & (donor_pixels[:, 2] == eb)
            )
        donor_pixels = donor_pixels[keep_mask]
        if len(donor_pixels) == 0:
            raise ValueError("All donor colors are excluded")

    # Deduplicate donor colors and sort deterministically from darkest to lightest
    unique_donor = np.unique(donor_pixels, axis=0)
    donor_lum = _perceived_luminance(unique_donor)
    donor_order = np.lexsort(
        (unique_donor[:, 2], unique_donor[:, 1], unique_donor[:, 0], donor_lum)
    )
    sorted_donor = unique_donor[donor_order]
    m_donor = len(sorted_donor)

    alpha_mask = base_arr[:, :, 3] > 0
    if not np.any(alpha_mask):
        return base_img, {
            "base_colors": 0,
            "donor_colors": int(m_donor),
            "result_colors": 0,
            "protected_count": 0,
            "transferred_colors": 0,
        }

    total_base_colors = len(np.unique(base_arr[alpha_mask][:, :3], axis=0))

    # Exclude protected colors from replacement while keeping alpha untouched
    protected_mask = np.zeros(base_arr.shape[:2], dtype=bool)
    for pr, pg, pb in protected_rgb_set:
        protected_mask |= (
            alpha_mask
            & (base_arr[:, :, 0] == pr)
            & (base_arr[:, :, 1] == pg)
            & (base_arr[:, :, 2] == pb)
        )

    transfer_mask = alpha_mask & ~protected_mask
    if not np.any(transfer_mask):
        return base_img, {
            "base_colors": int(total_base_colors),
            "donor_colors": int(m_donor),
            "result_colors": int(total_base_colors),
            "protected_count": int(len(protected_rgb_set)),
            "transferred_colors": 0,
        }

    # Deduplicate transferable base visible colors so each tonal level maps cleanly
    base_visible_rgb = base_arr[transfer_mask][:, :3]
    unique_base, inverse_idx = np.unique(
        base_visible_rgb, axis=0, return_inverse=True
    )
    k_base = len(unique_base)

    base_lum = _perceived_luminance(unique_base)
    base_order = np.lexsort(
        (unique_base[:, 2], unique_base[:, 1], unique_base[:, 0], base_lum)
    )

    # Build a smoothly interpolated K-color ramp from the M-color donor palette
    if m_donor == 1:
        ramp = np.repeat(sorted_donor.astype(float), k_base, axis=0)
    else:
        donor_pos = np.linspace(0.0, 1.0, m_donor)
        target_pos = (
            np.array([0.5]) if k_base == 1 else np.linspace(0.0, 1.0, k_base)
        )
        ramp = np.column_stack([
            np.interp(target_pos, donor_pos, sorted_donor[:, c].astype(float))
            for c in range(3)
        ])

    ramp_u8 = np.clip(np.rint(ramp), 0, 255).astype(np.uint8)
    mapped_unique = np.empty_like(unique_base)
    mapped_unique[base_order] = ramp_u8

    result_arr = base_arr.copy()
    result_arr[transfer_mask, :3] = mapped_unique[inverse_idx]

    result_colors = len(np.unique(result_arr[alpha_mask][:, :3], axis=0))
    stats = {
        "base_colors": int(total_base_colors),
        "donor_colors": int(m_donor),
        "result_colors": int(result_colors),
        "protected_count": int(len(protected_rgb_set)),
        "excluded_donor_count": int(len(excluded_donor_rgb_set)),
        "transferred_colors": int(k_base),
    }
    return Image.fromarray(result_arr), stats


def compute_color_swap_image(
    image_path: Path, source_hex: str, target_hex: str
) -> tuple[Image.Image, int]:
    """Replace all visible pixels matching source_hex with target_hex, keeping alpha."""
    sr, sg, sb = parse_hex_color(source_hex)
    tr, tg, tb = parse_hex_color(target_hex)

    with Image.open(image_path) as src:
        arr = np.array(src.convert("RGBA"))

    match_mask = (
        (arr[:, :, 3] > 0)
        & (arr[:, :, 0] == sr)
        & (arr[:, :, 1] == sg)
        & (arr[:, :, 2] == sb)
    )
    result_arr = arr.copy()
    result_arr[match_mask, 0] = tr
    result_arr[match_mask, 1] = tg
    result_arr[match_mask, 2] = tb

    return Image.fromarray(result_arr), int(match_mask.sum())


def _rgb_to_hsv(rgb: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Vectorized RGB [0, 1] to HSV conversion for an Nx3 array."""
    r, g, b = rgb[:, 0], rgb[:, 1], rgb[:, 2]
    max_c = np.maximum(np.maximum(r, g), b)
    min_c = np.minimum(np.minimum(r, g), b)
    delta = max_c - min_c

    h = np.zeros_like(max_c)
    non_zero = delta > 1e-8

    mask_r = non_zero & (max_c == r)
    mask_g = non_zero & (max_c == g) & ~mask_r
    mask_b = non_zero & ~mask_r & ~mask_g

    h[mask_r] = ((g[mask_r] - b[mask_r]) / delta[mask_r]) % 6.0
    h[mask_g] = ((b[mask_g] - r[mask_g]) / delta[mask_g]) + 2.0
    h[mask_b] = ((r[mask_b] - g[mask_b]) / delta[mask_b]) + 4.0
    h = (h / 6.0) % 1.0

    s = np.zeros_like(max_c)
    non_zero_v = max_c > 1e-8
    s[non_zero_v] = delta[non_zero_v] / max_c[non_zero_v]

    return h, s, max_c


def _hsv_to_rgb(
    h: np.ndarray, s: np.ndarray, v: np.ndarray
) -> np.ndarray:
    """Vectorized HSV to RGB [0, 1] conversion returning an Nx3 array."""
    h6 = (h % 1.0) * 6.0
    i = np.floor(h6).astype(int) % 6
    f = h6 - np.floor(h6)
    p = v * (1.0 - s)
    q = v * (1.0 - s * f)
    t = v * (1.0 - s * (1.0 - f))

    rgb = np.empty((len(h), 3), dtype=float)
    m0 = i == 0
    m1 = i == 1
    m2 = i == 2
    m3 = i == 3
    m4 = i == 4
    m5 = i == 5

    rgb[m0] = np.column_stack([v[m0], t[m0], p[m0]])
    rgb[m1] = np.column_stack([q[m1], v[m1], p[m1]])
    rgb[m2] = np.column_stack([p[m2], v[m2], t[m2]])
    rgb[m3] = np.column_stack([p[m3], q[m3], v[m3]])
    rgb[m4] = np.column_stack([t[m4], p[m4], v[m4]])
    rgb[m5] = np.column_stack([v[m5], p[m5], q[m5]])
    return rgb


def compute_adjusted_image(
    image_path: Path,
    hue_shift: float = 0.0,
    saturation: float = 1.0,
    brightness: float = 1.0,
    contrast: float = 1.0,
) -> Image.Image:
    """Apply hue, saturation, brightness, and contrast adjustments preserving alpha."""
    with Image.open(image_path) as src:
        arr = np.array(src.convert("RGBA"))

    result_arr = arr.copy()
    alpha_mask = arr[:, :, 3] > 0
    if not np.any(alpha_mask):
        return Image.fromarray(result_arr)

    rgb = arr[alpha_mask][:, :3].astype(float) / 255.0

    if hue_shift != 0.0 or saturation != 1.0:
        h, s, v = _rgb_to_hsv(rgb)
        h = (h + (hue_shift / 360.0)) % 1.0
        s = np.clip(s * saturation, 0.0, 1.0)
        rgb = _hsv_to_rgb(h, s, v)

    if brightness != 1.0:
        rgb = rgb * brightness

    if contrast != 1.0:
        rgb = (rgb - 0.5) * contrast + 0.5

    rgb_u8 = np.clip(np.rint(rgb * 255.0), 0, 255).astype(np.uint8)
    result_arr[alpha_mask, :3] = rgb_u8
    return Image.fromarray(result_arr)


def decode_data_url_image(data_url: str) -> Image.Image:
    """Decode a base64 PNG data URL into an RGBA PIL Image."""
    raw = (data_url or "").strip()
    prefix = "data:image/png;base64,"
    if not raw.startswith(prefix):
        raise ValueError("Invalid PNG data URL")

    b64_payload = raw[len(prefix):]
    if not b64_payload:
        raise ValueError("Empty image payload")

    try:
        binary = base64.b64decode(b64_payload, validate=True)
        with Image.open(BytesIO(binary)) as img:
            rgba = img.convert("RGBA")
            rgba.load()
    except Exception as exc:
        raise ValueError(f"Invalid PNG image data: {exc}") from exc

    if rgba.width <= 0 or rgba.height <= 0:
        raise ValueError("Image dimensions must be positive")
    return rgba


def detect_border_bg_hex(image_path: Path) -> str | None:
    """Detect the most frequent visible RGB color along the image borders."""
    with Image.open(image_path) as src:
        arr = np.array(src.convert("RGBA"))

    height, width = arr.shape[:2]
    if height == 0 or width == 0:
        return None

    border_mask = np.zeros((height, width), dtype=bool)
    border_mask[0, :] = True
    border_mask[-1, :] = True
    border_mask[:, 0] = True
    border_mask[:, -1] = True

    visible_border = arr[border_mask & (arr[:, :, 3] > 0)][:, :3]
    if len(visible_border) == 0:
        return None

    unique_colors, counts = np.unique(visible_border, axis=0, return_counts=True)
    r, g, b = unique_colors[int(np.argmax(counts))]
    return f"#{r:02x}{g:02x}{b:02x}"


def compute_background_removed_image(
    image_path: Path,
    bg_hex: str,
    mode: str = "flood",
    tolerance: int = 0,
) -> tuple[Image.Image, int]:
    """Remove background pixels via edge flood-fill or global color match."""
    br, bg, bb = parse_hex_color(bg_hex)
    clean_mode = (mode or "flood").strip().lower()
    if clean_mode not in {"flood", "global"}:
        raise ValueError("Background removal mode must be 'flood' or 'global'")

    tol = max(0, min(255, int(tolerance)))

    with Image.open(image_path) as src:
        arr = np.array(src.convert("RGBA"))

    height, width = arr.shape[:2]
    rgb_i16 = arr[:, :, :3].astype(np.int16)
    color_match = (
        (arr[:, :, 3] > 0)
        & (np.abs(rgb_i16[:, :, 0] - br) <= tol)
        & (np.abs(rgb_i16[:, :, 1] - bg) <= tol)
        & (np.abs(rgb_i16[:, :, 2] - bb) <= tol)
    )

    if clean_mode == "global":
        remove_mask = color_match
    else:
        remove_mask = np.zeros((height, width), dtype=bool)
        queue: deque[tuple[int, int]] = deque()

        for x in range(width):
            if color_match[0, x] and not remove_mask[0, x]:
                remove_mask[0, x] = True
                queue.append((0, x))
            if height > 1 and color_match[height - 1, x] and not remove_mask[height - 1, x]:
                remove_mask[height - 1, x] = True
                queue.append((height - 1, x))

        for y in range(1, height - 1):
            if color_match[y, 0] and not remove_mask[y, 0]:
                remove_mask[y, 0] = True
                queue.append((y, 0))
            if width > 1 and color_match[y, width - 1] and not remove_mask[y, width - 1]:
                remove_mask[y, width - 1] = True
                queue.append((y, width - 1))

        while queue:
            cy, cx = queue.popleft()
            if cy > 0 and color_match[cy - 1, cx] and not remove_mask[cy - 1, cx]:
                remove_mask[cy - 1, cx] = True
                queue.append((cy - 1, cx))
            if cy + 1 < height and color_match[cy + 1, cx] and not remove_mask[cy + 1, cx]:
                remove_mask[cy + 1, cx] = True
                queue.append((cy + 1, cx))
            if cx > 0 and color_match[cy, cx - 1] and not remove_mask[cy, cx - 1]:
                remove_mask[cy, cx - 1] = True
                queue.append((cy, cx - 1))
            if cx + 1 < width and color_match[cy, cx + 1] and not remove_mask[cy, cx + 1]:
                remove_mask[cy, cx + 1] = True
                queue.append((cy, cx + 1))

    result_arr = arr.copy()
    result_arr[remove_mask] = [0, 0, 0, 0]
    return Image.fromarray(result_arr), int(remove_mask.sum())


def _iter_frame_slices(height: int, width: int) -> list[tuple[int, int]]:
    """Split vertical sprite strips (H > W and H % W == 0) into square frame row slices."""
    if width > 0 and height > width and height % width == 0:
        return [(idx * width, (idx + 1) * width) for idx in range(height // width)]
    return [(0, height)]


def compute_reduced_palette_image(
    image_path: Path,
    mode: str = "target_count",
    target_colors: int = 8,
    merge_threshold: int = 18,
) -> tuple[Image.Image, int, int]:
    """
    Reduce distinct visible colors via Median Cut quantization or Euclidean color merging
    while keeping alpha transparency unchanged.
    Returns (result_image, before_color_count, after_color_count).
    """
    with Image.open(image_path) as img:
        rgba = img.convert("RGBA")

    arr = np.array(rgba, dtype=np.uint8)
    alpha = arr[:, :, 3]
    visible_mask = alpha > 0

    if not visible_mask.any():
        return Image.fromarray(arr), 0, 0

    visible_rgb = arr[visible_mask, :3]
    unique_colors, inverse, counts = np.unique(
        visible_rgb, axis=0, return_inverse=True, return_counts=True
    )
    before_colors = int(len(unique_colors))
    result_arr = arr.copy()

    if mode == "merge_similar":
        threshold = max(0, min(120, int(merge_threshold)))
        if threshold > 0 and before_colors > 1:
            thresh_sq = float(threshold * threshold)
            order = np.argsort(-counts, kind="mergesort")
            cluster_sums: list[np.ndarray] = []
            cluster_counts: list[int] = []
            cluster_of_unique = np.zeros(before_colors, dtype=np.int32)

            for idx in order:
                color = unique_colors[idx].astype(np.float64)
                px_count = int(counts[idx])
                if cluster_sums:
                    centroids = np.array(
                        [s / c for s, c in zip(cluster_sums, cluster_counts)],
                        dtype=np.float64,
                    )
                    dists = np.sum((centroids - color) ** 2, axis=1)
                    best_cluster = int(np.argmin(dists))
                    if float(dists[best_cluster]) <= thresh_sq:
                        cluster_sums[best_cluster] += color * px_count
                        cluster_counts[best_cluster] += px_count
                        cluster_of_unique[idx] = best_cluster
                        continue
                new_cluster_id = len(cluster_sums)
                cluster_sums.append(color * px_count)
                cluster_counts.append(px_count)
                cluster_of_unique[idx] = new_cluster_id

            merged_palette = np.clip(
                np.round([s / c for s, c in zip(cluster_sums, cluster_counts)]),
                0,
                255,
            ).astype(np.uint8)
            result_arr[visible_mask, :3] = merged_palette[cluster_of_unique[inverse]]
    else:
        clamped_target = max(2, min(64, int(target_colors)))
        if before_colors > clamped_target:
            num_visible = int(visible_rgb.shape[0])
            strip_w = min(num_visible, 1024)
            strip_h = (num_visible + strip_w - 1) // strip_w
            packed = np.tile(visible_rgb[0], (strip_w * strip_h, 1)).astype(np.uint8)
            packed[:num_visible] = visible_rgb
            strip_img = Image.fromarray(
                packed.reshape(strip_h, strip_w, 3), mode="RGB"
            )
            quantized = strip_img.quantize(
                colors=clamped_target,
                method=Image.Quantize.MEDIANCUT,
                dither=Image.Dither.NONE,
            ).convert("RGB")
            q_arr = np.array(quantized, dtype=np.uint8).reshape(-1, 3)[:num_visible]
            result_arr[visible_mask, :3] = q_arr

    result_arr[:, :, 3] = alpha
    after_colors = int(len(np.unique(result_arr[visible_mask, :3], axis=0)))
    return Image.fromarray(result_arr), before_colors, after_colors


def compute_subtle_variant_image(
    image_path: Path,
    seed: int = 1,
    shift_x: int = 0,
    shift_y: int = 0,
    micro_swap: float = 0.15,
    tone_jitter: float = 0.04,
    preserve_palette: bool = True,
) -> tuple[Image.Image, int, int]:
    """
    Generate a subtle surface-texture variant using wrapped offsets, local micro-grain swaps,
    and mild tonal adjustments while preserving alpha. When preserve_palette is True,
    tonal nudges step strictly along the texture's existing luminance-sorted palette.
    Returns (result_image, before_color_count, after_color_count).
    """
    with Image.open(image_path) as img:
        rgba = img.convert("RGBA")

    arr = np.array(rgba, dtype=np.uint8)
    height, width = arr.shape[:2]
    visible_full = arr[:, :, 3] > 0
    if not visible_full.any():
        return Image.fromarray(arr), 0, 0

    unique_rgb = np.unique(arr[visible_full, :3], axis=0)
    lum_full = _perceived_luminance(unique_rgb)
    palette_order = np.lexsort(
        (unique_rgb[:, 2], unique_rgb[:, 1], unique_rgb[:, 0], lum_full)
    )
    sorted_palette = unique_rgb[palette_order]
    before_colors = int(len(sorted_palette))
    color_to_idx = {
        (int(c[0]), int(c[1]), int(c[2])): idx for idx, c in enumerate(sorted_palette)
    }

    swap_strength = max(0.0, min(1.0, float(micro_swap)))
    jitter_strength = max(0.0, min(0.25, float(tone_jitter)))
    result_arr = arr.copy()

    for frame_idx, (y0, y1) in enumerate(_iter_frame_slices(height, width)):
        frame = result_arr[y0:y1, :, :].copy()
        fh, fw = frame.shape[:2]
        if shift_x or shift_y:
            frame = np.roll(frame, shift=(int(shift_y), int(shift_x)), axis=(0, 1))

        rng = np.random.default_rng(int(seed) + frame_idx * 9973)

        if swap_strength > 0 and fh > 1 and fw > 1:
            lum = _perceived_luminance(frame[:, :, :3].reshape(-1, 3)).reshape(fh, fw)
            swapped = np.zeros((fh, fw), dtype=bool)
            attempts = max(1, int(round(fh * fw * swap_strength * 0.45)))
            ys = rng.integers(0, fh, size=attempts)
            xs = rng.integers(0, fw, size=attempts)
            dirs = rng.integers(0, 2, size=attempts)
            for k in range(attempts):
                y = int(ys[k])
                x = int(xs[k])
                ny, nx = ((y + 1) % fh, x) if dirs[k] == 0 else (y, (x + 1) % fw)
                if swapped[y, x] or swapped[ny, nx]:
                    continue
                if frame[y, x, 3] == 0 or frame[ny, nx, 3] == 0:
                    continue
                if abs(int(frame[y, x, 3]) - int(frame[ny, nx, 3])) > 16:
                    continue
                if abs(float(lum[y, x]) - float(lum[ny, nx])) > 48.0:
                    continue
                tmp = frame[y, x].copy()
                frame[y, x] = frame[ny, nx]
                frame[ny, nx] = tmp
                swapped[y, x] = True
                swapped[ny, nx] = True

        if jitter_strength > 0:
            vis = frame[:, :, 3] > 0
            if preserve_palette:
                if before_colors > 1:
                    nudge_prob = min(0.65, jitter_strength * 2.2)
                    probs = rng.random(size=(fh, fw))
                    dirs = rng.choice(np.array([-1, 1], dtype=np.int32), size=(fh, fw))
                    ys_vis, xs_vis = np.where(vis & (probs < nudge_prob))
                    for py, px in zip(ys_vis, xs_vis):
                        key = (int(frame[py, px, 0]), int(frame[py, px, 1]), int(frame[py, px, 2]))
                        p_idx = color_to_idx.get(key)
                        if p_idx is None:
                            continue
                        new_idx = max(0, min(before_colors - 1, p_idx + int(dirs[py, px])))
                        frame[py, px, :3] = sorted_palette[new_idx]
            else:
                factors = rng.uniform(
                    1.0 - jitter_strength, 1.0 + jitter_strength, size=(fh, fw, 1)
                )
                rgb_float = frame[:, :, :3].astype(np.float32) * factors
                rgb_clamped = np.clip(np.round(rgb_float), 0, 255).astype(np.uint8)
                frame[vis, :3] = rgb_clamped[vis]

        result_arr[y0:y1, :, :] = frame

    after_colors = int(len(np.unique(result_arr[visible_full, :3], axis=0)))
    return Image.fromarray(result_arr), before_colors, after_colors


def compute_shape_variant_image(
    image_path: Path,
    seed: int = 1,
    intensity: float = 0.35,
    flip_h: bool = False,
    shift_y: int = 0,
) -> Image.Image:
    """
    Generate controlled silhouette variations for cut-out textures with transparent borders
    (vegetation, crystals, corals, ores) via edge erosion/growth, optional H-flip, and Y nudge.
    """
    with Image.open(image_path) as img:
        rgba = img.convert("RGBA")

    arr = np.array(rgba, dtype=np.uint8)
    height, width = arr.shape[:2]
    eff_intensity = max(0.0, min(1.0, float(intensity)))
    dy = int(shift_y)
    result_arr = arr.copy()

    for frame_idx, (y0, y1) in enumerate(_iter_frame_slices(height, width)):
        frame = result_arr[y0:y1, :, :].copy()
        fh, fw = frame.shape[:2]

        if flip_h:
            frame = frame[:, ::-1, :]

        if dy != 0 and abs(dy) < fh:
            shifted = np.zeros_like(frame)
            if dy > 0:
                shifted[dy:, :, :] = frame[: fh - dy, :, :]
            else:
                shifted[: fh + dy, :, :] = frame[-dy:, :, :]
            frame = shifted

        rng = np.random.default_rng(int(seed) + frame_idx * 9973)
        if eff_intensity > 0 and fh >= 3 and fw >= 3:
            orig = frame.copy()
            alpha = orig[:, :, 3]
            opaque = alpha > 0
            erode_candidates: list[tuple[int, int]] = []
            grow_candidates: list[tuple[int, int, list[tuple[int, int]]]] = []

            for y in range(fh):
                for x in range(fw):
                    neighbors: list[tuple[int, int]] = []
                    if y > 0:
                        neighbors.append((y - 1, x))
                    if y + 1 < fh:
                        neighbors.append((y + 1, x))
                    if x > 0:
                        neighbors.append((y, x - 1))
                    if x + 1 < fw:
                        neighbors.append((y, x + 1))

                    opaque_nb = [(ny, nx) for ny, nx in neighbors if opaque[ny, nx]]
                    if opaque[y, x]:
                        # Keep bottom root row anchored and protect 1px thin stems/tips with <=1 neighbor
                        if y < fh - 1 and 1 <= len(opaque_nb) <= 3 and len(opaque_nb) < len(neighbors):
                            erode_candidates.append((y, x))
                    elif opaque_nb:
                        # Avoid extending straight into top/bottom border clutter unless already near plant
                        grow_candidates.append((y, x, opaque_nb))

            max_erode = int(round(len(erode_candidates) * eff_intensity * 0.45))
            if max_erode > 0 and erode_candidates:
                perm = rng.permutation(len(erode_candidates))
                eroded = 0
                for idx in perm:
                    if eroded >= max_erode:
                        break
                    ey, ex = erode_candidates[int(idx)]
                    # Avoid leaving fewer than 4 opaque pixels total
                    if int((frame[:, :, 3] > 0).sum()) <= 4:
                        break
                    frame[ey, ex] = [0, 0, 0, 0]
                    eroded += 1

            max_grow = int(round(len(grow_candidates) * eff_intensity * 0.35))
            if max_grow > 0 and grow_candidates:
                perm = rng.permutation(len(grow_candidates))
                for idx in perm[:max_grow]:
                    gy, gx, nb_list = grow_candidates[int(idx)]
                    src_y, src_x = nb_list[int(rng.integers(0, len(nb_list)))]
                    px = orig[src_y, src_x].astype(np.float32)
                    shade = float(rng.uniform(0.94, 1.05))
                    px[:3] = np.clip(np.round(px[:3] * shade), 0, 255)
                    frame[gy, gx] = px.astype(np.uint8)

        result_arr[y0:y1, :, :] = frame

    return Image.fromarray(result_arr)


def compute_smoothed_tiling_image(
    image_path: Path,
    edge_width: int = 2,
    strength: float = 0.5,
    mode: str = "palette_locked",
    seed: int = 1,
) -> tuple[Image.Image, int, int]:
    """
    Smooth opposing border and corner seams without introducing off-palette colors.
    Modes:
      - 'palette_locked': blend opposing seams then snap modified pixels to the nearest
        color already present in the texture's visible palette.
      - 'dither_stitch': checkerboard-weighted pixel stitching across opposing borders
        (zero RGB averaging, zero blur, zero new colors).
    Returns (result_image, before_color_count, after_color_count).
    """
    with Image.open(image_path) as img:
        rgba = img.convert("RGBA")

    arr = np.array(rgba, dtype=np.uint8)
    height, width = arr.shape[:2]
    alpha_full = arr[:, :, 3]
    visible_full = alpha_full > 0
    if not visible_full.any():
        return Image.fromarray(arr), 0, 0

    existing_palette = np.unique(arr[visible_full, :3], axis=0)
    before_colors = int(len(existing_palette))
    eff_strength = max(0.0, min(1.0, float(strength)))
    if eff_strength <= 0:
        return Image.fromarray(arr), before_colors, before_colors

    palette_float = existing_palette.astype(np.float32)
    result_arr = arr.copy()

    for frame_idx, (y0, y1) in enumerate(_iter_frame_slices(height, width)):
        orig = result_arr[y0:y1, :, :]
        fh, fw = orig.shape[:2]
        max_band = max(1, min(fh, fw) // 2)
        band = max(1, min(max_band, int(edge_width)))
        alpha = orig[:, :, 3]

        if mode == "dither_stitch":
            rng = np.random.default_rng(int(seed) + frame_idx * 9973)
            work = orig[:, :, :3].copy()

            # Pass 1: Horizontal opposing edges
            for d in range(band):
                lx, rx = d, fw - 1 - d
                if lx >= rx:
                    break
                base_prob = eff_strength * 0.55 * ((band - d) / float(band))
                for y in range(fh):
                    if alpha[y, lx] == 0 or alpha[y, rx] == 0:
                        continue
                    even = (y + d) % 2 == 0
                    prob = min(0.95, base_prob * (1.25 if even else 0.75))
                    if float(rng.random()) < prob:
                        if even:
                            work[y, lx] = orig[y, rx, :3]
                        else:
                            work[y, rx] = orig[y, lx, :3]

            # Pass 2: Vertical opposing edges (read from horizontal snapshot so corners inherit pass 1)
            h_snap = work.copy()
            for d in range(band):
                ty, by = d, fh - 1 - d
                if ty >= by:
                    break
                base_prob = eff_strength * 0.55 * ((band - d) / float(band))
                for x in range(fw):
                    if alpha[ty, x] == 0 or alpha[by, x] == 0:
                        continue
                    even = (x + d) % 2 == 0
                    prob = min(0.95, base_prob * (1.25 if even else 0.75))
                    if float(rng.random()) < prob:
                        if even:
                            work[ty, x] = h_snap[by, x]
                        else:
                            work[by, x] = h_snap[ty, x]

            result_arr[y0:y1, :, :3] = work
            result_arr[y0:y1, :, 3] = alpha
        else:
            # Default: 'palette_locked' — harmonize linearly then snap modified pixels to existing palette
            work = orig[:, :, :3].astype(np.float32)
            modified = np.zeros((fh, fw), dtype=bool)

            for d in range(band):
                w = eff_strength * 0.5 * ((band - d) / float(band))
                lx, rx = d, fw - 1 - d
                if lx >= rx:
                    break
                both_vis = (alpha[:, lx] > 0) & (alpha[:, rx] > 0)
                if both_vis.any():
                    l_rgb = work[both_vis, lx, :].copy()
                    r_rgb = work[both_vis, rx, :].copy()
                    work[both_vis, lx, :] = l_rgb * (1.0 - w) + r_rgb * w
                    work[both_vis, rx, :] = r_rgb * (1.0 - w) + l_rgb * w
                    modified[both_vis, lx] = True
                    modified[both_vis, rx] = True

            for d in range(band):
                w = eff_strength * 0.5 * ((band - d) / float(band))
                ty, by = d, fh - 1 - d
                if ty >= by:
                    break
                both_vis = (alpha[ty, :] > 0) & (alpha[by, :] > 0)
                if both_vis.any():
                    t_rgb = work[ty, both_vis, :].copy()
                    b_rgb = work[by, both_vis, :].copy()
                    work[ty, both_vis, :] = t_rgb * (1.0 - w) + b_rgb * w
                    work[by, both_vis, :] = b_rgb * (1.0 - w) + t_rgb * w
                    modified[ty, both_vis] = True
                    modified[by, both_vis] = True

            out_rgb = orig[:, :, :3].copy()
            snap_mask = modified & (alpha > 0)
            if snap_mask.any():
                target_rgb = work[snap_mask]  # (N, 3) float32
                diff = target_rgb[:, None, :] - palette_float[None, :, :]
                dists = np.sum(diff * diff, axis=2)
                nearest_idx = np.argmin(dists, axis=1)
                out_rgb[snap_mask] = existing_palette[nearest_idx]

            result_arr[y0:y1, :, :3] = out_rgb
            result_arr[y0:y1, :, 3] = alpha

    after_colors = int(len(np.unique(result_arr[visible_full, :3], axis=0)))
    return Image.fromarray(result_arr), before_colors, after_colors
