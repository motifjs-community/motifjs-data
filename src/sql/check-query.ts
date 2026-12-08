import type { SqlCompare, SqlFunctionName, SqlJoinType, SqlSourceKind } from './sql-ast';
import { SQL_DATE_UNITS, SQL_FUNCTIONS, SQL_PERIODS } from './sql-functions';

/** What can be wrong with the shape of a query tree. */
export type SqlProblemCode =
  | 'shape'
  | 'version'
  | 'kind'
  | 'arguments'
  | 'dateUnit'
  | 'operands'
  | 'listParameter'
  | 'skipWithoutParameter'
  | 'aggregate'
  | 'unknownTable'
  | 'duplicateSource'
  | 'joinCondition'
  | 'noColumns'
  | 'unionColumns'
  | 'subqueryColumns'
  | 'unknownAlias';

/** The text of each problem in English, with its `{params}`; a user interface gives its own, by the code. */
export const SQL_PROBLEM_TEXTS: Record<SqlProblemCode, string> = {
  shape: 'This should be {expected}.',
  version: 'The version is {version}; 1 is read.',
  kind: '{kind} is not a kind of {what}.',
  arguments: '{name} takes {count} arguments.',
  dateUnit: '{name} takes a unit first: one of {units}.',
  operands: '{compare} takes {count}.',
  listParameter: 'The list parameter {name} is in a list only (in, notIn).',
  skipWithoutParameter: 'The condition is left out when its parameter is empty, but it names no parameter.',
  aggregate: 'A summary of rows is not taken here.',
  unknownTable: 'No source of the query is named {table}.',
  duplicateSource: 'Two sources of the query are named {table}; give one an alias.',
  joinCondition: 'A {type} join takes {wanted}.',
  noColumns: 'The query gives no column.',
  unionColumns: 'The queries of a union give {first} and {other} columns; they give as many.',
  subqueryColumns: 'A query a value is looked for in gives one column.',
  unknownAlias: 'No column of the result is named {name}.',
};

/**
 * A problem of a query tree: its code, where it is (the keys and indexes down to the node), the values its text names,
 * and that text in English.
 */
export interface SqlProblem {
  code: SqlProblemCode;
  path: (string | number)[];
  params: Record<string, string | number>;
  message: string;
}

export function sqlProblemText(code: SqlProblemCode, params: Record<string, string | number>): string {
  return SQL_PROBLEM_TEXTS[code].replace(/\{(\w+)\}/g, (part, name: string) => (name in params ? String(params[name]) : part));
}

type Path = (string | number)[];
type Node = Record<string, unknown>;

const isRecord = (value: unknown): value is Node => typeof value === 'object' && value !== null && !Array.isArray(value);
const isName = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
const isWhole = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value);

const SOURCE_KINDS: readonly SqlSourceKind[] = ['table', 'view', 'procedure', 'function'];
const JOIN_TYPES: readonly SqlJoinType[] = ['inner', 'left', 'right', 'full', 'cross'];
const AGGREGATES = ['count', 'countDistinct', 'sum', 'avg', 'min', 'max'];
const OPERATORS = ['+', '-', '*', '/'];
const PLAIN_TYPES = ['int', 'bigint', 'text', 'boolean', 'date', 'timestamp', 'uuid'];
/** How many operands each comparison takes: none, one, two (`between`, one end may be `null`), or a list. */
const COMPARES: Record<SqlCompare, 0 | 1 | 2 | 'list'> = {
  '=': 1,
  '<>': 1,
  '<': 1,
  '<=': 1,
  '>': 1,
  '>=': 1,
  contains: 1,
  notContains: 1,
  startsWith: 1,
  endsWith: 1,
  between: 2,
  in: 'list',
  notIn: 'list',
  inPeriod: 1,
  isNull: 0,
  isNotNull: 0,
};
const OPERAND_COUNTS = { 0: 'no operand', 1: 'one operand', 2: 'two operands, one of them may be null', list: 'one operand or more' };

