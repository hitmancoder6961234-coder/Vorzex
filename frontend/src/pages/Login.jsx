import { useState } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import { Activity, Eye, EyeOff, GitBranch, Lock, ScanSearch, TrendingUp } from "lucide-react";
import { useAuth } from "../lib/auth";
import { Button, Input } from "../components/ui";

export default function Login() {
  const { user, login } = useAuth();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const nav = useNavigate();
  const loc = useLocation();
  // After signing in, land on the profile page unless the user was sent here from a specific page.
  const target = loc.state?.from && loc.state.from !== "/" ? loc.state.from : "/profile";
  if (user) return <Navigate to={target} replace />;

  const submit = async (e) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      await login(username.trim(), password);
      nav(target, { replace: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const features = [
    [Activity, "Monitor", "Prometheus-backed telemetry for Linux servers and Docker hosts."],
    [ScanSearch, "Detect", "Baseline + Isolation Forest anomaly detection with workload context."],
    [TrendingUp, "Predict", "Failure-risk models served from an independent ML service."],
    [GitBranch, "Investigate", "Evidence-based root cause analysis across logs, metrics and dependencies."],
  ];

  return (
    <div className="grid min-h-full lg:grid-cols-[1.1fr_1fr]">
      <div className="relative hidden overflow-hidden border-r border-line bg-surface lg:flex lg:flex-col lg:justify-between lg:p-12">
        <div className="pointer-events-none absolute inset-0 opacity-[0.5]"
          style={{ backgroundImage: "linear-gradient(var(--line) 1px, transparent 1px), linear-gradient(90deg, var(--line) 1px, transparent 1px)", backgroundSize: "44px 44px", maskImage: "radial-gradient(ellipse at 30% 40%, black 20%, transparent 70%)" }} />
        <div className="relative flex items-center gap-3">
          <img src="/icons/emblem-96.webp" width="44" height="44" alt="" className="size-11 rounded-xl shadow-md" />
          <span className="text-lg font-semibold tracking-tight">Vorzex</span>
        </div>
        <div className="relative max-w-lg">
          <p className="text-sm font-medium text-accent">Monitor. Predict. Investigate. Prevent.</p>
          <h1 className="mt-3 text-4xl font-semibold leading-tight tracking-tight text-fg">
            Predictive cloud infrastructure intelligence & automated root cause analysis
          </h1>
          <ul className="mt-10 grid grid-cols-2 gap-5">
            {features.map(([Icon, t, d]) => (
              <li key={t} className="rounded-xl border border-line bg-surface-2/70 p-4 backdrop-blur">
                <Icon className="size-5 text-accent" aria-hidden />
                <p className="mt-3 text-sm font-semibold text-fg">{t}</p>
                <p className="mt-1 text-xs leading-relaxed text-muted">{d}</p>
              </li>
            ))}
          </ul>
        </div>
        <p className="relative text-xs text-faint">Student prototype · Cloud Computing + Data Science + Machine Learning</p>
      </div>

      <div className="flex items-center justify-center px-5 py-12">
        <form onSubmit={submit} className="w-full max-w-sm" noValidate>
          <div className="mb-8 flex flex-col items-center text-center lg:hidden">
            <img src="/icons/logo-480.webp" width="128" height="128" alt="Vorzex" className="size-32 rounded-[28px] shadow-xl shadow-black/30" />
            <p className="mt-4 text-sm font-medium text-accent">Monitor. Predict. Investigate. Prevent.</p>
          </div>
          <h2 className="text-2xl font-semibold tracking-tight">Sign in</h2>
          <p className="mt-1 text-sm text-muted">Use your administrator account to continue.</p>
          <div className="mt-8 space-y-4">
            <label className="block space-y-1.5 text-xs font-medium text-muted"><span className="block">Username</span>
              <Input autoComplete="username" autoFocus value={username} onChange={(e) => setUsername(e.target.value)} required className="h-10" />
            </label>
            <label className="block space-y-1.5 text-xs font-medium text-muted"><span className="flex items-center justify-between">Password
              <Link to="/forgot-password" className="font-normal text-accent hover:underline">Forgot password?</Link></span>
              <div className="relative">
                <Input type={show ? "text" : "password"} autoComplete="current-password" value={password}
                  onChange={(e) => setPassword(e.target.value)} required className="h-10 pr-10" />
                <button type="button" onClick={() => setShow(!show)} aria-label={show ? "Hide password" : "Show password"}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-faint hover:text-fg">
                  {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </button>
              </div>
            </label>
            {error && <p role="alert" className="rounded-lg border border-crit/30 bg-crit-soft px-3 py-2 text-sm text-crit-fg">{error}</p>}
            <Button type="submit" variant="primary" className="h-10 w-full" loading={busy} icon={Lock} disabled={!username || !password}>
              Sign in
            </Button>
          </div>
          <p className="mt-8 text-center text-xs text-faint">Sessions use a secure httpOnly cookie. Failed attempts are rate-limited and audited.</p>
        </form>
      </div>
    </div>
  );
}
