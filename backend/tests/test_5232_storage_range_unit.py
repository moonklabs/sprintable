"""story 5232 C — `StorageProvider.download_range`: the default (any provider · any test double) and the local one."""
from __future__ import annotations

import pytest

from app.services.storage.base import StorageProvider
from app.services.storage.local import LocalStorageProvider


class _Whole(StorageProvider):
    """a provider that only knows the whole object (what an old test double is)"""
    async def download_object(self, container, object_path): return bytes(range(256)) * 4
    async def signed_read_url(self, container, object_path, *, ttl): return None
    async def signed_write_url(self, *a, **k): return None
    def required_write_headers(self, *, create_only=False): return {}
    def public_url(self, container, object_path): return ""
    async def delete_object(self, container, object_path): return False
    async def head_object(self, container, object_path): return 1024
    async def put_object(self, *a, **k): return False


@pytest.mark.anyio
@pytest.mark.parametrize("make", ["whole", "local"])
@pytest.mark.parametrize("start,length,expect_len", [(0, 10, 10), (1000, 100, 24), (1024, 5, 0), (5000, 5, 0), (3, 0, 0)])
async def test_range_is_cut_the_same_by_every_provider(make, start, length, expect_len, tmp_path, monkeypatch):
    data = bytes(range(256)) * 4
    if make == "whole":
        p = _Whole()
    else:
        monkeypatch.setenv("STORAGE_LOCAL_ROOT", str(tmp_path))
        p = LocalStorageProvider()
        assert await p.put_object("b", "k/f.bin", data, content_type="application/octet-stream")
    got = await p.download_range("b", "k/f.bin", start, length)
    assert got == data[start:start + length] and len(got) == expect_len


@pytest.mark.anyio
async def test_a_negative_range_is_refused():
    with pytest.raises(ValueError):
        await _Whole().download_range("b", "k", -1, 5)
    with pytest.raises(ValueError):
        await _Whole().download_range("b", "k", 0, -5)


@pytest.fixture
def anyio_backend():
    return "asyncio"


def test_every_shipped_provider_asks_the_store_for_the_range_itself():
    """the default reads the whole object (up to 100 MB) for every range: a shipped provider must not rest on it"""
    from app.services.storage.gcs import GcsStorageProvider
    from app.services.storage.s3 import S3StorageProvider

    for cls in (GcsStorageProvider, S3StorageProvider, LocalStorageProvider):
        assert "download_range" in cls.__dict__, cls.__name__
