/** Covers are requested in steps so neighbouring card sizes share cache entries. */
export const COVER_WIDTH_STEP = 160

/**
 * The width to request a cover at: the card's rendered width times the
 * display's pixel ratio, rounded up to the next step. Returns undefined when
 * the card has not been measured, which keeps the original image.
 */
export function coverRequestWidth(
  cssWidth: number,
  pixelRatio: number
): number | undefined {
  if (!Number.isFinite(cssWidth) || cssWidth <= 0) return undefined
  const ratio = Number.isFinite(pixelRatio) && pixelRatio > 0 ? pixelRatio : 1
  return Math.ceil((cssWidth * ratio) / COVER_WIDTH_STEP) * COVER_WIDTH_STEP
}
