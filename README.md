# motifjs-data

[![npm](https://img.shields.io/npm/v/@motifx-community/data/beta?label=npm%20%40beta)](https://www.npmjs.com/package/@motifx-community/data)
[![CI](https://github.com/motifjs-community/motifjs-data/actions/workflows/ci.yml/badge.svg)](https://github.com/motifjs-community/motifjs-data/actions/workflows/ci.yml)
[![MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

`motifjs-data` is a data layer with adapters for local arrays, REST, OData and WCF services for **MotifJS** (`@motifx/core`), the UI framework whose view is a live object tree, not a description of one.

[Live demo](https://motifjs-community.github.io/motifjs-data/)

The demo has one tab per use, each against a real service: 100,000 rows in memory, Northwind over
OData, a lookup, a virtual list, a pivot (100,000 rows in memory, and TripPin's people with `$apply`),
DummyJSON over REST, editing TripPin's airlines with etags, and a local WCF service (`npm run wcf`).
Run it with `npm run dev`.

> **Preview** (`beta`): the adapters (`ArrayAdapter`, `RestAdapter`, `ODataAdapter` v4, `SoapAdapter` for WCF),
> `DataSource` and `ChangeTracker` are in; the API may still change before 1.0.

## Install

```sh
npm i @motifx/core@next @motifx-community/data@beta
```

Everything is in one object, `data`. It is an ES module namespace, so bundlers still leave out the
parts you do not use, and types are read from it too (`data.LoadOptions`). Without a bundler, the UMD
file puts the same object at `motif.data`, next to the core's `motif`:

```html
<script src="https://unpkg.com/@motifx/core/dist/index.umd.min.js"></script>
<script src="https://unpkg.com/@motifx-community/data/dist/index.umd.js"></script>
<script>
  const orders = new motif.data.ODataAdapter({ url: 'https://host/odata/Orders', key: 'OrderID' });
</script>
```

## 30 seconds

```ts
import { data } from '@motifx-community/data';

const orders = new data.RestAdapter<Order, number>({
  url: '/api/orders',
  key: 'id',
  headers: () => ({ Authorization: `Bearer ${session.token}` }),
  timeoutMs: 15_000,
  retry: { retries: 2 },
});

const page = await orders.load({
  filter: data.and(data.where('city', '=', 'istanbul'), data.where('amount', '>=', 100)),
  sort: [{ field: 'customer', dir: 'asc' }],
  skip: 0,
  take: 20,
  count: true,
});

const saved = await orders.insert({ customer: 'Ada', amount: 5 });
await orders.update(saved.id, { amount: 6 });
await orders.remove(saved.id);
```

`ArrayAdapter` has the same API for rows in memory: `new data.ArrayAdapter({ data: rows, key: 'id' })`.
It keeps your objects as they are: `insert(row)` puts that very object into the array and resolves to
it (`===`), and a key from `createKey` is written onto it. Loads, `byKey`, `update`, `push` and the
events hand back the same objects. Your rows may be plain or reactive; the adapter stores them as it
gets them. `adapter.rows` is the array now; `setData(rows)` (or `adapter.data = rows`) replaces it, an
array or a function read on every operation, and every `DataSource` over the adapter loads the new rows
from the start (`onChanged` tells it with `source: 'replace'`).

## Concepts

**One contract.** Every adapter has `load`, `count`, `byKey`, `insert`, `update`, `remove`, `save`
(many changes, one outcome per change) and `push` (changes made elsewhere). `insert` resolves to the
saved row: the backend's own object when it sends the whole row back, or else the object you gave, with
what the backend sent (a new id, a version) written onto it.

**What the backend cannot do runs in memory.** Turn off what an endpoint lacks with
`capabilities: { filter: false }`; filtering, sorting, paging, counting or field selection then
happen on the rows it returns. Text compares without case in the adapter's `locale`. Per field,
`sortValue` (a computed value) and `compare` (an order of your own) change how memory sorts, and
`filterValue` (a computed value) what memory filters by.

**Groups and summaries.** `group: [{ field: 'country' }]` returns `groups` (levels, each with `key`,
`count`, its rows or the level below, and the values of `groupSummary`) and `rows` in group order; with
`skip` and `take` a page holds top-level groups. `summary: [{ type: 'sum', field: 'amount' }]` returns
its values over every matching row (`count`, `countDistinct`, `sum`, `min`, `max`, `avg`). Values group
the way filters compare them. A backend that cannot group or sum gets every matching row and the rest
runs in memory.

**Pivots.** `loadPivot` groups the rows two ways at once, by the `rows` levels and the `columns`
levels, and gives the `measures` of every crossing and of every total:

```ts
const p = await orders.loadPivot({
  filter: data.where('Freight', '>', 5),
  rows: [{ field: 'ShipCountry' }, { field: 'ShipCity' }],
  columns: [{ field: 'OrderDate', interval: 'year' }, { field: 'OrderDate', interval: 'quarter' }],
  measures: [{ type: 'sum', field: 'Freight' }, { type: 'count' }],
  expandedRows: [['France']],
});
const france = p.rows.children![0];
p.values(france, p.columns); // [sum, count] of France over every year
p.values(p.rows, p.columns); // the grand total
```

`p.rows` and `p.columns` are the roots of the axes (the grand totals); each member has its `key`,
its `path` from the top, its `count` of rows and, when it is expanded, its `children` in order
(`dir`, empty values last). `expandedRows` and `expandedColumns` list the members whose children are
wanted, by path (`true`, the default, for all); a member is shown when every member above it is. A
level's `interval` groups dates by `'year'`, `'quarter'`, `'month'`, `'day'`, `'dayOfWeek'` or
`'date'` (local time) and numbers by ranges of a width (`100`: 0, 100, 200 …). Totals come from their
rows, so the average of a total is the average of its rows. A level or a measure can read a value of
its own (`value: (row) => …`), and `{ type: 'custom', start, add, result }` is a measure of your own;
both run in memory only. `keep` keeps rows by their members on levels of its own, read the way the axes
read them, whether the field is on an axis or not: `{ field: 'OrderDate', intervals: ['year', 'quarter'],
paths: [[1997], [1998, 1]] }` keeps 1997 and the first quarter of 1998, `type: 'exclude'` every row but
those, and `null` in a path stands for empty values; its `filter` counts the rows it passes among those members,
kept or left out with them. A backend that computes pivots (`capabilities.pivot`:
OData with `aggregation`, REST with `pivot`) is asked for the groups (`PivotGroup`); otherwise the matching
rows are loaded and `queryPivot` groups them in memory.

A view that shows a part of a large pivot loads it in parts as it scrolls, never the whole result:

```ts
// The 101st to 200th customers of France, by their freight, largest first; and how many there are.
const m = await source.loadPivotMembers({
  levels: [{ field: 'ShipCountry' }, { field: 'CustomerID', dir: 'desc' }],
  slices: [{ parent: ['France'], skip: 100, take: 100 }],
  measures: [{ type: 'sum', field: 'Freight' }],
  sortBySummary: { measure: 0 },
});
m.slices[0].total;   // every customer of France
m.slices[0].members; // [{ key, path, count, values }] — values at the total of the columns
// Where members shown open stand: the number of their children.
const c = await source.loadPivotCounts({ levels, paths: [[], ['France']] });
// Where the lines of members open by default stand: what is below each part of 100 customers, counted.
const b = await source.loadPivotBlocks({ levels, parents: [['France']], size: 100, depth: 1 });
b.blocks[0]; // { parent, total, counts: [[100, 340], [11, 37]] } — the customers of a part, the members below them
// The values where those rows and the columns on screen cross, totals included.
const v = await source.loadPivotCells({ rows: levels, columns, measures, rowPaths, columnPaths });
v.values(['France', 'BLONP'], [1997]);
```

`loadPivotMembers` gives a part of each slice's parent's children, in `loadPivot`'s order (the level's
`dir`, empty values last) or by a measure (`sortBySummary`: at the total of the other axis, or in one of
its members by `levels` and `path`; members without a value last, ties in their order), with the number
of all of them; `childCounts` counts each member's children too, and `find` gives the places of members
among their parent's children (`found`, -1 for none): where a view places a member shown open that the
parts it loaded do not hold. With `nonEmpty` the members whose measures are all empty (`data.allEmpty(values)`:
each `null`, `undefined`, `''` or `NaN`) are left out of `members`, `total`, `childCount` and `found` alike, so
the lines a view counts stay right; a `count`, `countDistinct` or `sum` always has a value (0 for no rows), so
with one of them, or without measures, none is. The empty member (key `null`) is left out only as any other is,
by its measures. `loadPivotCounts` gives the number of children of members (with `measures` and
`nonEmpty`, of those not left out), and `loadPivotCells` the measures of every row path with every column path, each
member at its depth (`[]` is a total); with `running` (`[{ measure, axis: 'rows', orders? }]`) also the running
totals, `running(rowPath, columnPath)`: a measure added up over a member's siblings, in their order, up to it. A
backend that gives no running totals has them added up by the adapter from each parent's children and their values.
`loadPivotBlocks` counts what stands below the children of `parents` (all on one level), a block of `size` children at
a time (one block without it), in the order `loadPivotMembers` gives them and with its `sortBySummary` and `nonEmpty`:
per block the number of its children, then of the members on each of `depth` levels below them. A view that shows a
level open by default so knows where every line stands without reading every member; `descendants` of
`loadPivotMembers` gives the same numbers for each member of a part. A backend with `capabilities.pivotBlocks` computes
them (OData with `aggregation`, REST and SOAP where their `pivot` says `blocks: true`), so an endpoint written before
them works on as it was; otherwise they are worked out in memory.
Members are found by their keys the way members are told apart
(text without case, dates by day). A backend with `capabilities.pivotWindow` (OData with `aggregation`,
REST with `pivot` unless `window: false`) computes them; otherwise the rows are loaded and grouped in
memory, as for `loadPivot`. OData pages with `$orderby`, `$skip`, `$top` and `$count`, asks for the empty
member apart (a service orders empty values its own way), and orders by a measure in two rounds: the
groups its value tells apart (a sum above, at and below 0; another measure with and without a value) are
counted, then paged. Ordered by a measure in a member of the other axis, it reads every member of the
parent and orders them here — unless `aggregation: { conditional: true }` says the service takes `case`
in `compute` (OData 4.01): then that order is counted and paged on the service like the others, the
measure fed only that member's rows through computed values
(`compute(case(year(OrderDate) eq 2024:Freight) as _v)/groupby((ShipCountry),aggregate(…,_v with sum as _s))`),
members without a row in that member last whatever the direction. With `nonEmpty` each read filters the
members on their measures after it
aggregates them (`…/groupby((ShipCountry),aggregate(…))/filter(_m0 ne null or _m1 ne null)`). No standard
`$apply` sums a block of groups, so for `loadPivotBlocks` OData reads the members below counted per child, keys and
counts alone, two reads per parent and level (`…/groupby((ShipCountry,CustomerID))/groupby((ShipCountry),aggregate($count as _c))`,
the empty child apart, as it never reaches `$orderby`), and adds the blocks up here. `aggregation: { pageSize: 5000 }` asks for these reads, and for a level read whole, in
pages of as many rows as the service takes in `$top`; without it the pages the service cuts an answer into are followed.

**Filters are plain data:** `data.where(field, op, value)` joined with `data.and`, `data.or`, `data.not`. Operators: `=`
`<>` `<` `<=` `>` `>=` `contains` `notcontains` `startswith` `endswith` `between` `in` `notin`
`isblank` `isnotblank`. `data.none()` is a filter no row passes. A field that holds a list of values
(an array) passes when one of its values does; with `<>`, `notin` and `notcontains`, when none does. A
list with no value that is not blank is blank, an empty list too. A condition with an `interval`
(`data.where('date', '=', 2024, { interval: 'year' })`) compares the value the interval reads, as a pivot
level groups it, a value it cannot read being blank; OData writes it with its date functions, and
`adapter.canFilter(filter)` is `false` for one a backend cannot write (OData has no day of the week).
`source.narrow(filter, options)` is a new data source over the same adapter for the rows of the current
query that `filter` keeps too.

**Events.** `onLoading`, `onInserting`, `onUpdating`, `onRemoving` come before the backend is called;
listeners can change what is sent or set `cancel = true`. `onInserting` gets the object given to
`insert` itself as `values`, `onUpdating` the given changes. `onLoaded`, `onInserted`, `onUpdated`,
`onRemoved`, `onChanged`, `onError` come after. They are `@motifx/core` events: subscribing returns
an `IDisposable`.

```ts
this.motif.register(orders.onChanged(({ changes }) => list.apply(changes)));
```

**Every request can be changed.** `HttpAdapter` (the base of REST, OData and SOAP adapters) takes:

| Option / event | |
| --- | --- |
| `fetch` | Your own `fetch` (a wrapped one, a test double) |
| `headers` | Fixed, or a function called for every request |
| `beforeSend(request)` | Async; change `url`, `query`, `headers`, `data`, `body`, or set `cancel` |
| `onRequesting` | The same, for listeners |
| `afterReceive(response)` | Change `status` or `body` (unwrap an envelope), or throw |
| `onResponded` | Every answer, with `durationMs` |
| `timeoutMs`, `retry` | Core `Resilience`; only transient failures (no answer, 408, 429, 5xx) are retried |
| `resilience` | A whole core policy (circuit breaker, bulkhead, rate limiter …) |
| `readError(response)` | Reads an error answer in the backend's own format; return nothing for the built-in reader |
| `errorTextLength` | An error answer that is plain text becomes the message up to this many characters. Default 300 |

**Errors are `MotifError`s with codes.** Every operation fails with a `DataError`:
`[motifjs-data] MJD202: Must be positive`. `code` is stable, `kind` is the category to react to,
`plainMessage` is the text without the prefix, `fields` holds messages by field.

| Code | Kind | |
| --- | --- | --- |
| `MJD101`–`MJD109` | `network`, `timeout`, `http`, `parse`, `abort`, `held` | The request |
| `MJD201`–`MJD205` | `server`, `validation`, `conflict`, `not-found` | The backend's answer |
| `MJD301`–`MJD305` | `unsupported`, `invalid`, `key` | How the adapter was used |

## DataSource

The rows a component shows: a grid, a combo box, a lookup. It loads through any adapter and keeps
the query.

```ts
const customers = new data.DataSource({
  adapter: new data.ODataAdapter({ url: '/odata/Customers', key: 'CustomerID' }),
  loadMode: 'page',
  pageSize: 20,
  searchFields: ['CompanyName', 'ContactName'],
  sort: [{ field: 'CompanyName', dir: 'asc' }],
  summary: [{ type: 'count' }],
});
this.motif.register(customers.onChanged(({ reason }) => list.refresh(reason)));

await customers.search('mar');
await customers.setPage(1);
const selected = await customers.byKey('WOLZA');
```

| `loadMode` | | Read with |
| --- | --- | --- |
| `'all'` | every row at once (small lists, `ArrayAdapter`) | `rows`, `rowAt(i)` |
| `'page'` | one page at a time; `setPage`, `pageCount`, `isLastPage` | `rows`, `rowAt(i)`, `loadedPageIndex` |
| `'blocks'` | blocks of `pageSize` where a virtual list looks: `ensure(first, end)` | `rowAt(i)`, `total` |

In `'blocks'`, a jump (a scroll bar drag) loads only where it stops (`scrollStopMs`), blocks left behind
while loading are aborted, at most `cacheBlocks` stay in memory, and `pin(i)` keeps the focused row's
block.

| `'blocks'` option | Default | |
| --- | --- | --- |
| `pageSize` | 50 | Rows per block (`'page'`: per page, default 20) |
| `cacheBlocks` | 40 | Blocks kept in memory (at least 4); the ones used longest ago go first |
| `scrollStopMs` | 120 | After a jump, the wait without movement before loading |
| `jumpRows` | `pageSize` | A move of more rows than this is a jump |
| `nearBlocks` | 1 | Blocks this many away from the view keep loading when it moves, and stay in the cache |
 `setFilter`, `setSort`, `search` (over `searchFields`, with `searchOperator`) and `setQuery` start
again from the first row; `reload()` keeps the page or the view. `status` is `'loading'` until the
first rows arrive; in `'all'` the old rows stay until then (`keepRowsWhileLoading: false` drops them at
once). While another page loads, `rows` and `rowAt` keep the page of `loadedPageIndex` at its own
indexes (`pageIndex` is the page asked for).

`group`, `groupSummary` and `summary` work as in a load: `groups`, `groupCount` and `summary` hold the
result (`setGroup` changes the levels). A grouped page holds top-level groups, and `rows` every row of
them. In `'page'` and `'blocks'` the summary loads apart, once per query, so turning pages does not
ask for it again; in `'all'` it follows every change of the rows. `'blocks'` does not group.

For a view that needs other values than the source's own, `loadGroups(group, { groupSummary })` gives
the groups of the current query with their counts and those summaries, without rows, and
`loadSummary(items)` the summary values of the current query over every matching row, and
`loadPivot(options)` a pivot of the current query (and `loadPivotMembers`, `loadPivotCounts` and
`loadPivotCells` its parts); none of them touches the rows the source holds. An
item's `skipEmpty: false` counts empty values as 0 in `sum` and `avg` (memory only), and the evaluate
context's `summaryValue` reads a field through a function.

When the adapter cannot do all of a `'page'` query (it cannot filter, sort, group or sum the way it is
asked), the matching rows would come whole anyway: they load once per row set (filter, search,
`params`) and are kept. Summaries, groups and then every page come from them, so turning pages, sorting
and grouping send no request until the row set changes or `reload()`. An ungrouped first page loads
apart so it does not wait for them. Saved and pushed changes go into the kept rows.

`byKey` looks among the loaded rows and earlier lookups before it asks the adapter, so a combo box can
show its value when that row is on no loaded page. Changes saved through the adapter, or announced with
`push`, reach the loaded rows: updates in place, new and removed rows in `'all'` (in the query's order),
the total in `'page'`; in `'blocks'` the blocks load again.

Every change is told through `onChanged`: `query`, `reload`, `loading`, `loaded`, `failed`, `cleared`, `rows`, `summary`. Loads never
reject; a failure sets `status` to `'error'` and `error`, and `retry()` loads again.

`loadRange({ skip, take, filter, count, signal })` reads a part of the current query (filter, search,
sort, `params`; `filter` narrows it) without touching the rows the source holds, for an export or a
print that goes through every page. It rejects when the load fails.

The rows a source holds are read at once with `rows`, `rowAt(i)`, `forEachLoaded` and `rowByKey`; every
row of its query, whatever it holds, with `await loadRange()`. Over an `ArrayAdapter`, `setData(rows)`
gives it other rows: the adapter's array is replaced, the rows found by key go, and every source over
that adapter loads again from the first page; it resolves once this one has. Any other adapter's rows
are its backend's, and `setData` throws `MJD302`.

## ChangeTracker

Unsaved edits, new rows and deletions over a `DataSource`, for components that edit (a grid, a form
over a list). Edits are kept by row key, so they survive paging, sorting and scrolling; the row object
changes only when the row is saved.

```ts
const changes = new data.ChangeTracker({
  source: orders,
  saveMode: 'wait',
  createRow: () => ({ amount: 0 }),
  validateField: (field, value) => (field === 'amount' && Number(value) < 0 ? 'Must not be negative' : null),
  validateRow: (row, { isNew, getValue }) => (isNew && !getValue('customer') ? { customer: 'Required' } : null),
});

changes.setValue(row, 'amount', 12);   // shown with changes.getValue(row, 'amount')
await changes.commit(row);             // the user left the row
const added = changes.add({ customer: 'Ada' });
```

A new row is the tracker's own object, the one in `newRows`. When it is saved, the entered values are
written onto it and that same object is sent, so an `ArrayAdapter` keeps it in its array. A new row
whose save failed stays, with its values, until it is saved or discarded.

| `saveMode` | A row is saved |
| --- | --- |
| `'wait'` | when the user leaves it (`commit`); the caller waits for the answer |
| `'background'` | the same, through one queue, without waiting |
| `'batch'` | only on `saveChanges()`: deletions, updates, then new rows, through the adapter's `save` |

`saveRows(rows)` saves the changes of the given rows now, in one save, whatever the mode; the other rows keep
theirs. It is what a Save on one row does in `'batch'`.

Updates send only the changed fields, with the row itself as it was read (`original`), so an OData etag or a
WCF version goes with them. `statusOf(row)` tells `new`, `changed`, `removed`, `saving`, `failed` or
`invalid`; `errorsOf(row)` holds messages by field (`''` for the whole row), from the checks and from
a failed save (`DataError.fields`). The checks get the row itself, which keeps its values until it is
saved, and the entered values apart: `validateField(field, value, { row, values, isNew, getValue })`
and `validateRow(row, { values, isNew, changed, getValue })`. `values` holds the entered values by
field, `getValue(field)` the value a field is saved with. A row with a message is not sent. `editOf(row)` (or `editById(id)`) gives all of it to read: `isNew`, `removed`, `saving`,
`failed`, `draft` (the changed values), `errors`. `remove`, `restore`, `discard`, `discardChanges` and
`changes()` cover the rest; `pendingRows()` lists the rows with something to save. `removeRows(rows)`
(or `removeKeys(keys)`) deletes several rows in one save: `'batch'` marks them, `'wait'` and
`'background'` send them together, in one request when the adapter saves in batches (OData `$batch`,
a REST batch endpoint, a SOAP `save` operation), else one request per row. New rows are in
`newRows` until they are saved and the source has them among its rows, or a new query starts; with
`keepSavedNewRows: true` saved ones stay until the source's `reload()`. Every change is told through
`onChanged`.

| Option / event | Default | |
| --- | --- | --- |
| `saveOrder` | `['remove', 'update', 'insert']` | The order `saveChanges()` sends the changes in |
| `sameValue(a, b, field)` | empty values are the same, dates by moment, else `Object.is` | Whether an entered value is the one the row has (no change) |
| `onSaving` | — | Rows are about to be sent: change a change's `data`, `skip(row)` keeps one back (its edits stay), `cancel` keeps all. A row kept back in `'wait'` makes `commit` resolve `false` |
| `onSaved` | — | The answer came: `changes`, `rows` and the `outcomes`, in the order sent |


## RestAdapter

`GET url` loads (`skip`, `take`, `count`, `sort=name,-date`, `filter` as JSON), `GET url/key` finds,
`POST url` inserts, `PATCH url/key` updates, `DELETE url/key` removes. Change any of it with
`itemUrl`, `updateMethod`, `loadQuery`, `readRows` (it also gets the response, for a total in a
header), `readSaved`; give `batch` for an endpoint that takes many changes in one request.

`pivot: { url }` names an endpoint that computes pivots. It gets a `POST` with the options as JSON
(`defaultPivotBody`):

```json
{
  "filter": { "field": "Freight", "op": ">", "value": 5 },
  "keep": [{ "field": "OrderDate", "intervals": ["year"], "paths": [[1997]], "type": "include" }],
  "rows": [{ "field": "ShipCountry" }, { "field": "ShipCity" }],
  "columns": [{ "field": "OrderDate", "interval": "year" }],
  "measures": [{ "type": "sum", "field": "Freight" }, { "type": "count" }],
  "expandedRows": [["France"]],
  "expandedColumns": true
}
```

and answers with the groups, an array or `{ "groups": [...] }`: for every row depth (0 to the number of
row levels) and every column depth, the rows grouped by the levels down to those depths, each as
`{ "rows": ["France"], "columns": [1997], "count": 12, "values": [340.5, 12] }`. A depth of 0 is the
total of its axis. From depth 2 a group is sent only under a member that is expanded and shown itself:
here the cities of France only. `method`, `write` and `read` change the request and how the answer is
read. `keep` lists the members kept, each a path of keys through the field's `intervals`. Computed
values and custom measures cannot be sent: such a pivot is grouped in memory.

The same endpoint answers the parts a view loads as it scrolls, the body marked with `kind`
(`defaultPivotPartBody`; `window: false` for an endpoint that only answers whole pivots):

```json
{ "kind": "members", "filter": null, "keep": [], "levels": [{ "field": "ShipCountry" }, { "field": "CustomerID", "dir": "desc" }],
  "slices": [{ "parent": ["France"], "skip": 100, "take": 100 }], "measures": [{ "type": "sum", "field": "Freight" }],
  "sortBySummary": { "measure": 0, "levels": [], "path": [] }, "childCounts": false, "find": [], "nonEmpty": false }
```

answered with `{ "slices": [{ "total": 11, "members": [{ "key": "BLONP", "count": 7, "values": [105.3] }] }] }`,
a slice per slice asked, each member's values at the total of the other axis (and `childCount` with
`childCounts`, and `"found": [3, -1]` with the places of the members `find` names; `sortBySummary` is `null`
for the levels' own order, its `path` names a member of the other axis by its `levels`). With `"nonEmpty": true`
the members whose measures are all empty are left out of the answer: of `members`, `total`, `childCount` and
`found` (-1). `{ "kind": "counts", …, "levels", "paths", "measures", "nonEmpty" }` is answered with
`{ "counts": [{ "path": ["France"], "count": 11 }] }`, the number of each member's children on the next
level (with `nonEmpty`, of those whose measures are not all empty), and `{ "kind": "cells", …, "rows", "columns", "measures", "rowPaths", "columnPaths" }` with the
groups of every row path and column path asked, as for a whole pivot; a body with `running` may be answered
with each group's `running` too (and the crossings no row falls in, `count` 0), or without them, which the
adapter then adds up. With `pivot: { blocks: true }` the endpoint is asked for two more things:
`{ "kind": "blocks", …, "levels", "parents", "size", "depth", "measures", "sortBySummary", "nonEmpty" }` (`size` is
`null` for one block per parent), answered with `{ "blocks": [{ "total": 111, "counts": [[100, 340], [11, 37]] }] }`, one
per parent, a list of `depth + 1` numbers per block; and a members body with `"descendants": 1`, whose members are
answered with their own, `"descendants": [12]`. `writePart` and `readPart` change them. A server that holds the rows
answers with the memory engine: `data.pivotGroups(rows, body)` for a whole pivot, `data.pivotMembers(rows, body)`,
`data.pivotCounts(rows, body).childCount(path)`, `data.pivotCellGroups(rows, body)` and `data.pivotBlocks(rows, body)`
for the parts.

## ODataAdapter

```ts
const orders = new data.ODataAdapter<Order, number>({
  url: 'https://host/odata/Orders',
  key: 'OrderID',
  fields: { OrderDate: 'datetime', ShipDate: 'date', RowGuid: 'guid' },
  batch: true,
});

const page = await orders.load({
  filter: data.where('ShipCity', 'contains', 'ber'),
  sort: [{ field: 'OrderDate', dir: 'desc' }],
  take: 50,
  count: true,
  expand: ['Customer', 'Lines.Product'],
});
await orders.update(row.OrderID, { Freight: 12 }, { original: row });
```

Filters, sorting, paging, counting, `$select` and `$expand` (`Lines.Product` becomes
`Lines($expand=Product)`) run on the service. The `$filter` keeps the rows memory keeps: text without
case through `tolower()`, an empty text value filters nothing out, `<>` and `notin` keep empty values,
`isblank` is `null` or (for declared text) empty or spaces. `fields` sets the literals: `date` is
`2024-03-05`, `datetime` an ISO moment, `guid` has no quotes. `collections: ['Tags']` names the fields
that hold a list of values: their conditions are written with `any()` (`Tags/any(x: tolower(x) eq 'a')`,
`not Tags/any(…)` for `<>`, `notin` and `notcontains`). `toODataFilter` gives the same text for your
own requests.

With `aggregation: true` (a service with `$apply`), summaries are computed there:
`$apply=filter(…)/aggregate(Freight with sum as s0,$count as s1)`; without it they run in memory.
Pivots too: one `groupby` per pair of depths of their axes, under the expanded members,
`$apply=filter(…)/filter(ShipCountry eq 'France')/groupby((ShipCountry,ShipCity),aggregate($count as _n,Freight with sum as _m0))`.
`aggregation: { batch: true }` sends those reads in one `$batch` request. A level with an interval needs
`aggregation: { compute: true }`, a service that takes `compute` (`year()`, `month()`, `day()`,
`date()`, `floor()`; dates by the service's clock), or it is grouped in memory; `'dayOfWeek'` has no
OData function and is always grouped in memory. `aggregation: { conditional: true }` says the service
takes `case` in `compute` (OData 4.01): pivot members ordered by a measure in a member of the other axis
are then counted and paged on the service; without it every member of the parent is read and ordered in
memory. `keep` becomes a `filter` with the same functions, which
needs no `compute`: `filter(year(OrderDate) eq 1997)`; a `keep` by the day of the week, or by a computed
value, keeps its rows in memory.

Reads send no custom header, so a browser sends them without a CORS preflight; `OData-Version` and
`OData-MaxVersion` go with writes. When the service answers in pages, `@odata.nextLink` is followed until
the rows asked for are there.
`update` and `remove` send the `@odata.etag` of `original` as `If-Match`: a row changed elsewhere fails
with `MJD205`, a service that needs the version and did not get it with `MJD305`. Saved rows come back
with `Prefer: return=representation` (`returnSavedRow: false` turns it off). `batch` sends `save` as
one `$batch` request; `batch: { allOrNothing: true }` puts the changes in one change set.

## SoapAdapter

```ts
const orders = new data.SoapAdapter<Order, number>({
  url: 'https://host/OrderService.svc',
  contract: 'IOrderService',
  dataNamespace: 'http://schemas.datacontract.org/2004/07/Shop',
  key: 'Id',
  fields: { Id: 'number', Amount: 'number', Shipped: 'boolean', 'Lines.Quantity': 'number' },
  firstFields: ['Id', 'Version'],
  lists: { Lines: 'OrderLine', Tags: 'string' },
  operations: {
    load: { name: 'GetAllOrders' },
    byKey: { name: 'GetOrder', args: (id) => ({ id }) },
    insert: { name: 'AddOrder', args: (order) => ({ order }) },
    update: { name: 'UpdateOrder', args: (id, changes, original) => ({ order: { ...original, ...changes } }) },
    remove: { name: 'DeleteOrder', args: (id) => ({ id }) },
  },
});
```

SOAP has no query language: each part of the contract calls the operation you name, with the
arguments `args` returns, in the operation's parameter order. What `load` does not list in `handles`
(`filter`, `sort`, `paging`, `count`, `select`) runs in memory; with `handles: ['paging', 'sort', 'count']`
the operation gets `skip`, `take` and `sort`, and its `read` returns `{ rows, total }`. A `save`
operation sends many changes in one call.

A `pivot` operation (`pivot: { name: 'Pivot' }`) computes pivots, whole and in parts, as a REST pivot endpoint does:
it is called with `kind` (`'whole'`, `'members'`, `'counts'`, `'cells'`, `'blocks'`) and `body`, the JSON text of the
body REST sends for it, and answers the JSON text of the REST answer (XML carries no types). `args` and `read` change
both sides; `window: false` and `blocks: true` mean what they mean for REST. Without it pivots are grouped in memory.

Objects are written the way WCF's `DataContractSerializer` reads them: fields in `dataNamespace`, in
alphabetical order, the fields of a base class first (`firstFields`). WCF skips a field that is out of
order without an error. `lists` gives the item names of lists: writing a list needs it, and reading uses
it so that a list of one item stays a list. Use `serializer: 'xml'` for ASMX and XmlSerializer services.
XML is text, so declared `number` and `boolean` fields are converted.

SOAP 1.1 (`basicHttpBinding`) is the default; `version: '1.2'` with `addressing: true` is for
`wsHttpBinding` without security. `soapHeader` adds XML to the header, such as a token. A fault becomes
`MJD202` (`Client` / `Sender`) or `MJD201`, unless `readFault` returns another error from the fault's
code, message and detail.

## Writing an adapter

Extend `DataAdapter` (or `HttpAdapter` for HTTP backends) and implement `backendCapabilities`,
`loadRows`, and the writes you support: `insertRow`, `updateRow`, `removeRow`, optionally
`saveBatch`. `insertRow` gets the caller's object itself: send it, and store it as it is when the
backend keeps objects.

## Contributing

`npm install`, then `npm run check`. `npm run test:live` runs the adapters against public demo services
(OData Northwind and TripPin, DummyJSON, JSONPlaceholder, CountryInfo) and a WCF service it builds from
`tests/live/wcf-service` (CoreWCF; needs the .NET 9 SDK, skipped without it). The setup, the checks and the rules
a change follows are in [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
