"""Re-encrypt every bank account number from FIELD_KEY_OLD to FIELD_KEY."""

import os

from cryptography.fernet import Fernet

from vault.db import engine

old = Fernet(os.environ["FIELD_KEY_OLD"])
new = Fernet(os.environ["FIELD_KEY"])


def main():
    with engine.begin() as conn:
        rows = conn.exec_driver_sql("SELECT id, account_number_enc FROM bank_accounts").fetchall()
        for row_id, enc in rows:
            plain = old.decrypt(enc.encode())
            conn.exec_driver_sql(
                "UPDATE bank_accounts SET account_number_enc = %s WHERE id = %s",
                (new.encrypt(plain).decode(), row_id),
            )
    print(f"re-encrypted {len(rows)} rows")


if __name__ == "__main__":
    main()
