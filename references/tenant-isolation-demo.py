"""Three ways a request gets another tenant's data, and the fix for each.

Runs against a real Postgres. It creates a role and a table, and drops them again.

    docker run -d --name tenant-demo -p 5499:5432 -e POSTGRES_PASSWORD=postgres postgres:16
    pip install "psycopg[binary,pool]"
    python tenant-isolation-demo.py postgresql://postgres:postgres@localhost:5499/postgres

Exits 1 unless every leak happens without its fix and does not happen with it.
"""

import asyncio
import contextvars
import sys
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager

import psycopg
from psycopg import pq, sql
from psycopg.conninfo import make_conninfo
from psycopg_pool import ConnectionPool

SETUP = """
CREATE ROLE tenant_demo_app LOGIN PASSWORD 'app';   -- not the owner, not a superuser
CREATE TABLE tenant_demo_invoices (tenant_id text NOT NULL, number int NOT NULL, body text NOT NULL,
                                   PRIMARY KEY (tenant_id, number));
INSERT INTO tenant_demo_invoices VALUES ('acme', 1, 'acme owes 100'), ('globex', 1, 'globex owes 999');
ALTER TABLE tenant_demo_invoices ENABLE ROW LEVEL SECURITY;
CREATE POLICY by_tenant ON tenant_demo_invoices
    USING (tenant_id = nullif(current_setting('app.tenant_id', true), ''));
GRANT SELECT ON tenant_demo_invoices TO tenant_demo_app;
"""
TEARDOWN = "DROP TABLE IF EXISTS tenant_demo_invoices; DROP ROLE IF EXISTS tenant_demo_app"
QUERY = "SELECT body FROM tenant_demo_invoices ORDER BY body"

results = []


def report(case, wrong, got):
    leaked = any(word in str(got) for word in wrong)
    results.append(leaked)
    print(f"  {case:34} {'LEAK ' if leaked else 'ok   '} {got}")


# 1. A setting that outlives the request that made it. The policy is right, and
#    it is asked about the wrong tenant.


@contextmanager
def tenant_transaction(pool, tenant_id):
    """The only way application code gets a connection."""
    if not tenant_id:
        raise PermissionError("no tenant for this unit of work")
    with pool.connection() as conn, conn.transaction():
        # true: until the end of this transaction, as SET LOCAL
        conn.execute("SELECT set_config('app.tenant_id', %s, true)", (tenant_id,))
        yield conn


def session_setting(dsn):
    print("1. row-level security over a pool: acme's request, then code that sets no tenant")
    with ConnectionPool(dsn, min_size=1, max_size=1, open=True) as pool:
        with pool.connection() as conn:
            conn.execute("SELECT set_config('app.tenant_id', 'acme', false)")
            conn.execute(QUERY).fetchall()
        with pool.connection() as conn:
            report("SET", ["acme"], conn.execute(QUERY).fetchall())
    with ConnectionPool(dsn, min_size=1, max_size=1, open=True) as pool:
        with tenant_transaction(pool, "acme") as conn:
            conn.execute(QUERY).fetchall()
        with pool.connection() as conn:
            report("SET LOCAL", ["acme"], conn.execute(QUERY).fetchall())


# 2. An answer nobody read. The connection is two queues: requests go in, answers
#    come out in order. Cancel between the two, and the next caller gets yours.


class Pipelined:
    """A small async client that sends and reads by itself, as cache clients do."""

    def __init__(self, dsn, discard_when_interrupted):
        self.dsn, self.discard = dsn, discard_when_interrupted
        self.conn = None

    async def ask(self, query, *params):
        if self.conn is None:
            self.conn = await psycopg.AsyncConnection.connect(self.dsn, autocommit=True)
            self.conn.pgconn.enter_pipeline_mode()
        pgconn = self.conn.pgconn
        try:
            pgconn.send_query_params(query.encode(), [p.encode() for p in params])
            pgconn.pipeline_sync()
            pgconn.flush()
            return await self._read_one_answer(pgconn)
        except BaseException:  # CancelledError is not an Exception
            if self.discard:
                await self.conn.close()
                self.conn = None
            raise

    @staticmethod
    async def _read_one_answer(pgconn):
        rows = []
        while True:
            while pgconn.is_busy():
                readable = asyncio.Event()
                loop = asyncio.get_running_loop()
                loop.add_reader(pgconn.socket, readable.set)
                try:
                    await readable.wait()
                finally:
                    loop.remove_reader(pgconn.socket)
                pgconn.consume_input()
            result = pgconn.get_result()
            if result is None:
                continue
            if result.status == pq.ExecStatus.PIPELINE_SYNC:
                return rows
            if result.status == pq.ExecStatus.FATAL_ERROR:
                raise RuntimeError(result.error_message.decode())
            rows += [result.get_value(i, 0).decode() for i in range(result.ntuples)]


async def cancelled_request(dsn):
    print("2. acme's request is cancelled after it was sent; then globex asks for its own invoice")
    query = "SELECT body FROM tenant_demo_invoices, pg_sleep($2::float) WHERE tenant_id = $1"
    for case, discard in (("connection kept", False), ("connection thrown away", True)):
        client = Pipelined(dsn, discard)
        request = asyncio.create_task(client.ask(query, "acme", "0.3"))
        await asyncio.sleep(0.15)
        request.cancel()
        try:
            await request
            sys.exit("the request finished before it could be cancelled")
        except asyncio.CancelledError:
            pass
        report(case, ["acme"], await client.ask(query, "globex", "0"))
        await client.conn.close()


# 3. A worker thread that remembers. The second job lost its tenant on a retry.

current_tenant = contextvars.ContextVar("current_tenant", default=None)


def inheriting_job(pool, job):
    if job.get("tenant_id"):
        current_tenant.set(job["tenant_id"])  # never reset
    with tenant_transaction(pool, current_tenant.get()) as conn:
        return conn.execute(QUERY).fetchall()


def explicit_job(pool, job):
    try:
        with tenant_transaction(pool, job.get("tenant_id")) as conn:
            return conn.execute(QUERY).fetchall()
    except PermissionError as exc:
        return f"refused: {exc}"


def background_job(dsn):
    print("3. a worker runs acme's job, then globex's, whose tenant was lost on the way")
    lost = {"id": 2, "for": "globex"}
    for case, handler in (("tenant from the context", inheriting_job), ("tenant from the job", explicit_job)):
        with ConnectionPool(dsn, open=True) as pool, ThreadPoolExecutor(1) as worker:
            worker.submit(handler, pool, {"id": 1, "tenant_id": "acme"}).result()
            report(case, ["acme"], worker.submit(handler, pool, lost).result())


def main():
    admin_dsn = sys.argv[1]
    app_dsn = make_conninfo(admin_dsn, user="tenant_demo_app", password="app")
    with psycopg.connect(admin_dsn, autocommit=True) as admin:
        admin.execute(sql.SQL(TEARDOWN))
        admin.execute(sql.SQL(SETUP))
        try:
            session_setting(app_dsn)
            # By the owner, without row-level security in the way: here the query itself
            # names the right tenant, and that does not help.
            asyncio.run(cancelled_request(admin_dsn))
            background_job(app_dsn)
        finally:
            admin.execute(sql.SQL(TEARDOWN))
    if results != [True, False] * 3:
        sys.exit("unexpected: see above")


if __name__ == "__main__":
    main()
