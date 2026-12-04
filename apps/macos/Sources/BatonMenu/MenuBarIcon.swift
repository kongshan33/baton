import AppKit
import BatonCore

/// Renders the Baton broken-checkmark mark as a monochrome macOS menu bar template image (18×18pt).
/// Three states remain distinguishable by shape, not just color (R31.7):
/// - `.running`: solid rounded-square badge with punched-out broken checkmark (主标识)
/// - `.stopped`: hollow rounded-square outline with solid broken checkmark inside
/// - `.needsYou`: solid badge with punched-out broken checkmark + distinct top-right badge dot
/// - unavailable/checking: dashed hollow rounded-square outline with broken checkmark
func menuBarIcon(available: Bool, status: Status) -> NSImage {
  let state: Icon? = available ? iconState(status) : nil
  let size = NSSize(width: 18, height: 18)
  let image = NSImage(size: size, flipped: true) { _ in
    guard let ctx = NSGraphicsContext.current?.cgContext else { return false }

    // Map the 64×64 logo design into a 16×16pt square centered at (1, 1) within 18×18pt.
    let inset: CGFloat = 1
    let boxSize: CGFloat = 16
    let scale = boxSize / 64.0
    let box = CGRect(x: inset, y: inset, width: boxSize, height: boxSize)
    let cornerRadius: CGFloat = 18 * scale

    func drawCheckmark(strokeWidth: CGFloat) {
      ctx.setLineCap(.round)
      ctx.setLineWidth(strokeWidth)
      ctx.beginPath()
      ctx.move(to: CGPoint(x: inset + 13 * scale, y: inset + 30 * scale))
      ctx.addLine(to: CGPoint(x: inset + 22 * scale, y: inset + 39 * scale))
      ctx.move(to: CGPoint(x: inset + 34 * scale, y: inset + 41 * scale))
      ctx.addLine(to: CGPoint(x: inset + 51 * scale, y: inset + 24 * scale))
      ctx.strokePath()
    }

    let badgePath = CGPath(
      roundedRect: box, cornerWidth: cornerRadius, cornerHeight: cornerRadius, transform: nil)

    switch state {
    case .running, .needsYou:
      // Filled rounded-square badge with punched-out broken checkmark.
      ctx.setFillColor(NSColor.black.cgColor)
      ctx.addPath(badgePath)
      ctx.fillPath()

      ctx.saveGState()
      ctx.setBlendMode(.clear)
      ctx.setStrokeColor(NSColor.clear.cgColor)
      drawCheckmark(strokeWidth: 8 * scale)
      ctx.restoreGState()

      if state == .needsYou {
        // Cut a small halo into the top-right corner, then draw a solid attention dot.
        let dotCenter = CGPoint(x: 15.2, y: 2.8)
        let haloRadius: CGFloat = 3.2
        let dotRadius: CGFloat = 2.2
        ctx.saveGState()
        ctx.setBlendMode(.clear)
        ctx.addEllipse(
          in: CGRect(
            x: dotCenter.x - haloRadius, y: dotCenter.y - haloRadius,
            width: haloRadius * 2, height: haloRadius * 2))
        ctx.fillPath()
        ctx.restoreGState()

        ctx.setFillColor(NSColor.black.cgColor)
        ctx.addEllipse(
          in: CGRect(
            x: dotCenter.x - dotRadius, y: dotCenter.y - dotRadius,
            width: dotRadius * 2, height: dotRadius * 2))
        ctx.fillPath()
      }

    case .stopped:
      // Hollow outline badge + solid broken checkmark (clearly distinct from filled running state).
      let strokeRect = box.insetBy(dx: 0.65, dy: 0.65)
      let outlinePath = CGPath(
        roundedRect: strokeRect,
        cornerWidth: max(1, cornerRadius - 0.5),
        cornerHeight: max(1, cornerRadius - 0.5),
        transform: nil)
      ctx.setStrokeColor(NSColor.black.cgColor)
      ctx.setLineWidth(1.3)
      ctx.addPath(outlinePath)
      ctx.strokePath()
      drawCheckmark(strokeWidth: 7.5 * scale)

    case nil:
      // Checking service availability: dashed outline + broken checkmark.
      let strokeRect = box.insetBy(dx: 0.65, dy: 0.65)
      let outlinePath = CGPath(
        roundedRect: strokeRect,
        cornerWidth: max(1, cornerRadius - 0.5),
        cornerHeight: max(1, cornerRadius - 0.5),
        transform: nil)
      ctx.saveGState()
      ctx.setStrokeColor(NSColor.black.cgColor)
      ctx.setLineWidth(1.2)
      ctx.setLineDash(phase: 0, lengths: [2.2, 1.8])
      ctx.addPath(outlinePath)
      ctx.strokePath()
      ctx.restoreGState()
      ctx.setStrokeColor(NSColor.black.cgColor)
      drawCheckmark(strokeWidth: 7 * scale)
    }

    return true
  }
  image.isTemplate = true
  return image
}
