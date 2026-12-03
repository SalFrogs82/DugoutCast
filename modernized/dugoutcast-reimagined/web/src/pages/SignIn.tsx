// RB-111 / CAP-13: sign in by link or 6-digit code (the code fixes links opening in an email app's browser,
// critique C5). After sign-in the user returns to the page they asked for (`next`, same-origin paths only).

import { useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { ApiError, RateLimitError } from "../api/client.ts";
import { queryKeys } from "../api/queries.ts";
import { SIGN_IN_CODE_PATTERN, safeNext } from "../auth.ts";
import { useApi } from "../services.tsx";

function plain(err: unknown): string {
  if (err instanceof RateLimitError) {
    return err.retryAfterSec
      ? `Too many tries. Please wait ${err.retryAfterSec} seconds and try again.`
      : "Too many tries. Please wait a moment and try again.";
  }
  if (err instanceof ApiError) return err.message;
  return "We couldn't reach DugoutCast. Check your connection and try again.";
}

export function SignInPage() {
  const api = useApi();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = safeNext(params.get("next"));

  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const sendEmail = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api.requestSignIn(email.trim(), next);
      setStep("code");
    } catch (err) {
      setError(plain(err));
    } finally {
      setBusy(false);
    }
  };

  const verify = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const otp = code.trim();
    if (!SIGN_IN_CODE_PATTERN.test(otp)) {
      setError("Enter the 6-digit code from the email.");
      return;
    }
    setBusy(true);
    try {
      await api.verifySignInCode(email.trim(), otp);
      qc.removeQueries({ queryKey: queryKeys.session });
      await navigate(next, { replace: true });
    } catch (err) {
      setError(plain(err));
      setBusy(false);
    }
  };

  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center gap-6 px-4">
      <h1 className="text-2xl font-bold">Sign in to DugoutCast</h1>
      {step === "email" ? (
        <form onSubmit={sendEmail} className="flex flex-col gap-3">
          <label className="flex flex-col gap-1">
            Email
            <input
              type="email"
              name="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.currentTarget.value)}
              className="rounded border px-3 py-2"
            />
          </label>
          <button type="submit" disabled={busy} className="rounded-md bg-slate-900 px-4 py-2 font-semibold text-white">
            Email me a sign-in link
          </button>
        </form>
      ) : (
        <form onSubmit={verify} className="flex flex-col gap-3">
          <p>
            We sent a link and a 6-digit code to <strong>{email}</strong>. Tap the link, or enter the code here.
          </p>
          <label className="flex flex-col gap-1">
            6-digit code
            <input
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.currentTarget.value)}
              className="rounded border px-3 py-2 font-mono tracking-widest"
            />
          </label>
          <button type="submit" disabled={busy} className="rounded-md bg-slate-900 px-4 py-2 font-semibold text-white">
            Sign in
          </button>
          <button type="button" onClick={() => setStep("email")} className="text-sm underline">
            Use a different email
          </button>
        </form>
      )}
      {error ? (
        <p role="alert" className="text-red-700">
          {error}
        </p>
      ) : null}
    </main>
  );
}
