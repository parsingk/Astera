// The QR code a phone reads (Mobile M1 design §6), drawn as one path. Black on white in every theme, with the white edge the
// code needs: some phones cannot read one turned inside out.
import { useMemo } from 'react'
import { encode } from 'uqr'

export function qrPath(text: string): { size: number; d: string } {
  const { data, size } = encode(text, { ecc: 'M', border: 4 })
  let d = ''
  data.forEach((row, y) => {
    for (let x = 0; x < size; x++) {
      if (!row[x]) continue
      const from = x
      while (row[x + 1]) x++
      const n = x - from + 1
      d += `M${from} ${y}h${n}v1h-${n}z`
    }
  })
  return { size, d }
}

export function PhoneQr({ text, label }: { text: string; label: string }): React.JSX.Element {
  const { size, d } = useMemo(() => qrPath(text), [text])
  return (
    <svg className="phone-qr" role="img" aria-label={label} viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges">
      <rect width={size} height={size} fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  )
}
