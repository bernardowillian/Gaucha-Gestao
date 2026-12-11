from satisfaction_domain.import_limits import MIB, batch_limit, file_limit


def test_pdf_and_batch_limits_are_independent(monkeypatch):
    monkeypatch.setenv("GAUCHA_MAX_PDF_MB", "95")
    monkeypatch.setenv("GAUCHA_MAX_LOTE_MB", "2000")
    assert file_limit() == 95 * MIB
    assert batch_limit() == 1024 * MIB
    monkeypatch.setenv("GAUCHA_MAX_PDF_MB", "inválido")
    assert file_limit() == 64 * MIB
