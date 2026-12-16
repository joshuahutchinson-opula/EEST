import pool from "../db";
import { isMailConfigured, sendMail } from "./alerts";
import { adminEmails, notifyAdmins } from "./notify";
import { absoluteLink } from "./links";

// Contractor insurance (Item D): admins are reminded 30 days before a contractor company's insurance
// certificate expires (or at once if a date already within 30 days is entered): in-app, and by email
// when email alerts are on. Once per expiry date (insurance_reminded_for); entering a new date gets a
// new reminder. Never for archived or demo companies.

const dateText = (d: unknown) => new Date(String(d)).toLocaleDateString("en-JM", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

export async function sendInsuranceReminders(): Promise<number> {
  let reminded = 0;
  try {
    const due = (await pool.query(
      `SELECT id, name, insurance_expiry, insurance_expiry < CURRENT_DATE AS expired FROM contractor_companies
       WHERE NOT archived AND NOT is_demo AND insurance_expiry IS NOT NULL AND insurance_expiry <= CURRENT_DATE + 30
         AND insurance_reminded_for IS DISTINCT FROM insurance_expiry`
    )).rows;
    for (const c of due) {
      const when = dateText(c.insurance_expiry);
      const details = c.expired ? `${c.name}'s insurance certificate expired on ${when}.` : `${c.name}'s insurance certificate expires on ${when}.`;
      await notifyAdmins({ type: "contractor-insurance", title: c.expired ? "Contractor insurance expired" : "Contractor insurance expiring", details: `${details} Ask them for the new certificate and update the date on Clients → Contractors.`, link: "/clients" });
      if (isMailConfigured()) {
        const url = absoluteLink("/clients");
        await sendMail(adminEmails(), `Insurance ${c.expired ? "expired" : "expiring"}: ${c.name}`, `<div style="font-family:Calibri,Arial,sans-serif;font-size:14px;color:#1f2937">
  <h2 style="color:#1D4D89;margin:0 0 12px">Contractor insurance ${c.expired ? "expired" : "expiring"}</h2>
  <p>${esc(details)} Ask them for the new certificate and update the date on Clients → Contractors.</p>
  ${url ? `<p style="margin:16px 0"><a href="${esc(url)}" style="background:#1D4D89;color:#fff;text-decoration:none;padding:9px 16px;border-radius:6px;font-weight:bold">Open Contractors</a></p>` : ""}
  <p style="color:#9ca3af;font-size:12px;margin-top:18px">Sent once per expiry date by Operations Center's daily check.</p>
</div>`);
      }
      await pool.query(`UPDATE contractor_companies SET insurance_reminded_for = insurance_expiry WHERE id = $1`, [c.id]);
      reminded++;
    }
  } catch (err) {
    console.error("[contractors] Insurance reminder check failed:", err);
  }
  return reminded;
}

// Daily: once shortly after start, then every 24 hours.
export function startInsuranceReminders(): void {
  setTimeout(() => { void sendInsuranceReminders(); }, 120_000);
  setInterval(() => { void sendInsuranceReminders(); }, 24 * 60 * 60 * 1000);
}
