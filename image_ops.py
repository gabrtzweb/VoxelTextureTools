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
