import { useEffect, useState } from "react";
import { Play, TestTubeDiagonal } from "lucide-react";
import { api } from "../lib/api";
import { useAction, useApi } from "../lib/hooks";
import { useAuth } from "../lib/auth";
import { fmtMs } from "../lib/format";
import { Badge, Button, Callout, Card, CardHeader, CodeBlock, EmptyState, Field, PageHeader, Select, Textarea } from "../components/ui";

export default function MlTesting() {
  const { can } = useAuth();
  const isAdmin = can("ml"); // owner, or an administrator the owner granted "ml"
  const eps = useApi("ml-endpoints", "/api/ml/endpoints");
  const [ep, setEp] = useState("/health");
  const [body, setBody] = useState("");
  const [jsonErr, setJsonErr] = useState("");
  const [result, setResult] = useState(null);
  const current = eps.data?.find((e) => e.path === ep);
  useEffect(() => { setBody(current?.sample ? JSON.stringify(current.sample, null, 2) : ""); setJsonErr(""); }, [ep, current]);
  const run = useAction((b) => api.post("/api/ml/test", b), { invalidate: ["ml-logs", "ml-config"], onSuccess: setResult });
  const send = () => {
    let payload = null;
    if (current?.method === "POST") {
      try { payload = JSON.parse(body || "{}"); } catch (e) { setJsonErr(`Invalid JSON: ${e.message}`); return; }
    }
    setJsonErr("");
    run.mutate({ endpoint: ep, payload });
  };
  return (
    <>
      <PageHeader title="API Testing" description="Send a request to the ML service through the backend proxy. The API key is added server-side." />
      {!isAdmin && <Callout tone="warn" className="mb-4">Only administrators can send test requests.</Callout>}
      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader title="Request" icon={TestTubeDiagonal} />
          <div className="space-y-4 px-4 pb-5 pt-4 sm:px-5">
            <Field label="Endpoint">{(id) => <Select id={id} value={ep} onChange={(e) => setEp(e.target.value)} options={(eps.data || []).map((e) => ({ value: e.path, label: `${e.method}  ${e.path}` }))} />}</Field>
            {current?.method === "POST" ? (
              <Field label="JSON body" error={jsonErr} hint="A valid sample payload is pre-filled; edit values to try other inputs.">
                {(id) => <Textarea id={id} value={body} onChange={(e) => setBody(e.target.value)} rows={14} spellCheck={false} />}
              </Field>
            ) : <p className="text-sm text-muted">GET request — no body.</p>}
            <Button variant="primary" icon={Play} loading={run.isPending} onClick={send} disabled={!isAdmin}>Send request</Button>
          </div>
        </Card>
        <Card>
          <CardHeader title="Response" action={result && <div className="flex items-center gap-2">
            {result.status_code ? <Badge tone={result.ok ? "good" : "crit"}>HTTP {result.status_code}</Badge> : <Badge tone="crit">No response</Badge>}
            <Badge>{fmtMs(result.duration_ms)}</Badge></div>} />
          <div className="space-y-4 px-4 pb-5 pt-4 sm:px-5">
            {!result ? <EmptyState title="No request sent yet" className="py-8" /> : <>
              {result.error && <Callout tone="crit" title="Connection error">{result.error}</Callout>}
              <div><p className="mb-1.5 text-xs font-medium text-muted">Request</p><CodeBlock value={result.request} /></div>
              {result.response != null && <div><p className="mb-1.5 text-xs font-medium text-muted">Response body</p><CodeBlock value={result.response} /></div>}
            </>}
          </div>
        </Card>
      </div>
    </>
  );
}
