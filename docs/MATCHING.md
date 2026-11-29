# How ARTGUARD recognises copies (matching v2)

Code: `src/match.js`. Measured on 26 procedurally generated artworks × 47 realistic "theft" transforms, plus 65 unrelated images
(scripts and corpus from an independent test run).

## Method
- **Registered artwork:** DCT hashes of 49 crops. These are the whole work, centre and corner crops at 4 sizes, one-sided crops (6%, 15% and 30% off each edge), and product-shaped crops (square, 4:5, 5:4, 2:3, 3:2). Each crop gets a coarse 64-bit hash and a fine 256-bit hash.
- **Suspect image:**
  - the whole image in all 8 orientations (rotations and mirror images, derived from one DCT);
  - rectangles found from long straight edges (frames, posters on walls, images in screenshots), each tried with inward margins;
  - a sliding-window sweep over 6 sizes and 5 aspect ratios, plus mirror images.
- **Match:** the coarse hash is used to find candidates; the fine hash must confirm them. Low-information (flat) windows are ignored.
- **Cost:** about 150–300 ms to analyse a suspect image, and about 0.1 ms per registered artwork to compare.

## Results (v1 → v2)
| | v1 | v2 |
|---|---|---|
| Copies found (all 47 transforms) | 71.5% | **≈90%** |
| Framed print / poster on wall (30–90% of photo) | 0–50% | **85–100%** |
| Screenshot in a browser window | 0% | 73% |
| One-sided / anchored crops | 0–12% | **100%** |
| Rotate 90°, flip vertical | 0% | **100%** |
| Our own preview with the credit line cropped off | 38% | ≈80% |
| False matches between distinct works | 0.32% | **0%** |
| False matches against unrelated images | 1.27% | 0.41% |

## Still weak
- Rotations of 5° or more combined with a crop (≈25%).
- Large text banners over the artwork (≈20%).
- Different works from the same template or series can still resemble each other.

At registration, a strong resemblance to another artist's work blocks the upload. A weaker resemblance is allowed but creates a dispute for an admin to review.
