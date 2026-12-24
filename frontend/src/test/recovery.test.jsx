import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import Login from "../pages/Login";
import { ForgotPassword, ResetPassword } from "../pages/AccountRecovery";
import { calls, mockApi, renderApp } from "./utils";

afterEach(() => vi.unstubAllGlobals());

describe("sign in", () => {
  it("offers a forgotten-password link and shows the server's error", async () => {
    mockApi({ "POST /api/auth/login": { status: 401, body: { detail: "Invalid username or password" } } }, null);
    renderApp(<Login />, { path: "/login", route: "/login" });
    expect(await screen.findByRole("link", { name: "Forgot password?" })).toHaveAttribute("href", "/forgot-password");
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "ham" } });
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: "wrong" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Invalid username or password");
  });
});

describe("forgot password", () => {
  it("explains what to do when e-mail is not set up", async () => {
    mockApi({ "GET /api/auth/reset-available": { email: false } }, null);
    renderApp(<ForgotPassword />);
    expect(await screen.findByText("E-mail is not set up on this server yet")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Send reset link" })).toBeNull();
  });

  it("sends the request and shows the neutral confirmation", async () => {
    const api = mockApi({
      "GET /api/auth/reset-available": { email: true },
      "POST /api/auth/forgot-password": { ok: true, message: "If that account exists, a reset link has been sent." },
    }, null);
    renderApp(<ForgotPassword />);
    fireEvent.change(await screen.findByLabelText("Username or e-mail"), { target: { value: " me@example.com " } });
    fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));
    expect(await screen.findByText("Check your e-mail")).toBeInTheDocument();
    const [, opts] = calls(api, "POST", "/api/auth/forgot-password")[0];
    expect(JSON.parse(opts.body)).toEqual({ login: "me@example.com" });
  });
});

describe("reset password", () => {
  it("rejects a used or expired link", async () => {
    mockApi({ "GET /api/auth/reset-password/check": { valid: false, username: null } }, null);
    renderApp(<ResetPassword />, { path: "/reset-password?token=old-token-000000000000" });
    expect(await screen.findByText("This link can't be used")).toBeInTheDocument();
  });

  it("needs two matching passwords of 10+ characters, then confirms", async () => {
    const api = mockApi({
      "GET /api/auth/reset-password/check": { valid: true, username: "ham" },
      "POST /api/auth/reset-password": { ok: true, username: "ham" },
    }, null);
    renderApp(<ResetPassword />, { path: "/reset-password?token=good-token-1234567890ab" });
    const save = await screen.findByRole("button", { name: "Save new password" });
    expect(screen.getByText("ham")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "short" } });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "Long-enough-1" } });
    fireEvent.change(screen.getByLabelText("Repeat new password"), { target: { value: "Long-enough-2" } });
    expect(screen.getByText("The passwords don't match.")).toBeInTheDocument();
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Repeat new password"), { target: { value: "Long-enough-1" } });
    fireEvent.click(save);
    expect(await screen.findByText("Password changed")).toBeInTheDocument();
    const [, opts] = calls(api, "POST", "/api/auth/reset-password")[0];
    expect(JSON.parse(opts.body)).toEqual({ token: "good-token-1234567890ab", new_password: "Long-enough-1" });
    await waitFor(() => expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login"));
  });
});
