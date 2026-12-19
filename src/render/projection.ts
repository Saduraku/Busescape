/**
 * Camera: tilted ~24 degrees from straight down, looking "north", so the south-facing
 * sides and front bumpers of vehicles are visible.
 *
 * GROUND space = lot units with the vertical axis foreshortened: the scene draws the
 * ground with ctx transform scale (k, k*PY). In that transform a point at height z above
 * the ground point (x, y) is drawn at (x, y - z * Z_TO_GROUND_Y).
 */
export const TILT_DEG = 24;
export const PY = Math.cos((TILT_DEG * Math.PI) / 180);
export const PZ = Math.sin((TILT_DEG * Math.PI) / 180);
/** Ground-space y offset per unit of height (in the vertically scaled ground transform). */
export const Z_TO_GROUND_Y = PZ / PY;

/** Draw-order key for a vehicle at ground position y: larger = nearer the camera = later. */
export function depthKey(y: number): number {
  return y;
}
