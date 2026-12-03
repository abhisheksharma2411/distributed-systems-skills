import os
import time

import jwt

PRIVATE_KEY = os.environ["JWT_PRIVATE_KEY"]
ACCESS_TTL = 60 * 60            # 1 hour
REFRESH_TTL = 30 * 24 * 60 * 60  # 30 days


def issue(user_id: str) -> dict:
    now = int(time.time())
    access = jwt.encode({"sub": user_id, "typ": "access", "iat": now, "exp": now + ACCESS_TTL},
                        PRIVATE_KEY, algorithm="RS256")
    refresh = jwt.encode({"sub": user_id, "typ": "refresh", "iat": now, "exp": now + REFRESH_TTL},
                         PRIVATE_KEY, algorithm="RS256")
    return {"access_token": access, "refresh_token": refresh}
