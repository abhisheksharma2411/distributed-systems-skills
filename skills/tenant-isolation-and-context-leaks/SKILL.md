---
name: tenant-isolation-and-context-leaks
description: Keeps one customer's data out of another's responses when they share connection pools, caches, worker threads and background jobs. Covers Postgres row-level security with a tenant setting that ends with the transaction, roles and views that skip the policy, PgBouncer transaction mode, connections given back with an unread answer, cache keys and memoised functions without the tenant, context variables and thread-locals that outlive a request, retried jobs that lost their tenant, and a separate path for cross-tenant work. Use when building or reviewing a multi-tenant service, adding row-level security, a pooler or a shared cache, or writing jobs that act for one tenant. Use when a user saw another customer's data, a reload fixed it, and the logs show the right tenant.
---

# Tenant Isolation and Context Leaks

## Overview

Most cross-tenant leaks are not a missing `WHERE tenant_id = ...`. The filter is there. It is asked about the wrong tenant, because the tenant was kept in something that outlives the request: a session setting on a pooled connection, an answer nobody read, a thread, a cache entry.

These bugs pass every test that runs one request at a time. In production they come and go, a reload fixes them, and the logs show the right tenant, since the request did ask for the right thing.

So two rules carry this skill. **The tenant belongs to the unit of work, and ends with it.** And **no tenant means no data, loudly**, so that a forgotten tenant is an error and not somebody else's page.

| What is shared | How a tenant outlives its request |
|---|---|
| A pooled database connection | `SET app.tenant_id` stays until someone changes it |
| A pooler in transaction mode | The setting is on one server connection and the query runs on another |
| Any connection with requests in flight | A cancelled request leaves its answer for the next caller |
| A cache, a memoised function | The key does not say whose value it is |
| A worker thread | A thread-local or context variable from the last job |
| A task started by the first request | It keeps that request's context for as long as it runs |
| A job queue | The retry was rebuilt without the tenant |

## When to Use

- Building or reviewing a service where several customers share a database, a cache or workers
- Adding row-level security, or changing the role the application connects as
- Putting PgBouncer or another pooler in front of a database that uses session settings, `SET ROLE` or `search_path` per tenant
- Writing or reviewing a cache key, a memoised function, a job payload or a retry
- Adding a timeout or cancellation around a client that reuses connections
- A user saw someone else's name, invoice or total, and it went away by itself

**NOT for:**
- What one user may do inside their own tenant, such as roles and permissions. That is authorization, and no pool is involved
- Systems where each tenant has its own processes, database and credentials. There is nothing shared to leak through, except the path that crosses tenants (step 8)
- How old a cached value may be — see `caching-and-staleness`. This skill is about whose value it is
- One tenant using up everyone's capacity — see `rate-limiting-and-quota-correctness`
- Putting tenants on different databases — see `sharding-and-resharding`
- Ack, retry and dead-letter design — see `queue-semantics-and-replay`. Step 7 says what a job must carry

## Process

### 1. Take the tenant from the login, and pass it on

Take it from the verified session or token, never from a header, path or body that the caller can change. If a URL names a tenant, compare it with the login.

Then list everything two tenants share, using the table above. For each, write down where the tenant is stored and what ends it. "The next request overwrites it" is not an end.

### 2. End the database setting with the transaction

```python
@contextmanager
def tenant_transaction(pool, tenant_id):
    """The only way application code gets a connection."""
    if not tenant_id:
        raise PermissionError("no tenant for this unit of work")
    with pool.connection() as conn, conn.transaction():
        # true: until the end of this transaction, as SET LOCAL
        conn.execute("SELECT set_config('app.tenant_id', %s, true)", (tenant_id,))
        yield conn
```

```sql
CREATE POLICY by_tenant ON invoices
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::bigint);
```

