// Builds the SET list for a PATCH. A field present in the body is written; for a clearable field
// "" or null clears it (stores NULL). A field absent from the body is left alone, and so is a
// non-clearable field sent as null.
export interface PatchField {
  key: string;
  column: string;
  clearable?: boolean;
  // Turns the body value into the SQL parameter (e.g. JSON.stringify for JSONB columns).
  toParam?: (value: any) => unknown;
}

export function patchSets(body: Record<string, any>, fields: PatchField[], firstParam: number) {
  const sets: string[] = [];
  const values: unknown[] = [];
  const paramFor: Record<string, number> = {};
  for (const f of fields) {
    if (!Object.prototype.hasOwnProperty.call(body, f.key) || body[f.key] === undefined) continue;
    let value = body[f.key];
    if (f.clearable && (value === "" || value === null)) value = null;
    else if (value === null) continue;
    else if (f.toParam) value = f.toParam(value);
    const n = firstParam + values.length;
    sets.push(`${f.column} = $${n}`);
    values.push(value);
    paramFor[f.key] = n;
  }
  return { sets, values, paramFor };
}
