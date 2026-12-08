import type {
  SqlCall,
  SqlCondition,
  SqlExpression,
  SqlFilter,
  SqlForeignKey,
  SqlLiteral,
  SqlQuery,
  SqlQueryBody,
  SqlRelativeDate,
  SqlScript,
  SqlSelect,
  SqlSource,
  SqlType,
} from './sql-ast';

const PLAIN_WORDS = { int: 'INT', bigint: 'BIGINT', text: 'TEXT', boolean: 'BOOLEAN', date: 'DATE', timestamp: 'TIMESTAMP', uuid: 'UUID' };

function typeText(type: SqlType): string {
  switch (type.name) {
    case 'varchar':
      return `VARCHAR(${type.length})`;
    case 'decimal':
      return `DECIMAL(${type.precision}, ${type.scale})`;
    case 'other':
      return type.text;
    default:
      return PLAIN_WORDS[type.name];
  }
}

const list = (names: readonly string[]) => names.join(', ');

/** A text a level further in: each of its lines. */
const indent = (text: string) =>
  text
    .split('\n')
    .map((line) => `    ${line}`)
    .join('\n');

function foreignKeyText(key: SqlForeignKey): string {
  return `FOREIGN KEY (${list(key.columns)}) REFERENCES ${key.references.table} (${list(key.references.columns)})`;
}

const quote = (text: string) => `'${text.replace(/'/g, "''")}'`;

function literalText(literal: SqlLiteral): string {
  if (literal.value === null) return 'NULL';
  if (typeof literal.value === 'number') return String(literal.value);
  if (typeof literal.value === 'boolean') return literal.value ? 'TRUE' : 'FALSE';
  if (literal.type === 'date') return `DATE ${quote(literal.value)}`;
  if (literal.type === 'timestamp') return `TIMESTAMP ${quote(literal.value)}`;
  return quote(literal.value);
}

/**
 * The first day of a relative period. A day is written as ANSI SQL writes it, from `CURRENT_DATE`; the start of a week,
 * a month, a quarter or a year has no ANSI spelling, and is written `PERIOD_START(MONTH, -1)`, to read.
 */
function relativeDateText(date: SqlRelativeDate): string {
  if (date.period !== 'day') return `PERIOD_START(${date.period.toUpperCase()}, ${date.offset})`;
  if (date.offset === 0) return 'CURRENT_DATE';
  return `(CURRENT_DATE ${date.offset > 0 ? '+' : '-'} INTERVAL '${Math.abs(date.offset)}' DAY)`;
}

/** The unit `dateAdd` and `dateDiff` take first, as a word. */
const unitText = (unit: SqlExpression | undefined) =>
  unit?.kind === 'literal' && typeof unit.value === 'string' ? unit.value.toUpperCase() : unit ? expressionText(unit) : '';

/**
 * A call of a portable function in ANSI SQL; those it has no word for (`REPLACE`, `LEFT`, `RIGHT`, `DATE_ADD`,
 * `DATE_DIFF`) by their common names, to read.
 */
function callText(call: SqlCall): string {
  const args = call.arguments.map(expressionText);
  switch (call.name) {
    case 'concat':
      return `(${args.join(' || ')})`;
    case 'length':
      return `CHAR_LENGTH(${args[0]})`;
    case 'substring':
      return `SUBSTRING(${args[0]} FROM ${args[1]}${args.length > 2 ? ` FOR ${args[2]}` : ''})`;
    case 'year':
    case 'month':
    case 'day':
    case 'hour':
    case 'minute':
    case 'second':
      return `EXTRACT(${call.name.toUpperCase()} FROM ${args[0]})`;
    case 'dateAdd':
    case 'dateDiff':
      return `${call.name === 'dateAdd' ? 'DATE_ADD' : 'DATE_DIFF'}(${[unitText(call.arguments[0]), ...args.slice(1)].join(', ')})`;
    case 'currentDate':
      return 'CURRENT_DATE';
    case 'currentTimestamp':
      return 'CURRENT_TIMESTAMP';
    default:
      return `${call.name.toUpperCase()}(${args.join(', ')})`;
  }
}

function expressionText(value: SqlExpression | { kind: 'alias'; name: string }): string {
  switch (value.kind) {
    case 'alias':
      return value.name;
    case 'column':
      return `${value.table}.${value.column}`;
    case 'literal':
      return literalText(value);
    case 'parameter':
      // A parameter as ANSI SQL names one.
      return `:${value.name}`;
    case 'relativeDate':
      return relativeDateText(value);
    case 'aggregate':
      if (!value.column) return 'COUNT(*)';
      if (value.name === 'countDistinct') return `COUNT(DISTINCT ${expressionText(value.column)})`;
      return `${value.name.toUpperCase()}(${expressionText(value.column)})`;
    case 'call':
      return callText(value);
    case 'arithmetic':
      return `(${expressionText(value.left)} ${value.operator} ${expressionText(value.right)})`;
    case 'case': {
      const whens = value.when.map((one) => `WHEN ${filterText(one.condition, true)} THEN ${expressionText(one.then)}`);
      return `CASE ${whens.join(' ')}${value.else ? ` ELSE ${expressionText(value.else)}` : ''} END`;
    }
    case 'cast':
      return `CAST(${expressionText(value.value)} AS ${typeText(value.type)})`;
  }
}

