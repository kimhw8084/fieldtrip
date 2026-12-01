import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import "./index.css"
import App from "./App.tsx"
import { ThemeProvider } from "@/components/theme-provider.tsx"

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider>
      <App />
    </ThemeProvider>
  </StrictMode>
)

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  const hasExistingController = Boolean(navigator.serviceWorker.controller)
  if (hasExistingController) {
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      window.dispatchEvent(new Event("fieldtrip:app-update-ready"))
    }, { once: true })
  }
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`, { updateViaCache: "none" }).catch(() => undefined)
  })
}
