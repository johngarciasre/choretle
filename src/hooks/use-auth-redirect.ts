"use client";

import { useEffect, useState } from "react";

export function useAuthRedirect() {
  const [authChecked, setAuthChecked] = useState(false);

  useEffect(() => {
    if (typeof window !== "undefined") {
      fetch("/api/auth/me", { credentials: "include" })
        .then(async (res) => {
          if (!res.ok) {
            window.location.href = "/auth/signin";
            return;
          }
          const data = await res.json().catch(() => null);
          if (!data?.authenticated) {
            window.location.href = data?.picker?.householdId ? "/profiles" : "/auth/signin";
            return;
          }
          setAuthChecked(true);
        })
        .catch(() => {
          window.location.href = "/auth/signin";
        });
    }
  }, []);

  return authChecked;
}
