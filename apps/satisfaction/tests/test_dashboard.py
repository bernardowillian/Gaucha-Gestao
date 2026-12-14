from satisfaction_domain.dashboard import summarize_dashboard


def test_groups_from_rpc_preserve_weighting_zero_and_absence():
    overall, indicators = summarize_dashboard(
        [
            {"indicator": "pratos_dia", "state": "valid", "option": "satisfeito", "total": 1},
            {"indicator": "apresentacao", "state": "valid", "option": "razoavel", "total": 9},
            {"indicator": "apresentacao", "state": "blank", "option": None, "total": 3},
            {"indicator": "temperatura", "state": "pending", "option": None, "total": 2},
            {"indicator": "cheiro", "state": "invalid", "option": None, "total": 4},
            {"indicator": "sabor", "state": "excluded", "option": None, "total": 1},
        ]
    )
    assert overall.satisfaction == 10
    assert overall.pending_percent == 10
    assert indicators["pratos_dia"].satisfaction == 100
    assert indicators["apresentacao"].satisfaction == 0
    assert indicators["higiene_alimentos"].satisfaction is None
    assert indicators["higiene_alimentos"].pending_percent is None
