import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowLeft, CheckCircle2, KeyRound, Loader2, MailCheck, ShieldAlert } from "lucide-react";
import { api } from "../lib/api";
import { Button, Callout, Input } from "../components/ui";

function Shell({ title, subtitle, children }) {
  return (
    <div className="flex min-h-full items-center justify-center px-5 py-12">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center text-center">
          <img src="/icons/emblem-96.webp" width="56" height="56" alt="Vorzex" className="size-14 rounded-2xl shadow-lg shadow-black/20" />
        </div>
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
        <div className="mt-8">{children}</div>
        <Link to="/login" className="mt-8 flex items-center justify-center gap-1.5 text-sm text-muted hover:text-fg">
          <ArrowLeft className="size-4" aria-hidden /> Back to sign in
        </Link>
      </div>
    </div>
  );
}

export function ForgotPassword() {
  const [available, setAvailable] = useState(null);
  const [login, setLogin] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    api.get("/api/auth/reset-available").then((d) => setAvailable(!!d.email)).catch(() => setAvailable(false));
  }, []);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const r = await api.post("/api/auth/forgot-password", { login: login.trim() });
      setDone(r.message);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Shell title="Forgot your password?" subtitle="Enter your username or the e-mail address on your profile. We'll e-mail you a link to choose a new password.">
      {available === null ? <div className="flex justify-center py-6 text-muted"><Loader2 className="size-5 animate-spin" aria-label="Loading" /></div>
        : !available ? (
          <Callout tone="warn" icon={ShieldAlert} title="E-mail is not set up on this server yet">
            Ask the owner to reset your password from <b>Administrators</b> or <b>User Management</b>. The owner can always reset their own password on the server.
          </Callout>
        ) : done ? (
          <Callout tone="info" icon={MailCheck} title="Check your e-mail">{done} Look in Spam too if you don't see it.</Callout>
        ) : (
          <form onSubmit={submit} className="space-y-4" noValidate>
            <label className="block space-y-1.5 text-xs font-medium text-muted"><span className="block">Username or e-mail</span>
              <Input autoComplete="username" autoFocus value={login} onChange={(e) => setLogin(e.target.value)} required />
            </label>
            {error && <p role="alert" className="rounded-lg border border-crit/30 bg-crit-soft px-3 py-2 text-sm text-crit-fg">{error}</p>}
            <Button type="submit" variant="primary" className="w-full" loading={busy} disabled={!login.trim()}>Send reset link</Button>
          </form>
        )}
    </Shell>
  );
}

export function ResetPassword() {
  const [params] = useSearchParams();
  const token = params.get("token") || "";
  const [check, setCheck] = useState(null);
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!token) { setCheck({ valid: false }); return; }
    api.get(`/api/auth/reset-password/check?token=${encodeURIComponent(token)}`).then(setCheck).catch(() => setCheck({ valid: false }));
  }, [token]);

  const tooShort = pw.length > 0 && pw.length < 10;
  const mismatch = pw2.length > 0 && pw !== pw2;
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api.post("/api/auth/reset-password", { token, new_password: pw });
      setDone(true);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Shell title="Choose a new password" subtitle={check?.valid ? <>For the account <b className="text-fg">{check.username}</b>.</> : undefined}>
      {check === null ? <div className="flex justify-center py-6 text-muted"><Loader2 className="size-5 animate-spin" aria-label="Loading" /></div>
        : done ? (
          <div className="space-y-4">
            <Callout tone="info" icon={CheckCircle2} title="Password changed">You were signed out everywhere. Sign in with your new password.</Callout>
            <Link to="/login" className="block"><Button variant="primary" className="w-full">Sign in</Button></Link>
          </div>
        ) : !check.valid ? (
          <div className="space-y-4">
            <Callout tone="warn" icon={ShieldAlert} title="This link can't be used">It is wrong, was already used, or is older than 30 minutes.</Callout>
            <Link to="/forgot-password" className="block"><Button className="w-full">Send a new link</Button></Link>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4" noValidate>
            <div className="space-y-1.5 text-xs font-medium text-muted">
              <label htmlFor="new-pw" className="block">New password</label>
              <Input id="new-pw" type="password" autoComplete="new-password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} aria-invalid={tooShort} aria-describedby="new-pw-hint" />
              <p id="new-pw-hint" className={tooShort ? "text-crit-fg" : "text-faint"}>At least 10 characters.</p>
            </div>
            <div className="space-y-1.5 text-xs font-medium text-muted">
              <label htmlFor="new-pw2" className="block">Repeat new password</label>
              <Input id="new-pw2" type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} aria-invalid={mismatch} aria-describedby={mismatch ? "new-pw2-err" : undefined} />
              {mismatch && <p id="new-pw2-err" role="alert" className="text-crit-fg">The passwords don't match.</p>}
            </div>
            {error && <p role="alert" className="rounded-lg border border-crit/30 bg-crit-soft px-3 py-2 text-sm text-crit-fg">{error}</p>}
            <Button type="submit" variant="primary" className="w-full" icon={KeyRound} loading={busy} disabled={pw.length < 10 || pw !== pw2}>Save new password</Button>
          </form>
        )}
    </Shell>
  );
}
