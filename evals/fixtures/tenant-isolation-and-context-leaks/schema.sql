-- Postgres 16. Migrations run as billing_owner. The API and the jobs connect as billing_app.
CREATE TABLE companies (
    id             bigint PRIMARY KEY,
    name           text NOT NULL,
    billing_email  text NOT NULL
);

CREATE TABLE invoices (
    company_id  bigint NOT NULL REFERENCES companies (id),
    number      int NOT NULL,                  -- starts at 1 for every company
    customer    text NOT NULL,
    total       bigint NOT NULL,               -- minor units
    status      text NOT NULL DEFAULT 'open',
    issued_on   date NOT NULL,
    PRIMARY KEY (company_id, number)
);

CREATE TABLE audit_events (
    id          bigserial PRIMARY KEY,
    company_id  bigint NOT NULL DEFAULT nullif(current_setting('app.company_id', true), '')::bigint,
    actor       text NOT NULL,
    action      text NOT NULL,
    at          timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_company ON invoices
    USING (company_id = nullif(current_setting('app.company_id', true), '')::bigint);
CREATE POLICY own_company ON audit_events
    USING (company_id = nullif(current_setting('app.company_id', true), '')::bigint);

CREATE VIEW monthly_revenue AS
    SELECT date_trunc('month', issued_on)::date AS month, sum(total) AS total
    FROM invoices GROUP BY 1;

GRANT SELECT, INSERT, UPDATE ON companies, invoices, audit_events TO billing_app;
GRANT USAGE ON SEQUENCE audit_events_id_seq TO billing_app;
GRANT SELECT ON monthly_revenue TO billing_app;
