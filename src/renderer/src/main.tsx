import { MotionConfig } from 'framer-motion'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { applyAppearance, loadAppearance } from './appearance'
import './styles.css'

// Before the first paint, so a saved dark theme or accent never flashes the default.
applyAppearance(loadAppearance())

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* Sheets, toasts and the palette drop their movement when macOS "Reduce motion" is on. */}
    <MotionConfig reducedMotion="user">
      <App />
    </MotionConfig>
  </StrictMode>,
)
