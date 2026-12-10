# Restore the payouts database to a point in time

1. Put the API and workers in maintenance mode.
2. Stop Postgres on the primary.
3. Restore in place to the chosen time:

       pgbackrest --stanza=payouts --delta --type=time \
         "--target=<YYYY-MM-DD HH:MM:SS+00>" --target-action=promote restore

4. Start Postgres and wait for it to accept connections.
5. Rebuild the replica from the new primary.
6. Take the API and workers out of maintenance mode.
7. Post in #incidents that the restore is complete.
