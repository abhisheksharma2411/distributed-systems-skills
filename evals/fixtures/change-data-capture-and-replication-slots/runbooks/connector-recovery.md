# Debezium connector recovery

## Connector fails with a replication slot error

Seen after long outages: `can no longer get changes from replication slot`
or `replication slot ... does not exist`.

1. Check the slot on the primary:
   `SELECT slot_name, active, wal_status FROM pg_replication_slots;`
2. If it shows `lost`, drop it:
   `SELECT pg_drop_replication_slot('debezium_orders');`
3. Restart the connector:
   `curl -X POST connect:8083/connectors/orders/restart?includeTasks=true`
   Debezium recreates the slot and resumes from its stored offset.
4. Confirm events are flowing on `commerce.public.orders`.

## After a Patroni failover

Nothing to do. The connector reconnects to the new primary through the
`commerce-primary` DNS name, and Debezium creates the slot if it is missing.
