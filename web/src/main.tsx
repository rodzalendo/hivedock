import React from "react";
import ReactDOM from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import App from "./App";
import AuthGate from "./AuthGate";
import { I18nProvider } from "./i18n";
// Self-hosted IBM Plex (bundled by Vite; works offline).
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/500.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/ibm-plex-sans/700.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/600.css";
// Serif for the Minimalist Paper theme (editorial look).
import "@fontsource/ibm-plex-serif/400.css";
import "@fontsource/ibm-plex-serif/500.css";
import "@fontsource/ibm-plex-serif/600.css";
import "@fontsource/ibm-plex-serif/700.css";
// Readable pixel font for the Fallout / Cyberpunk themes (bundled, offline).
import "@fontsource/pixelify-sans/400.css";
import "@fontsource/pixelify-sans/500.css";
import "@fontsource/pixelify-sans/600.css";
import "@fontsource/pixelify-sans/700.css";
import "./index.css";
import { initTheme } from "./theme";

// Apply the saved theme before the first paint to avoid a flash of the default.
initTheme();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, refetchOnWindowFocus: false },
  },
});

function start() {
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <QueryClientProvider client={queryClient}>
        <I18nProvider>
          <AuthGate>
            <App />
          </AuthGate>
        </I18nProvider>
      </QueryClientProvider>
    </React.StrictMode>,
  );
}

// The online demo swaps in a fake backend before anything is fetched; a normal
// build drops this branch entirely.
if (import.meta.env.VITE_DEMO) void import("./demo").then(start);
else start();
