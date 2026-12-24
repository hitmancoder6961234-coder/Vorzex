import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import AddServerWizard from "../components/AddServerWizard";
import { AgentPanel, ProcessesCard } from "../components/AgentPanel";
import Diagnosis from "../pages/Diagnosis";
import { calls, mockApi, renderApp, VIEWER } from "./utils";

afterEach(() => vi.unstubAllGlobals());

const SETUP = {
  server_id: 12, api_url: "https://vorzex.test", install_url: "https://vorzex.test/api/v1/agent/install.sh",
  distro: "ubuntu", family: "debian", agent_version: "1.0.0", token_hint: "vzx_abcd…",
  steps: [
    { title: "Install the prerequisites", command: "sudo apt-get update && sudo apt-get install -y curl python3" },
    { title: "Download the installer", command: "curl -fsSL https://vorzex.test/api/v1/agent/install.sh -o vorzex-install.sh" },
    { title: "Install and start the agent", command: "sudo bash vorzex-install.sh --server-id 12" },
  ],
  uninstall: "sudo bash vorzex-install.sh --uninstall", requirements: ["python3 3.6 or newer"],
};
const SETTINGS = { monitoring_interval_s: 300, interval_options: [{ value: 60, label: "1 minute" }, { value: 300, label: "5 minutes" }] };
const server = (over = {}) => ({
  id: 12, name: "web-01", source: "agent", agent_status: "connected", agent_version: "1.0.0", os_name: "Ubuntu 24.04 LTS",
  kernel: "6.8.0-45-generic", arch: "x86_64", effective_interval_s: 300, uses_default_interval: true, agent_token_hint: "vzx_abcd…",
  last_heartbeat: new Date().toISOString(), last_report_at: new Date().toISOString(), system_info: { cpu_cores: 4, mem_total: 8e9,
  interfaces: [{ name: "eth0", state: "up" }], events_supported: true }, status: "healthy", latest: { cpu_pct: 5 }, ...over,
});

