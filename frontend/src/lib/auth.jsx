import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

const AuthCtx = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(undefined); // undefined = loading, null = signed out
  const qc = useQueryClient();

  const refresh = useCallback(async () => {
    try { setUser(await api.get("/api/auth/me")); } catch { setUser(null); }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => {
    const onUnauth = () => { setUser(null); qc.clear(); };
    window.addEventListener("vorzex:unauthorized", onUnauth);
    return () => window.removeEventListener("vorzex:unauthorized", onUnauth);
  }, [qc]);

  const login = async (username, password) => { setUser(await api.post("/api/auth/login", { username, password })); };
  const logout = async () => { try { await api.post("/api/auth/logout"); } finally { setUser(null); qc.clear(); } };

  return (
    <AuthCtx.Provider value={{ user, login, logout, refresh, isAdmin: user?.role === "admin" || user?.role === "owner", isOwner: user?.role === "owner",
      // permission check: the owner can do everything, an administrator only what the owner granted
      can: (perm) => user?.role === "owner" || (user?.role === "admin" && (user.permissions || []).includes(perm)) }}>
      {children}
    </AuthCtx.Provider>
  );
}

export const useAuth = () => useContext(AuthCtx);
