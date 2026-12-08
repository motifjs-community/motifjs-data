import { describe, expect, it } from 'vitest';
import { sql } from '../src';

const { checkQuery, sqlType, writeQuery, writeSql } = sql;

const col = (table: string, column: string): sql.SqlColumnRef => ({ kind: 'column', table, column });
const lit = (value: string | number | boolean | null, type?: 'date' | 'timestamp'): sql.SqlLiteral => (type ? { kind: 'literal', value, type } : { kind: 'literal', value });
const param = (name: string, list?: boolean): sql.SqlParameter => (list ? { kind: 'parameter', name, list } : { kind: 'parameter', name });
const call = (name: sql.SqlFunctionName, ...args: sql.SqlExpression[]): sql.SqlCall => ({ kind: 'call', name, arguments: args });
const compare = (value: sql.SqlExpression, how: sql.SqlCompare, ...operands: (sql.SqlExpression | null)[]): sql.SqlCondition => ({ kind: 'compare', value, compare: how, operands });
const select = (more: Partial<sql.SqlSelect>): sql.SqlSelect => ({ kind: 'select', columns: [{ value: col('orders', 'id') }], from: 'orders', joins: [], where: null, groupBy: [], having: null, orderBy: [], ...more });
const query = (body: sql.SqlQueryBody): sql.SqlQuery => ({ version: 1, body });

/** The problems of a tree as `code@path`. */
const problems = (tree: unknown) => checkQuery(tree).map((p) => `${p.code}@${p.path.join('.')}`);

/** A query of every kind of node, for a report: sources of each kind, joins, calculated columns, filters, groups, a union. */
const report: sql.SqlQuery = query({
  kind: 'union',
  all: true,
  queries: [
    select({
      distinct: true,
      columns: [
        { value: col('o', 'id'), alias: 'order_id' },
        { value: call('concat', col('c', 'first_name'), lit(' '), col('c', 'last_name')), alias: 'customer' },
        { value: call('coalesce', col('c', 'city'), lit('-')), alias: 'city' },
        { value: { kind: 'aggregate', name: 'sum', column: { kind: 'arithmetic', operator: '*', left: col('i', 'price'), right: col('i', 'quantity') } }, alias: 'amount' },
        { value: { kind: 'aggregate', name: 'countDistinct', column: col('i', 'product_id') }, alias: 'products' },
        { value: { kind: 'aggregate', name: 'count', column: null }, alias: 'lines' },
        {
          value: { kind: 'case', when: [{ condition: compare(col('o', 'status'), '=', lit('paid')), then: lit('Paid') }], else: lit('Open') },
          alias: 'state',
        },
        { value: { kind: 'cast', value: col('o', 'placed'), type: { name: 'varchar', length: 10 } }, alias: 'placed_text' },
        { value: call('dateAdd', lit('day'), lit(30), col('o', 'placed')), alias: 'due' },
      ],
      from: { kind: 'table', schema: 'sales', name: 'orders', alias: 'o' },
      joins: [
        { type: 'inner', table: { kind: 'view', name: 'active_customers', alias: 'c' }, on: [{ left: col('o', 'customer_id'), right: col('c', 'id') }] },
        {
          type: 'left',
          table: { kind: 'table', name: 'order_items', alias: 'i' },
          on: [
            { left: col('i', 'order_id'), right: col('o', 'id') },
            { left: col('i', 'region'), right: col('o', 'region') },
          ],
          condition: compare(col('i', 'quantity'), '>', lit(0)),
        },
        { type: 'cross', table: { kind: 'function', name: 'fiscal_calendar', arguments: [param('year')], alias: 'f' }, on: [] },
      ],
      where: {
        kind: 'and',
        items: [
          compare(col('o', 'placed'), 'inPeriod', { kind: 'relativeDate', period: 'month', offset: 0 }),
          { ...compare(col('o', 'region'), 'in', param('regions', true)), skipWhenEmpty: true },
          compare(col('c', 'name'), 'contains', param('name')),
          compare(col('o', 'total'), 'between', lit(10), null),
          { kind: 'not', item: compare(col('o', 'note'), 'isNull') },
          { kind: 'or', items: [compare(col('c', 'vip'), '=', lit(true)), { kind: 'exists', query: select({ columns: [{ value: lit(1) }], from: 'returns', where: compare(col('returns', 'order_id'), '=', col('o', 'id')) }) }] },
          { kind: 'inQuery', value: col('o', 'customer_id'), query: select({ columns: [{ value: col('blocked', 'customer_id') }], from: 'blocked' }) },
        ],
      },
      groupBy: [col('o', 'id'), col('c', 'first_name'), col('c', 'last_name'), col('c', 'city'), col('o', 'status'), col('o', 'placed')],
      having: compare({ kind: 'aggregate', name: 'sum', column: col('i', 'price') }, '>=', param('minimum')),
    }),
    select({
      columns: [
        { value: col('archive', 'id') },
        { value: call('upper', col('archive', 'customer')) },
        { value: lit(null) },
        { value: lit(0) },
        { value: lit(0) },
        { value: lit(0) },
        { value: lit('Closed') },
        { value: call('substring', col('archive', 'placed'), lit(1), lit(10)) },
        { value: call('currentDate') },
      ],
      from: { kind: 'procedure', name: 'archived_orders', arguments: [param('year')], alias: 'archive' },
      where: compare(col('archive', 'placed'), 'inPeriod', { kind: 'relativeDate', period: 'year', offset: -1 }),
    }),
  ],
});

