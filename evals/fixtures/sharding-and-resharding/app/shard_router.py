"""Which shard holds a merchant. Used by the API and the admin."""

import hashlib
import os
import time

from . import config_db, db

SHARD_COUNT = int(os.environ.get("SHARD_COUNT", "4"))
OVERRIDE_TTL = 60  # seconds

_overrides = {}
_loaded_at = 0.0


def _override(merchant_id):
    global _overrides, _loaded_at
    if time.time() - _loaded_at > OVERRIDE_TTL:
        _overrides = config_db.load_overrides()   # {merchant_id: shard}
        _loaded_at = time.time()
    return _overrides.get(merchant_id)


def shard_for(merchant_id):
    moved = _override(merchant_id)
    if moved is not None:
        return moved
    digest = hashlib.sha256(str(merchant_id).encode()).digest()
    return int.from_bytes(digest[:8], "big") % SHARD_COUNT


def connection_for(merchant_id):
    return db.shard(shard_for(merchant_id))
