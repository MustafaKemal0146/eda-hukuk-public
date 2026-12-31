"""E.D.A Hukuk kişisel: UYAP (UDF) çıktısı için kurumsal belge motorunu (services/doc-engine) çağırır.

Kullanım (uygulama kendisi çağırır; elle çalıştırmak gerekmez):
    python -I udf_render.py <doc-engine/src> --check   # bileşenler hazır mı (çıkış 0)
    python -I udf_render.py <doc-engine/src>           # stdin: ExportRequest JSON, stdout: UDF baytları

Belge motorunun HTTP sunucusu (FastAPI) kullanılmaz; yalnız saf üretim işlevi (`render_bytes`) çağrılır,
bu yüzden tek gereken paket pydantic'tir. Hata durumunda stderr'e yalnız hata kodu (JSON) yazılır,
belge içeriği yazılmaz; çıkış kodu 3.
"""

import json
import sys


def fail(code: str) -> None:
    sys.stderr.write(json.dumps({"code": code}))
    sys.exit(3)


def main() -> None:
    if len(sys.argv) < 2:
        fail("usage")
    sys.path.insert(0, sys.argv[1])
    try:
        from pydantic import ValidationError

        from eda_doc_engine.errors import DocEngineFailure
        from eda_doc_engine.export import render_bytes
        from eda_doc_engine.models.generated.export_schema import ExportRequest, Format
    except ImportError:
        fail("missing_dependency")

    if sys.argv[2:] == ["--check"]:
        import pydantic

        sys.stdout.write(json.dumps({"ok": True, "pydantic": pydantic.VERSION}))
        return

    payload = sys.stdin.buffer.read()
    try:
        request = ExportRequest.model_validate_json(payload)
        if request.format != Format.udf:
            fail("invalid_format")
        data, _degraded, _title = render_bytes(request)
    except ValidationError:
        fail("invalid_docast")
    except DocEngineFailure as failure:
        fail(failure.code)
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()


if __name__ == "__main__":
    main()