describe("Add server wizard", () => {
  it("registers an agent server, shows the token once with real commands, then confirms the connection", async () => {
    let polls = 0;
    const api = mockApi({
      "GET /api/settings": SETTINGS,
      "POST /api/servers": { id: 12, name: "web-01", agent_token: "vzx_secret_token_1234567890", setup: SETUP },
      "GET /api/servers/12": () => (++polls < 2 ? server({ agent_status: "pending_setup", os_name: "", latest: null }) : server()),
    });
    renderApp(<AddServerWizard open onClose={() => {}} />);
    fireEvent.change(await screen.findByLabelText(/Server name/), { target: { value: "web-01" } });
    fireEvent.click(screen.getByRole("button", { name: "Register server" }));
    expect(await screen.findByText("Agent token — copy it now")).toBeInTheDocument();
    expect(screen.getByText("vzx_secret_token_1234567890")).toBeInTheDocument();
    expect(screen.getByText("sudo bash vorzex-install.sh --server-id 12")).toBeInTheDocument();
    const body = JSON.parse(calls(api, "POST", "/api/servers")[0][1].body);
    expect(body).toMatchObject({ name: "web-01", source: "agent", distro: "ubuntu", exporter_target: "" });
    fireEvent.click(screen.getByRole("button", { name: "I ran the commands" }));
    expect(await screen.findByText(/Waiting for the agent to connect/)).toBeInTheDocument();
    expect(await screen.findByText("web-01 is connected", {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByText("Ubuntu 24.04 LTS")).toBeInTheDocument();
  }, 10000);

  it("validates the name before registering", async () => {
    const api = mockApi({ "GET /api/settings": SETTINGS });
    renderApp(<AddServerWizard open onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Register server" }));
    expect(await screen.findByText("At least 2 characters")).toBeInTheDocument();
    expect(calls(api, "POST", "/api/servers")).toHaveLength(0);
  });
});

describe("Agent panel", () => {
  it("shows connection details and lets an admin replace the token", async () => {
    const api = mockApi({ "POST /api/servers/12/agent-token": { agent_token: "vzx_new_token_abcdefghijklmn", setup: SETUP } });
    renderApp(<AgentPanel server={server()} canEdit />);
    expect(await screen.findByText("Connected")).toBeInTheDocument();
    expect(screen.getByText("Ubuntu 24.04 LTS")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "New token" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Create new token" }));
    await waitFor(() => expect(calls(api, "POST", "/api/servers/12/agent-token")).toHaveLength(1));
    expect(await screen.findByText("vzx_new_token_abcdefghijklmn")).toBeInTheDocument();
  });

  it("explains a rejected token and hides management for viewers", async () => {
    mockApi({}, VIEWER);
    renderApp(<AgentPanel server={server({ agent_status: "auth_failed" })} canEdit={false} />);
    expect(await screen.findByText("Token rejected")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New token" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Setup instructions" })).toBeNull();
  });

  it("lists the busiest processes", async () => {
    mockApi({ "GET /api/servers/12/processes": { supported: true, snapshot: { ts: new Date().toISOString(), total: 140,
      top_cpu: [{ pid: 812, name: "python3", cpu_pct: 78.2, mem_pct: 3, rss: 2e8, started_at: Date.now() / 1000 - 300 }],
      top_mem: [{ pid: 90, name: "postgres", cpu_pct: 1, mem_pct: 30, rss: 2.4e9, started_at: null }] } } });
    renderApp(<ProcessesCard server={server()} />);
    expect(await screen.findByText("python3")).toBeInTheDocument();
    expect(screen.getByText("78.2%")).toBeInTheDocument();
    expect(screen.getByText("postgres")).toBeInTheDocument();
  });
});

const DIAG = {
  id: 5, code: "INV-000005", status: "completed", diagnosis_status: "identified", confidence: "probable",
  root_cause_label: "One process using most of the CPU", incident: { id: 9, code: "INC-000009", title: "web-01: CPU 97%", severity: "critical" },
  server: { id: 12, name: "web-01" }, steps: [], ml_note: "ML service unavailable",
  diagnosis: {
    title: "web-01: CPU 97%", server: { id: 12, name: "web-01" }, severity: "critical", detected_at: new Date().toISOString(),
    narrative: "Process python3 (PID 812) used 78% CPU. This process is the strongest identified contributor, but the reason it is so busy is not confirmed.",
    most_likely_cause: { cause: "process_cpu", label: "One process using most of the CPU", confidence: "probable",
      confidence_text: "probable - several independent kinds of evidence point to it", supporting: ["Process python3 (PID 812) used 78% of one core"] },
    observations: [{ kind: "metric", text: "CPU peaked at 97%" }], alternatives: [], predictions: [],
    unknowns: [{ what: "Matching log lines", how: "send application logs" }],
    actions: [{ for: "One process using most of the CPU", action: "Look at the process", risk: "", priority: "high" }],
    impact: "Requests slow down.", timeline: [{ ts: new Date().toISOString(), kind: "process", text: "Process python3 (PID 812) started" }],
    explainer: { label: "Evidence-based explainer (no external AI)" },
  },
};

describe("AI Diagnosis", () => {
  it("overview shows counts and recent diagnoses", async () => {
    mockApi({ "GET /api/analysis": { items: [{ ...DIAG, narrative: DIAG.diagnosis.narrative, unknowns: 1, started_at: new Date().toISOString() }],
      total: 1, page: 1, pages: 1, summary: { total: 1, open_anomalies: 3, investigating: 0, identified: 1, unconfirmed: 0, monitoring: 0, resolved: 0, by_severity: { critical: 1 } },
      explainer: { label: "Evidence-based explainer (no external AI)" } } });
    renderApp(<Diagnosis />, { path: "/diagnosis", route: "/diagnosis" });
    expect(await screen.findByText("web-01: CPU 97%")).toBeInTheDocument();
    expect(screen.getByText("Likely cause identified")).toBeInTheDocument();
    expect(screen.getByText(/1 missing piece/)).toBeInTheDocument();
  });

  it("detail separates the cause, observations and unknowns, and the status can be changed", async () => {
    const api = mockApi({ "GET /api/analysis/5": DIAG, "PATCH /api/analysis/5/status": { ...DIAG, diagnosis_status: "monitoring" },
      "GET /api/servers/12/metrics": { points: [], anomalies: [] } });
    renderApp(<Diagnosis />, { path: "/diagnosis/5", route: "/diagnosis/:id" });
    expect(await screen.findByText(/strongest identified contributor/)).toBeInTheDocument();
    expect(screen.getByText("Most likely cause")).toBeInTheDocument();
    expect(screen.getByText("Process python3 (PID 812) used 78% of one core")).toBeInTheDocument();
    expect(screen.getByText("Matching log lines")).toBeInTheDocument();
    expect(screen.getByText("Process python3 (PID 812) started")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Diagnosis status"), { target: { value: "monitoring" } });
    await waitFor(() => expect(calls(api, "PATCH", "/api/analysis/5/status")).toHaveLength(1));
  });
});