/** Where a node is: the names of the sources it may name (its query's, then those of the queries around it), and what it may hold. */
interface Place {
  scopes: ReadonlySet<string>[];
  /** Whether a summary of rows is taken: in the columns, the group filter and the order, not in a summary. */
  aggregates: boolean;
  /** Whether a list parameter is taken: as an operand of `in` and `notIn`. */
  lists: boolean;
}

class Checker {
  readonly out: SqlProblem[] = [];

  add(code: SqlProblemCode, path: Path, params: Record<string, string | number> = {}): void {
    this.out.push({ code, path, params, message: sqlProblemText(code, params) });
  }

  /** Whether a node is an object, else told: `what` it should be. */
  node(value: unknown, path: Path, what: string): value is Node {
    if (isRecord(value)) return true;
    this.add('shape', path, { expected: what });
    return false;
  }

  /** Whether a field is a list, else told. */
  list(value: unknown, path: Path, what: string): value is unknown[] {
    if (Array.isArray(value)) return true;
    this.add('shape', path, { expected: what });
    return false;
  }

  name(value: unknown, path: Path): void {
    if (!isName(value)) this.add('shape', path, { expected: 'a name' });
  }

  optional(node: Node, key: string, path: Path, fits: (value: unknown) => boolean, what: string): void {
    if (node[key] !== undefined && !fits(node[key])) this.add('shape', [...path, key], { expected: what });
  }

  /** A query or a union; the number of columns it gives, `null` when it cannot be told. */
  body(value: unknown, path: Path, outer: ReadonlySet<string>[]): number | null {
    if (!this.node(value, path, 'a select or a union')) return null;
    if (value.kind === 'select') return this.select(value, path, outer);
    if (value.kind !== 'union') {
      this.add('kind', [...path, 'kind'], { kind: String(value.kind), what: 'query' });
      return null;
    }
    this.optional(value, 'all', path, (v) => typeof v === 'boolean', 'true or false');
    if (!this.list(value.queries, [...path, 'queries'], 'a list of two queries or more')) return null;
    if (value.queries.length < 2) this.add('shape', [...path, 'queries'], { expected: 'a list of two queries or more' });
    let first: number | null = null;
    value.queries.forEach((query, k) => {
      const count = this.body(query, [...path, 'queries', k], outer);
      if (first === null) first = count;
      else if (count !== null && count !== first) this.add('unionColumns', [...path, 'queries', k], { first, other: count });
    });
    return first;
  }

  select(node: Node, path: Path, outer: ReadonlySet<string>[]): number | null {
    this.optional(node, 'distinct', path, (v) => typeof v === 'boolean', 'true or false');
    this.optional(node, 'top', path, (v) => isWhole(v) && v >= 1, 'a whole number, 1 or more');
    const own = new Set<string>();
    const scopes = [own, ...outer];
    const plain: Place = { scopes, aggregates: false, lists: false };
    const source = (value: unknown, at: Path) => {
      const name = this.source(value, at, plain);
      if (name === null) return;
      if (own.has(name)) this.add('duplicateSource', at, { table: name });
      own.add(name);
    };
    source(node.from, [...path, 'from']);
    const joins = this.list(node.joins, [...path, 'joins'], 'a list of joins') ? node.joins : [];
    // The names of all the sources first: a condition may name one joined after it.
    joins.forEach((join, k) => isRecord(join) && source(join.table, [...path, 'joins', k, 'table']));
    joins.forEach((join, k) => this.join(join, [...path, 'joins', k], plain));

    const aliases = new Set<string>();
    let count: number | null = null;
    if (this.list(node.columns, [...path, 'columns'], 'a list of columns')) {
      count = node.columns.length;
      if (!node.columns.length) this.add('noColumns', [...path, 'columns']);
      node.columns.forEach((column, k) => {
        const at = [...path, 'columns', k];
        if (!this.node(column, at, 'a column')) return;
        this.expression(column.value, [...at, 'value'], { ...plain, aggregates: true });
        this.optional(column, 'alias', at, isName, 'a name');
        if (isName(column.alias)) aliases.add(column.alias);
      });
    }
    this.filterOrNull(node.where, [...path, 'where'], plain);
    if (this.list(node.groupBy, [...path, 'groupBy'], 'a list of values')) node.groupBy.forEach((value, k) => this.expression(value, [...path, 'groupBy', k], plain));
    this.filterOrNull(node.having, [...path, 'having'], { ...plain, aggregates: true });
    if (this.list(node.orderBy, [...path, 'orderBy'], 'a list of orders')) {
      node.orderBy.forEach((order, k) => {
        const at = [...path, 'orderBy', k];
        if (!this.node(order, at, 'an order')) return;
        if (order.direction !== 'asc' && order.direction !== 'desc') this.add('shape', [...at, 'direction'], { expected: 'asc or desc' });
        if (isRecord(order.value) && order.value.kind === 'alias') {
          if (!isName(order.value.name)) this.name(order.value.name, [...at, 'value', 'name']);
          else if (!aliases.has(order.value.name)) this.add('unknownAlias', [...at, 'value', 'name'], { name: order.value.name });
        } else this.expression(order.value, [...at, 'value'], { ...plain, aggregates: true });
      });
    }
    return count;
  }

