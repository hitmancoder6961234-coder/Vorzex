// Test helpers: a fake backend (fetch) + the real providers the app uses.
import { render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { vi } from "vitest";
import { AuthProvider } from "../lib/auth";

export const OWNER = { id: 1, username: "owner", role: "owner", permissions: ["servers", "incidents", "settings", "ml", "data", "users", "audit"] };
export const VIEWER = { id: 3, username: "viewer", role: "viewer", permissions: [] };
export const adminWith = (...permissions) => ({ id: 2, username: "admin", role: "admin", permissions });

/**
 * routes: { "GET /api/x": body | (req) => body | { status, body } }. Unknown routes answer 404.
 * Returns the vi.fn so tests can inspect calls.
 */
export function mockApi(routes = {}, user = OWNER) {
  const all = { "GET /api/auth/me": user ? user : { status: 401, body: { detail: "Not signed in" } }, ...routes };
  const fn = vi.fn(async (url, opts = {}) => {
    const method = (opts.method || "GET").toUpperCase();
    const path = String(url);
    const key = Object.keys(all).find((k) => {
      const [m, p] = k.split(" ");
      return m === method && (path === p || path.startsWith(`${p}?`));
    });
    let out = key ? all[key] : { status: 404, body: { detail: `No mock for ${method} ${path}` } };
    if (typeof out === "function") out = out({ method, path, body: opts.body ? JSON.parse(opts.body) : undefined });
    const res = out && typeof out === "object" && "status" in out && "body" in out ? out : { status: 200, body: out };
    return new Response(JSON.stringify(res.body), { status: res.status, headers: { "Content-Type": "application/json" } });
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

export const calls = (fn, method, path) =>
  fn.mock.calls.filter(([u, o = {}]) => (o.method || "GET").toUpperCase() === method && String(u).startsWith(path));

export function renderApp(ui, { path = "/", route = "*" } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <AuthProvider>
          <Routes>
            <Route path={route} element={ui} />
            <Route path="/login" element={<p>login page</p>} />
            <Route path="/forgot-password" element={<p>forgot page</p>} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
