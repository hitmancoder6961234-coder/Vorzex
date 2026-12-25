import { lazy, Suspense } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { Loader2 } from "lucide-react";
import Layout from "./components/Layout";
import { useAuth } from "./lib/auth";
import Login from "./pages/Login";

const ForgotPassword = lazy(() => import("./pages/AccountRecovery").then((m) => ({ default: m.ForgotPassword })));
const ResetPassword = lazy(() => import("./pages/AccountRecovery").then((m) => ({ default: m.ResetPassword })));

const P = (f) => lazy(f);
const pages = {
  Dashboard: P(() => import("./pages/Dashboard")),
  Infrastructure: P(() => import("./pages/Infrastructure")),
  Monitoring: P(() => import("./pages/Monitoring")),
  Anomalies: P(() => import("./pages/Anomalies")),
  Predictions: P(() => import("./pages/Predictions")),
  Rca: P(() => import("./pages/Rca")),
  Diagnosis: P(() => import("./pages/Diagnosis")),
  Dependencies: P(() => import("./pages/Dependencies")),
  Recommendations: P(() => import("./pages/Recommendations")),
  Incidents: P(() => import("./pages/Incidents")),
  IncidentDetail: P(() => import("./pages/IncidentDetail")),
  Timeline: P(() => import("./pages/Timeline")),
  Servers: P(() => import("./pages/Servers")),
  ServerDetail: P(() => import("./pages/ServerDetail")),
  ServerReport: P(() => import("./pages/ServerReport")),
  Notifications: P(() => import("./pages/Notifications")),
  MlApi: P(() => import("./pages/MlApi")),
  MlModels: P(() => import("./pages/MlModels")),
  MlTesting: P(() => import("./pages/MlTesting")),
  MlEvaluation: P(() => import("./pages/MlEvaluation")),
  Analytics: P(() => import("./pages/Analytics")),
  Reports: P(() => import("./pages/Reports")),
  Users: P(() => import("./pages/Users")),
  Admins: P(() => import("./pages/Admins")),
  Profile: P(() => import("./pages/Profile")),
  Audit: P(() => import("./pages/Audit")),
  DataManagement: P(() => import("./pages/DataManagement")),
  Settings: P(() => import("./pages/Settings")),
  NotFound: P(() => import("./pages/NotFound")),
};

function Spinner() {
  return <div className="flex h-[60vh] items-center justify-center text-muted"><Loader2 className="size-6 animate-spin" aria-label="Loading" /></div>;
}

function Protected({ children }) {
  const { user } = useAuth();
  const loc = useLocation();
  if (user === undefined) return <Spinner />;
  if (!user) return <Navigate to="/login" replace state={{ from: loc.pathname }} />;
  return children;
}

export default function App() {
  const routes = [
    ["/", "Dashboard"], ["/infrastructure", "Infrastructure"], ["/monitoring", "Monitoring"],
    ["/anomalies", "Anomalies"], ["/predictions", "Predictions"], ["/rca", "Rca"], ["/rca/:id", "Rca"], ["/diagnosis", "Diagnosis"], ["/diagnosis/:id", "Diagnosis"],
    ["/dependencies", "Dependencies"], ["/recommendations", "Recommendations"], ["/incidents", "Incidents"],
    ["/incidents/:id", "IncidentDetail"], ["/alerts", "Incidents"], ["/timeline", "Timeline"], ["/servers", "Servers"],
    ["/servers/:id", "ServerDetail"], ["/servers/:id/report", "ServerReport"], ["/notifications", "Notifications"], ["/ml/api", "MlApi"], ["/ml/models", "MlModels"],
    ["/ml/testing", "MlTesting"], ["/ml/evaluation", "MlEvaluation"], ["/analytics", "Analytics"], ["/reports", "Reports"],
    ["/users", "Users"], ["/admins", "Admins"], ["/profile", "Profile"], ["/audit", "Audit"], ["/data", "DataManagement"], ["/settings", "Settings"], ["*", "NotFound"],
  ];
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/forgot-password" element={<Suspense fallback={<Spinner />}><ForgotPassword /></Suspense>} />
      <Route path="/reset-password" element={<Suspense fallback={<Spinner />}><ResetPassword /></Suspense>} />
      <Route element={<Protected><Layout /></Protected>}>
        {routes.map(([path, name]) => {
          const C = pages[name];
          return <Route key={path} path={path} element={<Suspense fallback={<Spinner />}><C /></Suspense>} />;
        })}
      </Route>
    </Routes>
  );
}