  /** A source; the name its columns name it by, `null` when it has none. */
  source(value: unknown, path: Path, place: Place): string | null {
    if (typeof value === 'string') {
      if (!isName(value)) this.add('shape', path, { expected: 'a name' });
      return isName(value) ? value : null;
    }
    if (!this.node(value, path, 'a source: a table name, or a table, a view, a procedure or a function')) return null;
    if (!SOURCE_KINDS.includes(value.kind as SqlSourceKind)) this.add('kind', [...path, 'kind'], { kind: String(value.kind), what: 'source' });
    this.name(value.name, [...path, 'name']);
    this.optional(value, 'schema', path, isName, 'a name');
    this.optional(value, 'alias', path, isName, 'a name');
    if (value.arguments !== undefined) {
      if (value.kind === 'table' || value.kind === 'view') this.add('arguments', [...path, 'arguments'], { name: String(value.name), count: 'no' });
      else if (this.list(value.arguments, [...path, 'arguments'], 'a list of values')) value.arguments.forEach((arg, k) => this.expression(arg, [...path, 'arguments', k], place));
    }
    return isName(value.alias) ? value.alias : isName(value.name) ? value.name : null;
  }

  join(value: unknown, path: Path, place: Place): void {
    if (!this.node(value, path, 'a join')) return;
    if (!JOIN_TYPES.includes(value.type as SqlJoinType)) this.add('kind', [...path, 'type'], { kind: String(value.type), what: 'join' });
    const pairs = this.list(value.on, [...path, 'on'], 'a list of column pairs') ? value.on : [];
    pairs.forEach((pair, k) => {
      const at = [...path, 'on', k];
      if (!this.node(pair, at, 'a pair of columns')) return;
      for (const side of ['left', 'right']) {
        if (isRecord(pair[side]) && pair[side].kind === 'column') this.expression(pair[side], [...at, side], place);
        else this.add('shape', [...at, side], { expected: 'a column' });
      }
    });
    if (value.condition !== undefined) this.filter(value.condition, [...path, 'condition'], place);
    const conditioned = pairs.length > 0 || value.condition !== undefined;
    if (value.type === 'cross' && conditioned) this.add('joinCondition', path, { type: 'cross', wanted: 'no condition' });
    else if (value.type !== 'cross' && JOIN_TYPES.includes(value.type as SqlJoinType) && !conditioned) this.add('joinCondition', path, { type: String(value.type), wanted: 'a condition' });
  }

  filterOrNull(value: unknown, path: Path, place: Place): void {
    if (value !== null) this.filter(value, path, place);
  }

  filter(value: unknown, path: Path, place: Place): void {
    if (!this.node(value, path, 'a filter')) return;
    switch (value.kind) {
      case 'and':
      case 'or':
        if (this.list(value.items, [...path, 'items'], 'a list of filters')) {
          if (!value.items.length) this.add('shape', [...path, 'items'], { expected: 'a list of one filter or more' });
          value.items.forEach((item, k) => this.filter(item, [...path, 'items', k], place));
        }
        return;
      case 'not':
        return this.filter(value.item, [...path, 'item'], place);
      case 'compare':
        return this.condition(value, path, place);
      case 'exists':
        this.body(value.query, [...path, 'query'], place.scopes);
        return;
      case 'inQuery': {
        this.expression(value.value, [...path, 'value'], place);
        const count = this.body(value.query, [...path, 'query'], place.scopes);
        if (count !== null && count !== 1) this.add('subqueryColumns', [...path, 'query']);
        return;
      }
      default:
        this.add('kind', [...path, 'kind'], { kind: String(value.kind), what: 'filter' });
    }
  }

