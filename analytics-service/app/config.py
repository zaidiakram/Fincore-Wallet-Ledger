

import os
from dataclasses import dataclass
from functools import lru_cache


@dataclass(frozen=True)
class Settings:
    internal_api_token: str


@lru_cache
def get_settings() -> Settings:
    token = os.environ.get("INTERNAL_API_TOKEN", "")
    if len(token) < 32:
        raise RuntimeError("INTERNAL_API_TOKEN must be set to at least 32 characters")
    return Settings(internal_api_token=token)