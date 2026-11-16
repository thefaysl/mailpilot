// Liquid glass surface. Adapted from "Apple Liquid Glass" by manfromexistence on 21st.dev
// (https://21st.dev/@manfromexistence/components/liquid-glass): its signed-distance displacement map, drawn to a canvas
// and applied through an SVG feDisplacementMap as a backdrop filter, is kept; the draggable floating orb is replaced by
// a surface that sits in the layout and recomputes the map when its size changes. Chromium (Electron) only: elsewhere
// the backdrop filter falls back to the plain blur in `.glass`. The map is a data: URL (allowed by the app CSP).
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { cn } from '@/lib/utils'

const smoothStep = (a: number, b: number, t: number) => {
  const x = Math.max(0, Math.min(1, (t - a) / (b - a)))
  return x * x * (3 - 2 * x)
}
const roundedRectSDF = (x: number, y: number, w: number, h: number, r: number) => {
  const qx = Math.abs(x) - w + r
  const qy = Math.abs(y) - h + r
  return Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - r
}

/** Displacement map for a surface of this size: strongest at the rim, none in the middle (as light bends in glass). */
function displacementMap(w: number, h: number, edge: number): { url: string; scale: number } | null {
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  // Keep the bent band a fixed number of pixels wide, whatever the surface size.
  const bandX = Math.min(0.5, edge / w)
  const bandY = Math.min(0.5, edge / h)
  const raw = new Float32Array(w * h * 2)
  let max = 0
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const ix = x / w - 0.5
      const iy = y / h - 0.5
      const d = roundedRectSDF(ix, iy, 0.5 - bandX, 0.5 - bandY, Math.min(bandX, bandY))
      const k = smoothStep(0, 1, smoothStep(Math.max(bandX, bandY) * 1.6, 0, d))
      const dx = (ix * k + 0.5) * w - x
      const dy = (iy * k + 0.5) * h - y
      const i = (y * w + x) * 2
      raw[i] = dx
      raw[i + 1] = dy
      max = Math.max(max, Math.abs(dx), Math.abs(dy))
    }
  }
  if (max === 0) return null
  const half = max * 0.5
  const img = ctx.createImageData(w, h)
  for (let p = 0, i = 0; p < w * h; p++, i += 2) {
    img.data[p * 4] = (raw[i]! / half + 0.5) * 255
    img.data[p * 4 + 1] = (raw[i + 1]! / half + 0.5) * 255
    img.data[p * 4 + 2] = 0
    img.data[p * 4 + 3] = 255
  }
  ctx.putImageData(img, 0, 0)
  return { url: canvas.toDataURL(), scale: half }
}

export interface GlassSurfaceProps {
  children?: ReactNode
  className?: string
  /** Width in px of the refracting rim. 0 turns refraction off (blur only). */
  edge?: number
  as?: 'div' | 'header' | 'nav' | 'aside' | 'section'
}

export function GlassSurface({ children, className, edge = 18, as: Tag = 'div' }: GlassSurfaceProps) {
  const ref = useRef<HTMLElement>(null)
  const id = `glass-${useId().replace(/[^a-z0-9]/gi, '')}`
  const [map, setMap] = useState<{ url: string; scale: number; w: number; h: number } | null>(null)

  useEffect(() => {
    const el = ref.current
    if (!el || edge <= 0) return
    let raf = 0
    const ro = new ResizeObserver(([entry]) => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        const w = Math.round(entry!.contentRect.width)
        const h = Math.round(entry!.contentRect.height)
        // Large surfaces cost w*h work; a capped map scaled by the filter region looks the same.
        if (w < 8 || h < 8) return setMap(null)
        const m = displacementMap(Math.min(w, 640), Math.min(h, 640), edge)
        setMap(m && { ...m, w, h })
      })
    })
    ro.observe(el)
    return () => {
      ro.disconnect()
      cancelAnimationFrame(raf)
    }
  }, [edge])

  return (
    <Tag
      ref={ref as never}
      className={cn('glass relative', className)}
      style={map ? { backdropFilter: `url(#${id}) blur(14px) saturate(1.7)`, WebkitBackdropFilter: 'blur(22px) saturate(1.7)' } : undefined}
    >
      {map && (
        <svg aria-hidden width="0" height="0" className="absolute">
          <filter id={id} filterUnits="userSpaceOnUse" colorInterpolationFilters="sRGB" x="0" y="0" width={map.w} height={map.h}>
            <feImage href={map.url} width={map.w} height={map.h} preserveAspectRatio="none" result={`${id}-map`} />
            <feDisplacementMap in="SourceGraphic" in2={`${id}-map`} xChannelSelector="R" yChannelSelector="G" scale={map.scale} />
          </filter>
        </svg>
      )}
      {children}
    </Tag>
  )
}