  condition(node: Node, path: Path, place: Place): void {
    this.expression(node.value, [...path, 'value'], place);
    const compare = node.compare as SqlCompare;
    const wanted = COMPARES[compare];
    if (!Object.prototype.hasOwnProperty.call(COMPARES, compare)) this.add('kind', [...path, 'compare'], { kind: String(compare), what: 'comparison' });
    this.optional(node, 'skipWhenEmpty', path, (v) => typeof v === 'boolean', 'true or false');
    if (!this.list(node.operands, [...path, 'operands'], 'a list of operands')) return;
    const operands = node.operands;
    operands.forEach((operand, k) => {
      if (operand === null && wanted === 2) return;
      this.expression(operand, [...path, 'operands', k], { ...place, lists: wanted === 'list' });
    });
    if (wanted !== undefined) {
      const fits =
        wanted === 'list' ? operands.length >= 1 : wanted === 2 ? operands.length === 2 && operands.some((o) => o !== null) : operands.length === wanted;
      if (!fits) this.add('operands', [...path, 'operands'], { compare, count: OPERAND_COUNTS[wanted] });
      else if (compare === 'inPeriod' && !(isRecord(operands[0]) && operands[0].kind === 'relativeDate')) this.add('operands', [...path, 'operands', 0], { compare, count: 'a relative date' });
    }
    if (node.skipWhenEmpty === true && !hasParameter([node.value, ...operands])) this.add('skipWithoutParameter', path);
  }

  type(value: unknown, path: Path): void {
    if (!this.node(value, path, 'a type')) return;
    if (PLAIN_TYPES.includes(value.name as string)) return;
    if (value.name === 'varchar') {
      if (!isWhole(value.length) || value.length < 1) this.add('shape', [...path, 'length'], { expected: 'a whole number, 1 or more' });
    } else if (value.name === 'decimal') {
      if (!isWhole(value.precision) || value.precision < 1) this.add('shape', [...path, 'precision'], { expected: 'a whole number, 1 or more' });
      if (!isWhole(value.scale) || value.scale < 0) this.add('shape', [...path, 'scale'], { expected: 'a whole number, 0 or more' });
    } else if (value.name === 'other') {
      if (!isName(value.text)) this.add('shape', [...path, 'text'], { expected: 'a text' });
    } else this.add('kind', [...path, 'name'], { kind: String(value.name), what: 'type' });
  }

