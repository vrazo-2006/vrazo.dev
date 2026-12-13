// Extrude the actual datapath outlines. All labels and wires share the
// front plane, so changing the camera never separates a value from its port.
export function setupView(dialog, svg) {
  const plane = svg.querySelector('.projection')
  const sides = svg.querySelector('.sides')
  const depth = dialog.querySelector('#depth')
  const angle = dialog.querySelector('#angle')
  const zoom = dialog.querySelector('#zoom')
  const faces = []

  for (const shape of svg.querySelectorAll('.bar rect, .box rect, .mux polygon, .unit > *')) {
    let points
    if (shape.points) {
      points = Array.from(shape.points, p => [p.x, p.y])
    } else {
      const [x, y, w, h] = ['x', 'y', 'width', 'height'].map(k => +shape.getAttribute(k))
      points = [[x,y], [x+w,y], [x+w,y+h], [x,y+h]]
    }
    const kind = shape.parentNode.getAttribute('class')
    points.forEach(([x,y], i) => {
      const [u,v] = points[(i+1) % points.length]
      const face = document.createElementNS(svg.namespaceURI, 'polygon')
      face.setAttribute('class', kind + '-side')
      sides.append(face)
      faces.push({face, x, y, u, v, length: kind === 'bar' ? 20 : 28})
    })
  }

  function project() {
    const enabled = depth.getAttribute('aria-pressed') === 'true'
    angle.disabled = !enabled
    sides.style.display = enabled ? '' : 'none'
    if (!enabled) {
      plane.removeAttribute('transform')
      svg.setAttribute('viewBox', '15 28 1110 527')
      return
    }
    // Orthographic yaw and pitch. Express the rear edge in local coordinates
    // by inverting the front plane's 2x2 projection matrix.
    const yaw = angle.valueAsNumber * Math.PI / 180
    const pitch = 0.21
    const a = Math.cos(yaw)
    const b = Math.sin(yaw) * Math.sin(pitch)
    const d = Math.cos(pitch)
    plane.setAttribute('transform', `matrix(${a} ${b} 0 ${d} 0 0)`)
    const top = 28*d + Math.min(15*b, 1125*b)
    svg.setAttribute('viewBox', `${15*a} ${top} ${1110*a} ${527*d + 1110*Math.abs(b)}`)
    for (const {face, x, y, u, v, length} of faces) {
      const dx = length * Math.tan(yaw)
      const dy = -length * Math.tan(pitch) / a
      // Only outward-facing edges of clockwise outlines are visible.
      const visible = (u-x)*dy - (v-y)*dx < 0
      face.style.display = visible ? '' : 'none'
      if (!visible) continue
      face.setAttribute('points', `${x},${y} ${u},${v} ${u+dx},${v+dy} ${x+dx},${y+dy}`)
      face.style.filter = v === y || (u > x && v < y) ? 'brightness(1.6)' : ''
    }
  }

  function toggle(button) {
    const active = button.getAttribute('aria-pressed') !== 'true'
    button.setAttribute('aria-pressed', active)
    return active
  }
  depth.onclick = () => { toggle(depth); project() }
  angle.oninput = project
  zoom.onclick = () => svg.parentNode.classList.toggle('zoomed', toggle(zoom))
  project()
}
