import { useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { queryKeys, useSession } from "../api/queries.ts";
import { useApi } from "../services.tsx";

export function AppShell({ children }: { children: ReactNode }) {
  const api = useApi();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const session = useSession();

  const signOut = async () => {
    try {
      await api.signOut();
    } finally {
      qc.clear();
      qc.setQueryData(queryKeys.session, null);
      void navigate("/sign-in", { replace: true });
    }
  };

  return (
    <div className="mx-auto flex min-h-dvh max-w-5xl flex-col">
      <header className="flex items-center justify-between gap-4 px-4 py-3">
        <Link to="/games" className="text-lg font-bold tracking-tight">
          DugoutCast
        </Link>
        <nav aria-label="Account" className="flex items-center gap-3 text-sm">
          {session.data?.user.email ? <span className="hidden text-slate-500 sm:inline">{session.data.user.email}</span> : null}
          <button type="button" onClick={() => void signOut()} className="underline">
            Sign out
          </button>
        </nav>
      </header>
      <main className="flex-1 px-4 pb-10">{children}</main>
    </div>
  );
}
