import psycopg

conn = psycopg.connect("postgresql://payouts@db-primary:5432/payouts")
