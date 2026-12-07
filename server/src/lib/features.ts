import { Request, Response, NextFunction } from "express";

// The Workbook (F23) is hidden unless WORKBOOK_ENABLED is exactly "true". Its data, the asset-to-quote
// sync, contract value and the .xlsx export code are untouched, so turning it back on loses nothing.
export function workbookEnabled(): boolean {
  return process.env.WORKBOOK_ENABLED === "true";
}

// For Workbook-only routes: 404 while the Workbook is off, as if they didn't exist.
export function requireWorkbook(_req: Request, res: Response, next: NextFunction) {
  if (!workbookEnabled()) return res.status(404).json({ error: "Not found" });
  next();
}
