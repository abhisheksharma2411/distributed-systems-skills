import os

import jwt

PUBLIC_KEY = os.environ["JWT_PUBLIC_KEY"]


class Unauthorized(Exception):
    pass


def verify(token: str, expected_type: str = "access") -> dict:
    try:
        claims = jwt.decode(token, PUBLIC_KEY, algorithms=["RS256"])
    except jwt.InvalidTokenError as exc:
        raise Unauthorized(str(exc)) from exc
    if claims.get("typ") != expected_type:
        raise Unauthorized("wrong token type")
    return claims
