import { API } from "../api";

// EEST-031: a view switcher (VIEW_SWITCH_EMAILS) moves their own session between admin and tech view.
// The server returns a new session token; the page reloads so everything is fetched with the new role.
// Tech view lands on My Tasks, admin view on the Dashboard.
export async function switchView(view: "admin" | "tech"): Promise<void> {
  const { token } = await API.auth.viewAs(view);
  localStorage.setItem("auth_token", token);
  localStorage.removeItem("session_identity");
  window.location.href = view === "tech" ? "/my-tasks" : "/";
}
