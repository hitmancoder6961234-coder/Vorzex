import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "sonner";
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "./index.css";
import App from "./App";
import { AuthProvider } from "./lib/auth";
import { registerServiceWorker } from "./lib/pwa";

registerServiceWorker();

const qc = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 15000, retry: (n, err) => err?.status !== 401 && err?.status !== 403 && n < 2, refetchOnWindowFocus: true },
  },
});

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <QueryClientProvider client={qc}>
      <BrowserRouter>
        <AuthProvider>
          <App />
          <Toaster position={window.matchMedia("(max-width: 639px)").matches ? "top-center" : "top-right"} richColors closeButton theme="system" toastOptions={{ className: "text-sm" }} />
        </AuthProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