/**
 * A comparison of a text as `LIKE`: a literal's `%` and `_` stand for themselves (escaped with `\`), those of any other
 * value (a parameter) are the pattern's.
 */
function likeText(left: string, operand: SqlExpression, before: boolean, after: boolean, not: boolean): string {
  const like = not ? 'NOT LIKE' : 'LIKE';
  if (operand.kind !== 'literal') return `${left} ${like} ${[before && "'%'", expressionText(operand), after && "'%'"].filter(Boolean).join(' || ')}`;
  const text = String(operand.value);
  const escaped = text.replace(/[\\%_]/g, (c) => `\\${c}`);
  const pattern = quote(`${before ? '%' : ''}${escaped}${after ? '%' : ''}`);
  return `${left} ${like} ${pattern}${escaped !== text ? " ESCAPE '\\'" : ''}`;
}

/** The parameters a value names, each once, in the order they come. */
function parametersIn(value: SqlExpression | null, found: string[]): void {
  if (!value) return;
  switch (value.kind) {
    case 'parameter':
      if (!found.includes(value.name)) found.push(value.name);
      return;
    case 'aggregate':
      return parametersIn(value.column, found);
    case 'call':
      return value.arguments.forEach((one) => parametersIn(one, found));
    case 'arithmetic':
      parametersIn(value.left, found);
      return parametersIn(value.right, found);
    case 'cast':
      return parametersIn(value.value, found);
    case 'case':
      for (const one of value.when) parametersIn(one.then, found);
      return parametersIn(value.else, found);
  }
}

function compareText(condition: SqlCondition): string {
  const left = expressionText(condition.value);
  const [first, second] = condition.operands;
  switch (condition.compare) {
    case 'isNull':
      return `${left} IS NULL`;
    case 'isNotNull':
      return `${left} IS NOT NULL`;
    case 'contains':
    case 'notContains':
      return likeText(left, first!, true, true, condition.compare === 'notContains');
    case 'startsWith':
      return likeText(left, first!, false, true, false);
    case 'endsWith':
      return likeText(left, first!, true, false, false);
    case 'between':
      // An open end compares with the other alone.
      if (first && second) return `${left} BETWEEN ${expressionText(first)} AND ${expressionText(second)}`;
      return first ? `${left} >= ${expressionText(first)}` : `${left} <= ${expressionText(second!)}`;
    case 'in':
    case 'notIn':
      return `${left} ${condition.compare === 'in' ? 'IN' : 'NOT IN'} (${condition.operands.map((o) => expressionText(o!)).join(', ')})`;
    case 'inPeriod': {
      // From the first day of the period up to the first day of the next.
      const start = first as SqlRelativeDate;
      return `${left} >= ${relativeDateText(start)} AND ${left} < ${relativeDateText({ ...start, offset: start.offset + 1 })}`;
    }
    default:
      return `${left} ${condition.compare} ${expressionText(first!)}`;
  }
}

/** A condition; one left out when its parameter is empty holds when any of them is (`:name IS NULL OR …`). */
function conditionText(condition: SqlCondition): string {
  const text = compareText(condition);
  if (!condition.skipWhenEmpty) return text;
  const names: string[] = [];
  parametersIn(condition.value, names);
  for (const operand of condition.operands) parametersIn(operand, names);
  return names.length ? `(${[...names.map((name) => `:${name} IS NULL`), text].join(' OR ')})` : text;
}

/** A query inside another, in brackets, a level further in. */
const subqueryText = (query: SqlQueryBody) => `(\n${indent(bodyText(query))}\n)`;

/** A filter: the conditions of its top group each on a line of its own, a group inside one in brackets. */
function filterText(filter: SqlFilter, nested = false): string {
  switch (filter.kind) {
    case 'compare':
      return conditionText(filter);
    case 'and':
    case 'or': {
      const word = filter.kind === 'and' ? 'AND' : 'OR';
      const text = filter.items.map((item) => filterText(item, true)).join(nested ? ` ${word} ` : `\n    ${word} `);
      return nested ? `(${text})` : text;
    }
    case 'not': {
      const inner = filterText(filter.item, true);
      return `NOT ${filter.item.kind === 'and' || filter.item.kind === 'or' ? inner : `(${inner})`}`;
    }
    case 'exists':
      return `EXISTS ${subqueryText(filter.query)}`;
    case 'inQuery':
      return `${expressionText(filter.value)} IN ${subqueryText(filter.query)}`;
  }
}

