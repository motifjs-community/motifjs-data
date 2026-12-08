/**
 * SQL as a tree: the tables a script makes, and queries. It is what a designer gives, and what any system writes in its
 * own dialect (`writeSql` and `writeQuery` give ANSI SQL, to read, not to run). It is plain data, kept and sent as JSON.
 */
export interface SqlScript {
  /** The shape of the tree, for what reads it; it grows with new kinds of statement. */
  version: 1;
  /** The name of what it was made from. */
  name: string;
  /**
   * In the order they run: each table after the ones it names, then the foreign keys a loop of tables left out, then the
   * query, when there is one.
   */
  statements: SqlStatement[];
}

export type SqlStatement = SqlCreateTable | SqlAddForeignKey | SqlSelect;

/**
 * A query as a report or an application keeps it: a select, or a union of them. Its sources and columns are named by the
 * logical names of the schema; the system that runs it writes it in its own dialect.
 */
export interface SqlQuery {
  /** The shape of the tree, for what reads it. */
  version: 1;
  body: SqlQueryBody;
}

/** What a query gives rows from: a select, or the rows of several (`union`). */
export type SqlQueryBody = SqlSelect | SqlUnion;

/** `CREATE TABLE`: the columns, then the keys. */
export interface SqlCreateTable {
  kind: 'createTable';
  table: string;
  columns: SqlColumn[];
  /** The columns of the primary key, in the order of the table; none when it has no key. */
  primaryKey: string[];
  /** Each a column whose values are all different (a primary key's are already). */
  unique: string[][];
  foreignKeys: SqlForeignKey[];
}

/** `ALTER TABLE … ADD FOREIGN KEY`: a foreign key to a table made after the one it is in. */
export interface SqlAddForeignKey {
  kind: 'addForeignKey';
  table: string;
  foreignKey: SqlForeignKey;
}

export interface SqlColumn {
  name: string;
  /** `null` when none is given. */
  type: SqlType | null;
  nullable: boolean;
}

/** Columns of a table that name the key of another (or of the same one), column by column. */
export interface SqlForeignKey {
  columns: string[];
  references: { table: string; columns: string[] };
}

/** A type of a value by what it is, not by how a dialect spells it; one not known here is kept as written. */
export type SqlType =
  | { name: SqlPlainType }
  | { name: 'varchar'; length: number }
  | { name: 'decimal'; precision: number; scale: number }
  | { name: 'other'; text: string };

/** The types that take no size. */
export type SqlPlainType = 'int' | 'bigint' | 'text' | 'boolean' | 'date' | 'timestamp' | 'uuid';

/**
 * `SELECT`: the columns of the result, the first source and the ones joined to it, the rows taken (`where`, and `having`
 * of the groups; `null` takes them all), the groups, and the order of the rows. `distinct` drops the rows that repeat,
 * `top` keeps the first rows only.
 */
export interface SqlSelect {
  kind: 'select';
  distinct?: boolean;
  /** How many rows are kept at most, after the order: a whole number, 1 or more. */
  top?: number;
  columns: SqlResultColumn[];
  /** A text is a table by its name. */
  from: string | SqlSource;
  joins: SqlJoin[];
  where: SqlFilter | null;
  groupBy: SqlExpression[];
  having: SqlFilter | null;
  orderBy: SqlOrder[];
}

/** The rows of several queries, each of the same columns: `all` keeps the rows that repeat. */
export interface SqlUnion {
  kind: 'union';
  all?: boolean;
  /** Two or more. */
  queries: SqlQueryBody[];
}

export type SqlSourceKind = 'table' | 'view' | 'procedure' | 'function';

/**
 * Where rows come from, by its logical name in the schema (and the schema it is in, when it has one): a table or a view,
 * or a procedure or a function that gives rows, called with its `arguments`. Its columns name it by its `alias`, else by
 * its name.
 */
export interface SqlSource {
  kind: SqlSourceKind;
  name: string;
  schema?: string;
  /** Of a procedure or a function only, in the order of its parameters. */
  arguments?: SqlExpression[];
  alias?: string;
}

/** A column of the result: any value, with the name it is given there. */
export interface SqlResultColumn {
  value: SqlExpression;
  alias?: string;
}

/**
 * A value: a column, a literal, a parameter, a relative date, a summary of a group's rows, a call of a portable function,
 * a sum, difference, product or quotient of two, a value by conditions (`case`), or one taken as another type (`cast`).
 */
export type SqlExpression = SqlColumnRef | SqlLiteral | SqlParameter | SqlRelativeDate | SqlAggregate | SqlCall | SqlArithmetic | SqlCase | SqlCast;

/** A column of a source, by the source's alias or name. */
export interface SqlColumnRef {
  kind: 'column';
  table: string;
  column: string;
}

/** The summaries of a group's rows: `countDistinct` counts the different values. */
export type SqlAggregateName = 'count' | 'countDistinct' | 'sum' | 'avg' | 'min' | 'max';

export interface SqlAggregate {
  kind: 'aggregate';
  name: SqlAggregateName;
  /** What is summed up; `null` with `count` only: the rows (`COUNT(*)`). */
  column: SqlExpression | null;
}