describe('SQL, the tree', () => {
  it('reads a written type by what it is', () => {
    expect([sqlType('VARCHAR (200)'), sqlType('numeric(8)'), sqlType('Integer'), sqlType('money'), sqlType(' '), sqlType('constructor')]).toEqual([
      { name: 'varchar', length: 200 },
      { name: 'decimal', precision: 8, scale: 0 },
      { name: 'int' },
      { name: 'other', text: 'money' },
      null,
      { name: 'other', text: 'constructor' },
    ]);
  });

  it('is plain data: the same again through JSON, and written the same', () => {
    const again = JSON.parse(JSON.stringify(report)) as sql.SqlQuery;
    expect(again).toEqual(report);
    expect(writeQuery(again)).toBe(writeQuery(report));
  });
});

describe('SQL, the ANSI writer', () => {
  it('writes a script: its tables, the foreign keys added at the end, and its query', () => {
    const script: sql.SqlScript = {
      version: 1,
      name: 'Shop',
      statements: [
        {
          kind: 'createTable',
          table: 'customers',
          columns: [
            { name: 'id', type: { name: 'int' }, nullable: false },
            { name: 'email', type: { name: 'varchar', length: 200 }, nullable: true },
            { name: 'balance', type: { name: 'decimal', precision: 10, scale: 2 }, nullable: false },
            { name: 'note', type: null, nullable: true },
          ],
          primaryKey: ['id'],
          unique: [['email']],
          foreignKeys: [],
        },
        { kind: 'addForeignKey', table: 'customers', foreignKey: { columns: ['referrer_id'], references: { table: 'customers', columns: ['id'] } } },
        select({ columns: [{ value: col('customers', 'id') }, { value: { kind: 'aggregate', name: 'sum', column: col('orders', 'total') }, alias: 'sum_total' }], from: 'customers', joins: [{ type: 'left', table: 'orders', on: [{ left: col('orders', 'customer_id'), right: col('customers', 'id') }] }], groupBy: [col('customers', 'id')] }),
      ],
    };
    expect(writeSql(script)).toBe(`-- Shop

CREATE TABLE customers (
    id INT NOT NULL,
    email VARCHAR(200),
    balance DECIMAL(10, 2) NOT NULL,
    note,
    PRIMARY KEY (id),
    UNIQUE (email)
);

ALTER TABLE customers ADD FOREIGN KEY (referrer_id) REFERENCES customers (id);
`);
    expect(writeSql(script, 'query')).toBe(`-- Shop

SELECT
    customers.id,
    SUM(orders.total) AS sum_total
FROM customers
    LEFT JOIN orders ON orders.customer_id = customers.id
GROUP BY customers.id;
`);
    expect(writeSql({ ...script, statements: [] }, 'query')).toBeNull();
  });

  it('writes groups of conditions in brackets, lists, open ends, patterns, days, moments and parameters', () => {
    const where: sql.SqlFilter = {
      kind: 'or',
      items: [
        { kind: 'and', items: [compare(col('orders', 'status'), 'in', lit('new'), lit('paid')), compare(col('orders', 'total'), 'between', lit(10), null)] },
        { kind: 'not', item: compare(col('orders', 'code'), 'contains', lit('50%_off')) },
        compare(col('orders', 'placed'), '=', lit('2026-01-31', 'date')),
        compare(col('orders', 'at'), '<', lit('2026-01-31 09:05:00', 'timestamp')),
        compare(col('orders', 'total'), '<', param('limit')),
        compare(col('orders', 'code'), 'startsWith', param('prefix')),
        compare(col('orders', 'code'), 'endsWith', lit('x')),
        compare(col('orders', 'total'), 'between', null, lit(99)),
        compare(col('orders', 'status'), 'notIn', lit('void')),
        compare(col('orders', 'status'), 'isNull'),
      ],
    };
    expect(writeQuery(select({ where }))).toBe(`SELECT
    orders.id
FROM orders
WHERE (orders.status IN ('new', 'paid') AND orders.total >= 10)
    OR NOT (orders.code LIKE '%50\\%\\_off%' ESCAPE '\\')
    OR orders.placed = DATE '2026-01-31'
    OR orders.at < TIMESTAMP '2026-01-31 09:05:00'
    OR orders.total < :limit
    OR orders.code LIKE :prefix || '%'
    OR orders.code LIKE '%x'
    OR orders.total <= 99
    OR orders.status NOT IN ('void')
    OR orders.status IS NULL;
`);
  });

  it('writes every node of a report query', () => {
    expect(writeQuery(report)).toBe(`SELECT DISTINCT
    o.id AS order_id,
    (c.first_name || ' ' || c.last_name) AS customer,
    COALESCE(c.city, '-') AS city,
    SUM((i.price * i.quantity)) AS amount,
    COUNT(DISTINCT i.product_id) AS products,
    COUNT(*) AS lines,
    CASE WHEN o.status = 'paid' THEN 'Paid' ELSE 'Open' END AS state,
    CAST(o.placed AS VARCHAR(10)) AS placed_text,
    DATE_ADD(DAY, 30, o.placed) AS due
FROM sales.orders AS o
    INNER JOIN active_customers AS c ON o.customer_id = c.id
    LEFT JOIN order_items AS i ON i.order_id = o.id AND i.region = o.region AND i.quantity > 0
    CROSS JOIN fiscal_calendar(:year) AS f
WHERE o.placed >= PERIOD_START(MONTH, 0) AND o.placed < PERIOD_START(MONTH, 1)
    AND (:regions IS NULL OR o.region IN (:regions))
    AND c.name LIKE '%' || :name || '%'
    AND o.total >= 10
    AND NOT (o.note IS NULL)
    AND (c.vip = TRUE OR EXISTS (
    SELECT
        1
    FROM returns
    WHERE returns.order_id = o.id
))
    AND o.customer_id IN (
    SELECT
        blocked.customer_id
    FROM blocked
)
GROUP BY o.id, c.first_name, c.last_name, c.city, o.status, o.placed
HAVING SUM(i.price) >= :minimum
UNION ALL
SELECT
    archive.id,
    UPPER(archive.customer),
    NULL,
    0,
    0,
    0,
    'Closed',
    SUBSTRING(archive.placed FROM 1 FOR 10),
    CURRENT_DATE
FROM archived_orders(:year) AS archive
WHERE archive.placed >= PERIOD_START(YEAR, -1) AND archive.placed < PERIOD_START(YEAR, 0);
`);
  });

  it('writes today, the functions of a text, a day and a number, and a union in brackets', () => {
    const values: sql.SqlExpression[] = [
      call('lower', col('t', 'a')),
      call('trim', col('t', 'a')),
      call('length', col('t', 'a')),
      call('replace', col('t', 'a'), lit('-'), lit('')),
      call('left', col('t', 'a'), lit(2)),
      call('right', col('t', 'a'), lit(2)),
      call('substring', col('t', 'a'), lit(3)),
      call('year', col('t', 'd')),
      call('second', col('t', 'd')),
      call('dateDiff', lit('month'), col('t', 'd'), call('currentTimestamp')),
      call('abs', col('t', 'n')),
      call('round', col('t', 'n'), lit(2)),
      call('floor', col('t', 'n')),
      call('ceiling', col('t', 'n')),
      call('power', col('t', 'n'), lit(2)),
      call('mod', col('t', 'n'), lit(3)),
      { kind: 'relativeDate', period: 'day', offset: -1 },
    ];
    const columns = values.map((value) => ({ value }));
    const one = select({
      columns,
      from: { kind: 'table', name: 't' },
      where: compare(col('t', 'd'), 'inPeriod', { kind: 'relativeDate', period: 'day', offset: 0 }),
      orderBy: [
        { value: { kind: 'alias', name: 'a' }, direction: 'desc' },
        { value: col('t', 'n'), direction: 'asc' },
      ],
      top: 5,
    });
    expect(writeQuery(one)).toBe(`SELECT
    LOWER(t.a),
    TRIM(t.a),
    CHAR_LENGTH(t.a),
    REPLACE(t.a, '-', ''),
    LEFT(t.a, 2),
    RIGHT(t.a, 2),
    SUBSTRING(t.a FROM 3),
    EXTRACT(YEAR FROM t.d),
    EXTRACT(SECOND FROM t.d),
    DATE_DIFF(MONTH, t.d, CURRENT_TIMESTAMP),
    ABS(t.n),
    ROUND(t.n, 2),
    FLOOR(t.n),
    CEILING(t.n),
    POWER(t.n, 2),
    MOD(t.n, 3),
    (CURRENT_DATE - INTERVAL '1' DAY)
FROM t
WHERE t.d >= CURRENT_DATE AND t.d < (CURRENT_DATE + INTERVAL '1' DAY)
ORDER BY a DESC, t.n ASC
FETCH FIRST 5 ROWS ONLY;
`);
    const small = select({});
    const union: sql.SqlUnion = { kind: 'union', queries: [small, { kind: 'union', queries: [small, small] }, select({ orderBy: [{ value: col('orders', 'id'), direction: 'asc' }] })] };
    expect(writeQuery(union)).toBe(`SELECT
    orders.id
FROM orders
UNION
(
    SELECT
        orders.id
    FROM orders
    UNION
    SELECT
        orders.id
    FROM orders
)
UNION
(
    SELECT
        orders.id
    FROM orders
    ORDER BY orders.id ASC
);
`);
  });
});

