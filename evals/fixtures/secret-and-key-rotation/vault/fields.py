"""Field-level encryption for bank account numbers."""

import os

from cryptography.fernet import Fernet

_fernet = Fernet(os.environ["FIELD_KEY"])


def encrypt(value: str) -> str:
    return _fernet.encrypt(value.encode()).decode()


def decrypt(token: str) -> str:
    return _fernet.decrypt(token.encode()).decode()
