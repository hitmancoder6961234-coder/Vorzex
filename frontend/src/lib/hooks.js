import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "./api";

export const useApi = (key, path, opts = {}) =>
  useQuery({ queryKey: Array.isArray(key) ? key : [key], queryFn: () => api.get(path), ...opts });

// Mutation with toast feedback and cache invalidation.
export function useAction(fn, { success, invalidate = [], onSuccess } = {}) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (data, vars) => {
      if (success) toast.success(typeof success === "function" ? success(data, vars) : success);
      invalidate.forEach((k) => qc.invalidateQueries({ queryKey: Array.isArray(k) ? k : [k] }));
      onSuccess?.(data, vars);
    },
    onError: (err) => toast.error(err.message || "Request failed"),
  });
}

/** True while the viewport matches the media query (updates on resize / rotation). */
export function useMediaQuery(query) {
  const [match, setMatch] = useState(() => typeof window !== "undefined" && window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const on = () => setMatch(m.matches);
    on();
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, [query]);
  return match;
}
export const usePhone = () => useMediaQuery("(max-width: 639px)");