The Postgres docs say that after a plain `SET` commits, "the effects will persist until the end of the session", and that `SET LOCAL` lasts "only till the end of the current transaction, whether committed or not" ([SET](https://www.postgresql.org/docs/16/sql-set.html)). A session is a pooled connection, so it serves many requests.

Checked on Postgres 16:

- **Outside a transaction, neither form works.** `SET LOCAL` warns. `set_config(..., true)` says nothing, and the next query runs without a tenant, or with an old session-level one.
- **The setting is `NULL` before its first use and `''` after,** not `NULL` again. A policy that casts it fails with `invalid input syntax for type bigint: ""` on a used connection only. Hence the `nullif`.
- **Never write `current_setting(...) IS NULL OR tenant_id = ...`** to let jobs through. A connection with no tenant then sees every row.
- `search_path` and `SET ROLE` per tenant are session settings too. Both were still there at the next checkout. `SET LOCAL` works for both.

This guards against forgotten filters. It does not stop SQL injection: whoever can run SQL can also change the setting.

### 3. Make sure the policy applies to the role you use

Row-level security has exceptions, and the application is often one of them. Superusers and roles with `BYPASSRLS` always skip it, and "table owners normally bypass row security as well" ([docs](https://www.postgresql.org/docs/16/ddl-rowsecurity.html)).

| Path | Rows seen with no tenant set, of 3 |
|---|---|
| The table's owner | 3, and 0 after `FORCE ROW LEVEL SECURITY` |
| A view owned by a superuser | 3, and 0 with `security_invoker = true` (Postgres 15 and later) |
| A `SECURITY DEFINER` function owned by a superuser | 3 |
| A materialized view | 3. It has no policies of its own |

- Connect as a role that owns nothing and has no `BYPASSRLS`. Migrations use another role.
- Constraints ignore policies. With a unique index that leaves out the tenant, inserting a number told one tenant that another already had it. Put the tenant first in unique and foreign keys.
- If you use one role per tenant with `SET ROLE`, run 17.1, 16.5, 15.9, 14.14, 13.17, 12.21 or later. Before that, a query planned for one role could run for another with the first one's policy ([CVE-2024-10976](https://www.postgresql.org/support/security/CVE-2024-10976/)). On 16.4, a prepared query on a function with a `WITH` inside gave the second tenant the first one's row. On 16.16 it did not.

### 4. Check what your pooler does with session state

In PgBouncer's transaction mode "a server connection is assigned to a client only during a transaction", and its feature table says `SET` works "Never" ([features](https://www.pgbouncer.org/features.html)). It fails in both directions: your setting reaches other clients, and your query runs with theirs. In a test with 16 busy tenants on 5 server connections, 952 of 960 pages were wrong.

- `server_reset_query` does not help. It "is not used" in transaction mode ([config](https://www.pgbouncer.org/config.html)).
- `server_reset_query_always = 1` resets after every transaction. That stops the leak and also your setting: every query came back empty.
- `track_extra_parameters` cannot follow it either. PgBouncer only learns about changes to parameters that Postgres reports to the client.
- `SET LOCAL` inside the transaction is the fix. With step 2's function, 0 of 960 were wrong.

### 5. Give a connection back only when the exchange is over

A connection is two queues: requests go in, and answers come out in the same order. If a request is cancelled after it was sent, its answer still comes, and the next caller reads it. That caller's own answer goes to the one after.

This is what happened to ChatGPT on 20 March 2023. OpenAI wrote that when a request was cancelled between those two moments, "the connection thus becomes corrupted and the next response that's dequeued for an unrelated request can receive data left behind in the connection". Some users saw titles from another user's chat history, and payment-related information of 1.2% of the Plus subscribers active in a nine-hour window may have been visible to others ([write-up](https://openai.com/index/march-20-chatgpt-outage/)). The trigger was a change that caused more cancellations.

The library was redis-py. The first fix, 4.5.3, was not enough and there was a second CVE ([CVE-2023-28858](https://nvd.nist.gov/vuln/detail/CVE-2023-28858), [CVE-2023-28859](https://nvd.nist.gov/vuln/detail/CVE-2023-28859)). Cancelling a plain `GET` still gave the next caller the wrong user on 4.5.3 in our test, and no longer on 4.5.5.

```python
try:
    await send(conn, request)
    answer = await read_answer(conn)
except BaseException:       # CancelledError is not an Exception
    conn.close()            # never back to the pool
    raise
pool.put(conn)
return answer
```

- `finally: pool.put(conn)` is the bug, whatever the comment next to it says.
- Every timeout is a cancellation. Test this before adding a shorter one.
- Good drivers do it for you. psycopg 3's async pool gave 0 wrong answers after 40 cancelled queries. Suspect hand-written clients, wrappers around raw sockets and old versions.
- A connection that is one answer behind stays that way until it is closed. It does not recover when load drops.

### 6. Put the tenant in the key, and in the value

Build keys in one function that requires the tenant: `t:{tenant_id}:invoice:{number}`. Ids that restart for each tenant (invoice 1042) collide at once. Globally unique ids do not collide, and still let a caller read another tenant's entry by id if the cache is checked before the owner.

Store the tenant inside the value too, and compare it with the caller on every read. It catches what a key cannot, such as step 5. OpenAI's [list of actions](https://openai.com/index/march-20-chatgpt-outage/) includes "redundant checks to ensure the data returned by our Redis cache matches the requesting user".

The same goes for everything else with a name: lock names, idempotency keys, rate-limit counters, file and object paths, search indexes, websocket channels, and CDN caches (`Vary`, or no caching of signed-in pages).

**A memoised function is a cache.** `lru_cache` on a function that reads the tenant from context returned the first tenant's settings to the second. Make the tenant an argument.

### 7. Carry the tenant in the job, and refuse a job without one

- The tenant is a required field of the job, set when it is queued. A retry re-queues the whole job, not a new one built from its arguments.
- A handler that finds no tenant fails. It never uses "the current one".
- Reset after each job, in a `finally`, with the token that `ContextVar.set` returned.

Where the context goes, on Python 3.12 and 3.14:

| Call | What the callee sees |
|---|---|
| `asyncio.to_thread`, `create_task` | A copy of the caller's context |
| `loop.run_in_executor`, `ThreadPoolExecutor.submit` | Nothing from the caller, but whatever an earlier job left on that thread |
| The same on 3.14 with `thread_inherit_context` on, the default on free-threaded builds ([docs](https://docs.python.org/3/library/threading.html#threading.Thread)) | The first request's tenant, for every later one on that thread |
| A long-lived task started by the first request | The first request's tenant, for ever |

So start batchers, consumers and refreshers at startup with no tenant, and put the tenant in each item they handle.

### 8. Give cross-tenant work its own path

Reports, billing runs, support tools and backfills need every tenant. Don't make the tenant optional for them.

- Use a separate role, pool and module. Only that role has `BYPASSRLS`, and request code cannot import it.
- Prefer a loop: list the tenants with the batch role, then do each one's work in its own `tenant_transaction`.
- Under a policy, a job without a tenant does not fail. It sees no rows and reports success. Alert on zero, or run the query with `SET row_security = off`, which makes it "throw an error if any query's results would get filtered by a policy" ([docs](https://www.postgresql.org/docs/16/ddl-rowsecurity.html)).
- Log who used the path, for which tenant and why.

### 9. Decide how much separation to pay for

| Choice | Costs | Leaves |
|---|---|---|
| A filter in each query | Nothing at run time | Every forgotten filter is a leak |
| Policy and `SET LOCAL` | A transaction around every read, so three more round trips. One indexed read on the same machine went from 0.15 to 0.55 ms | Roles that skip the policy (step 3) |
| `SET`, and `DISCARD ALL` on return | About the same (0.47 ms), and prepared statements and temporary tables are lost. Doesn't work behind a transaction pooler | Paths that skip the hook |
| A pool for each tenant | Connections: tenants × processes × pool size | Caches, threads and jobs |
| A database or deployment for each tenant | Migrations, upgrades and cost, once per tenant | The cross-tenant path |

Use the policy and the filter together. The filter is what the planner sees, and the policy catches the query that forgot it. Give the few tenants whose contracts demand it their own database, not everyone. Don't hold the transaction open across a slow external call.

### 10. If you think it has leaked

Stop the sharing first: turn the cache off, or set the pool to one use per connection. Then deploy the fix, flush the cache and restart every process, because old connections and entries stay wrong. Keep the logs. You will need to say who saw whose data, and you can only do that if responses are logged with the tenant that asked and the tenant of the data.

## Common Rationalizations

**"Row-level security makes this impossible."**
It filters by a value you set. If the value is the last customer's, it filters perfectly for the wrong one.

**"The middleware sets the tenant on every request."**
It sets it on one connection. Look at which one the query ran on, and at the code that has no middleware.

**"We always return the connection in `finally`."**
That is how an unread answer gets to the next caller.

**"It was a one-off, a reload fixed it."**
A reload got another connection. The bad one is still in the pool.

**"Our ids are UUIDs, nobody can guess them."**
Nobody guessed anything in any of these.

**"We tested it with two tenants."**
One after the other, on a fresh connection each? Then it cannot fail.

**"A leak between customers would show up in monitoring."**
Every request returns 200 with well-formed data.

## Red Flags

- `SET app.tenant_id`, `set_config(..., false)`, `SET ROLE` or `SET search_path` in code that uses a pool
- `pool_mode = transaction` together with any of those
- A policy with `IS NULL OR`, or one that casts `current_setting` without `nullif`
- The application connects as the table owner
- A view, function or materialized view over a protected table, created by the migration role
- `finally` that returns a connection after a send and a read
- `except Exception` around an awaited network call
- A cache key with an id and no tenant, or `lru_cache` on a function without a tenant argument
- `create_task` inside a request for something that outlives it
- A retry that builds a new payload
- A nightly job that logged 0 and exited 0

## Verification

Each of these fails when the logic it covers is removed. If you cannot point at one, that logic is undefended. [`tenant-isolation-demo.py`](../../references/tenant-isolation-demo.py) shows 1, 3 and the first half of 5 failing and passing on a real Postgres.

1. **Nothing is left on the connection.** With a pool of one, run a request for tenant A, then a query that sets no tenant. Assert no rows. Fails with a session-level `SET`.
2. **Tenants under load, through the real pooler.** Run 16 tenants at once with fewer server connections than tenants, and check that every row belongs to the caller.
3. **A cancelled request leaves nothing.** Delay the answer, cancel after the request was sent, then ask for another tenant on the same pool at once. Assert the right answer. Check that the request really was cancelled.
4. **The application's role is bound by the policy.** As that role, with no tenant, select from every table, view and function that holds tenant data. Assert zero rows or an error.
5. **A job without a tenant is refused,** on a thread that has just run another tenant's job. Then make a job fail once, and assert that the retry carries the tenant.
6. **Two tenants, one id.** Read invoice 1 as A and then as B, through the cache. Assert that B gets B's.
7. **Every key has a tenant.** A key built without one raises.
8. **A new table is covered.** A test lists tables with a tenant column and no enabled policy, and fails when there is one.
