export type Row = Record<string, string | number | bigint | null>;
export type State = Record<string, Row[]>;

export interface TableChange {
  table: string;
  added: string[];
  removed: string[];
}

const asText = (row: Row) =>
  Object.keys(row).sort().map((key) => `${key}=${row[key] === null ? "null" : String(row[key])}`).join(", ");

/** What differs between two states. An updated row shows up as one removed and one added. */
export function changesBetween(before: State, after: State): TableChange[] {
  const tables = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  return tables.flatMap((table) => {
    const added = (after[table] ?? []).map(asText);
    const removed: string[] = [];
    for (const row of (before[table] ?? []).map(asText)) {
      const match = added.indexOf(row);
      if (match === -1) removed.push(row);
      else added.splice(match, 1);
    }
    return added.length || removed.length ? [{ table, added: added.sort(), removed: removed.sort() }] : [];
  });
}

export const sameChange = (a: TableChange[], b: TableChange[]) => JSON.stringify(a) === JSON.stringify(b);