/**
 * The portable functions: of a text (`concat` two or more; `substring` from a place, 1 the first, for a length or to the
 * end; `left` and `right` a number of characters), of a day or a moment (`dateAdd` and `dateDiff` take a unit first, as a
 * text literal: `year`, `quarter`, `month`, `week`, `day`, `hour`, `minute`, `second`), of a number (`round` to a number
 * of decimals, none by default), and `coalesce`, the first value that is not null.
 */
export type SqlFunctionName =
  | 'concat'
  | 'upper'
  | 'lower'
  | 'trim'
  | 'length'
  | 'substring'
  | 'replace'
  | 'left'
  | 'right'
  | 'year'
  | 'month'
  | 'day'
  | 'hour'
  | 'minute'
  | 'second'
  | 'dateAdd'
  | 'dateDiff'
  | 'currentDate'
  | 'currentTimestamp'
  | 'abs'
  | 'round'
  | 'floor'
  | 'ceiling'
  | 'power'
  | 'mod'
  | 'coalesce';

export interface SqlCall {
  kind: 'call';
  name: SqlFunctionName;
  arguments: SqlExpression[];
}

export interface SqlArithmetic {
  kind: 'arithmetic';
  operator: '+' | '-' | '*' | '/';
  left: SqlExpression;
  right: SqlExpression;
}

/** The value of the first condition that holds, else `else` (`null`: no value). */
export interface SqlCase {
  kind: 'case';
  when: { condition: SqlFilter; then: SqlExpression }[];
  else: SqlExpression | null;
}

export interface SqlCast {
  kind: 'cast';
  value: SqlExpression;
  type: SqlType;
}

/** How a join keeps rows; `cross` pairs every row with every row, on no condition. */
export type SqlJoinType = 'inner' | 'left' | 'right' | 'full' | 'cross';

/**
 * A source joined to those before it: on columns of equal values (`on`, column by column), and on any other condition
 * (`condition`), all of which hold. A text is a table by its name.
 */
export interface SqlJoin {
  type: SqlJoinType;
  table: string | SqlSource;
  on: { left: SqlColumnRef; right: SqlColumnRef }[];
  condition?: SqlFilter;
}

/**
 * A rule the rows meet: conditions all of which (`and`) or one of which (`or`) hold, one that does not hold, a comparison,
 * a query that gives a row (`exists`), or a value that a query gives (`inQuery`).
 */
export type SqlFilter = { kind: 'and' | 'or'; items: SqlFilter[] } | { kind: 'not'; item: SqlFilter } | SqlCondition | SqlExists | SqlInQuery;

/**
 * How a value is compared, by what it means: `contains`, `startsWith` and `endsWith` take a text, `between` two operands
 * (one of them `null`: an open end), `in` and `notIn` a list, `inPeriod` a relative date (the value is in that day,
 * month, year), `isNull` and `isNotNull` none.
 */
export type SqlCompare =
  | '='
  | '<>'
  | '<'
  | '<='
  | '>'
  | '>='
  | 'contains'
  | 'notContains'
  | 'startsWith'
  | 'endsWith'
  | 'between'
  | 'in'
  | 'notIn'
  | 'inPeriod'
  | 'isNull'
  | 'isNotNull';

/** What a value is commonly compared with. Any value may be one (`SqlExpression`): a column, a calculation. */
export type SqlOperand = SqlLiteral | SqlParameter | SqlRelativeDate;

/**
 * A value compared with what it is compared with. `skipWhenEmpty`: the condition is left out (it holds) when a parameter
 * it names is given no value (an empty list, for a list parameter).
 */
export interface SqlCondition {
  kind: 'compare';
  value: SqlExpression;
  compare: SqlCompare;
  operands: (SqlExpression | null)[];
  skipWhenEmpty?: boolean;
}

export interface SqlExists {
  kind: 'exists';
  query: SqlQueryBody;
}

/** The value is one of those a query of one column gives. */
export interface SqlInQuery {
  kind: 'inQuery';
  value: SqlExpression;
  query: SqlQueryBody;
}

/** A value written in the query: a date as `YYYY-MM-DD`, a moment as `YYYY-MM-DD HH:MM:SS`, by the type it says. */
export interface SqlLiteral {
  kind: 'literal';
  value: string | number | boolean | null;
  type?: 'date' | 'timestamp';
}

/**
 * A value given when the query runs, by its name. `list`: a parameter of many values, opened into the list of an `in` or
 * a `notIn` it is in.
 */
export interface SqlParameter {
  kind: 'parameter';
  name: string;
  list?: boolean;
}

export type SqlPeriod = 'day' | 'week' | 'month' | 'quarter' | 'year';

/**
 * A period counted from the one the query runs in: `{ period: 'day', offset: 0 }` today, `{ period: 'month', offset: 0 }`
 * this month, `{ period: 'year', offset: -1 }` last year. As a value it is the first day of the period; `inPeriod` takes
 * the whole period.
 */
export interface SqlRelativeDate {
  kind: 'relativeDate';
  period: SqlPeriod;
  offset: number;
}

/** A way the rows are sorted: by a value, or by the name a column has in the result. */
export interface SqlOrder {
  value: SqlExpression | { kind: 'alias'; name: string };
  direction: 'asc' | 'desc';
}
