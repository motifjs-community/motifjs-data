import type { SqlPlainType, SqlType } from './sql-ast';

/** The types written without a size, by the names they are written with. */
const PLAIN: Record<string, SqlPlainType> = {
  int: 'int',
  integer: 'int',
  bigint: 'bigint',
  text: 'text',
  boolean: 'boolean',
  bool: 'boolean',
  date: 'date',
  timestamp: 'timestamp',
  uuid: 'uuid',
};

/** A type as it is written (`varchar(200)`, `DECIMAL (10, 2)`), by what it is; `null` when none is written. */
export function sqlType(written: string | undefined): SqlType | null {
  const text = (written ?? '').trim();
  if (!text) return null;
  const m = /^([a-z]+)\s*(?:\(\s*(\d+)\s*(?:,\s*(\d+)\s*)?\))?$/i.exec(text);
  if (m) {
    const name = m[1].toLowerCase();
    const first = m[2] === undefined ? undefined : Number(m[2]);
    const second = m[3] === undefined ? undefined : Number(m[3]);
    if (first === undefined && Object.prototype.hasOwnProperty.call(PLAIN, name)) return { name: PLAIN[name] };
    if (name === 'varchar' && first !== undefined && second === undefined) return { name: 'varchar', length: first };
    if ((name === 'decimal' || name === 'numeric') && first !== undefined) return { name: 'decimal', precision: first, scale: second ?? 0 };
  }
  return { name: 'other', text };
}