  expression(value: unknown, path: Path, place: Place): void {
    if (!this.node(value, path, 'a value')) return;
    const inner: Place = { ...place, lists: false };
    switch (value.kind) {
      case 'column':
        this.name(value.table, [...path, 'table']);
        this.name(value.column, [...path, 'column']);
        if (isName(value.table) && !place.scopes.some((scope) => scope.has(value.table as string))) this.add('unknownTable', [...path, 'table'], { table: value.table });
        return;
      case 'literal': {
        const v = value.value;
        if (!(v === null || typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)))) {
          this.add('shape', [...path, 'value'], { expected: 'a text, a number, true, false or null' });
        }
        if (value.type !== undefined && !((value.type === 'date' || value.type === 'timestamp') && typeof v === 'string')) {
          this.add('shape', [...path, 'type'], { expected: 'date or timestamp, of a text value' });
        }
        return;
      }
      case 'parameter':
        this.name(value.name, [...path, 'name']);
        this.optional(value, 'list', path, (v) => typeof v === 'boolean', 'true or false');
        if (value.list === true && !place.lists) this.add('listParameter', path, { name: String(value.name) });
        return;
      case 'relativeDate':
        if (!SQL_PERIODS.includes(value.period as never)) this.add('shape', [...path, 'period'], { expected: `one of ${SQL_PERIODS.join(', ')}` });
        if (!isWhole(value.offset)) this.add('shape', [...path, 'offset'], { expected: 'a whole number' });
        return;
      case 'aggregate':
        if (!place.aggregates) this.add('aggregate', path);
        if (!AGGREGATES.includes(value.name as string)) this.add('kind', [...path, 'name'], { kind: String(value.name), what: 'summary' });
        if (value.column === null) {
          if (value.name !== 'count') this.add('shape', [...path, 'column'], { expected: 'a value; only count takes null' });
        } else this.expression(value.column, [...path, 'column'], { ...inner, aggregates: false });
        return;
      case 'call': {
        const name = value.name as SqlFunctionName;
        const info = Object.prototype.hasOwnProperty.call(SQL_FUNCTIONS, name) ? SQL_FUNCTIONS[name] : null;
        if (!info) this.add('kind', [...path, 'name'], { kind: String(name), what: 'function' });
        if (!this.list(value.arguments, [...path, 'arguments'], 'a list of values')) return;
        const args = value.arguments;
        if (info && (args.length < info.min || (info.max !== null && args.length > info.max))) {
          const count = info.max === null ? `${info.min} or more` : info.max === info.min ? String(info.min) : `${info.min} to ${info.max}`;
          this.add('arguments', [...path, 'arguments'], { name, count });
        }
        args.forEach((arg, k) => {
          if (k === 0 && (name === 'dateAdd' || name === 'dateDiff')) {
            if (!(isRecord(arg) && arg.kind === 'literal' && SQL_DATE_UNITS.includes(arg.value as string))) this.add('dateUnit', [...path, 'arguments', 0], { name, units: SQL_DATE_UNITS.join(', ') });
          } else this.expression(arg, [...path, 'arguments', k], inner);
        });
        return;
      }
      case 'arithmetic':
        if (!OPERATORS.includes(value.operator as string)) this.add('kind', [...path, 'operator'], { kind: String(value.operator), what: 'operator' });
        this.expression(value.left, [...path, 'left'], inner);
        this.expression(value.right, [...path, 'right'], inner);
        return;
      case 'case':
        if (this.list(value.when, [...path, 'when'], 'a list of conditions and values')) {
          if (!value.when.length) this.add('shape', [...path, 'when'], { expected: 'a list of one condition or more' });
          value.when.forEach((one, k) => {
            const at = [...path, 'when', k];
            if (!this.node(one, at, 'a condition and a value')) return;
            this.filter(one.condition, [...at, 'condition'], inner);
            this.expression(one.then, [...at, 'then'], inner);
          });
        }
        if (value.else !== null) this.expression(value.else, [...path, 'else'], inner);
        return;
      case 'cast':
        this.expression(value.value, [...path, 'value'], inner);
        this.type(value.type, [...path, 'type']);
        return;
      default:
        this.add('kind', [...path, 'kind'], { kind: String(value.kind), what: 'value' });
    }
  }
}

/** Whether a parameter is among values, or in them. */
function hasParameter(values: readonly unknown[]): boolean {
  return values.some((value) => {
    if (!isRecord(value)) return false;
    if (value.kind === 'parameter') return true;
    return Object.values(value).some((field) => (Array.isArray(field) ? hasParameter(field) : isRecord(field) && hasParameter([field])));
  });
}

/**
 * The problems of the shape of a query tree, as read from a file: a node that is not what it should be, a kind not
 * known, a function given too few or too many arguments, a comparison given the wrong operands, a summary where rows are
 * not summed up, a column of a source the query does not have, a join without its condition, the queries of a union of
 * different columns, and the like; each where it is. A tree without problems is written by `writeQuery` and run by a
 * system as it is. The names of the schema are not checked: the tree does not know the schema.
 */
export function checkQuery(tree: unknown): SqlProblem[] {
  const checker = new Checker();
  if (!checker.node(tree, [], 'a query: { version, body }')) return checker.out;
  if (tree.version !== 1) checker.add('version', ['version'], { version: JSON.stringify(tree.version) ?? 'missing' });
  checker.body(tree.body, ['body'], []);
  return checker.out;
}