/** A source: a table by its name as it is; else by its schema and name, a procedure's or a function's arguments, its alias. */
function sourceText(source: string | SqlSource): string {
  if (typeof source === 'string') return source;
  const name = source.schema ? `${source.schema}.${source.name}` : source.name;
  const call = source.kind === 'procedure' || source.kind === 'function' ? `(${(source.arguments ?? []).map(expressionText).join(', ')})` : '';
  return `${name}${call}${source.alias ? ` AS ${source.alias}` : ''}`;
}

/** A select: each part on a line of its own, the columns and the joins below it. */
function selectText(select: SqlSelect): string {
  const columns = select.columns.map((c) => `    ${expressionText(c.value)}${c.alias ? ` AS ${c.alias}` : ''}`).join(',\n');
  const lines = [select.distinct ? 'SELECT DISTINCT' : 'SELECT', columns, `FROM ${sourceText(select.from)}`];
  for (const join of select.joins) {
    if (join.type === 'cross') {
      lines.push(`    CROSS JOIN ${sourceText(join.table)}`);
      continue;
    }
    const on = [...join.on.map((pair) => `${expressionText(pair.left)} = ${expressionText(pair.right)}`), ...(join.condition ? [filterText(join.condition, true)] : [])];
    lines.push(`    ${join.type.toUpperCase()} JOIN ${sourceText(join.table)} ON ${on.join(' AND ') || 'TRUE'}`);
  }
  if (select.where) lines.push(`WHERE ${filterText(select.where)}`);
  if (select.groupBy.length) lines.push(`GROUP BY ${select.groupBy.map(expressionText).join(', ')}`);
  if (select.having) lines.push(`HAVING ${filterText(select.having)}`);
  if (select.orderBy.length) lines.push(`ORDER BY ${select.orderBy.map((o) => `${expressionText(o.value)} ${o.direction.toUpperCase()}`).join(', ')}`);
  if (select.top !== undefined) lines.push(`FETCH FIRST ${select.top} ROWS ONLY`);
  return lines.join('\n');
}

/** A select, or a union: its queries one after another, one with its own order or limit, or a union, in brackets. */
function bodyText(body: SqlQueryBody): string {
  if (body.kind === 'select') return selectText(body);
  const word = `\nUNION${body.all ? ' ALL' : ''}\n`;
  return body.queries
    .map((query) => (query.kind === 'union' || query.orderBy.length || query.top !== undefined ? subqueryText(query) : selectText(query)))
    .join(word);
}

/**
 * A part of the script in ANSI SQL, to read. The schema: a `CREATE TABLE` for each table, its columns (`NOT NULL` unless
 * they may be empty) and its keys, then the foreign keys added at the end; a column without a type is written without
 * one. The query: its `SELECT`, or `null` when the script has none.
 */
export function writeSql(script: SqlScript, part: 'schema' | 'query' = 'schema'): string | null {
  if (part === 'query') {
    const select = script.statements.find((s): s is SqlSelect => s.kind === 'select');
    return select ? `-- ${script.name}\n\n${selectText(select)};\n` : null;
  }
  const blocks = [`-- ${script.name}`];
  const added: string[] = [];
  for (const statement of script.statements) {
    if (statement.kind === 'select') continue;
    if (statement.kind === 'addForeignKey') {
      added.push(`ALTER TABLE ${statement.table} ADD ${foreignKeyText(statement.foreignKey)};`);
      continue;
    }
    const lines = [
      ...statement.columns.map((column) => [column.name, column.type ? typeText(column.type) : '', column.nullable ? '' : 'NOT NULL'].filter(Boolean).join(' ')),
      ...(statement.primaryKey.length ? [`PRIMARY KEY (${list(statement.primaryKey)})`] : []),
      ...statement.unique.map((columns) => `UNIQUE (${list(columns)})`),
      ...statement.foreignKeys.map(foreignKeyText),
    ];
    blocks.push(`CREATE TABLE ${statement.table} (\n${lines.map((line) => `    ${line}`).join(',\n')}\n);`);
  }
  if (added.length) blocks.push(added.join('\n'));
  return `${blocks.join('\n\n')}\n`;
}

/**
 * A query in ANSI SQL, to read, not to run: every node is written, those ANSI SQL has no word for by a common name
 * (`PERIOD_START`, `DATE_ADD`); a parameter as `:name`, a list parameter as one in its list; a condition left out when
 * its parameter is empty as `(:name IS NULL OR …)`; `top` as `FETCH FIRST n ROWS ONLY`. Each system runs its own
 * dialect, written from the tree. Write a tree `checkQuery` finds no problem in.
 */
export function writeQuery(query: SqlQuery | SqlQueryBody): string {
  return `${bodyText('body' in query ? query.body : query)};\n`;
}