describe('SQL, checking a query read from a file', () => {
  it('finds no problem in a tree that is right', () => {
    expect(checkQuery(report)).toEqual([]);
    expect(checkQuery(query(select({})))).toEqual([]);
  });

  it('tells what is not a query, and a version it does not read', () => {
    expect(problems(null)).toEqual(['shape@']);
    expect(problems({ version: 2, body: { kind: 'insert' } })).toEqual(['version@version', 'kind@body.kind']);
    expect(checkQuery({ version: 2, body: select({}) })[0].message).toBe('The version is 2; 1 is read.');
    expect(problems({ version: 1 })).toEqual(['shape@body']);
  });

  it('tells the parts of a select that are missing or wrong', () => {
    const bad = { kind: 'select', distinct: 'yes', top: 0, columns: [], from: '', joins: {}, where: null, groupBy: [], having: null, orderBy: [{ value: { kind: 'alias', name: 'nope' }, direction: 'up' }] };
    expect(problems(query(bad as never))).toEqual([
      'shape@body.distinct',
      'shape@body.top',
      'shape@body.from',
      'shape@body.joins',
      'noColumns@body.columns',
      'shape@body.orderBy.0.direction',
      'unknownAlias@body.orderBy.0.value.name',
    ]);
  });

  it('tells sources and columns the query does not have, and joins without their condition', () => {
    const tree = query(
      select({
        columns: [{ value: col('x', 'id') }],
        from: { kind: 'table', name: 'orders', arguments: [lit(1)] } as sql.SqlSource,
        joins: [
          { type: 'inner', table: 'orders', on: [] },
          { type: 'cross', table: { kind: 'synonym', name: 'c' } as never, on: [{ left: col('orders', 'a'), right: col('c', 'b') }] },
          { type: 'outer' as never, table: 'p', on: [{ left: lit(1) as never, right: col('p', 'id') }] },
        ],
      }),
    );
    expect(problems(tree)).toEqual([
      'arguments@body.from.arguments',
      'duplicateSource@body.joins.0.table',
      'kind@body.joins.1.table.kind',
      'joinCondition@body.joins.0',
      'joinCondition@body.joins.1',
      'kind@body.joins.2.type',
      'shape@body.joins.2.on.0.left',
      'unknownTable@body.columns.0.value.table',
    ]);
  });

  it('tells unknown functions, wrong arguments, misplaced summaries and parameters, and wrong operands', () => {
    const tree = query(
      select({
        columns: [
          { value: call('upper') },
          { value: call('soundex' as never, col('orders', 'a')) },
          { value: call('dateAdd', lit('fortnight'), lit(1), col('orders', 'a')) },
          { value: { kind: 'aggregate', name: 'sum', column: null } },
          { value: { kind: 'aggregate', name: 'max', column: { kind: 'aggregate', name: 'sum', column: col('orders', 'a') } } },
          { value: { kind: 'cast', value: col('orders', 'a'), type: { name: 'varchar', length: 0 } } },
          { value: { kind: 'sequence' } as never },
        ],
        where: {
          kind: 'and',
          items: [
            compare({ kind: 'aggregate', name: 'count', column: null }, '>', lit(1)),
            compare(col('orders', 'a'), '=', param('many', true)),
            compare(col('orders', 'a'), 'between', null, null),
            compare(col('orders', 'a'), 'inPeriod', lit('2026-01-01', 'date')),
            compare(col('orders', 'a'), 'isNull', lit(1)),
            compare(col('orders', 'a'), 'like' as never, lit('x')),
            { ...compare(col('orders', 'a'), '=', lit(1)), skipWhenEmpty: true },
            { kind: 'or', items: [] },
            { kind: 'inQuery', value: col('orders', 'a'), query: select({ columns: [{ value: col('orders', 'a') }, { value: col('orders', 'b') }] }) },
          ],
        },
      }),
    );
    expect(problems(tree)).toEqual([
      'arguments@body.columns.0.value.arguments',
      'kind@body.columns.1.value.name',
      'dateUnit@body.columns.2.value.arguments.0',
      'shape@body.columns.3.value.column',
      'aggregate@body.columns.4.value.column',
      'shape@body.columns.5.value.type.length',
      'kind@body.columns.6.value.kind',
      'aggregate@body.where.items.0.value',
      'listParameter@body.where.items.1.operands.0',
      'operands@body.where.items.2.operands',
      'operands@body.where.items.3.operands.0',
      'operands@body.where.items.4.operands',
      'kind@body.where.items.5.compare',
      'skipWithoutParameter@body.where.items.6',
      'shape@body.where.items.7.items',
      'subqueryColumns@body.where.items.8.query',
    ]);
    expect(checkQuery(tree)[0].message).toBe('upper takes 1 arguments.');
  });

  it('tells a union of one query, and queries of different columns', () => {
    expect(problems(query({ kind: 'union', queries: [select({})] }))).toEqual(['shape@body.queries']);
    const two = select({ columns: [{ value: col('orders', 'id') }, { value: col('orders', 'total') }] });
    expect(problems(query({ kind: 'union', queries: [select({}), two] }))).toEqual(['unionColumns@body.queries.1']);
  });

  it('lets a subquery name the sources of the query around it, and not the other way', () => {
    const inner = select({ columns: [{ value: lit(1) }], from: 'returns', where: compare(col('returns', 'order_id'), '=', col('orders', 'id')) });
    expect(checkQuery(query(select({ where: { kind: 'exists', query: inner } })))).toEqual([]);
    const outside = select({ where: { kind: 'exists', query: select({ from: 'returns', columns: [{ value: lit(1) }] }) }, orderBy: [{ value: col('returns', 'id'), direction: 'asc' }] });
    expect(problems(query(outside))).toEqual(['unknownTable@body.orderBy.0.value.table']);
  });
});
