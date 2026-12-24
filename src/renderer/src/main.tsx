import '@fontsource/hanken-grotesk/400.css'
import '@fontsource/hanken-grotesk/500.css'
import '@fontsource/hanken-grotesk/600.css'
import '@fontsource/hanken-grotesk/700.css'
import '@fontsource/hanken-grotesk/800.css'
import '@fontsource/jetbrains-mono/400.css'
import '@fontsource/jetbrains-mono/500.css'
import '@fontsource/jetbrains-mono/600.css'
import './styles/global.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { perfEnabled, startLongTaskLog } from './lib/perf-probe'
import { terminalFontReady } from './lib/terminal-font'

// Debug-only long-task log (PERF-15); no observer is registered without the flag (PERF-18).
if (perfEnabled()) startLongTaskLog()

// A terminal opens with the app, and measures its cells only once (HCS-04).
void terminalFontReady(document.fonts).then(() =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>
  )
)
