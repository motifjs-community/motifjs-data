import type { SqlFunctionName, SqlPeriod } from './sql-ast';

/** What a portable function works on, for a list to choose from: `condition` holds `coalesce`, the value if null. */
export type SqlFunctionGroup = 'text' | 'date' | 'number' | 'condition';

/** A portable function: its group, and how many arguments it takes (`max` `null`: any number from `min`). */
export interface SqlFunctionInfo {
  group: SqlFunctionGroup;
  min: number;
  max: number | null;
}

const fn = (group: SqlFunctionGroup, min: number, max: number | null = min): SqlFunctionInfo => ({ group, min, max });

/** The portable functions of a calculated column, by name (see `SqlFunctionName`). */
export const SQL_FUNCTIONS: Readonly<Record<SqlFunctionName, SqlFunctionInfo>> = {
  concat: fn('text', 2, null),
  upper: fn('text', 1),
  lower: fn('text', 1),
  trim: fn('text', 1),
  length: fn('text', 1),
  substring: fn('text', 2, 3),
  replace: fn('text', 3),
  left: fn('text', 2),
  right: fn('text', 2),
  year: fn('date', 1),
  month: fn('date', 1),
  day: fn('date', 1),
  hour: fn('date', 1),
  minute: fn('date', 1),
  second: fn('date', 1),
  dateAdd: fn('date', 3),
  dateDiff: fn('date', 3),
  currentDate: fn('date', 0),
  currentTimestamp: fn('date', 0),
  abs: fn('number', 1),
  round: fn('number', 1, 2),
  floor: fn('number', 1),
  ceiling: fn('number', 1),
  power: fn('number', 2),
  mod: fn('number', 2),
  coalesce: fn('condition', 2, null),
};

/** The units `dateAdd` and `dateDiff` count in, given as their first argument. */
export const SQL_DATE_UNITS: readonly string[] = ['year', 'quarter', 'month', 'week', 'day', 'hour', 'minute', 'second'];

/** The periods of a relative date. */
export const SQL_PERIODS: readonly SqlPeriod[] = ['day', 'week', 'month', 'quarter', 'year'];
