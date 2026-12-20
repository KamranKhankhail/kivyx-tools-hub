import { degrees } from "pdf-lib";

// Browsers and exports both combine the embedded /Rotate with the user's turn.
export function relativePageRotation(sourceAngle, delta) {
  return (((sourceAngle + delta) % 360) + 360) % 360;
}

export function applyPdfPageRotation(page, delta) {
  // A zero delta preserves the source, but a zero *result* must still be written.
  if (delta) {
    page.setRotation(degrees(relativePageRotation(page.getRotation().angle, delta)));
  }
}
